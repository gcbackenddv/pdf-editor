import base64
import html as html_lib
import re
import struct
from pathlib import Path
from statistics import median
import math
import pymupdf as fitz

from backend.models import EditRequest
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


def _font_names(data, pdf_name):
    """Map PDF resource names and the font's own PostScript name to one face."""
    names = {pdf_name.split("+")[-1]}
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
        face_families = {}
        pages_out = []
        for idx, page in enumerate(doc):
            pw = page.rect.width or 1.0
            ph = page.rect.height or 1.0
            px0 = page.rect.x0
            py0 = page.rect.y0
            for xref, ext, subtype, name, *_ in page.get_fonts():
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
                if ext in {"ttf", "otf"} and key not in fonts:
                    data = doc.extract_font(xref)[3]
                    if data:
                        embedded_weight = _embedded_font_weight(data)
                        for face in _font_names(data, name):
                            if embedded_weight is not None:
                                font_weights[face] = embedded_weight
                        for face in _font_names(data, name):
                            fonts[face] = base64.b64encode(data).decode("ascii")
            raw_dict = page.get_text("dict")
            paragraphs_out = []
            raw_lines = []

            for block in raw_dict.get("blocks", []):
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
                    paragraphs_out.append(
                        {
                            "text": joined_text,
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

            pages_out.append({"page_index": idx, "lines": paragraphs_out})
        return {"pages": pages_out, "fonts": fonts, "font_weights": font_weights, "font_families": face_families, "font_aliases": source_aliases}
    finally:
        doc.close()


def render_clean_page_png(
    pdf_bytes: bytes,
    page_index: int,
    rects: list,
    rotation_delta: int = 0,
    scale: float = 1.35,
) -> bytes:
    """Remove specified text rects transparently and render the clean background page as PNG."""
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        if not (0 <= page_index < len(doc)):
            raise ValueError("Invalid page_index")
        page = doc[page_index]
        if rects:
            for r in rects:
                rect = _to_pdf_rect(page, r.x, r.y, r.width, r.height)
                page.add_redact_annot(rect, fill=False)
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


def _runs_to_html(runs: list, aliases=None, alignment="left", line_height=1.25) -> str:
    family_map = {
        "sans": "Helvetica, Arial, sans-serif",
        "serif": "'Times New Roman', Georgia, serif",
        "mono": "'Courier New', Consolas, monospace",
    }
    parts = []
    for r in runs:
        fam = family_map.get(r.font_family, "Helvetica, Arial, sans-serif")
        if aliases and r.source_font in aliases:
            fam = aliases[r.source_font] + ", " + fam
        if aliases and (r.source_font, r.font_weight, r.italic) in aliases:
            fam = aliases[r.source_font, r.font_weight, r.italic]
        if aliases and r.source_font in aliases and r.font_weight is not None:
            weight = str(r.font_weight)
        else:
            weight = "bold" if (r.bold or (r.font_weight is not None and r.font_weight >= 600)) else "normal"
        style = "italic" if r.italic else "normal"
        deco = "underline" if r.underline else "none"
        escaped = html_lib.escape(r.text).replace("\n", "<br/>")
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


def _insert_sized_html(page, rect, content, **options):
    # Keep the selected point sizes when browser and PDF line wrapping differ.
    rect = rect & page.rect
    if not rect.is_empty:
        spare, _ = page.insert_htmlbox(rect, content, scale_low=1, **options)
        if spare >= 0:
            return
        if rect.y1 < page.rect.y1:
            rect.y1 = page.rect.y1
            spare, _ = page.insert_htmlbox(rect, content, scale_low=1, **options)
            if spare >= 0:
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


def apply_edits(pdf_bytes: bytes, req: EditRequest) -> bytes:
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        page_count = len(doc)

        source_fonts = {r.page_index: doc[r.page_index].get_fonts() for r in req.text_replacements if r.page_index < page_count}

        use_outlines = any((run.source_font or "").startswith("Type3 (")
                           for edit in req.text_replacements for run in edit.runs)
        outline_names, outlines = outline_faces(doc) if use_outlines else ({}, {})

        # 1. True Redactions (solid fill) & Transparent Text Replacements (preserves background)
        redacted_pages: set[int] = set()
        for r in req.redactions:
            if 0 <= r.page_index < page_count:
                page = doc[r.page_index]
                rect = _to_pdf_rect(page, r.x, r.y, r.width, r.height) * page.derotation_matrix
                page.add_redact_annot(rect, fill=hex_to_rgb(r.fill_color))
                redacted_pages.add(r.page_index)
        for p_idx in redacted_pages:
            doc[p_idx].apply_redactions()

        replaced_pages: set[int] = set()
        for rep in req.text_replacements:
            if 0 <= rep.page_index < page_count:
                page = doc[rep.page_index]
                rect = _to_pdf_rect(page, rep.orig_x, rep.orig_y, rep.orig_width, rep.orig_height)
                page.add_redact_annot(rect, fill=False)
                replaced_pages.add(rep.page_index)
        for p_idx in replaced_pages:
            doc[p_idx].apply_redactions(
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
                min(pw, x0 + rep.width * pw + 2),
                min(ph - 8, max(y0 + rep.height * ph, y0 + rep.font_size * 3.0)),
            )
            if rep.bg_color:
                page.draw_rect(rect, color=None, fill=hex_to_rgb(rep.bg_color))
            if rep.runs:
                archive = fitz.Archive()
                aliases = {}
                rules = []
                for xref, ext, _, name, *_ in source_fonts[rep.page_index]:
                    if ext not in {"ttf", "otf"}:
                        continue
                    data = doc.extract_font(xref)[3]
                    if data:
                        alias = f"Original{xref}"
                        filename = f"{alias}.{ext}"
                        archive.add(data, filename)
                        embedded_weight = _embedded_font_weight(data)
                        font_weight = embedded_weight or _infer_font_weight(name, 0)
                        _, _, embedded_italic = _classify_font(name, 0)
                        for face in _font_names(data, name):
                            aliases[face] = alias
                        rules.append(
                            f"@font-face {{font-family:{alias};src:url({filename});"
                            f"font-weight:{font_weight};font-style:{'italic' if embedded_italic else 'normal'}}}"
                        )
                # Keep source outlines when available; otherwise use the closest static weight.
                for run in rep.runs:
                    if not (run.source_font or "").startswith("Type3 ("):
                        continue
                    key = (run.source_font, run.font_weight, run.italic)
                    if key in aliases:
                        continue
                    name = outline_names.get(run.source_font)
                    if name and run.font_weight in (None, outlines[name][1]) and not run.italic:
                        if name not in aliases.values():
                            data, weight = outlines[name]
                            archive.add(data, name + ".otf")
                            rules.append(f"@font-face {{font-family:{name};src:url({name}.otf);"
                                         f"font-weight:{weight}}}")
                        aliases[run.source_font] = name
                        aliases[key] = name
                        continue
                    weights = ("Thin", "ExtraLight", "Light", "Regular", "Medium",
                               "SemiBold", "Bold", "ExtraBold", "Black")
                    requested = run.font_weight or (700 if run.bold else 400)
                    index = min(range(9), key=lambda i: abs((i + 1) * 100 - requested))
                    family = {"sans": "NotoSans", "serif": "NotoSerif", "mono": "NotoSansMono"}[run.font_family]
                    style = weights[index]
                    if run.italic:
                        style = "Italic" if style == "Regular" else style + "Italic"
                    path = Path("/usr/share/fonts/truetype/noto") / f"{family}-{style}.ttf"
                    if path.is_file():
                        alias = family + style
                        if alias not in aliases.values():
                            archive.add(path.read_bytes(), path.name)
                            rules.append(f"@font-face {{font-family:{alias};src:url({path.name});"
                                         f"font-weight:{'bold' if requested >= 600 else 'normal'};"
                                         f"font-style:{'italic' if run.italic else 'normal'}}}")
                        aliases[key] = alias
                css = "body {margin:0;padding:0}" + "".join(rules)
                line_height = rep.line_height or 1.25
                text_rect = fitz.Rect(rect)
                # Extra leading is split above and below each line in HTML.
                # Keep the first line anchored when using the source spacing.
                text_rect.y0 -= (line_height - 1.25) * rep.runs[0].font_size / 2
                content = _runs_to_html(rep.runs, aliases, rep.alignment, line_height)
                _insert_sized_html(page, text_rect, content, css=css, archive=archive)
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
            if not (0 <= img.page_index < page_count):
                continue
            page = doc[img.page_index]
            rect = _to_pdf_rect(page, img.x, img.y, img.width, img.height)
            img_bytes = decode_data_url(img.data_url)
            if img.angle % 180 == 0:
                quarter_turn = int(-img.rotation - img.angle) % 360
                page.insert_image(rect, stream=img_bytes, keep_proportion=False, rotate=quarter_turn)
            else:
                # Form XObjects support arbitrary image angles without rasterizing again.
                with fitz.open() as source:
                    plane = source.new_page(width=rect.width, height=rect.height)
                    plane.insert_image(plane.rect, stream=img_bytes, keep_proportion=False,
                                       rotate=(-img.rotation) % 360)
                    envelope = plane.rect * fitz.Matrix(img.angle)
                    cx, cy = (rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2
                    target = fitz.Rect(cx - envelope.width / 2, cy - envelope.height / 2,
                                       cx + envelope.width / 2, cy + envelope.height / 2)
                    page.show_pdf_page(target, source, rotate=-img.angle)


        # 5. Text Annotations
        for t in req.texts:
            if not (0 <= t.page_index < page_count) or (not t.text.strip() and not t.runs):
                continue
            page = doc[t.page_index]
            rect = _to_pdf_rect(page, t.x, t.y, t.width, t.height)
            color = hex_to_rgb(t.color)
            # Expand height if text needs more vertical space so it doesn't clip
            rect.y1 = max(rect.y1, rect.y0 + t.font_size * 2.0)
            if t.bg_color:
                page.draw_rect(rect, color=None, fill=hex_to_rgb(t.bg_color), fill_opacity=t.opacity)
            if t.runs:
                _insert_sized_html(page, rect, _runs_to_html(t.runs, alignment=t.alignment))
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
            if pop.crop is not None:
                c = pop.crop
                crop_rect = _to_pdf_rect(page, c.x, c.y, c.width, c.height)
                # Intersect with existing mediaBox to keep valid bounds
                crop_rect = crop_rect & page.mediabox
                if not crop_rect.is_empty:
                    page.set_cropbox(crop_rect)
            if pop.rotate_delta % 360 != 0:
                page.set_rotation((page.rotation + pop.rotate_delta) % 360)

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

        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()
