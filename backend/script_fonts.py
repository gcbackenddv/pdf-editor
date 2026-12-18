"""Shared browser/PDF fallback coverage for scripts requiring shaping."""

import json
import re
import unicodedata
from pathlib import Path

import pymupdf as fitz

FONT_DIR = Path(__file__).resolve().parents[1] / "frontend" / "fonts" / "scripts"


def _script_map():
    result = dict.fromkeys(range(0x980, 0xA00), "Bengali")
    for name, ranges in json.loads((FONT_DIR / "ranges.json").read_text()).values():
        for interval in ranges.split(","):
            start, end = interval.removeprefix("U+").split("-")
            result.update(dict.fromkeys(range(int(start, 16), int(end, 16) + 1), name))
    return result


_SCRIPTS = _script_map()


def script_runs(text):
    """Keep combining marks, joiners and internal spaces with their base script."""
    start = 0
    current = None
    for i, char in enumerate(text):
        if i and (char.isspace() or char in "\u200c\u200d" or unicodedata.category(char).startswith("M")):
            continue
        name = _SCRIPTS.get(ord(char))
        if name != current:
            if i:
                yield current, text[start:i]
            start, current = i, name
    if text:
        yield current, text[start:]


# MuPDF may split an Indic syllable across extracted lines, even with ActualText.
# Keep the tagged string on the individual HTML form so it can be recovered by
# its bounds without relying on glyph IDs or the visual order of RTL letters.

_LOGICAL = re.compile(rb"/Span\s*<<\s*/EditorLogical\s+true\s*/ActualText\s*<FEFF([0-9a-fA-F]+)>\s*>>\s*BDC")


def tag_form(page, text):
    if not any(script for script, _ in script_runs(text)):
        return
    doc = page.parent
    draw = doc.xref_stream(page.get_contents()[-1])
    for xref, name, parent, _ in page.get_xobjects():
        if parent or b"/" + name.encode() + b" Do" not in draw:
            continue
        actual = text.encode("utf-16-be").hex().encode("ascii")
        doc.update_stream(xref, b"/Span <</EditorLogical true /ActualText <FEFF" +
                          actual + b">>> BDC\n" + doc.xref_stream(xref) + b"\nEMC")
        doc.xref_set_key(xref, "EditorLogical", "true")
        break


def logical_forms(page):
    doc = page.parent
    for xref, _, parent, bbox in page.get_xobjects():
        if parent or doc.xref_get_key(xref, "EditorLogical")[1] != "true":
            continue
        stream = doc.xref_stream(xref)
        match = _LOGICAL.search(stream or b"")
        if match:
            yield xref, fitz.Rect(bbox) * page.transformation_matrix, match, stream


def remove_redacted_tags(page):
    # Redaction removes glyphs but can leave marked-content properties intact.
    rects = [annot.rect for annot in page.annots(types=[fitz.PDF_ANNOT_REDACT])]
    for xref, bounds, match, stream in logical_forms(page):
        if any(bounds.intersects(rect) for rect in rects):
            page.parent.update_stream(xref, stream[:match.start()] + b"/Span BMC" + stream[match.end():])
            page.parent.xref_set_key(xref, "EditorLogical", "null")


def restore_script_lines(page, blocks):
    for _, bounds, match, _ in logical_forms(page):
        bounds += (-0.05, -0.05, 0.05, 0.05)
        try:
            text = bytes.fromhex(match[1].decode()).decode("utf-16-be")
        except ValueError:
            continue
        # A fit-to-page edit box can extend across unrelated columns.
        # Match only the scripts and literal Latin parts of this form.
        parts = list(script_runs(text))
        scripts = {script for script, _ in parts if script}
        lines = []
        for block in blocks:
            for line in block.get("lines", []):
                spans = line.get("spans")
                if not spans or spans[0]["origin"] not in bounds or line.get("logical"):
                    continue
                if any(any(name in span["font"] for name in scripts)
                       or span["text"] in text for span in spans):
                    lines.append(line)
        if not lines:
            continue
        spans = [span for line in lines for span in line["spans"]]
        # Use the full ink bounds even when a mark is on a separate baseline.
        box = fitz.Rect(lines[0]["bbox"])
        for line in lines[1:]:
            box |= line["bbox"]
            line["spans"] = []
        first = lines[0]
        first["logical"] = True
        first["bbox"] = tuple(box)
        if "".join(s["text"] for s in spans) == text:
            first["spans"] = spans
            continue
        first["spans"] = []
        for script, part in parts:
            face = next((s for s in spans if script and script in s["font"]),
                        next((s for s in spans if part.strip() in s["text"]), spans[0]))
            first["spans"].append({**face, "text": part})
