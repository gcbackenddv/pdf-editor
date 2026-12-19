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


@pytest.mark.parametrize("target", [0, 1])
def test_duplicated_text_keeps_original_font_baseline_and_line_spacing(target):
    raw = _make_pdf("F1", _sample_font())
    line, = extract_text_lines(raw)["pages"][0]["lines"]
    run, = line["runs"]
    copy = dict(line, page_index=target, font_page=0, text="AB\nAB", runs=[dict(run, text="AB\nAB")],
                y=.5, height=.45, width=.5, baseline_offset=1.1, line_height=1.6)
    request = EditRequest(texts=[copy], blank_pages=[dict(width=300, height=160)] if target else [])
    with fitz.open(stream=apply_edits(raw, request)) as doc:
        spans = [span for page in doc for block in page.get_text("dict")["blocks"]
                 for row in block["lines"] for span in row["spans"]]
        assert [s["text"] for s in spans] == ["AB", "AB", "AB"]
        # MuPDF reports the PostScript name on HTML-inserted spans.
        assert all(s["font"] == "EditorTestSampleSans-Bold" and s["size"] == 18 for s in spans[1:])
        assert [s["origin"][1] for s in spans] == pytest.approx([60, 80 + 1.1 * 18, 80 + 2.7 * 18], abs=.02)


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


def test_source_geometry_keeps_variable_spacing_and_indents():
    with fitz.open() as doc:
        page = doc.new_page(width=300, height=300)
        for x, y in [(42, 50), (30, 69), (30, 92)]:
            page.insert_text((x, y), "Original text", fontsize=12)
        raw = doc.tobytes()
    paragraph, = extract_text_lines(raw)["pages"][0]["lines"]
    geometry = paragraph["source_lines"]
    assert [line["x"] * 300 for line in geometry] == pytest.approx([42, 30, 30])
    assert [line["y"] * 300 + line["baseline_offset"] * 12 for line in geometry] == pytest.approx([50, 69, 92])


@pytest.mark.parametrize("fontname", ["helv", "F1"])
def test_export_uses_measured_baseline_even_if_face_metrics_differ(fontname):
    raw = _make_pdf(fontname, _sample_font() if fontname == "F1" else None)
    line, = extract_text_lines(raw)["pages"][0]["lines"]
    run, = line["runs"]
    op = dict(line, page_index=0, new_text="BA", runs=[dict(run, text="BA")],
              baseline_offset=1.12, width=.7,
              **{"orig_" + k: line[k] for k in ("x", "y", "width", "height")})
    with fitz.open(stream=apply_edits(raw, EditRequest(text_replacements=[op]))) as doc:
        span = doc[0].get_text("dict")["blocks"][0]["lines"][0]["spans"][0]
        assert span["origin"][1] == pytest.approx(line["y"] * 160 + 1.12 * 18, abs=.01)


def test_narrow_replacement_protects_raised_marks_in_the_next_row():
    from backend.pdf_service import _replacement_band

    strip = fitz.Rect(20, 98, 130, 102)
    target = dict(bbox=(20, 93, 130, 107), dir=(1, 0), size=12,
                  ascender=1.8, descender=-.6, chars=[(1, 1, (25, 102), ())])
    below = dict(target, bbox=(20, 110, 130, 126),
                 chars=[(2, 2, (35, 121), ()), (3, 3, (40, 125), ())])
    band = _replacement_band(strip, [target, below])
    assert band.y1 < 121 - 1.8 * 12
    assert band.intersects(fitz.Rect(target["bbox"]))
    assert _replacement_band(strip, [target]) == strip
    assert _replacement_band(strip, [target, dict(below, bbox=(150, 110, 200, 126))]) == strip


@pytest.mark.parametrize("text", ["বাংলা", "مرحبا"])
def test_reopen_replacement_appended_after_an_unrelated_paragraph(text):
    with fitz.open() as doc:
        page = doc.new_page(width=320, height=300)
        page.insert_text((25, 45), "First line", fontsize=12)
        page.insert_text((25, 65), "Before", fontsize=12)
        page.insert_text((25, 170), "Separate", fontsize=12)
        raw = doc.tobytes()
    original = extract_text_lines(raw, False)["pages"][0]["lines"][1]
    replacement = dict(original, page_index=0, new_text=text, width=.65,
                       runs=[dict(original["runs"][0], text=text)],
                       **{"orig_" + k: original[k] for k in ("x", "y", "width", "height")})
    saved = apply_edits(raw, EditRequest(text_replacements=[replacement]))
    groups = extract_text_lines(saved)["pages"][0]["lines"]
    assert [group["text"] for group in groups] == ["First line\n" + text, "Separate"]


def test_isolated_edit_leaves_other_page_commands_byte_identical():
    with fitz.open() as doc:
        page = doc.new_page(width=300, height=240)
        page.insert_font(fontname="helv")
        stream = doc.get_new_xref()
        doc.update_object(stream, "<<>>")
        target = b"q BT 20 190 Td (Old) Tj ET Q"
        untouched = b"q BT 20 150.129 Td (Stay) Tj 1 0 0 1 60.25 150.129 Tm (here) Tj ET Q"
        doc.update_stream(stream, b"BT /helv 12 Tf ET\n" + target + b"\n" + untouched + b"\n")
        page.set_contents(stream)
        raw = doc.tobytes()
    line = extract_text_lines(raw, False)["pages"][0]["lines"][0]
    op = dict(line, page_index=0, new_text="New", width=.5,
              runs=[dict(line["runs"][0], text="New")],
              **{"orig_" + k: line[k] for k in ("x", "y", "width", "height")})
    with fitz.open(stream=apply_edits(raw, EditRequest(text_replacements=[op]))) as saved:
        assert untouched in saved[0].read_contents()
        assert "Old" not in saved[0].get_text()
        assert "New" in saved[0].get_text()
        assert "Stay" in saved[0].get_text()


@pytest.mark.parametrize("rotation, scale", [(0, 1), (90, 1), (180, 1), (270, 1), (90, .5)])
def test_duplicate_reuses_only_selected_glyphs_on_another_sheet(rotation, scale):
    with fitz.open() as original:
        page = original.new_page(width=320, height=260)
        page.draw_rect(page.rect, fill=(.4, .8, .6))
        page.insert_text((30, 50), "first", fontsize=16, color=(.1, .2, .3))
        # Non-default kerning would be lost by laying out the string again.
        ref = page.get_contents()[-1]
        stream = original.xref_stream(ref)
        original.update_stream(ref, stream.replace(b"6669727374", b"6669> -80 <727374"))
        page.insert_text((30, 85), "unrelated", fontsize=16)
        raw = original.tobytes()
        expected = page.get_texttrace()[0]
    line = extract_text_lines(raw, group_paragraphs=False)["pages"][0]["lines"][0]
    edit = dict(line, page_index=1, font_page=0, auto_width=True, x=.25, y=.5,
                rotation_delta=rotation, source_scale=scale, source_box=line["source_lines"][0])
    req = EditRequest(texts=[edit], blank_pages=[dict(width=400, height=600)],
                      pages=[dict(page_index=1, rotate_delta=rotation)], page_order=[1])
    with fitz.open(stream=apply_edits(raw, req)) as doc:
        page = doc[0]
        assert page.get_text().strip() == "first"
        assert not page.get_drawings()
        actual, = page.get_texttrace()
        assert actual["color"] == expected["color"]
        assert actual["font"] == expected["font"]
        assert actual["size"] == expected["size"] * scale
        assert len(actual["chars"]) == len(expected["chars"])
        for a, b in zip(actual["chars"], expected["chars"]):
            assert a[:2] == b[:2]
            point = fitz.Point(a[2]) * page.rotation_matrix
            assert point.x == pytest.approx(.25 * page.rect.width + (b[2][0] - 30) * scale, abs=.01)
            assert point.y == pytest.approx(.5 * page.rect.height + (b[2][1] - line["y"] * 260) * scale, abs=.01)


def test_duplicate_falls_back_to_editable_runs_when_source_text_changes():
    raw = _make_pdf("helv")
    line, = extract_text_lines(raw)["pages"][0]["lines"]
    copy = dict(line, page_index=0, font_page=0, auto_width=True, y=.6, text="Edited",
                runs=[dict(line["runs"][0], text="Edited")], source_box=line["source_lines"][0])
    with fitz.open(stream=apply_edits(raw, EditRequest(texts=[copy]))) as doc:
        assert doc[0].get_text().splitlines() == ["AB", "Edited"]


@pytest.mark.parametrize("alignment", ["left", "center", "right", "justify"])
def test_fixed_width_replacement_reflows_at_original_size(alignment):
    with fitz.open() as original:
        page = original.new_page(width=600, height=600)
        page.insert_text((90, 400), "Original", fontsize=14)
        raw = original.tobytes()
    text = "First line of a paragraph with several words. Second line of the same paragraph. Last line."
    edit = dict(page_index=0, orig_x=.15, orig_y=.63, orig_width=.2, orig_height=.06,
                x=.15, y=.4, width=.28, height=.18, alignment=alignment, auto_width=False,
                new_text=text, font_size=14, runs=[dict(text=text, font_size=14, source_font="Helvetica")])
    with fitz.open(stream=apply_edits(raw, EditRequest(text_replacements=[edit]))) as output:
        page = output[0]
        assert " ".join(page.get_text().split()) == text
        rows = {}
        for span in page.get_texttrace():
            assert span["size"] == pytest.approx(14, abs=.01)
            for char, _, origin, bbox in span["chars"]:
                if not chr(char).isspace():
                    rows.setdefault(round(origin[1], 1), fitz.Rect()).include_rect(bbox)
        assert len(rows) > 1
        for i, row in enumerate(rows.values()):
            assert 89 <= row.x0 < row.x1 <= 259
            assert 239 <= row.y0 < row.y1 <= 349
            if alignment == "center":
                assert (row.x0 + row.x1) / 2 == pytest.approx(174, abs=1)
            if alignment in ("left", "justify"):
                assert row.x0 == pytest.approx(90, abs=1)
            if alignment == "right" or (alignment == "justify" and i < len(rows) - 1):
                assert row.x1 == pytest.approx(258, abs=1)
