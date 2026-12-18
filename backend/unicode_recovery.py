"""Recover shaped PDF text without treating unmapped glyph IDs as characters."""
import re
import unicodedata as ud
from statistics import median

import pymupdf as fitz

from backend.script_fonts import restore_script_lines, script_runs

_NUMBER = re.compile(r"\d+(?:[.:,/\u066b\u066c-]\d+)*")
_UNKNOWN = "\ufffd"


def _numbers(chars):
    # An RTL span may already be logical except for a visually ordered number.
    # Respect the actual advance direction rather than reversing all digits.
    text = "".join(c["c"] for c in chars)

    if not any(ud.bidirectional(c) in ("AL", "R", "AN") for c in text):
        return text

    def logical(match):
        positions = [c["origin"][0] for c in chars[match.start():match.end()] if c["c"].isdecimal()]
        if len(positions) > 1 and all(a > b for a, b in zip(positions, positions[1:])):
            return match[0][::-1]
        return match[0]

    return _NUMBER.sub(logical, text)


def _rtl_traces(page):
    # A sloping baseline can make a single painted word look like several
    # separate lines. Match trace glyphs by font and position, never by text.
    traces = {}
    for trace in page.get_texttrace():
        chars = trace["chars"]
        text = "".join(chr(c[0]) for c in chars if 0 <= c[0] <= 0x10ffff)
        if _UNKNOWN not in text or trace["dir"] != (1, 0):
            continue
        clean = text.replace(_UNKNOWN, "")
        if not any(ud.bidirectional(c) in ("R", "AL") for c in clean):
            continue
        # Only invert a visual RTL trace, keeping any embedded numbers intact.
        if chars[0][2][0] < chars[-1][2][0] and not any(ud.bidirectional(c) == "L" for c in clean):
            clean = _NUMBER.sub(lambda m: m[0][::-1], clean[::-1])
        for _, _, origin, _ in chars:
            traces[trace["font"], origin] = (trace, clean)
    return traces


def text_blocks(page):
    flags = fitz.TEXTFLAGS_DICT & ~(fitz.TEXT_PRESERVE_IMAGES | fitz.TEXT_USE_CID_FOR_UNKNOWN_UNICODE)
    blocks = page.get_text("rawdict", flags=flags)["blocks"]
    traces = _rtl_traces(page) if any(
        c["c"] == _UNKNOWN for b in blocks for line in b.get("lines", [])
        for span in line["spans"] for c in span["chars"]
    ) else {}
    seen = set()
    for block in blocks:
        for line in block.get("lines", []):
            recovered = []
            for span in line["spans"]:
                chars = span.pop("chars")
                has_trace = bool(traces) and any((span["font"], c["origin"]) in traces for c in chars)
                pending = []

                def flush():
                    if pending:
                        text = _numbers(pending)
                        if _UNKNOWN in text:
                            line["needs_review"] = True
                            text = _recover_clusters(text)
                        recovered.append({**span, "text": text})
                        pending.clear()

                for char in chars:
                    match = traces.get((span["font"], char["origin"]))
                    if not match:
                        if not (has_trace and char.get("synthetic")):
                            pending.append(char)
                        continue
                    flush()
                    trace, clean = match
                    if id(trace) in seen:
                        continue
                    seen.add(id(trace))
                    line["needs_review"] = True
                    # A sloping script may start on a raised mark. Use the
                    # middle of the painted origins for the line's baseline.
                    baseline = median(c[2][1] for c in trace["chars"])
                    recovered.append({**span, "text": clean, "bbox": trace["bbox"],
                                      "origin": (trace["bbox"][0], baseline)})
                flush()
            if line.get("needs_review") and recovered:
                box = fitz.Rect(recovered[0]["bbox"])
                for span in recovered[1:]:
                    box |= span["bbox"]
                line["bbox"] = tuple(box)
            line["spans"] = recovered
    restore_script_lines(page, blocks)
    return blocks


def _recover_clusters(text):
    # A pre-base vowel can be encoded with its consonant and followed by
    # another painted glyph with no Unicode entry. Never drop arbitrary
    # unmapped characters outside a combining sequence.
    def recover(match):
        word = match[0]
        if not any(name for name, _ in script_runs(word)):
            return word
        return "".join(c for i, c in enumerate(word) if c != _UNKNOWN or not any(
            ud.category(mark).startswith("M") for mark in word[max(i-2, 0):i+2]))
    return re.sub(r"\S+", recover, text)
