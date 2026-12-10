"""Expose uncolored Type 3 outline fonts as OpenType faces for HTML editing."""

import io
import re

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen


def _unicode_map(cmap):
    mapping = {}
    for kind, block in re.findall(rb"beginbf(char|range)\b(.*?)endbf", cmap, re.S):
        for line in block.splitlines():
            values = re.findall(rb"<([0-9a-fA-F]+)>", line)
            if len(values) != (2 if kind == b"char" else 3) or b"[" in line:
                continue
            start, end = int(values[0], 16), int(values[-2], 16)
            if not 0 <= start <= end <= 255:
                continue
            value = bytes.fromhex(values[-1].decode()).decode("utf-16-be")
            if len(value) == 1:
                for code in range(start, end + 1):
                    point = ord(value) + code - start
                    if 0 < point <= 0x10ffff and not 0xd800 <= point <= 0xdfff:
                        mapping[code] = point
    return mapping


def _outline(stream, sx, sy):
    lines = [line.split() for line in stream.splitlines() if line.strip()]
    if not lines or lines[0][-1] != b"d1" or len(lines[0]) != 7:
        return None
    width = round(float(lines[0][0]) * sx)
    if not 0 <= width <= 65535:
        return None
    pen = T2CharStringPen(width, None, roundTolerance=0)
    for line in lines[1:]:
        op = line[-1]
        if op in (b"m", b"l", b"c", b"re"):
            args = list(map(float, line[:-1]))
            if len(args) != {b"m": 2, b"l": 2, b"c": 6, b"re": 4}[op]:
                return None
            pts = [(x * sx, y * sy) for x, y in zip(args[::2], args[1::2])]
            if op == b"m":
                pen.moveTo(pts[0])
            elif op == b"l":
                pen.lineTo(pts[0])
            elif op == b"c":
                pen.curveTo(*pts)
            else:
                (x, y), (w, h) = pts
                pen.moveTo((x, y))
                for point in ((x + w, y), (x + w, y + h), (x, y + h)):
                    pen.lineTo(point)
                pen.closePath()
        elif op == b"h":
            pen.closePath()
        elif op != b"f":
            return None
    return width, pen.getCharString()


def _glyphs(doc, xref):
    matrix = list(map(float, doc.xref_get_key(xref, "FontMatrix")[1].strip("[]").split()))
    if len(matrix) != 6 or any(matrix[i] for i in (1, 2, 4, 5)) or matrix[0] <= 0:
        return {}
    kind, ref = doc.xref_get_key(xref, "ToUnicode")
    if kind != "xref":
        return {}
    cmap = _unicode_map(doc.xref_stream(int(ref.split()[0])))
    procs = dict(re.findall(r"/([^/\s<>]+)\s+(\d+)\s+\d+\s+R", doc.xref_get_key(xref, "CharProcs")[1]))
    encoding = doc.xref_get_key(xref, "Encoding/Differences")[1]
    glyphs = {}
    code = 0
    for token in re.findall(r"/[^/\s\[\]]+|\d+", encoding):
        if token.startswith("/"):
            if code in cmap and token[1:] in procs:
                glyph = _outline(doc.xref_stream(int(procs[token[1:]])), matrix[0]*1000, matrix[3]*1000)
                if glyph:
                    glyphs[cmap[code]] = glyph
            code += 1
        else:
            code = int(token)
    return glyphs


def _opentype(name, weight, glyphs):
    cmap = {point: f"uni{point:04X}" for point in glyphs}
    font = FontBuilder(1000, isTTF=False)
    font.setupGlyphOrder([".notdef", *cmap.values()])
    font.setupCharacterMap(cmap)
    strings = {".notdef": T2CharStringPen(0, None).getCharString()}
    metrics = {".notdef": (0, 0)}
    for point, (width, outline) in glyphs.items():
        strings[cmap[point]] = outline
    font.setupCFF(name, {"FullName": name, "FamilyName": name}, strings, {})
    for point, (width, outline) in glyphs.items():
        bounds = outline.calcBounds(None)
        metrics[cmap[point]] = (width, round(bounds[0]) if bounds else 0)
    font.setupHorizontalMetrics(metrics)
    font.setupHorizontalHeader(ascent=905, descent=-216)
    font.setupNameTable({"familyName": name, "styleName": "Regular", "psName": name, "fullName": name})
    font.setupOS2(usWeightClass=weight, sTypoAscender=905, sTypoDescender=-216,
                  usWinAscent=1000, usWinDescent=250)
    font.setupPost()
    result = io.BytesIO()
    font.save(result)
    return result.getvalue()


def outline_faces(doc):
    """Join split encodings of a face, preferring each descriptor's own glyphs."""
    resources = {ft[0] for page in doc for ft in page.get_fonts() if ft[2] == "Type3"}
    groups, sources, related = {}, {}, {}
    for xref in sorted(resources):
        kind, ref = doc.xref_get_key(xref, "FontDescriptor")
        if kind != "xref":
            continue
        desc = int(ref.split()[0])
        try:
            glyphs = _glyphs(doc, xref)
            if not glyphs:
                continue
            weight = int(float(doc.xref_get_key(desc, "FontWeight")[1]))
            if not 100 <= weight <= 1000:
                continue
        except (ValueError, UnicodeError, TypeError, OverflowError):
            continue
        key = (doc.xref_get_key(desc, "FontFamily")[1], weight, doc.xref_get_key(desc, "ItalicAngle")[1])
        sources[f"Type3 ({xref} 0 R)"] = f"PdfOutline{desc}"
        related.setdefault(key, {}).update(glyphs)
        groups.setdefault((desc, key), {}).update(glyphs)
    faces = {}
    for (desc, key), glyphs in groups.items():
        name = f"PdfOutline{desc}"
        faces[name] = (_opentype(name, key[1], related[key] | glyphs), key[1])
    return sources, faces
