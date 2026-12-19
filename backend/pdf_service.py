import base64
import html as html_lib
import re
import struct
from itertools import groupby
from pathlib import Path
from statistics import median
import math
import pymupdf as fitz

from backend.embedded_fonts import complete_face, embedded_fonts, font_names, installed_face
from backend.editor_fonts import CUSTOM_FAMILIES, EDITOR_FAMILIES, editor_face
from backend.models import EditRequest, TextOp, TextRun
from backend.script_fonts import FONT_DIR, remove_redacted_tags, script_runs, tag_form
from backend.unicode_recovery import text_blocks
from backend.text_streams import isolated_line, line_objects, remove_isolated_text
from backend.pdf_images import change_images, image_placements
from backend.type3_fonts import outline_faces


def hex_to_rgb(hex_color: str) -> tuple[float, float, float]:
    cleaned = hex_color.strip().lstrip("#")
    if len(cleaned) == 3:
        cleaned = "".join(ch * 2 for ch in cleaned)
    if len(cleaned) != 6:
        return (0.0, 0.0, 0.0)
    r = int(cleaned[0:2], 16) / 255.0
    g = int(cleaned[2:4], 16) / 255.0
    b = int(cleaned[4:6], 16) / 255.0
    return (r, g, b)


def decode_data_url(data_url: str) -> bytes:
    if "," in data_url:
        _, encoded = data_url.split(",", 1)
    else:
        encoded = data_url
    return base64.b64decode(encoded)


def inspect_pdf(pdf_bytes: bytes) -> dict:
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        pages = []
        for idx, page in enumerate(doc):
            rect = page.rect
            pages.append(
                {
                    "index": idx,
                    "width": round(rect.width, 2),
                    "height": round(rect.height, 2),
                    "rotation": page.rotation,
                }
            )
        return {"page_count": len(doc), "pages": pages}
    finally:
        doc.close()


def _classify_font(raw_font: str, flags: int) -> tuple[str, bool, bool]:
    """Infer (font_family, bold, italic) from PDF span font name and flags."""
    low = raw_font.lower()
    bold = bool(flags & 16) or any(
        k in low
        for k in ("bold", "black", "heavy", "semibold", "semi bold", "demibold", "demi bold", "demi", "extrabold", "extra bold", "ultrabold", "ultra bold")
    )
    italic = bool(flags & 2) or any(k in low for k in ("italic", "oblique", "slant"))
    if any(
        k in low
        for k in (
            "courier", "consolas", "menlo", "monaco", "mono",
            "inconsolata", "sourcecode", "source code", "ibm plex mono",
            "fira code", "robotomono", "roboto mono", "sfmono",
        )
    ):
        family = "mono"
    elif any(
        "sans" not in low
        and k in low
        for k in (
            "times", "georgia", "garamond", "palatino", "cambria", "serif",
            "baskerville", "bask", "bodoni", "didot", "constantia",
            "century", "rockwell", "caladea", "charter", "sitka",
            "book antiqua", "source serif", "noto serif",
        )
    ):
        family = "serif"
    elif "sans" in low:
        family = "sans"
    elif flags & 8:
        family = "mono"
    elif flags & 4:
        family = "serif"
    else:
        family = "sans"
    return family, bold, italic


def _infer_font_weight(raw_font: str, flags: int) -> int:
    """Infer a numeric CSS/PDF font weight from the PDF span font name."""
    low = raw_font.lower()
    numeric_weight = re.search(r"(?:weight|w)?[-_ ]?(100|200|300|350|400|450|500|550|600|650|700|750|800|850|900|950)(?:[^0-9]|$)", low)
    if numeric_weight:
        return int(numeric_weight.group(1))
    if any(k in low for k in ("semilight", "semi light")):
        return 350
    if any(k in low for k in ("book", "text")):
        return 400
    if any(k in low for k in ("normal", "regular", "roman")):
        return 400
    if any(k in low for k in ("ultrabold", "ultra bold", "ultraheavy", "ultra heavy")):
        return 900
    if any(k in low for k in ("extrabold", "extra bold", "extrablack", "extra black")):
        return 800
    if "heavy" in low:
        return 800
    if "black" in low:
        return 900
    if any(k in low for k in ("demibold", "demi bold", "semibold", "semi bold", "demi")):
        return 600
    if "medium" in low:
        return 500
    if "bold" in low or bool(flags & 16):
        return 700
    if any(k in low for k in ("thin", "hairline")):
        return 100
    if any(k in low for k in ("extralight", "extra light", "ultralight", "ultra light")):
        return 200
    if "light" in low:
        return 300
    return 400


def _resolve_pymupdf_font(family: str, bold: bool, italic: bool) -> str:
    table = {
        "sans": ("helv", "hebo", "heit", "hebi"),
        "serif": ("tiro", "tibo", "tiit", "tibi"),
        "mono": ("cour", "cobo", "coit", "cobi"),
    }
    reg, bld, itl, b_itl = table.get(family, table["sans"])
    if bold and italic:
        return b_itl
    if bold:
        return bld
    if italic:
        return itl
    return reg


def _draw_text_underline(
    page: fitz.Page,
    x0: float,
    y0: float,
    text: str,
    fontsize: float,
    fontname: str,
    color: tuple[float, float, float],
    opacity: float = 1.0,
) -> None:
    for idx, line in enumerate(text.split("\n")):
        if not line.strip():
            continue
        w = fitz.get_text_length(line, fontname=fontname, fontsize=fontsize)
        y_line = y0 + idx * fontsize * 1.25 + fontsize * 1.02
        shape = page.new_shape()
        shape.draw_line(fitz.Point(x0, y_line), fitz.Point(x0 + w, y_line))
        shape.finish(color=color, width=max(0.8, fontsize * 0.07), stroke_opacity=opacity)
        shape.commit()


def _embedded_font_weight(data: bytes) -> int | None:
    """Read the TrueType/OpenType OS/2 usWeightClass value when available."""
    if len(data) < 12:
        return None
    try:
        num_tables = struct.unpack_from(">H", data, 4)[0]
        for i in range(num_tables):
            entry = 12 + i * 16
            if entry + 16 > len(data):
                break
            tag, _, offset, length = struct.unpack_from(">4sIII", data, entry)
            if tag != b"OS/2" or length < 6 or offset + 6 > len(data):
                continue
            weight = struct.unpack_from(">H", data, offset + 4)[0]
            if 100 <= weight <= 1000:
                return weight
    except struct.error:
        return None
    return None


def _type3_face(doc, xref):
    kind, ref = doc.xref_get_key(xref, "FontDescriptor")
    if kind != "xref":
        return None
    descriptor = int(ref.split()[0])
    kind, value = doc.xref_get_key(descriptor, "FontWeight")
    weight = round(float(value)) if kind in {"int", "float", "real"} else None
    family = doc.xref_get_key(descriptor, "FontFamily")[1]
    return family, weight if weight and 100 <= weight <= 1000 else None


def _position_edited_lines(lines):
    """Put appended replacement forms back beside their paragraph neighbours."""
    if not any(line["logical"] for line in lines):
        return lines
    ordered = [line for line in lines if not line["logical"]]
    for line in sorted((l for l in lines if l["logical"]), key=lambda l: l["baseline"]):
        candidates = []
        for i, other in enumerate(ordered):
            if abs(line["font_size"] - other["font_size"]) > 1:
                continue
            if min(line["x1"], other["x1"]) <= max(line["x0"], other["x0"]):
                continue
            gap = line["baseline"] - other["baseline"]
            if 0.5 * line["font_size"] <= abs(gap) <= 2.5 * line["font_size"]:
                candidates.append((abs(gap), i + int(gap > 0)))
        index = min(candidates)[1] if candidates else len(ordered)
        ordered.insert(index, line)
    return ordered


def _replacement_band(rect, traces):
    """Keep narrow text removal strips away from neighbouring glyphs.

    Trace boxes report normalised heights, but MuPDF removes intersecting
    glyphs using the font's full ascent and descent. On a sloped baseline
    a single raised mark can reach well beyond the visible line.
    """
    center = (rect.y0 + rect.y1) / 2
    top, bottom = rect.y0 - rect.height, rect.y1 + rect.height
    target = False
    for span in traces:
        x0, y0, x1, y1 = span["bbox"]
        if x1 <= rect.x0 or x0 >= rect.x1 or span["dir"] != (1, 0) or not span["chars"]:
            continue
        size = span["size"]
        if y0 <= center <= y1:
            if rect.height <= size * .75 and y0 <= rect.y0 and rect.y1 <= y1:
                target = True
            continue
        if y0 > center:
            edge = min(c[2][1] for c in span["chars"]) - span["ascender"] * size
            bottom = min(bottom, edge - .1)
        else:
            edge = max(c[2][1] for c in span["chars"]) - span["descender"] * size
            top = max(top, edge + .1)
    if not target or bottom - top <= .1 or (top <= rect.y0 and bottom >= rect.y1):
        return rect
    height = min(rect.height, bottom - top)
    y = min(max(top, rect.y0), bottom - height)
    return fitz.Rect(rect.x0, y, rect.x1, y + height)


def _source_geometry(item, page_rect):
    """Keep the measured baseline in em, independent of browser zoom."""
    box = fitz.Rect(item["x0"], item["y0"], item["x1"], item["y1"]) & page_rect
    if box.is_empty or item["font_size"] <= 0:
        return None
    offset = (item["baseline"] - box.y0) / item["font_size"]
    if not 0 <= offset <= 4:
        return None
    return dict(x=(box.x0 - page_rect.x0) / page_rect.width,
                y=(box.y0 - page_rect.y0) / page_rect.height,
                width=box.width / page_rect.width, height=box.height / page_rect.height,
                baseline_offset=offset)


_REVIEW_TYPES = (fitz.PDF_ANNOT_TEXT, fitz.PDF_ANNOT_HIGHLIGHT, fitz.PDF_ANNOT_UNDERLINE,
                 fitz.PDF_ANNOT_STRIKE_OUT, fitz.PDF_ANNOT_SQUIGGLY)


def _review_annotations(page):
    result = []
    for index, annot in enumerate(page.annots(types=_REVIEW_TYPES)):
        rect = (annot.rect * page.rotation_matrix) & page.rect
        if rect.is_empty:
            continue
        color = annot.colors.get("stroke") or ()
        if len(color) != 3:
            color = (1, .75, .15)
        result.append(dict(index=index, kind=annot.type[1].lower(),
                           author=annot.info.get("title", ""), content=annot.info.get("content", ""),
                           color="#" + "".join(f"{round(c * 255):02x}" for c in color),
                           opacity=annot.opacity if annot.opacity >= 0 else 1,
                           x=rect.x0 / page.rect.width, y=rect.y0 / page.rect.height,
                           width=rect.width / page.rect.width, height=rect.height / page.rect.height))
    return result


def _change_annotations(page, changes):
    # Index the original list once, as deleting an annotation shifts later entries.
    # Full page copies keep this order but have their own PDF object numbers.
    annotations = list(page.annots(types=_REVIEW_TYPES))
    for change in changes:
        if change.index >= len(annotations):
            raise ValueError("Annotation not found on this page.")
        annot = annotations[change.index]
        if change.delete:
            page.delete_annot(annot)
        else:
            annot.set_info(content=change.content, title=change.author)
            annot.set_colors(stroke=hex_to_rgb(change.color))
            annot.set_opacity(change.opacity)
            annot.update()


def extract_text_lines(pdf_bytes: bytes, group_paragraphs: bool = True) -> dict:
    """Extract per-page text paragraphs (smartly grouped from PyMuPDF blocks) with normalized 0..1 boxes."""
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        fonts = {}
        font_weights: dict[str, int] = {}
        source_aliases, outlines = outline_faces(doc)
        for name, (data, weight) in outlines.items():
            fonts[name] = base64.b64encode(data).decode("ascii")
            font_weights[name] = weight
        page_fonts = {page.number: page.get_fonts() for page in doc}
        embedded = embedded_fonts(doc, page_fonts)
        face_families = {}
        pages_out = []
        for idx, page in enumerate(doc):
            pw = page.rect.width or 1.0
            ph = page.rect.height or 1.0
            px0 = page.rect.x0
            py0 = page.rect.y0
            for xref, ext, subtype, name, *_ in page_fonts[idx]:
                if subtype == "Type3":
                    face = _type3_face(doc, xref)
                    if face:
                        source = f"Type3 ({xref} 0 R)"
                        family, weight = face
                        if family != "null":
                            face_families[source] = family
                        if weight:
                            font_weights[source] = weight
                    continue
                key = name.split("+")[-1]
                if xref in embedded and key not in fonts:
                    data = embedded[xref]
                    encoded = base64.b64encode(data).decode("ascii")
                    embedded_weight = _embedded_font_weight(data)
                    for face in font_names(data, name):
                        if embedded_weight is not None:
                            font_weights[face] = embedded_weight
                        fonts[face] = encoded
            blocks = text_blocks(page)
            paragraphs_out = []
            raw_lines = []

            for block in blocks:
                if block.get("type") != 0:
                    continue

                for line in block.get("lines", []):
                    spans = line.get("spans", [])
                    text = "".join(sp.get("text", "") for sp in spans).strip()
                    if not text:
                        continue
                    x0, y0, x1, y1 = line["bbox"]
                    line_runs = []
                    for sp in spans:
                        sp_text = sp.get("text", "")
                        if not sp_text:
                            continue
                        sp_color = f"#{int(sp.get('color', 0)):06x}"
                        source_name = str(sp.get("font", "")).split("+")[-1]
                        sp_fam, _, sp_ital = _classify_font(
                            face_families.get(source_name, source_name),
                            int(sp.get("flags", 0)),
                        )
                        sp_weight = _infer_font_weight(
                            str(sp.get("font", "")),
                            int(sp.get("flags", 0)),
                        )
                        sp_weight = font_weights.get(source_name, sp_weight)
                        line_runs.append(
                            {
                                "text": sp_text,
                                "source_font": source_name,
                                "font_size": float(sp.get("size", 12.0)),
                                "font_family": sp_fam,
                                "font_weight": sp_weight,
                                "bold": sp_weight >= 600,
                                "italic": sp_ital,
                                "underline": False,
                                "color": sp_color,
                                "alpha": int(sp.get("alpha", 255)),
                            }
                        )
                    first_run = line_runs[0]
                    raw_lines.append(
                        {
                            "text": text,
                            "runs": line_runs,
                            "logical": line.get("logical", False),
                            "needs_review": line.get("needs_review", False),
                            "baseline": spans[0]["origin"][1],
                            "x0": x0,
                            "y0": y0,
                            "x1": x1,
                            "y1": y1,
                            "font_size": first_run["font_size"],
                            "font_family": first_run["font_family"],
                            "font_weight": first_run["font_weight"],
                            "bold": first_run["bold"],
                            "italic": first_run["italic"],
                            "color": first_run["color"],
                            "alpha": first_run["alpha"],
                        }
                    )

            if raw_lines:
                if group_paragraphs:
                    raw_lines = _position_edited_lines(raw_lines)
                # Group consecutive lines into paragraphs when style, alignment & spacing match
                groups: list[list[dict]] = [[raw_lines[0]]]
                for ln in raw_lines[1:]:
                    first = groups[-1][0]
                    prev = groups[-1][-1]
                    line_h = max(1.0, prev["y1"] - prev["y0"])
                    v_gap = ln["y0"] - prev["y1"]
                    same_style = abs(ln["font_size"] - prev["font_size"]) <= 1.0
                    h_overlap = min(ln["x1"], prev["x1"]) > max(ln["x0"], prev["x0"])
                    same_left = abs(ln["x0"] - first["x0"]) <= 20.0
                    same_center = abs((ln["x0"] + ln["x1"]) / 2 - (first["x0"] + first["x1"]) / 2) <= 20.0
                    same_right = abs(ln["x1"] - first["x1"]) <= 20.0
                    first_indent = len(groups[-1]) == 1 and 0 <= (first["x0"] - ln["x0"]) <= line_h * 3.0
                    same_col = h_overlap and (same_left or same_center or same_right or first_indent)
                    tight_spacing = -line_h * 0.35 <= v_gap <= line_h * 0.85
                    if group_paragraphs and same_style and same_col and tight_spacing:
                        groups[-1].append(ln)
                    else:
                        groups.append([ln])

                for grp in groups:
                    gx0 = min(item["x0"] for item in grp)
                    gy0 = min(item["y0"] for item in grp)
                    gx1 = max(item["x1"] for item in grp)
                    gy1 = max(item["y1"] for item in grp)
                    # Store leading in em so it scales when the user changes type size.
                    advances = [(b["baseline"] - a["baseline"]) / a["font_size"]
                                for a, b in zip(grp, grp[1:]) if a["font_size"] > 0]
                    leading = median(advances) if advances else None
                    joined_text = "\n".join(item["text"] for item in grp)
                    merged_runs: list[dict] = []
                    for g_idx, item in enumerate(grp):
                        if g_idx > 0 and merged_runs:
                            merged_runs.append({**merged_runs[-1], "text": "\n"})
                        merged_runs.extend(item["runs"])
                    geometry = [_source_geometry(item, page.rect) for item in grp]
                    paragraphs_out.append(
                        {
                            "text": joined_text,
                            "source_lines": geometry if all(geometry) else [],
                            "needs_review": any(item["needs_review"] for item in grp),
                            "line_height": leading if leading and 0.5 <= leading <= 4 else None,
                            "runs": merged_runs,
                            "x": max(0.0, min(1.0, (gx0 - px0) / pw)),
                            "y": max(0.0, min(1.0, (gy0 - py0) / ph)),
                            "width": max(0.01, min(1.0, (gx1 - gx0) / pw)),
                            "height": max(0.01, min(1.0, (gy1 - gy0) / ph)),
                            "font_size": grp[0]["font_size"],
                            "font_family": grp[0]["font_family"],
                            "font_weight": grp[0]["font_weight"],
                            "bold": grp[0]["bold"],
                            "italic": grp[0]["italic"],
                            "color": grp[0]["color"],
                            "alpha": grp[0]["alpha"],
                        }
                    )

            pages_out.append({"page_index": idx, "lines": paragraphs_out, "images": image_placements(page),
                              "annotations": _review_annotations(page)})
        return {"pages": pages_out, "fonts": fonts, "font_weights": font_weights, "font_families": face_families, "font_aliases": source_aliases}
    finally:
        doc.close()


def render_clean_page_png(
    pdf_bytes: bytes,
    page_index: int,
    rects: list,
    rotation_delta: int = 0,
    scale: float = 1.35,
    image_indexes: set[int] | None = None,
) -> bytes:
    """Remove specified text rects transparently and render the clean background page as PNG."""
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        if not (0 <= page_index < len(doc)):
            raise ValueError("Invalid page_index")
        page = doc[page_index]
        change_images(page, dict.fromkeys(image_indexes or ()))
        if rects:
            traces = page.get_texttrace()
            for r in rects:
                rect = _to_pdf_rect(page, r.x, r.y, r.width, r.height)
                page.add_redact_annot(_replacement_band(rect, traces), fill=False)
            page.apply_redactions(
                images=fitz.PDF_REDACT_IMAGE_NONE,
                graphics=fitz.PDF_REDACT_LINE_ART_NONE,
            )
        if rotation_delta % 360 != 0:
            page.set_rotation((page.rotation + rotation_delta) % 360)
        pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
        return pix.tobytes("png")
    finally:
        doc.close()


def _runs_to_html(pieces, alignment, line_height) -> str:
    family_map = {
        "sans": "Helvetica, Arial, sans-serif",
        "serif": "'Times New Roman', Georgia, serif",
        "mono": "'Courier New', Consolas, monospace",
    }
    parts = []
    for r, text, alias in pieces:
        fam = alias or family_map[r.font_family]
        if alias and r.font_weight is not None:
            weight = str(r.font_weight)
        else:
            weight = "bold" if (r.bold or (r.font_weight is not None and r.font_weight >= 600)) else "normal"
        style = "italic" if r.italic else "normal"
        deco = "line-through" if r.strike else "underline" if r.underline else "none"
        escaped = html_lib.escape(text).replace("\n", "<br/>")
        color = r.color
        if r.alpha != 255:
            red, green, blue = (round(channel * 255) for channel in hex_to_rgb(color))
            color = f"#{red:02x}{green:02x}{blue:02x}{r.alpha:02x}"
        bg_css = f"background-color:{r.bg_color};" if r.bg_color else ""
        parts.append(
            f'<span style="font-family:{fam};font-size:{r.font_size}pt;'
            f'font-weight:{weight};font-style:{style};text-decoration:{deco};'
            f'color:{color};{bg_css}">{escaped}</span>'
        )
    return f'<div style="margin:0;padding:0;line-height:{line_height};text-align:{alignment};">{"".join(parts)}</div>'


def _rich_text(edit, resources, embedded, outline_names, outlines, families, line_height=1.25):
    runs = edit.runs
    archive = fitz.Archive()
    aliases = {}
    faces = {}
    rules = []
    # At the default 1.25 line height, MuPDF HTML places the baseline at
    # 0.8 em plus half the extra leading. A PDF span starts at its ascender.
    baseline = 0.925
    for xref, _, subtype, name, *_ in resources:
        if subtype == "Type3":
            continue
        data = embedded.get(xref)
        names = font_names(data, name) if data else {name.split("+")[-1]}
        text = "".join(run.text for run in runs if run.source_font in names)
        if not text:
            continue
        data = complete_face(data, names, text) if data else installed_face(names, text)
        if not data:
            continue
        ext = "otf" if data.startswith(b"OTTO") else "ttf"
        alias = f"Original{xref}"
        try:
            face = fitz.Font(fontbuffer=data)
            faces[alias] = face
            if runs[0].source_font in names and 0 < face.ascender < 2:
                baseline = face.ascender
        except (RuntimeError, ValueError):
            continue
        filename = f"{alias}.{ext}"
        archive.add(data, filename)
        font_weight = _embedded_font_weight(data) or _infer_font_weight(name, 0)
        _, _, embedded_italic = _classify_font(name, 0)
        for source_name in names:
            aliases[source_name] = alias
        rules.append(
            f"@font-face {{font-family:{alias};src:url({filename});"
            f"font-weight:{font_weight};font-style:{'italic' if embedded_italic else 'normal'}}}"
        )

    def fallback(run):
        weights = ("Thin", "ExtraLight", "Light", "Regular", "Medium",
                   "SemiBold", "Bold", "ExtraBold", "Black")
        requested = run.font_weight or (700 if run.bold else 400)
        index = min(range(9), key=lambda i: abs((i + 1) * 100 - requested))
        family = {"sans": "NotoSans", "serif": "NotoSerif", "mono": "NotoSansMono"}[run.font_family]
        style = weights[index]
        if run.italic:
            style = "Italic" if style == "Regular" else style + "Italic"
        # A Type 3 subset may list the real family only in its descriptor.
        source = families.get(run.source_font)
        if source:
            original = installed_face([f"{source}-{style}"], run.text)
            if original:
                alias = f"Installed{len(faces)}"
                ext = "otf" if original.startswith(b"OTTO") else "ttf"
                archive.add(original, f"{alias}.{ext}")
                faces[alias] = fitz.Font(fontbuffer=original)
                rules.append(f"@font-face {{font-family:{alias};src:url({alias}.{ext});"
                             f"font-weight:{(index + 1) * 100};"
                             f"font-style:{'italic' if run.italic else 'normal'}}}")
                return alias
        path = Path("/usr/share/fonts/truetype/noto") / f"{family}-{style}.ttf"
        if not path.is_file():
            return None
        alias = family + style
        if alias not in faces:
            data = path.read_bytes()
            archive.add(data, path.name)
            faces[alias] = fitz.Font(fontbuffer=data)
            rules.append(f"@font-face {{font-family:{alias};src:url({path.name});"
                         f"font-weight:{(index + 1) * 100};"
                         f"font-style:{'italic' if run.italic else 'normal'}}}")
        return alias

    def script_face(run, script):
        if script == "Bengali":
            return added_face(run, True)
        weight = run.font_weight or (700 if run.bold else 400)
        style = "Bold" if weight >= 600 else "Regular"
        alias = f"NotoSans{script}{style}"
        if alias not in faces:
            path = FONT_DIR / f"NotoSans{script}-{style}.ttf"
            data = path.read_bytes()
            archive.add(data, path.name)
            faces[alias] = fitz.Font(fontbuffer=data)
            rules.append(f"@font-face {{font-family:{alias};src:url({path.name});"
                         f"font-weight:{700 if style == 'Bold' else 400}}}")
        return alias

    def added_face(run, bengali=False):
        family = EDITOR_FAMILIES[run.font_family]
        if bengali:
            family = "BengaliSerif" if family in {"Serif", "BengaliSerif", "Lora", "Playfair"} else "BengaliSans"
        weight = run.font_weight or (700 if run.bold else 400)
        italic = run.italic
        alias = f"Editor{family}{weight}" + ("Italic" if italic else "")
        if alias not in faces:
            data = editor_face(family, weight, italic)
            archive.add(data, alias + ".ttf")
            faces[alias] = fitz.Font(fontbuffer=data)
            rules.append(f"@font-face {{font-family:{alias};src:url({alias}.ttf);"
                         f"font-weight:{weight};font-style:{'italic' if italic else 'normal'}}}")
        return alias

    pieces = []
    for source_run in runs:
        for script, text in script_runs(source_run.text):
            if script:
                original = aliases.get(source_run.source_font)
                if (original and source_run.font_family not in CUSTOM_FAMILIES
                        and all(faces[original].has_glyph(ord(c)) for c in text if not c.isspace())):
                    pieces.append((source_run, text, original))
                else:
                    pieces.append((source_run, text, script_face(source_run, script)))
                continue
            run = source_run if text == source_run.text else source_run.model_copy(update={"text": text})
            if run.font_family in CUSTOM_FAMILIES or (isinstance(edit, TextOp) and not run.source_font):
                pieces.append((run, text, added_face(run)))
                continue
            alias = aliases.get(run.source_font)
            if (run.source_font or "").startswith("Type3 ("):
                alias = outline_names.get(run.source_font)
                if not alias or run.font_weight not in (None, outlines[alias][1]) or run.italic:
                    pieces.append((run, run.text, fallback(run)))
                    continue
                if alias not in faces:
                    data, weight = outlines[alias]
                    archive.add(data, alias + ".otf")
                    faces[alias] = fitz.Font(fontbuffer=data)
                    rules.append(f"@font-face {{font-family:{alias};src:url({alias}.otf);"
                                 f"font-weight:{weight}}}")

            # MuPDF silently substitutes regular serif for unsupported letters
            # inside a custom face. Match the editor's fallback for just those
            # Latin characters, leaving complex scripts together for shaping.
            if not alias:
                pieces.append((run, run.text, None))
                continue
            face = faces[alias]
            missing = {c for c in set(run.text) if 0x20 <= ord(c) <= 0x024F and not face.has_glyph(ord(c))}
            if not missing:
                pieces.append((run, run.text, alias))
                continue
            replacement = fallback(run)
            for use_fallback, letters in groupby(run.text, missing.__contains__):
                pieces.append((run, "".join(letters), replacement if use_fallback else alias))

    css = "body {margin:0;padding:0}" + "".join(rules)
    return _runs_to_html(pieces, edit.alignment, line_height), css, archive, baseline


def _align_text_baseline(rect, edit, baseline):
    if edit.baseline_offset is not None and edit.runs[0].source_font:
        baseline = edit.baseline_offset
    html_baseline = 0.8 + ((edit.line_height or 1.25) - 1) / 2
    rect.y0 += (baseline - html_baseline) * edit.runs[0].font_size


def _insert_standard_line(page, rect, edit, resources):
    """Keep the PDF's standard font and baseline when no HTML layout is needed."""
    if len(edit.runs) != 1 or edit.alignment != "left":
        return False
    run = edit.runs[0]
    if (run.font_family in CUSTOM_FAMILIES or run.underline or run.strike or run.bg_color or not run.text.isascii() or not run.text.isprintable()
            or not run.source_font):
        return False
    fontname = _resolve_pymupdf_font(run.font_family, run.bold or (run.font_weight or 0) >= 600, run.italic)
    if fitz.Base14_fontdict[fontname] != run.source_font:
        return False
    if not any(ext == "n/a" and name == run.source_font for _, ext, _, name, *_ in resources):
        return False
    font = fitz.Font(fontname)
    offset = edit.baseline_offset if edit.baseline_offset is not None else font.ascender
    baseline = rect.y0 + offset * run.font_size
    if font.text_length(run.text, fontsize=run.font_size) > rect.width or baseline > rect.y1:
        return False
    page.insert_text((rect.x0, baseline), run.text, fontname=fontname, fontsize=run.font_size,
                     color=hex_to_rgb(run.color), fill_opacity=run.alpha / 255)
    return True


def _insert_sized_html(page, rect, content, runs, **options):
    # Keep the selected point sizes when browser and PDF line wrapping differ.
    rect = rect & page.rect
    if not rect.is_empty:
        spare, _ = page.insert_htmlbox(rect, content, scale_low=1, **options)
        if spare < 0 and rect.y1 < page.rect.y1:
            rect.y1 = page.rect.y1
            spare, _ = page.insert_htmlbox(rect, content, scale_low=1, **options)
        if spare >= 0:
            tag_form(page, "".join(run.text for run in runs))
            return
    raise ValueError(f"Text on page {page.number + 1} does not fit at the selected font size. "
                     "Widen the text box or move it higher on the page.")


def _to_pdf_rect(page: fitz.Page, x: float, y: float, w: float, h: float) -> fitz.Rect:
    pw = page.rect.width
    ph = page.rect.height
    x0 = page.rect.x0 + x * pw
    y0 = page.rect.y0 + y * ph
    x1 = page.rect.x0 + (x + w) * pw
    y1 = page.rect.y0 + (y + h) * ph
    return fitz.Rect(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))


def find_redaction_matches(pdf_bytes: bytes, query: str) -> list[dict]:
    pattern = re.compile(re.escape(query), re.IGNORECASE)
    matches = []
    with fitz.open(stream=pdf_bytes, filetype="pdf") as doc:
        for page in doc:
            blocks = page.get_text("rawdict", flags=fitz.TEXTFLAGS_RAWDICT & ~fitz.TEXT_PRESERVE_IMAGES)["blocks"]
            for block in blocks:
                for line in block.get("lines", []):
                    chars = [ch for span in line["spans"] for ch in span["chars"]]
                    text = "".join(ch["c"] for ch in chars)
                    boxes = [ch["bbox"] for ch in chars for _ in ch["c"]]
                    for match in pattern.finditer(text):
                        rect = fitz.Rect(boxes[match.start()])
                        for box in boxes[match.start() + 1:match.end()]:
                            rect |= box
                        rect = (rect * page.rotation_matrix) & page.rect
                        if rect.is_empty:
                            continue
                        matches.append(dict(pageIndex=page.number, x=rect.x0 / page.rect.width,
                                            y=rect.y0 / page.rect.height, width=rect.width / page.rect.width,
                                            height=rect.height / page.rect.height,
                                            context=text[max(0, match.start()-28):match.end()+28]))
    return matches


def _insert_image(page, img):
    rect = _to_pdf_rect(page, img.x, img.y, img.width, img.height) * page.derotation_matrix
    img_bytes = decode_data_url(img.data_url)
    if img.angle % 180 == 0:
        quarter_turn = int(page.rotation - img.rotation - img.angle) % 360
        page.insert_image(rect, stream=img_bytes, keep_proportion=False, rotate=quarter_turn)
    else:
        # Form XObjects support arbitrary image angles without rasterizing again.
        with fitz.open() as source:
            plane = source.new_page(width=rect.width, height=rect.height)
            plane.insert_image(plane.rect, stream=img_bytes, keep_proportion=False,
                               rotate=(page.rotation - img.rotation) % 360)
            envelope = plane.rect * fitz.Matrix(img.angle)
            cx, cy = (rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2
            target = fitz.Rect(cx - envelope.width / 2, cy - envelope.height / 2,
                               cx + envelope.width / 2, cy + envelope.height / 2)
            page.show_pdf_page(target, source, rotate=-img.angle)


def _place_text_copy(page, edit, source, lines, copies):
    """Reuse a verified text object without reshaping its glyphs or copying the background."""
    index, box = edit.font_page, edit.source_box
    key = (index, box.x, box.y, box.width, box.height, edit.text)
    if key not in copies:
        original = source[index]
        rect = _to_pdf_rect(original, box.x, box.y, box.width, box.height)
        if index not in lines:
            traces = original.get_texttrace()
            lines[index] = line_objects(original), traces
        copies[key] = isolated_line(source, index, rect, *lines[index], edit.text)
    number = copies[key]
    if number is None:
        return False

    size = source[number].rect * fitz.Matrix(edit.source_scale, edit.source_scale)
    rotation = page.rotation
    angle = (rotation + edit.rotation_delta) % 360
    try:
        if angle != rotation:
            page.set_rotation(angle)
        x = edit.x * page.rect.width - box.x * size.width
        y = edit.y * page.rect.height - box.y * size.height
        target = fitz.Rect(x, y, x + size.width, y + size.height) * page.derotation_matrix
        if angle:
            page.set_rotation(0)
        page.show_pdf_page(target, source, number, rotate=angle)
    finally:
        if page.rotation != rotation:
            page.set_rotation(rotation)
    return True


def apply_edits(pdf_bytes: bytes, req: EditRequest) -> bytes:
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    copy_source = None
    try:
        page_count = len(doc)
        original_count = page_count

        if req.quality == "high" and (
            req.page_order is None or req.page_order == list(range(page_count))
        ) and not any(
            (req.annotation_changes, req.watermarks, req.notes, req.blank_pages, req.pages,
             req.texts, req.text_replacements, req.text_markups, req.draws,
             req.shapes, req.images, req.image_changes, req.redactions)
        ):
            return pdf_bytes

        # Keep source page indices stable for every edit. Apply the requested
        # display order only after the new pages have received their content.
        for blank in req.blank_pages:
            if blank.source_page is None:
                doc.new_page(width=blank.width, height=blank.height)
            elif blank.source_page < page_count:
                doc.fullcopy_page(blank.source_page)
            else:
                raise ValueError("Invalid source page for duplicate.")
        page_count = len(doc)

        review_changes = {}
        for change in req.annotation_changes:
            if change.page_index < page_count:
                review_changes.setdefault(change.page_index, []).append(change)
        for index, edits in review_changes.items():
            _change_annotations(doc[index], edits)

        changes: dict[int, dict[int, bytes | None]] = {}
        for change in req.image_changes:
            if change.page_index >= page_count:
                raise ValueError("Invalid image page")
            data = decode_data_url(change.data_url) if change.data_url is not None else None
            changes.setdefault(change.page_index, {})[change.image_index] = data
        for index, replacements in changes.items():
            change_images(doc[index], replacements)

        text_edits = [*req.text_replacements, *req.texts]
        edited_pages = {op.page_index for op in text_edits
                        if op.page_index < page_count and any(run.source_font for run in op.runs)}
        # Pasted text can refer to a subset embedded only on its original page.
        edited_pages.update(t.font_page for t in req.texts
                            if t.font_page is not None and t.font_page < page_count)
        source_fonts = {index: doc[index].get_fonts() for index in edited_pages}
        embedded = embedded_fonts(doc, source_fonts)

        use_outlines = any((run.source_font or "").startswith("Type3 (")
                           for edit in text_edits for run in edit.runs)
        outline_names, outlines = outline_faces(doc) if use_outlines else ({}, {})
        families = {}
        if use_outlines:
            for resources in source_fonts.values():
                for xref, _, subtype, *_ in resources:
                    if subtype == "Type3" and (face := _type3_face(doc, xref)):
                        families[f"Type3 ({xref} 0 R)"] = face[0]

        # 1. True Redactions (solid fill) & Transparent Text Replacements (preserves background)
        redacted_pages: set[int] = set()
        for r in req.redactions:
            if 0 <= r.page_index < page_count:
                page = doc[r.page_index]
                rect = _to_pdf_rect(page, r.x, r.y, r.width, r.height) * page.derotation_matrix
                page.add_redact_annot(rect, fill=hex_to_rgb(r.fill_color))
                redacted_pages.add(r.page_index)
        # Insert pictures first on these pages so covers also redact new pixels.
        for img in req.images:
            if img.page_index in redacted_pages:
                _insert_image(doc[img.page_index], img)
        for p_idx in redacted_pages:
            remove_redacted_tags(doc[p_idx])
            doc[p_idx].apply_redactions()

        replaced_pages = {}
        for rep in req.text_replacements:
            if 0 <= rep.page_index < page_count:
                replaced_pages.setdefault(rep.page_index, []).append(rep)
        for p_idx, replacements in replaced_pages.items():
            page = doc[p_idx]
            traces = page.get_texttrace()
            bands = [_replacement_band(_to_pdf_rect(page, rep.orig_x, rep.orig_y,
                                                    rep.orig_width, rep.orig_height), traces)
                     for rep in replacements]
            if (len(bands) == 1 and p_idx not in redacted_pages
                    and not page.first_annot and remove_isolated_text(page, bands[0], traces)):
                continue
            for band in bands:
                page.add_redact_annot(band, fill=False)
            remove_redacted_tags(page)
            page.apply_redactions(
                images=fitz.PDF_REDACT_IMAGE_NONE,
                graphics=fitz.PDF_REDACT_LINE_ART_NONE,
            )

        # Write replacement text in place (or at new dragged position)
        for rep in req.text_replacements:
            if not (0 <= rep.page_index < page_count) or (not rep.new_text.strip() and not rep.runs):
                continue
            page = doc[rep.page_index]
            pw, ph = page.rect.width, page.rect.height
            x0 = rep.x * pw
            y0 = rep.y * ph
            rect = fitz.Rect(
                x0,
                y0,
                min(pw, x0 + rep.width * pw + (2 if rep.auto_width else 0)),
                min(ph, y0 + rep.height * ph),
            )
            if rep.bg_color:
                page.draw_rect(rect, color=None, fill=hex_to_rgb(rep.bg_color))
            # Plain insert_textbox needs extra descender space, independent of the fill.
            if not rep.runs:
                rect.y1 = max(rect.y1, y0 + rep.font_size * 3.0)
            if not rep.runs and (rep.font_family in CUSTOM_FAMILIES or not rep.new_text.isascii()):
                run = TextRun.model_validate({**rep.model_dump(), "text": rep.new_text})
                rep = rep.model_copy(update={"runs": [run]})
            if rep.runs:
                resources = source_fonts.get(rep.page_index, ())
                if _insert_standard_line(page, rect, rep, resources):
                    continue
                line_height = rep.line_height or 1.25
                content, css, archive, baseline = _rich_text(
                    rep, resources, embedded, outline_names, outlines, families, line_height
                )
                text_rect = fitz.Rect(rect)
                # Let an unlocked single line absorb differences between browser
                # and PDF advances without wrapping onto the line underneath.
                if (rep.auto_width and rep.alignment == "left" and "\n" not in rep.new_text
                        and rep.height * ph < 2 * rep.font_size):
                    text_rect.x1 = min(pw, text_rect.x1 + rep.font_size)
                _align_text_baseline(text_rect, rep, baseline)
                _insert_sized_html(page, text_rect, content, rep.runs, css=css, archive=archive)
                continue
            fontname = _resolve_pymupdf_font(
                rep.font_family,
                rep.bold or (rep.font_weight is not None and rep.font_weight >= 600),
                rep.italic,
            )
            written = page.insert_textbox(
                rect,
                rep.new_text,
                align=("left", "center", "right", "justify").index(rep.alignment),
                fontsize=rep.font_size,
                fontname=fontname,
                color=hex_to_rgb(rep.color),
            )
            if written < 0:
                page.insert_text(
                    fitz.Point(x0, y0 + rep.font_size * 0.88),
                    rep.new_text,
                    fontsize=rep.font_size,
                    fontname=fontname,
                    color=hex_to_rgb(rep.color),
                )
            if rep.underline:
                _draw_text_underline(
                    page,
                    x0,
                    y0,
                    rep.new_text,
                    rep.font_size,
                    fontname,
                    hex_to_rgb(rep.color),
                )

        # 2. Native Text Markups (Highlight, Underline, Strikeout, Squiggly)
        for m in req.text_markups:
            if not (0 <= m.page_index < page_count):
                continue
            page = doc[m.page_index]
            pdf_rects = [_to_pdf_rect(page, r.x, r.y, r.width, r.height) for r in m.rects]
            bounds = fitz.Rect(pdf_rects[0])
            for rect in pdf_rects[1:]:
                bounds |= rect
            center = (bounds.tl + bounds.br) / 2
            transform = fitz.Matrix(1, 0, 0, 1, -center.x, -center.y) * fitz.Matrix(m.angle)
            transform *= fitz.Matrix(1, 0, 0, 1, center.x, center.y) * page.derotation_matrix
            quads = [rect.quad * transform for rect in pdf_rects]
            rgb = hex_to_rgb(m.color)
            if m.kind == "highlight":
                annot = page.add_highlight_annot(quads)
            elif m.kind == "underline":
                annot = page.add_underline_annot(quads)
            elif m.kind == "strikeout":
                annot = page.add_strikeout_annot(quads)
            else:
                annot = page.add_squiggly_annot(quads)
            annot.set_colors(stroke=rgb)
            annot.set_opacity(m.opacity)
            if m.content or m.author:
                annot.set_info(content=m.content, title=m.author)
            annot.update()

        for note in req.notes:
            if note.page_index >= page_count:
                continue
            page = doc[note.page_index]
            center = fitz.Point(note.x * page.rect.width, note.y * page.rect.height) * page.derotation_matrix
            annot = page.add_text_annot(center - (10, 10), note.content, icon="Comment")
            annot.set_info(title=note.author)
            annot.set_colors(stroke=hex_to_rgb(note.color))
            annot.set_flags(annot.flags | fitz.PDF_ANNOT_IS_PRINT)
            annot.update()

        # 3. Freehand Draws & Highlights
        for d in req.draws:
            if not (0 <= d.page_index < page_count):
                continue
            page = doc[d.page_index]
            pw, ph = page.rect.width, page.rect.height
            pts = [fitz.Point(px * pw, py * ph) for px, py in d.points]
            color = hex_to_rgb(d.color)
            opacity = 0.35 if d.is_highlight else d.opacity
            shape = page.new_shape()
            shape.draw_polyline(pts)
            morph = None
            if d.angle:
                xs, ys = zip(*pts)
                center = fitz.Point((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2)
                morph = (center, fitz.Matrix(-d.angle))
            shape.finish(
                morph=morph,
                color=color,
                fill=hex_to_rgb(d.fill_color) if d.fill_color and not d.is_highlight else None,
                fill_opacity=opacity,
                closePath=False,
                width=d.stroke_width,
                stroke_opacity=opacity,
                lineCap=1,
                lineJoin=1,
            )
            shape.commit()

        # 3. Geometric Shapes (Rect, Circle/Ellipse, Line, Arrow)
        for s in req.shapes:
            if not (0 <= s.page_index < page_count):
                continue
            page = doc[s.page_index]
            pw, ph = page.rect.width, page.rect.height
            x0, y0 = s.x * pw, s.y * ph
            x1, y1 = (s.x + s.width) * pw, (s.y + s.height) * ph
            center = fitz.Point((x0 + x1) / 2, (y0 + y1) / 2)
            if s.rotation % 180:
                width = math.copysign(abs(y1 - y0), s.width)
                height = math.copysign(abs(x1 - x0), s.height)
                x0, x1 = center.x - width / 2, center.x + width / 2
                y0, y1 = center.y - height / 2, center.y + height / 2
            stroke = hex_to_rgb(s.stroke_color) if s.stroke_color else None
            fill = hex_to_rgb(s.fill_color) if s.fill_color else None
            shape = page.new_shape()

            if s.shape in ("rect", "rounded_rect"):
                rect = fitz.Rect(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
                shape.draw_rect(rect, radius=0.2 if s.shape == "rounded_rect" else None)
            elif s.shape == "circle":
                rect = fitz.Rect(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
                shape.draw_oval(rect)
            elif s.shape == "hexagon":
                dx = (x1 - x0) / 4
                mid = (y0 + y1) / 2
                shape.draw_polyline([(x0, mid), (x0 + dx, y0), (x1 - dx, y0),
                                     (x1, mid), (x1 - dx, y1), (x0 + dx, y1)])
            elif s.shape == "triangle":
                shape.draw_polyline([((x0 + x1) / 2, min(y0, y1)),
                                     (x1, max(y0, y1)), (x0, max(y0, y1))])
            elif s.shape in ("line", "arrow"):
                p1 = fitz.Point(x0, y0)
                p2 = fitz.Point(x1, y1)
                shape.draw_line(p1, p2)
                if s.shape == "arrow":
                    angle = math.atan2(y1 - y0, x1 - x0)
                    head_len = max(10.0, s.stroke_width * 4.0)
                    a1 = angle + math.pi * 0.82
                    a2 = angle - math.pi * 0.82
                    shape.draw_line(
                        p2,
                        fitz.Point(x1 + head_len * math.cos(a1), y1 + head_len * math.sin(a1)),
                    )
                    shape.draw_line(
                        p2,
                        fitz.Point(x1 + head_len * math.cos(a2), y1 + head_len * math.sin(a2)),
                    )

            shape.finish(
                color=stroke,
                fill=fill if s.shape in ("rect", "rounded_rect", "circle", "triangle", "hexagon") else None,
                closePath=s.shape in ("rect", "rounded_rect", "circle", "triangle", "hexagon"),
                morph=(center, fitz.Matrix(-s.rotation - s.angle)) if s.rotation or s.angle else None,
                width=s.stroke_width,
                stroke_opacity=s.opacity,
                fill_opacity=s.opacity if fill else 1.0,
                lineCap=1,
                lineJoin=1,
            )
            shape.commit()

        # 4. Images & Signatures
        for img in req.images:
            if 0 <= img.page_index < page_count and img.page_index not in redacted_pages:
                _insert_image(doc[img.page_index], img)

        # 5. Text Annotations
        source_lines, copies = {}, {}
        for t in req.texts:
            if not (0 <= t.page_index < page_count) or (not t.text.strip() and not t.runs):
                continue
            page = doc[t.page_index]
            if (t.source_box and t.font_page is not None and t.font_page < original_count
                    and t.auto_width and t.alignment == "left" and not t.bg_color and t.opacity == 1):
                if copy_source is None:
                    copy_source = fitz.open(stream=pdf_bytes, filetype="pdf")
                if _place_text_copy(page, t, copy_source, source_lines, copies):
                    continue
            rect = _to_pdf_rect(page, t.x, t.y, t.width, t.height)
            color = hex_to_rgb(t.color)
            if t.bg_color:
                page.draw_rect(rect, color=None, fill=hex_to_rgb(t.bg_color), fill_opacity=t.opacity)
            if not t.runs:
                rect.y1 = max(rect.y1, rect.y0 + t.font_size * 2.0)
            # Match the inline editor's fit-content box. A measured browser
            # width can be slightly narrower than the same line in MuPDF.
            if t.auto_width and t.alignment == "left":
                rect.x1 = page.rect.x1
            if not t.runs and (t.font_weight is not None or t.font_family in CUSTOM_FAMILIES or not t.text.isascii()):
                run = TextRun(text=t.text, font_size=t.font_size, font_family=t.font_family,
                              font_weight=t.font_weight, bold=t.bold, italic=t.italic,
                              underline=t.underline, color=t.color, alpha=round(t.opacity * 255))
                t = t.model_copy(update={"runs": [run]})
            if t.runs:
                resources = source_fonts.get(t.font_page, source_fonts.get(t.page_index, ()))
                if _insert_standard_line(page, rect, t, resources):
                    continue
                content, css, archive, baseline = _rich_text(
                    t, resources, embedded, outline_names, outlines, families, t.line_height or 1.25
                )
                if t.runs[0].source_font:
                    _align_text_baseline(rect, t, baseline)
                _insert_sized_html(page, rect, content, t.runs, css=css, archive=archive)
                continue
            t_font = _resolve_pymupdf_font(
                t.font_family,
                t.bold or (t.font_weight is not None and t.font_weight >= 600),
                t.italic,
            )
            page.insert_textbox(
                rect,
                t.text,
                align=("left", "center", "right", "justify").index(t.alignment),
                fontsize=t.font_size,
                fontname=t_font,
                color=color,
                fill_opacity=t.opacity,
            )
            if t.underline:
                _draw_text_underline(
                    page,
                    rect.x0,
                    rect.y0,
                    t.text,
                    t.font_size,
                    t_font,
                    color,
                    t.opacity,
                )

        rotation_deltas = {op.page_index: op.rotate_delta for op in req.pages}
        for r in req.redactions:
            if not r.label or not 0 <= r.page_index < page_count:
                continue
            page = doc[r.page_index]
            rect = _to_pdf_rect(page, r.x, r.y, r.width, r.height) * page.derotation_matrix
            rgb = hex_to_rgb(r.fill_color)
            ink = "black" if sum(c * w for c, w in zip(rgb, (0.299, 0.587, 0.114))) > 0.5 else "white"
            content = f'<div style="text-align:center;color:{ink}">{html_lib.escape(r.label)}</div>'
            page.insert_htmlbox(rect, content, css="* { margin:0; padding:0; font-family:sans-serif; }",
                                rotate=(page.rotation + rotation_deltas.get(r.page_index, 0)) % 360)

        # 6. Per-page Crop & Rotation
        deleted_indices: set[int] = set()
        for pop in req.pages:
            if not (0 <= pop.page_index < page_count):
                continue
            if pop.delete:
                deleted_indices.add(pop.page_index)
                continue
            page = doc[pop.page_index]
            if pop.rotate_delta % 360 != 0:
                page.set_rotation((page.rotation + pop.rotate_delta) % 360)
            if pop.crop is not None:
                # The selection is relative to the displayed, rotated page.
                # set_cropbox expects unrotated coordinates in the original media.
                c = pop.crop
                visible = _to_pdf_rect(page, c.x, c.y, c.width, c.height) & page.rect
                if visible.is_empty:
                    raise ValueError("Crop must overlap the page.")
                box = page.cropbox
                rect = visible * page.derotation_matrix
                rect += (box.x0, box.y0, box.x0, box.y0)
                page.set_cropbox(rect & box)

        # Placements use the final visible page. Reuse the same transparent
        # stamp across tiles and pages without flattening the document.
        for mark in req.watermarks:
            data = decode_data_url(mark.data_url)
            xref = 0
            for index, positions in groupby(mark.placements, key=lambda pos: pos.page_index):
                if index >= page_count or index in deleted_indices:
                    continue
                page = doc[index]
                rotation = page.rotation
                boxes = [(_to_pdf_rect(page, p.x, p.y, p.width, p.height) & page.rect)
                         * page.derotation_matrix for p in positions]
                # Insert in unrotated space so MuPDF accounts for the crop offset.
                if rotation:
                    page.set_rotation(0)
                for box in boxes:
                    if not box.is_empty:
                        xref = page.insert_image(box, xref=xref, stream=None if xref else data,
                                                 rotate=rotation, keep_proportion=False)
                if rotation:
                    page.set_rotation(rotation)

        # 7. Page Reorder & Deletion
        if req.page_order is not None:
            final_order = [
                idx
                for idx in req.page_order
                if 0 <= idx < page_count and idx not in deleted_indices
            ]
        else:
            final_order = [idx for idx in range(page_count) if idx not in deleted_indices]

        if not final_order:
            raise ValueError("Cannot export a PDF with zero remaining pages.")

        if final_order != list(range(page_count)):
            doc.select(final_order)

        if req.quality != "high":
            dpi, jpeg_quality = (150, 82) if req.quality == "medium" else (96, 60)
            doc.rewrite_images(dpi_threshold=round(dpi * 1.25), dpi_target=dpi,
                               quality=jpeg_quality, bitonal=False)
        return doc.tobytes(garbage=3, deflate=True)
    finally:
        if copy_source is not None:
            copy_source.close()
        doc.close()
