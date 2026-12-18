import base64
import io

import pymupdf as fitz
import pytest
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

from backend import embedded_fonts
from backend.editor_fonts import EDITOR_FAMILIES
from backend.models import EditRequest
from backend.pdf_service import apply_edits, extract_text_lines


def _sample_font():
    # Use our own face so the test doesn't depend on installed system fonts.
    builder = FontBuilder(1000)
    names = [".notdef", "A", "B", "C"]
    builder.setupGlyphOrder(names)
    builder.setupCharacterMap({ord(c): c for c in "ABC"})
    glyphs = {}
    for i, name in enumerate(names):
        pen = TTGlyphPen(None)
        pen.moveTo((0, 0))
        pen.lineTo((200, 500 + i * 40))
        pen.lineTo((400, 0))
        pen.closePath()
        glyphs[name] = pen.glyph()
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics({name: (500, 0) for name in names})
    builder.setupHorizontalHeader(ascent=800, descent=-200)
    builder.setupNameTable(dict(familyName="Editor Test Sample Sans", styleName="Bold",
                                psName="EditorTestSampleSans-Bold", fullName="Editor Test Sample Sans Bold"))
    builder.setupOS2(usWeightClass=700, sTypoAscender=800, sTypoDescender=-200,
                     usWinAscent=800, usWinDescent=200)
    builder.setupPost()
    stream = io.BytesIO()
    builder.save(stream)
    return stream.getvalue()


def _make_pdf(fontname, data=None):
    with fitz.open() as doc:
        page = doc.new_page(width=300, height=160)
        if data:
            page.insert_font(fontname=fontname, fontbuffer=data)
        page.insert_text((30, 60), "AB", fontname=fontname, fontsize=18)
        if data:
            doc.subset_fonts()
        return doc.tobytes()


def _replace(raw, text):
    line, = extract_text_lines(raw)["pages"][0]["lines"]
    run, = line["runs"]
    edit = dict(line, page_index=0, width=.7, new_text=text, runs=[dict(run, text=text)],
                **{"orig_" + k: line[k] for k in ("x", "y", "width", "height")})
    return apply_edits(raw, EditRequest(text_replacements=[edit]))


def test_unchanged_save_is_byte_identical():
    raw = _make_pdf("F1", _sample_font())
    assert apply_edits(raw, EditRequest(page_order=[0])) == raw


def test_added_text_retains_run_weights_families_and_italics():
    styles = [
        ("Light", "sans", 350, False),
        ("Medium", "sans", 550, False),
        ("Title", "serif", 850, True),
        ("Code", "mono", 650, True),
    ]
    runs = [dict(text=text + " ", font_family=family, font_weight=weight, italic=italic)
            for text, family, weight, italic in styles]
    edit = dict(page_index=0, x=.1, y=.65, width=.8, height=.2,
                text="".join(run["text"] for run in runs), runs=runs)
    saved = apply_edits(_make_pdf("helv"), EditRequest(texts=[edit]))
    lines = extract_text_lines(saved)["pages"][0]["lines"]
    assert lines[0]["text"] == "AB"
    assert [(r["text"].strip(), r["font_family"], r["font_weight"], r["italic"])
            for r in lines[1]["runs"] if r["text"].strip()] == styles


def test_added_text_wraps_only_at_explicit_width_or_page_edge():
    edit = dict(page_index=0, x=.1, y=.6, width=.22, height=.35, text="New title",
                font_size=16, font_family="serif", font_weight=850, italic=True)
    for auto, expected in [(True, "New title"), (False, "New\ntitle")]:
        saved = apply_edits(_make_pdf("helv"), EditRequest(texts=[dict(edit, auto_width=auto)]))
        line = extract_text_lines(saved)["pages"][0]["lines"][-1]
        assert line["text"] == expected
        assert line["font_weight"] == 850
        assert line["italic"]


def test_added_bengali_uses_styled_bengali_face():
    edit = dict(page_index=0, x=.1, y=.65, width=.8, height=.2,
                text="বাংলা", font_size=16, font_weight=650, italic=True)
    saved = apply_edits(_make_pdf("helv"), EditRequest(texts=[edit]))
    line = extract_text_lines(saved)["pages"][0]["lines"][-1]
    assert line["text"] == "বাংলা"
    assert line["font_weight"] == 650
    assert line["italic"]
    assert "BengaliSans" in line["runs"][0]["source_font"]


@pytest.mark.parametrize("name", ["helv", "tibi", "cobo"])
def test_standard_font_keeps_face_and_baseline(name):
    raw = _make_pdf(name)
    with fitz.open(stream=_replace(raw, "BA")) as saved:
        span = saved[0].get_text("dict")["blocks"][0]["lines"][0]["spans"][0]
        assert span["font"] == fitz.Base14_fontdict[name]
        assert span["text"] == "BA"
        assert span["origin"] == pytest.approx((30, 60))


def test_subset_without_cmap_uses_original_glyphs_for_preview_and_export(monkeypatch):
    monkeypatch.setattr(embedded_fonts, "_installed_faces", lambda: {})
    raw = _make_pdf("F1", _sample_font())
    info = extract_text_lines(raw)
    source = info["pages"][0]["lines"][0]["runs"][0]["source_font"]
    preview = fitz.Font(fontbuffer=base64.b64decode(info["fonts"][source]))
    assert [preview.has_glyph(ord(char)) for char in "AB"] == [1, 2]

    with fitz.open(stream=_replace(raw, "BA")) as saved:
        span, = saved[0].get_texttrace()
        assert span["font"] == "EditorTestSampleSans-Bold"
        assert span["chars"][0][2] == pytest.approx((30, 60))
        assert [ch[:2] for ch in span["chars"]] == [(ord("B"), 2), (ord("A"), 1)]


def test_new_letter_uses_matching_full_font(tmp_path, monkeypatch):
    data = _sample_font()
    path = tmp_path / "EditorTestSampleSans-Bold.ttf"
    path.write_bytes(data)
    monkeypatch.setattr(embedded_fonts, "_installed_faces", lambda: {embedded_fonts._name_key(path.stem): path})
    raw = _make_pdf("F1", data)
    with fitz.open(stream=_replace(raw, "CAB")) as saved:
        span, = saved[0].get_texttrace()
        assert span["font"] == path.stem
        assert saved[0].get_text().strip() == "CAB"


def test_bare_cff_is_reusable_in_the_editor_and_export():
    with fitz.open() as doc:
        page = doc.new_page(width=300, height=160)
        page.insert_htmlbox(fitz.Rect(30, 30, 250, 120), "<p>Sample</p>")
        original = page.get_text("dict")["blocks"][0]["lines"][0]["spans"][0]
        raw = doc.tobytes()

    info = extract_text_lines(raw)
    preview = fitz.Font(fontbuffer=base64.b64decode(info["fonts"][original["font"]]))
    assert preview.has_glyph(ord("W"))
    with fitz.open(stream=_replace(raw, "World")) as saved:
        span, = saved[0].get_text("dict")["blocks"][0]["lines"][0]["spans"]
        assert span["text"] == "World"
        assert span["font"] == original["font"]
        assert span["size"] == original["size"]
        assert span["origin"] == pytest.approx(original["origin"], abs=.05)


def test_non_embedded_font_is_matched_by_name_not_filename(tmp_path, monkeypatch):
    path = tmp_path / "unrelated-filename.ttf"
    path.write_bytes(_sample_font())
    key = embedded_fonts._name_key("EditorTestSampleSans-Bold")
    monkeypatch.setattr(embedded_fonts, "_installed_faces", lambda: {key: path})
    with fitz.open(stream=_make_pdf("helv")) as doc:
        doc.xref_set_key(doc[0].get_fonts()[0][0], "BaseFont", "/EditorTestSampleSans-Bold")
        raw = doc.tobytes()
    with fitz.open(stream=_replace(raw, "CAB")) as saved:
        span, = saved[0].get_texttrace()
        assert span["font"] == "EditorTestSampleSans-Bold"
        assert saved[0].get_text().strip() == "CAB"
        assert any(font[1] == "ttf" for font in saved[0].get_fonts())


def test_installed_font_must_match_and_contain_the_new_letters(tmp_path, monkeypatch):
    path = tmp_path / "sample.ttf"
    path.write_bytes(_sample_font())
    monkeypatch.setattr(embedded_fonts, "_installed_faces", lambda: {
        "other": path, "editortestsamplesansbold": path,
    })
    assert embedded_fonts.installed_face(["Other"], "ABC") is None
    assert embedded_fonts.installed_face(["EditorTestSampleSans-Bold"], "Z") is None


def test_missing_letter_found_on_another_page_sharing_the_same_subset(monkeypatch):
    monkeypatch.setattr(embedded_fonts, "_installed_faces", lambda: {})
    data = _sample_font()
    with fitz.open() as doc:
        for text in ("AB", "C"):
            page = doc.new_page(width=300, height=160)
            page.insert_font(fontname="F1", fontbuffer=data)
            page.insert_text((30, 60), text, fontname="F1", fontsize=18)
        doc.subset_fonts()
        raw = doc.tobytes()

    with fitz.open(stream=_replace(raw, "CAB")) as saved:
        span, = saved[0].get_texttrace()
        assert span["font"] == "EditorTestSampleSans-Bold"
        assert saved[0].get_text().strip() == "CAB"
        assert saved[1].get_text().strip() == "C"


def test_struck_text_stays_searchable_with_a_line_across_the_glyphs():
    run = dict(text="Studio", font_size=16, strike=True, source_font="Helvetica")
    edit = dict(page_index=0, x=.1, y=.6, width=.8, height=.3, text="Studio", runs=[run])
    saved = apply_edits(_make_pdf("helv"), EditRequest(texts=[edit]))
    with fitz.open(stream=saved) as doc:
        word, = doc[0].search_for("Studio")
        assert any(d["rect"].width > word.width * .9
                   and word.y0 < d["rect"].y0 < word.y1
                   for d in doc[0].get_drawings())


@pytest.mark.parametrize("family", ["montserrat", "nunito", "raleway", "playfair", "lora", "jetbrains"])
def test_new_editor_font_embedded_for_added_and_replaced_text(family):
    style = dict(font_family=family, font_weight=550, italic=True, font_size=14)
    box = dict(page_index=0, x=.1, width=.8, height=.2)
    added = dict(box, y=.65, text="Added", **style)
    replaced = dict(box, y=.2, orig_x=.09, orig_y=.2, orig_width=.4, orig_height=.22,
                    new_text="Edited", runs=[dict(text="Edited", **style)])
    saved = apply_edits(_make_pdf("helv"), EditRequest(texts=[added], text_replacements=[replaced]))
    with fitz.open(stream=saved) as doc:
        spans = [s for b in doc[0].get_text("dict")["blocks"]
                 for line in b["lines"] for s in line["spans"]]
        assert {s["text"] for s in spans} == {"Added", "Edited"}
        assert all(family in s["font"].lower() and "550" in s["font"] and s["flags"] & 2
                   for s in spans)


@pytest.mark.parametrize("family", sorted(EDITOR_FAMILIES))
def test_multilingual_add_and_replace_round_trip(family):
    samples = ["বাংলা যুক্তাক্ষর পরীক্ষা", "مرحبا بالعالم", "हिन्दी नमस्ते क्षत्रिय"]
    box = dict(page_index=0, x=.1, width=.85, height=.13, font_size=13, font_family=family)
    edits = [dict(box, y=.50 + i*.23, text=text) for i, text in enumerate(samples[1:])]
    replace = dict(box, y=.22, orig_x=.09, orig_y=.2, orig_width=.4, orig_height=.22,
                   new_text=samples[0], runs=[dict(text=samples[0], source_font="Helvetica",
                                                  font_family=family, font_size=13)])
    saved = apply_edits(_make_pdf("helv"), EditRequest(texts=edits, text_replacements=[replace]))
    lines = extract_text_lines(saved, False)["pages"][0]["lines"]
    assert [line["text"] for line in lines] == samples
    with fitz.open(stream=saved) as doc:
        trace = doc[0].get_texttrace()
        assert all(any(name in span["font"] for span in trace) for name in ("Bengali", "Arabic", "Devanagari"))
        assert all(glyph[1] != 0 for span in trace for glyph in span["chars"])


def test_redaction_removes_shaped_text_and_its_logical_copy():
    box = dict(page_index=0, x=.1, y=.6, width=.8, height=.25)
    text = "বাংলা যুক্তাক্ষর"
    saved = apply_edits(_make_pdf("helv"), EditRequest(texts=[dict(box, text=text)]))
    redacted = apply_edits(saved, EditRequest(redactions=[box]))
    with fitz.open(stream=redacted) as doc:
        for xref in range(1, doc.xref_length()):
            assert b"ActualText" not in (doc.xref_stream(xref) or b"")
