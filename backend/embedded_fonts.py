"""Prepare embedded PDF fonts for the browser and MuPDF's HTML renderer."""

import io
import re
import struct
import subprocess
from functools import cache
from pathlib import Path

import pymupdf as fitz
from fontTools.cffLib import CFFFontSet
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.basePen import NullPen
from fontTools.ttLib import TTFont, newTable


def font_names(data, pdf_name):
    """Map PDF resource names and the font's own PostScript name to one face."""
    # MuPDF may truncate a long name to 31 bytes *before* removing ABCDEF+.
    short = pdf_name.encode()[:31].decode(errors="ignore")
    names = {pdf_name.split("+")[-1], short.split("+")[-1]}
    try:
        count = struct.unpack_from(">H", data, 4)[0]
        for i in range(count):
            tag, _, offset, _ = struct.unpack_from(">4sIII", data, 12 + 16 * i)
            if tag != b"name":
                continue
            _, records, strings = struct.unpack_from(">HHH", data, offset)
            for j in range(records):
                platform, _, _, kind, size, start = struct.unpack_from(">6H", data, offset + 6 + 12 * j)
                if kind == 6:
                    pos = offset + strings + start
                    names.add(data[pos:pos + size].decode("utf-16-be" if platform in (0, 3) else "latin1").split("+")[-1])
            break
    except (struct.error, UnicodeError):
        pass
    return names


def _page_mapping(names, pages, traces, order, *, cid_keyed=False):
    mapping = {}
    cid_names = set(order) if cid_keyed else set()
    for page in pages:
        if page.number not in traces:
            by_name = {}
            for span in page.get_texttrace():
                glyphs = by_name.setdefault(span["font"].split("+")[-1], {})
                for point, gid, *_ in span["chars"]:
                    if 0 < point <= 0x10ffff and point != 0xfffd and not 0xd800 <= point <= 0xdfff and gid > 0:
                        glyphs.setdefault(point, gid)
            traces[page.number] = by_name
        for name in names:
            for point, gid in traces[page.number].get(name, {}).items():
                if cid_keyed and f"cid{gid:05d}" in cid_names:
                    mapping[point] = f"cid{gid:05d}"
                elif gid < len(order):
                    mapping[point] = order[gid]
    return mapping


def _restore_cmap(data, names, pages, traces):
    # PDF text can use glyph IDs directly. A subset may have no Unicode cmap
    # at all, even though the page's ToUnicode mapping still allows extraction.
    with TTFont(io.BytesIO(data), recalcTimestamp=False) as font:
        if "glyf" not in font or ("cmap" in font and font.getBestCmap()):
            return data
        order = font.getGlyphOrder()
        mapping = _page_mapping(names, pages, traces, order)
        if not mapping:
            return data

        builder = FontBuilder(font=font)
        builder.setupCharacterMap(mapping, allowFallback=True)
        if "post" not in font:
            builder.setupPost(keepGlyphNames=False)
        result = io.BytesIO()
        font.save(result)
        return result.getvalue()


def _wrap_cff(data, names, pages, traces):
    """Wrap a PDF's bare CFF program in OpenType without changing its glyph order."""
    cff = CFFFontSet()
    cff.decompile(io.BytesIO(data), None)
    name = cff.fontNames[0]
    top = cff[name]
    units = round(1 / top.FontMatrix[0])
    order = top.charset
    if not 16 <= units <= 16384 or not 0 < len(order) <= 65535:
        return None
    face = fitz.Font(fontbuffer=data)
    cmap = {point: order[gid] for point in face.valid_codepoints()
            if 0 < point <= 0x10ffff and 0 < (gid := face.has_glyph(point)) < len(order)}
    # CID-keyed CFF programs can depend entirely on the PDF for Unicode.
    if "ROS" in top.rawDict or not cmap:
        cmap = _page_mapping(names | {name.split("+")[-1]}, pages, traces, order, cid_keyed="ROS" in top.rawDict) or cmap
    if not cmap:
        return None

    if "ROS" in top.rawDict:
        # The PDF uses sparse CIDs. MuPDF embeds the new face with Identity-H,
        # so its CID for each outline must match the dense OpenType glyph ID.
        rename = {glyph: f"cid{i:05d}" if i else ".notdef" for i, glyph in enumerate(order)}
        strings = top.CharStrings
        strings.charStrings = {rename[k]: v for k, v in strings.charStrings.items()}
        order = top.charset = [rename[k] for k in order]
        top.CIDCount = len(order)
        cmap = {point: rename[glyph] for point, glyph in cmap.items()}

    builder = FontBuilder(units, isTTF=False)
    builder.font.sfntVersion = "OTTO"
    builder.setupGlyphOrder(order)
    cff.otFont = builder.font
    builder.font["CFF "] = newTable("CFF ")
    builder.font["CFF "].cff = cff
    builder.setupCharacterMap(cmap, allowFallback=True)
    metrics = {}
    for glyph in order:
        charstring = top.CharStrings[glyph]
        charstring.draw(NullPen())
        metrics[glyph] = (round(charstring.width), 0)
    builder.setupHorizontalMetrics(metrics)
    ascent = round(face.ascender * units)
    descent = round(face.descender * units)
    builder.setupHorizontalHeader(ascent=ascent, descent=descent)
    builder.setupNameTable({"familyName": top.rawDict.get("FamilyName", name),
                            "styleName": top.rawDict.get("Weight", "Regular"),
                            "psName": name, "fullName": top.rawDict.get("FullName", name)})
    builder.setupOS2(usWeightClass=700 if face.is_bold else 400,
                     sTypoAscender=ascent, sTypoDescender=descent,
                     usWinAscent=ascent, usWinDescent=-descent)
    builder.setupPost(italicAngle=top.ItalicAngle)
    result = io.BytesIO()
    builder.save(result)
    return result.getvalue()


def embedded_fonts(doc, page_fonts):
    """Read each face once, before redactions erase the original glyph IDs."""
    pages = {}
    for index, resources in page_fonts.items():
        for xref, ext, *_ in resources:
            if ext in {"ttf", "otf", "cid", "cff"}:
                pages.setdefault(xref, set()).add(index)

    traces = {}
    faces = {}
    scanned = len(page_fonts) == len(doc)

    def shared_pages(xref):
        # A subset shared by several pages may use a new letter on a page
        # that wasn't edited. Include that page's mapping in single-page previews too.
        nonlocal scanned
        if not scanned:
            for index in range(len(doc)):
                if index in page_fonts:
                    continue
                for resource, *_ in doc[index].get_fonts():
                    if resource in pages:
                        pages[resource].add(index)
            scanned = True
        for index in sorted(pages[xref]):
            yield doc[index]

    for xref in pages:
        name, ext, _, data = doc.extract_font(xref)
        if not data:
            continue
        names = font_names(data, name)
        source_pages = shared_pages(xref)
        try:
            if ext == "ttf":
                data = _restore_cmap(data, names, source_pages, traces)
                # PDF subsets often retain outlines but drop shaping tables.
                # Prefer a matching full face in both browser and export.
                if data and b"GSUB" not in data:
                    with TTFont(io.BytesIO(data)) as subset:
                        cmap = subset.getBestCmap() or {}
                        if any(0x600 <= cp <= 0x109f for cp in cmap):
                            ps = subset["name"].getDebugName(6) if "name" in subset else None
                            if ps:
                                data = installed_face([ps.split("+")[-1]], "") or data
            elif ext in {"cid", "cff"}:
                data = _wrap_cff(data, names, source_pages, traces)
        except Exception:
            # Malformed optional tables must not prevent other text from loading.
            if ext in {"cid", "cff"}:
                continue
        if data:
            faces[xref] = data
    return faces


def _name_key(name):
    return re.sub(r"[\s_-]", "", name).casefold()


@cache
def _installed_faces():
    # Font filenames often differ from the PostScript name found in a PDF.
    # Only index local font files. No PDF-supplied string is treated as a path.
    roots = [Path("/usr/share/fonts"), Path("/usr/local/share/fonts")]
    faces = {}
    try:
        result = subprocess.run(
            ["fc-list", "-f", "%{file}\\t%{postscriptname}\\t%{fullname}\\n"],
            capture_output=True, text=True, timeout=4, check=True,
        )
        for line in result.stdout.splitlines():
            file, *names = line.split("\t")
            path = Path(file)
            if path.suffix.lower() in {".ttf", ".otf"} and any(path.is_relative_to(root) for root in roots):
                for name in names:
                    if name:
                        faces[_name_key(name)] = path
    except (OSError, subprocess.SubprocessError, UnicodeError):
        pass
    for root in roots:
        for path in root.rglob("*"):
            if path.suffix.lower() in {".ttf", ".otf"}:
                faces.setdefault(_name_key(path.stem), path)
    return faces


def installed_face(names, text):
    """Require an exact face match, usable character map and embedding rights."""
    required = {ord(c) for c in text if c not in "\r\n\t"}
    for name in names:
        key = _name_key(name)
        path = _installed_faces().get(key)
        if not path:
            continue
        try:
            with TTFont(path) as font:
                if "OS/2" in font and font["OS/2"].fsType & 0x202:
                    continue
                actual = {font["name"].getDebugName(i) for i in (4, 6)}
                if not any(n and _name_key(n) == key for n in actual):
                    continue
                if required.issubset(font.getBestCmap() or {}):
                    return path.read_bytes()
        except Exception:
            continue
    return None


def complete_face(data, names, text):
    """Use an installed copy of the same face if a subset lacks new letters."""
    if not text:
        return data
    try:
        with TTFont(io.BytesIO(data)) as font:
            required = {ord(c) for c in text if c not in "\r\n\t"}
            cmap = font.getBestCmap() if "cmap" in font else None
            # Subsets can also drop the substitutions needed for Indic shaping.
            needs_shaping = "GSUB" not in font and any(0x600 <= c <= 0x109f for c in required)
            if required.issubset(cmap or {}) and not needs_shaping:
                return data
            ps_name = font["name"].getDebugName(6) if "name" in font else None
        candidates = [ps_name.split("+")[-1]] if ps_name else names
        return installed_face(candidates, text) or data
    except Exception:
        return data
