import base64
import io

import pymupdf as fitz
import pytest
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

from backend import embedded_fonts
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
