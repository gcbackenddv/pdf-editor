"""Keep unedited drawing commands byte-identical for isolated PDF text objects."""
import re

import pymupdf as fitz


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
