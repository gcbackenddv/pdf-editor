"""Keep unedited drawing commands byte-identical for isolated PDF text objects."""
import re

import pymupdf as fitz

from backend.unicode_recovery import text_blocks


# Only consider a self-contained graphics state with a single text object.
# Unsupported operators, nested strings and inline images use normal redaction.
_NUMBER = rb"[-+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)"
_STRING = rb"\((?:[^()\\]|\\[\s\S])*\)"
_OBJECT = re.compile(
    rb"(?m)^q[ \t]+BT\s+(" + _NUMBER + rb")\s+(" + _NUMBER + rb")\s+Td"
    rb"(?:\s+(?:" + _NUMBER + rb"|rg|g|Tm|Tj|" + _STRING + rb"))+\s+ET\s+Q[ \t]*\r?$"
)


def remove_isolated_text(page, rect, traces):
    """Try an exact removal without re-serialising other text on the page.

    Reject partial spans, shared layouts and ambiguous matches. Only accept a
    candidate if the remaining text, font, advances and paint order agree.
    """
    contents = page.get_contents()
    if len(contents) != 1 or page.rotation or page.get_xobjects() or page.get_images():
        return False
    doc = page.parent
    original = doc.xref_stream(contents[0])
    if not original or len(original) > 2_000_000 or b"BDC" in original or b"BMC" in original:
        return False
    expected = []
    removed = False
    for span in traces:
        box = fitz.Rect(span["bbox"])
        if not box.intersects(rect):
            expected.append(span)
            continue
        if (box.x0 < rect.x0 - .1 or box.x1 > rect.x1 + .1
                or not rect.y0 <= (box.y0 + box.y1) / 2 <= rect.y1):
            return False
        removed = True
    if not removed:
        return False
    # Locate the object by its initial text origin in page coordinates.
    # A sloping script can put the origin just above the removal strip.
    matrix = page.transformation_matrix
    search = rect + (-.1, -rect.height, .1, rect.height)
    matches = [m for m in _OBJECT.finditer(original)
               if fitz.Point(float(m[1]), float(m[2])) * matrix in search]
    if len(matches) != 1:
        return False
    match, = matches
    candidate = original[:match.start()] + original[match.end():]
    # Never mutate a stream that another page may reference.
    xref = doc.get_new_xref()
    doc.update_object(xref, "<<>>")
    doc.update_stream(xref, candidate)
    page.set_contents(xref)
    accepted = False
    try:
        remaining = page.get_texttrace()
        accepted = len(remaining) == len(expected) and all(
            all(a[key] == b[key] for key in ("font", "size", "color", "opacity", "chars"))
            for a, b in zip(expected, remaining)
        )
        return accepted
    finally:
        if not accepted:
            page.set_contents(contents[0])


# After MuPDF normalizes a page, many PDF generators produce a separate text
# object per line. Accept only font selection, positioning and text operators.
# In particular never graft a clipped source page with unrelated hidden content.
_LINE = re.compile(
    rb"BT\s*/([A-Za-z0-9_.+-]+)\s+" + _NUMBER + rb"\s+Tf\s+("
    + _NUMBER + rb")\s+(" + _NUMBER + rb")\s+T[Dd]"
    rb"(?>\s|" + _NUMBER + rb"|TD|Td|Tm|Tj|TJ|\[|\]|<[0-9A-Fa-f]*>|" + _STRING + rb")+ET"
)


def line_objects(page):
    if page.rotation:
        return []
    page.clean_contents()
    stream = page.read_contents()
    if len(stream) > 2_000_000:
        return []
    fonts = {name: xref for xref, _, _, _, name, *_ in page.get_fonts()}
    matrix = page.transformation_matrix
    return [(fitz.Point(float(m[2]), float(m[3])) * matrix, m[1], fonts[m[1].decode()], m[0])
            for m in _LINE.finditer(stream) if m[1].decode() in fonts]


def _same_glyphs(original, copy):
    if len(original) != len(copy):
        return False
    for a, b in zip(original, copy):
        if any(a[k] != b[k] for k in ("font", "size", "color", "opacity", "type", "dir")):
            return False
        if len(a["chars"]) != len(b["chars"]):
            return False
        for left, right in zip(a["chars"], b["chars"]):
            if left[:2] != right[:2] or any(abs(x - y) > .01 for x, y in zip(left[2], right[2])):
                return False
    return True


def isolated_line(source, index, rect, objects, traces, text):
    """Build a text-only page using the original font and exact glyph advances."""
    expected = []
    for trace in traces:
        bounds = fitz.Rect(trace["bbox"])
        if (bounds.tl + bounds.br) * .5 in rect and trace["chars"]:
            expected.append(trace)
    if not expected:
        return None
    # Tall script bounds may include the previous row's baseline.
    first = fitz.Point(expected[0]["chars"][0][2])
    hits = [(name, xref, data) for origin, name, xref, data in objects
            if abs(origin - first) < .1]
    if len(hits) != 1:
        return None
    name, xref, data = hits[0]
    ink = expected[0]["color"]
    if len(ink) not in (1, 3):
        return None
    paint = " ".join(f"{v:.10f}" for v in ink) + (" g " if len(ink) == 1 else " rg ")
    size = source[index].rect
    page = source.new_page(width=size.width, height=size.height)
    source.xref_set_key(page.xref, "Resources", f"<</Font <</{name.decode()} {xref} 0 R>>>>")
    contents = source.get_new_xref()
    source.update_object(contents, "<<>>")
    source.update_stream(contents, paint.encode() + data)
    page.set_contents(contents)
    if not _same_glyphs(expected, page.get_texttrace()):
        return None
    actual = "".join(span["text"] for block in text_blocks(page) for line in block.get("lines", [])
                     for span in line["spans"])
    return page.number if actual.strip() == text.strip() else None
