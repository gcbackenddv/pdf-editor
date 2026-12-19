import base64
from hashlib import sha256
import json
import random
from pathlib import Path

import pymupdf as fitz
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.pdf_service import _classify_font, _infer_font_weight

client = TestClient(app)

# 1x1 red PNG
TINY_PNG_DATA_URL = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


def make_sample_pdf() -> bytes:
    doc = fitz.open()
    p1 = doc.new_page(width=400, height=600)
    p1.insert_text((50, 100), "SECRET_TOKEN_123", fontsize=16)
    p2 = doc.new_page(width=400, height=600)
    p2.insert_text((50, 100), "PAGE_TWO_TEXT", fontsize=16)
    p3 = doc.new_page(width=400, height=600)
    p3.insert_text((50, 100), "PAGE_THREE_DELETE_ME", fontsize=16)
    raw = doc.tobytes()
    doc.close()
    return raw


def test_health():
    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok"}


def test_font_weight_detection():
    assert _infer_font_weight("Helvetica", 0) == 400
    assert _infer_font_weight("SourceSans-550", 0) == 550
    assert _infer_font_weight("SourceSans-Weight650", 0) == 650
    assert _infer_font_weight("SourceSans-950", 0) == 950
    assert _infer_font_weight("SourceSans-Thin", 0) == 100
    assert _infer_font_weight("SourceSans-ExtraLight", 0) == 200
    assert _infer_font_weight("SourceSans-Light", 0) == 300
    assert _infer_font_weight("SourceSans-SemiLight", 0) == 350
    assert _infer_font_weight("Helvetica-Bold", 0) == 700
    assert _infer_font_weight("SourceSans-Semibold", 0) == 600
    assert _infer_font_weight("SourceSans-DemiBold", 0) == 600
    assert _infer_font_weight("SourceSans-Medium", 0) == 500
    assert _infer_font_weight("SourceSans-ExtraBold", 0) == 800
    assert _infer_font_weight("SourceSans-Heavy", 0) == 800
    assert _infer_font_weight("SourceSans-Black", 0) == 900
    assert _classify_font("SourceSans-Semibold", 0) == ("sans", True, False)
    assert _classify_font("TimesNewRoman-Bold", 0) == ("serif", True, False)
    assert _classify_font("Baskerville-SemiBold", 0) == ("serif", True, False)
    assert _classify_font("Courier-Bold", 0) == ("mono", True, False)
    assert _classify_font("SourceCodePro-Bold", 0) == ("mono", True, False)
    assert _classify_font("DejaVuSans", 4) == ("sans", False, False)


@pytest.mark.parametrize("path", ["/", "/index.html"])
def test_frontend_served(path):
    res = client.get(path)
    assert res.status_code == 200
    assert "PDF Editor" in res.text
    assert res.headers["cache-control"] == "no-store"
    for name in ("styles.css", "studio.css", "app.js"):
        asset = client.get(f"/{name}")
        assert asset.status_code == 200
        digest = sha256(asset.content).hexdigest()[:16]
        assert f'"/{name}?v={digest}"' in res.text


def test_pdf_info():
    raw = make_sample_pdf()
    res = client.post("/api/pdf/info", files={"file": ("sample.pdf", raw, "application/pdf")})
    assert res.status_code == 200
    data = res.json()
    assert data["page_count"] == 3
    assert data["pages"][0]["width"] == 400.0


def test_add_blank_page_without_other_edits():
    res = client.post(
        "/api/pdf/apply", files={"file": ("sample.pdf", make_sample_pdf(), "application/pdf")},
        data={"operations": json.dumps({"blank_pages": [{"width": 600, "height": 400}]})},
    )
    assert res.status_code == 200
    with fitz.open(stream=res.content) as doc:
        assert len(doc) == 4
        assert doc[-1].rect == fitz.Rect(0, 0, 600, 400)
        assert not doc[-1].get_text()


def test_edit_insert_reorder_and_remove_pages():
    ops = {
        "blank_pages": [{"width": 300, "height": 500}, {"width": 600, "height": 400}],
        "page_order": [1, 3, 4, 0, 2],
        "pages": [{"page_index": 2, "delete": True}, {"page_index": 4, "delete": True}],
        "texts": [{"page_index": 3, "x": .1, "y": .1, "width": .8, "text": "New page"}],
    }
    res = client.post(
        "/api/pdf/apply", files={"file": ("sample.pdf", make_sample_pdf(), "application/pdf")},
        data={"operations": json.dumps(ops)},
    )
    assert res.status_code == 200
    with fitz.open(stream=res.content) as doc:
        assert [p.get_text().strip() for p in doc] == ["PAGE_TWO_TEXT", "New page", "SECRET_TOKEN_123"]
        assert doc[1].rect == fitz.Rect(0, 0, 300, 500)


def test_remove_all_pages_is_rejected():
    res = client.post(
        "/api/pdf/apply", files={"file": ("sample.pdf", make_sample_pdf(), "application/pdf")},
        data={"operations": json.dumps({"page_order": []})},
    )
    assert res.status_code == 400
    assert "zero remaining pages" in res.json()["detail"]


def test_apply_all_edit_operations():
    raw = make_sample_pdf()
    operations = {
        "page_order": [1, 0, 2],
        "pages": [
            {"page_index": 0, "rotate_delta": 90, "delete": False},
            {"page_index": 2, "rotate_delta": 0, "delete": True},
        ],
        "texts": [
            {
                "page_index": 1,
                "x": 0.1,
                "y": 0.3,
                "width": 0.5,
                "height": 0.1,
                "text": "ADDED_NOTE",
                "font_size": 14,
                "color": "#2563eb",
            }
        ],
        "draws": [
            {
                "page_index": 1,
                "points": [[0.1, 0.5], [0.4, 0.5], [0.5, 0.6]],
                "color": "#ef4444",
                "stroke_width": 3.0,
                "is_highlight": False,
            }
        ],
        "shapes": [
            {
                "page_index": 1,
                "shape": "arrow",
                "x": 0.2,
                "y": 0.6,
                "width": 0.3,
                "height": 0.1,
                "stroke_color": "#10b981",
                "stroke_width": 2.5,
            }
        ],
        "images": [
            {
                "page_index": 1,
                "x": 0.5,
                "y": 0.7,
                "width": 0.2,
                "height": 0.1,
                "data_url": TINY_PNG_DATA_URL,
            }
        ],
        "redactions": [
            {
                "page_index": 0,
                "x": 0.05,
                "y": 0.1,
                "width": 0.7,
                "height": 0.15,
                "fill_color": "#000000",
            }
        ],
    }

    res = client.post(
        "/api/pdf/apply",
        files={"file": ("sample.pdf", raw, "application/pdf")},
        data={"operations": json.dumps(operations)},
    )
    assert res.status_code == 200
    assert res.headers["content-type"] == "application/pdf"

    out_doc = fitz.open(stream=res.content, filetype="pdf")
    try:
        # Page 2 deleted, page_order [1, 0] -> 2 pages total
        assert len(out_doc) == 2
        # First page in output is original page 1 (has PAGE_TWO_TEXT + ADDED_NOTE)
        p0_text = out_doc[0].get_text()
        assert "PAGE_TWO_TEXT" in p0_text
        assert "ADDED_NOTE" in p0_text
        # Second page in output is original page 0 (rotated 90° and SECRET_TOKEN_123 redacted!)
        assert out_doc[1].rotation == 90
        p1_text = out_doc[1].get_text()
        assert "SECRET_TOKEN_123" not in p1_text
    finally:
        out_doc.close()


def test_extract_and_replace_existing_text():
    raw = make_sample_pdf()
    info_res = client.post(
        "/api/pdf/text-blocks",
        files={"file": ("sample.pdf", raw, "application/pdf")},
    )
    assert info_res.status_code == 200
    lines = info_res.json()["pages"][0]["lines"]
    target = next(ln for ln in lines if "SECRET_TOKEN_123" in ln["text"])

    operations = {
        "text_replacements": [
            {
                "page_index": 0,
                "orig_x": target["x"],
                "orig_y": target["y"],
                "orig_width": target["width"],
                "orig_height": target["height"],
                "x": target["x"],
                "y": target["y"],
                "width": max(target["width"], 0.4),
                "height": max(target["height"], 0.06),
                "new_text": "UPDATED_PUBLIC_TEXT",
                "font_size": target["font_size"],
                "color": "#111827",
            }
        ]
    }
    res = client.post(
        "/api/pdf/apply",
        files={"file": ("sample.pdf", raw, "application/pdf")},
        data={"operations": json.dumps(operations)},
    )
    assert res.status_code == 200
    out_doc = fitz.open(stream=res.content, filetype="pdf")
    try:
        page0_text = out_doc[0].get_text()
        assert "SECRET_TOKEN_123" not in page0_text
        assert "UPDATED_PUBLIC_TEXT" in page0_text
    finally:
        out_doc.close()


def test_native_text_markups():
    raw = make_sample_pdf()
    operations = {
        "text_markups": [
            {
                "page_index": 0,
                "kind": "highlight",
                "rects": [{"x": 0.1, "y": 0.14, "width": 0.4, "height": 0.04}],
                "color": "#ffd54f",
                "opacity": 0.5,
            },
            {
                "page_index": 1,
                "kind": "underline",
                "rects": [{"x": 0.1, "y": 0.14, "width": 0.4, "height": 0.04}],
                "color": "#2563eb",
                "opacity": 1.0,
            },
        ]
    }
    res = client.post(
        "/api/pdf/apply",
        files={"file": ("sample.pdf", raw, "application/pdf")},
        data={"operations": json.dumps(operations)},
    )
    assert res.status_code == 200
    out_doc = fitz.open(stream=res.content, filetype="pdf")
    try:
        p0_types = [a.type[1] for a in out_doc[0].annots()]
        p1_types = [a.type[1] for a in out_doc[1].annots()]
        assert p0_types == ["Highlight"]
        assert p1_types == ["Underline"]
    finally:
        out_doc.close()


def test_render_clean_page_png():
    raw = make_sample_pdf()
    res = client.post(
        "/api/pdf/render-clean-page",
        files={"file": ("sample.pdf", raw, "application/pdf")},
        data={
            "payload": json.dumps(
                {
                    "page_index": 0,
                    "rotation_delta": 0,
                    "scale": 1.35,
                    "rects": [{"x": 0.1, "y": 0.1, "width": 0.6, "height": 0.15}],
                }
            )
        },
    )
    assert res.status_code == 200
    assert res.headers["content-type"] == "image/png"
    assert res.content[:4] == b"\x89PNG"


def test_mixed_font_spans_keep_family_weight_and_color():
    doc = fitz.open()
    page = doc.new_page(width=400, height=200)
    page.insert_text((30, 60), "Regular ", fontsize=14, fontname="helv", color=(1, 0, 0))
    page.insert_text((95, 60), "SemiBold", fontsize=14, fontname="hebo", color=(0, 0, 1))
    raw = doc.tobytes()
    doc.close()

    res = client.post(
        "/api/pdf/text-blocks",
        files={"file": ("mixed.pdf", raw, "application/pdf")},
    )
    assert res.status_code == 200
    runs = [run for line in res.json()["pages"][0]["lines"] for run in line["runs"]]
    assert len(runs) >= 2

    regular = next(run for run in runs if "Regular" in run["text"])
    bold = next(run for run in runs if "SemiBold" in run["text"])
    assert regular["font_family"] == "sans"
    assert regular["font_weight"] == 400
    assert regular["color"] == "#ff0000"
    assert bold["font_family"] == "sans"
    assert bold["font_weight"] == 700
    assert bold["bold"] is True
    assert bold["color"] == "#0000ff"


def test_edited_mixed_runs_keep_exact_family_weight_and_color():
    with fitz.open() as doc:
        doc.new_page(width=400, height=200)
        raw = doc.tobytes()

    operations = {
        "text_replacements": [
            {
                "page_index": 0,
                "orig_x": 0.1,
                "orig_y": 0.1,
                "orig_width": 0.2,
                "orig_height": 0.08,
                "x": 0.1,
                "y": 0.1,
                "width": 0.8,
                "height": 0.2,
                "new_text": "Medium SemiBold ExtraBold Black",
                "runs": [
                    {"text": "Medium ", "font_size": 12, "font_family": "sans", "font_weight": 500, "bold": False, "color": "#111827"},
                    {"text": "SemiBold ", "font_size": 12, "font_family": "serif", "font_weight": 600, "bold": True, "color": "#2563eb"},
                    {"text": "ExtraBold ", "font_size": 12, "font_family": "mono", "font_weight": 800, "bold": True, "color": "#16a34a"},
                    {"text": "Black", "font_size": 12, "font_family": "sans", "font_weight": 950, "bold": True, "color": "#e5322d"},
                ],
            }
        ]
    }

    res = client.post(
        "/api/pdf/apply",
        files={"file": ("weights.pdf", raw, "application/pdf")},
        data={"operations": json.dumps(operations)},
    )
    assert res.status_code == 200
    with fitz.open(stream=res.content) as out_doc:
        text = out_doc[0].get_text()
        assert "Medium" in text
        assert "SemiBold" in text
        assert "ExtraBold" in text
        assert "Black" in text
        spans = [
            span
            for block in out_doc[0].get_text("dict")["blocks"]
            for line in block.get("lines", [])
            for span in line.get("spans", [])
        ]
        styled = {span["text"].strip(): span for span in spans}
        assert "NimbusSans" in styled["Medium"]["font"]
        assert "NimbusRoman" in styled["SemiBold"]["font"]
        assert "NimbusMonoPS" in styled["ExtraBold"]["font"]
        assert not styled["Medium"]["flags"] & 16
        assert styled["SemiBold"]["flags"] & 16
        assert styled["ExtraBold"]["flags"] & 16
        assert styled["Black"]["flags"] & 16
        assert styled["Medium"]["color"] == int("111827", 16)
        assert styled["SemiBold"]["color"] == int("2563eb", 16)
        assert styled["ExtraBold"]["color"] == int("16a34a", 16)
        assert styled["Black"]["color"] == int("e5322d", 16)


def test_rich_runs_per_word_formatting():
    doc = fitz.open()
    p = doc.new_page(width=400, height=200)
    p.insert_text((30, 60), "Job Title: ", fontsize=14, color=(0, 0, 0))
    p.insert_text((110, 60), "SEO Specialist", fontsize=14, color=(0.5, 0.0, 0.5))
    raw = doc.tobytes()
    doc.close()

    info = client.post("/api/pdf/text-blocks", files={"file": ("rich.pdf", raw, "application/pdf")})
    assert info.status_code == 200
    lines = info.json()["pages"][0]["lines"]
    assert any("runs" in ln and len(ln["runs"]) >= 1 for ln in lines)
    extracted_runs = [run for ln in lines for run in ln["runs"]]
    assert all("font_weight" in run for run in extracted_runs)

    operations = {
        "texts": [
            {
                "page_index": 0,
                "x": 0.1,
                "y": 0.5,
                "width": 0.7,
                "height": 0.2,
                "text": "Normal BoldWord",
                "runs": [
                    {"text": "Normal ", "font_size": 12, "color": "#111827", "bold": False},
                    {"text": "BoldWord", "font_size": 12, "color": "#ff0000", "bold": True, "italic": True, "underline": True},
                ],
            }
        ]
    }
    res = client.post(
        "/api/pdf/apply",
        files={"file": ("rich.pdf", raw, "application/pdf")},
        data={"operations": json.dumps(operations)},
    )
    assert res.status_code == 200
    out_doc = fitz.open(stream=res.content, filetype="pdf")
    try:
        txt = out_doc[0].get_text()
        assert "Normal" in txt
        assert "BoldWord" in txt
    finally:
        out_doc.close()


def test_text_replacement_preserves_colored_background():
    with fitz.open() as doc:
        page = doc.new_page(width=300, height=200)
        page.insert_text((40, 80), "Original", fontsize=18, render_mode=3)
        box = page.search_for("Original")[0]
        page.draw_rect(box, color=None, fill=(1, 0.8, 0))
        page.insert_text((40, 80), "Original", fontsize=18)
        raw = doc.tobytes()
        sample = (int(box.x0 + 2), int(box.y1 - 2))
        original_color = page.get_pixmap().pixel(*sample)

    assert original_color == (255, 204, 0)
    region = dict(x=box.x0 / 300, y=box.y0 / 200, width=box.width / 300, height=box.height / 200)
    files = {"file": ("color.pdf", raw, "application/pdf")}
    preview = client.post("/api/pdf/render-clean-page", files=files, data={
        "payload": json.dumps(dict(page_index=0, scale=1, rects=[region]))
    })
    assert preview.status_code == 200
    assert fitz.Pixmap(preview.content).pixel(*sample) == original_color

    replacement = dict(page_index=0, new_text="Edited", font_size=18, **region)
    replacement.update({"orig_" + key: value for key, value in region.items()})
    export = client.post("/api/pdf/apply", files=files, data={
        "operations": json.dumps({"text_replacements": [replacement]})
    })
    assert export.status_code == 200
    with fitz.open(stream=export.content) as doc:
        assert doc[0].get_pixmap().pixel(*sample) == original_color
        assert doc[0].get_text().strip() == "Edited"


def test_text_background_color():
    with fitz.open() as doc:
        doc.new_page(width=300, height=200)
        raw = doc.tobytes()

    files = {"file": ("bg.pdf", raw, "application/pdf")}
    ops = {
        "texts": [
            {
                "page_index": 0,
                "x": 0.1,
                "y": 0.2,
                "width": 0.4,
                "height": 0.1,
                "text": "BoxBg",
                "font_size": 14,
                "color": "#111827",
                "bg_color": "#fef08a",
            },
            {
                "page_index": 0,
                "x": 0.1,
                "y": 0.5,
                "width": 0.5,
                "height": 0.1,
                "text": "RunBg",
                "runs": [
                    {
                        "text": "RunBg",
                        "font_size": 14,
                        "color": "#111827",
                        "bg_color": "#bfdbfe",
                    }
                ],
                "font_size": 14,
                "color": "#111827",
            },
        ]
    }
    res = client.post("/api/pdf/apply", files=files, data={"operations": json.dumps(ops)})
    assert res.status_code == 200
    with fitz.open(stream=res.content) as out_doc:
        page = out_doc[0]
        pix = page.get_pixmap()
        # Top-right corner of the first box (30..150, 40..68) has yellow background #fef08a -> (254, 240, 138)
        assert pix.pixel(145, 45) == (254, 240, 138)
        # Second box text has blue run background #bfdbfe -> (191, 219, 254)
        assert (191, 219, 254) in [pix.pixel(x, 108) for x in range(30, 90)]
        txt = page.get_text()
        assert "BoxBg" in txt
        assert "RunBg" in txt


def test_numeric_font_weight():
    with fitz.open() as doc:
        doc.new_page(width=300, height=200)
        raw = doc.tobytes()

    files = {"file": ("weight.pdf", raw, "application/pdf")}
    ops = {
        "texts": [
            {
                "page_index": 0,
                "x": 0.1,
                "y": 0.2,
                "width": 0.5,
                "height": 0.1,
                "text": "SemiBold",
                "runs": [
                    {
                        "text": "SemiBold",
                        "font_size": 14,
                        "font_weight": 600,
                        "bold": True,
                        "color": "#111827",
                    }
                ],
                "font_size": 14,
                "font_weight": 600,
                "bold": True,
            },
            {
                "page_index": 0,
                "x": 0.1,
                "y": 0.5,
                "width": 0.5,
                "height": 0.1,
                "text": "ExtraBold",
                "font_size": 14,
                "font_weight": 800,
                "bold": False,
                "color": "#111827",
            },
        ]
    }
    res = client.post("/api/pdf/apply", files=files, data={"operations": json.dumps(ops)})
    assert res.status_code == 200
    with fitz.open(stream=res.content) as out_doc:
        txt = out_doc[0].get_text()
        assert "SemiBold" in txt
        assert "ExtraBold" in txt
        # Verify ExtraBold (font_weight=800, bold=False) used a bold Base14 font
        spans = [
            s
            for b in out_doc[0].get_text("dict")["blocks"]
            for l in b.get("lines", [])
            for s in l.get("spans", [])
            if "ExtraBold" in s.get("text", "")
        ]
        assert spans and "Bold" in spans[0]["font"]


def test_extract_paragraphs_centered_and_indented():
    with fitz.open() as doc:
        page = doc.new_page(width=400, height=300)
        # Indented first line + regular second line
        page.insert_text((70, 50), "First indented line of paragraph", fontsize=12)
        page.insert_text((45, 68), "Second line aligned to left margin", fontsize=12)
        # Centered two-line paragraph with different line color
        page.insert_text((130, 140), "Centered heading line", fontsize=12, color=(0, 0, 1))
        page.insert_text((110, 158), "Wider centered second line here", fontsize=12, color=(0, 0, 0))
        raw = doc.tobytes()

    files = {"file": ("para.pdf", raw, "application/pdf")}
    res = client.post("/api/pdf/text-blocks", files=files)
    assert res.status_code == 200
    lines = res.json()["pages"][0]["lines"]
    assert len(lines) == 2
    assert "First indented line" in lines[0]["text"]
    assert "Second line aligned" in lines[0]["text"]
    assert "Centered heading line" in lines[1]["text"]
    assert "Wider centered second line" in lines[1]["text"]
    assert lines[1]["text"] == "Centered heading line\nWider centered second line here"
    assert "".join(run["text"] for run in lines[1]["runs"]) == lines[1]["text"]
    assert lines[1]["runs"][0]["color"] == "#0000ff"
    assert lines[1]["runs"][-1]["color"] == "#000000"


@pytest.mark.parametrize("weight,text", [(600, "AA"), (900, "AhAxA")])
def test_type3_edit_uses_source_outline_and_color(weight, text):
    from backend.models import EditRequest
    from backend.pdf_service import apply_edits, extract_text_lines

    doc = fitz.open()
    page = doc.new_page(width=200, height=200)

    def obj(value, data=None):
        ref = doc.get_new_xref()
        doc.update_object(ref, value)
        if data is not None:
            doc.update_stream(ref, data)
        return ref

    glyph = obj("<<>>", b"600 0 0 0 600 700 d1\n0 0 m\n300 700 l\n600 0 l\nh\nf")
    cmap = obj("<<>>", b"begincmap\n1 begincodespacerange\n<00><FF>\nendcodespacerange\n"
                        b"1 beginbfchar\n<41><0041>\nendbfchar\nendcmap")
    desc = obj(f"<< /Type /FontDescriptor /FontName /Sample /FontFamily (Sample Sans) /FontWeight {weight} >>")
    face = obj(f"<< /Type /Font /Subtype /Type3 /FontMatrix [.001 0 0 .001 0 0] "
               f"/FontBBox [0 0 600 700] /CharProcs << /A {glyph} 0 R >> "
               f"/Encoding << /Type /Encoding /Differences [65 /A] >> /Widths [600] "
               f"/FirstChar 65 /LastChar 65 /ToUnicode {cmap} 0 R /FontDescriptor {desc} 0 R >>")
    doc.xref_set_key(page.xref, "Resources", f"<< /Font << /Source {face} 0 R >> >>")
    page.set_contents(obj("<<>>", b"BT 0 .4 .2 rg /Source 18 Tf 1 0 0 1 25 140 Tm (A) Tj ET"))
    raw = doc.tobytes()
    data = extract_text_lines(raw)
    line = data["pages"][0]["lines"][0]
    run, = line["runs"]
    alias = data["font_aliases"][run["source_font"]]
    assert data["fonts"][alias]
    assert run["color"] == "#006633"
    edit = dict(page_index=0, x=.1, y=.2, width=.7, height=.3, new_text=text,
                runs=[dict(run, text=text)], **{"orig_" + k: line[k] for k in ("x", "y", "width", "height")})
    with fitz.open(stream=apply_edits(raw, EditRequest(text_replacements=[edit]))) as out:
        spans = out[0].get_text("dict")["blocks"][0]["lines"][0]["spans"]
        assert "".join(s["text"] for s in spans) == text
        for span in spans:
            assert (span["size"], span["color"]) == (18, 0x006633)
        fallback = ("NotoSans-Black" if Path("/usr/share/fonts/truetype/noto/NotoSans-Black.ttf").is_file()
                    else "NimbusSans-Bold")
        assert [s["font"] for s in spans for _ in s["text"]] == [
            alias if char == "A" else fallback for char in text
        ]


def test_text_edit_retains_different_opacities_with_the_same_rgb():
    from backend.models import EditRequest
    from backend.pdf_service import apply_edits, extract_text_lines

    with fitz.open() as doc:
        page = doc.new_page()
        for x, text, alpha in [(30, "Muted", 148), (100, "Bright", 255)]:
            page.insert_text((x, 50), text, color=(1, 1, 1), fill_opacity=alpha / 255)
        raw = doc.tobytes()

    runs = [run for line in extract_text_lines(raw)["pages"][0]["lines"] for run in line["runs"]]
    assert [run["alpha"] for run in runs] == [148, 255]
    runs[0]["text"] = "Edited "
    edit = dict(page_index=0, orig_x=0, orig_y=0, orig_width=.5, orig_height=.1,
                x=.1, y=.1, width=.6, height=.1, new_text="Edited Bright", runs=runs)
    with fitz.open(stream=apply_edits(raw, EditRequest(text_replacements=[edit]))) as doc:
        spans = [s for b in doc[0].get_text("dict")["blocks"] for l in b["lines"] for s in l["spans"]]
        assert [(s["text"].strip(), s["color"], s["alpha"]) for s in spans] == [
            ("Edited", 0xffffff, 148), ("Bright", 0xffffff, 255)]


def test_source_paragraph_leading_survives_an_appended_line():
    from backend.models import EditRequest
    from backend.pdf_service import apply_edits, extract_text_lines

    with fitz.open() as doc:
        page = doc.new_page(width=300, height=300)
        for i, text in enumerate(("First line", "Next line", "Third line")):
            page.insert_text((30, 50 + 20 * i), text, fontsize=12)
        raw = doc.tobytes()
    group, = extract_text_lines(raw)["pages"][0]["lines"]
    assert abs(group["line_height"] * 12 - 20) < .001
    runs = [*group["runs"], dict(group["runs"][-1], text="\nNew line")]
    operation = dict(page_index=0, new_text=group["text"] + "\nNew line", runs=runs,
                     **{k: group[k] for k in ("x", "y", "width", "height", "font_size", "line_height")},
                     **{"orig_" + k: group[k] for k in ("x", "y", "width", "height")})
    with fitz.open(stream=apply_edits(raw, EditRequest(text_replacements=[operation]))) as doc:
        lines = [l for b in doc[0].get_text("dict")["blocks"] for l in b.get("lines", [])]
        assert len(lines) == 4
        origins = [l["spans"][0]["origin"][1] for l in lines]
        assert all(abs(b - a - 20) < .01 for a, b in zip(origins, origins[1:]))


def test_redact_one_search_match_on_rotated_page_with_label():
    with fitz.open() as doc:
        page = doc.new_page(width=400, height=600)
        page.insert_text((45, 80), "Code 12345, keep 98765, code 12345.")
        page.set_rotation(90)
        pdf = doc.tobytes()

    files = {"file": ("codes.pdf", pdf, "application/pdf")}
    result = client.post("/api/pdf/redaction-matches", files=files, data={"query": "12345"})
    assert result.status_code == 200
    first, second = result.json()["matches"]
    assert first["pageIndex"] == second["pageIndex"] == 0
    box = {key: first[key] for key in ("x", "y", "width", "height")}
    operations = {"redactions": [{"page_index": 0, **box, "label": "PRIVATE"}]}
    response = client.post("/api/pdf/apply", files=files, data={"operations": json.dumps(operations)})
    assert response.status_code == 200
    with fitz.open(stream=response.content, filetype="pdf") as edited:
        text = edited[0].get_text()
        assert text.count("12345") == 1
        assert "98765" in text and "PRIVATE" in text


def test_apply_large_image_operations_file():
    pixels = random.Random(42).randbytes(600 * 600 * 3)
    png = fitz.Pixmap(fitz.csRGB, 600, 600, pixels, False).tobytes("png")
    image = {
        "page_index": 0, "x": 0.1, "y": 0.1, "width": 0.5, "height": 0.5,
        "data_url": "data:image/png;base64," + base64.b64encode(png).decode("ascii"),
    }
    payload = json.dumps({"images": [image]}).encode()
    assert len(payload) > 1024 * 1024
    response = client.post("/api/pdf/apply", files={
        "file": ("sample.pdf", make_sample_pdf(), "application/pdf"),
        "operations": ("operations.json", payload, "application/json"),
    })
    assert response.status_code == 200
    with fitz.open(stream=response.content, filetype="pdf") as edited:
        assert edited[0].get_image_info()[0]["width"] == 600


def test_duplicate_page_can_be_edited_independently():
    operations = {
        "blank_pages": [{"source_page": 0, "width": 400, "height": 300}],
        "page_order": [0, 3, 1, 2],
        "texts": [{"page_index": 3, "x": .1, "y": .6, "width": .8, "text": "Copy only"}],
    }
    res = client.post(
        "/api/pdf/apply", files={"file": ("sample.pdf", make_sample_pdf(), "application/pdf")},
        data={"operations": json.dumps(operations)},
    )
    assert res.status_code == 200
    with fitz.open(stream=res.content) as doc:
        assert len(doc) == 4
        assert doc[0].get_text().strip() == "SECRET_TOKEN_123"
        assert doc[1].get_text().splitlines() == ["SECRET_TOKEN_123", "Copy only"]
        assert doc[1].rect == doc[0].rect


@pytest.mark.parametrize(("rotation", "delta", "expected"), [
    (0, 0, (100, 220, 400, 460)),
    (0, 90, (150, 280, 350, 640)),
    (90, 0, (150, 280, 350, 640)),
    (90, 90, (200, 340, 500, 580)),
    (270, 0, (250, 160, 450, 520)),
])
def test_crop_uses_displayed_coordinates_on_pre_cropped_page(rotation, delta, expected):
    with fitz.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.set_cropbox(fitz.Rect(50, 100, 550, 700))
        page.set_rotation(rotation)
        raw = doc.tobytes()

    operations = {"pages": [{"page_index": 0, "rotate_delta": delta,
                             "crop": {"x": .1, "y": .2, "width": .6, "height": .4}}]}
    result = client.post(
        "/api/pdf/apply", files={"file": ("sample.pdf", raw, "application/pdf")},
        data={"operations": json.dumps(operations)},
    )
    assert result.status_code == 200, result.text
    with fitz.open(stream=result.content) as saved:
        assert tuple(saved[0].cropbox) == pytest.approx(expected)
        assert saved[0].rotation == (rotation + delta) % 360


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
def test_watermark_uses_final_crop_and_rotation_and_preserves_text(rotation):
    operations = {
        "page_order": [1, 0],
        "pages": [{"page_index": 0, "rotate_delta": rotation,
                   "crop": {"x": .1, "y": .05, "width": .8, "height": .9}}],
        "watermarks": [{"data_url": TINY_PNG_DATA_URL, "placements": [
            {"page_index": 0, "x": x, "y": .3, "width": .2, "height": .1}
            for x in (.1, .5)
        ]}],
    }
    response = client.post("/api/pdf/apply", files={"file": ("sample.pdf", make_sample_pdf())},
                           data={"operations": json.dumps(operations)})
    assert response.status_code == 200, response.text[:200]
    with fitz.open(stream=response.content, filetype="pdf") as doc:
        assert len(doc) == 2 and not doc[0].get_images()
        page = doc[1]
        assert page.rotation == rotation and "SECRET_TOKEN_123" in page.get_text()
        placements = page.get_image_info(xrefs=True)
        assert len(placements) == 2 and placements[0]["xref"] == placements[1]["xref"]
        for img, x in zip(placements, (.1, .5)):
            displayed = fitz.Rect(img["bbox"]) * page.rotation_matrix
            w, h = page.rect.width, page.rect.height
            assert tuple(displayed) == pytest.approx((w*x, h*.3, w*(x+.2), h*.4), abs=.01)


def test_notes_and_markups_reopen_edit_and_delete_on_duplicate():
    from backend.models import EditRequest
    from backend.pdf_service import apply_edits, extract_text_lines

    raw = make_sample_pdf()
    note = dict(page_index=0, x=.4, y=.5, content="পরীক্ষা", author="Alex", color="#ed2029")
    marks = [dict(page_index=0, kind=kind, rects=[dict(x=.1, y=.15, width=.35, height=.04)],
                  content="Review", author="Alex", opacity=.65)
             for kind in ("highlight", "underline", "strikeout", "squiggly")]
    saved = apply_edits(raw, EditRequest(notes=[note], text_markups=marks))
    entries = extract_text_lines(saved)["pages"][0]["annotations"]
    assert [entry["kind"] for entry in entries] == ["highlight", "underline", "strikeout", "squiggly", "text"]
    assert entries[-1]["content"] == "পরীক্ষা" and entries[-1]["color"] == "#ed2029"
    assert all(entry["author"] == "Alex" for entry in entries)
    edits = [dict(page_index=3, index=0, delete=True),
             dict(page_index=3, index=4, content="Revised", author="Sam", color="#2563eb")]
    revised = apply_edits(saved, EditRequest(blank_pages=[dict(source_page=0, width=400, height=600)],
                                             annotation_changes=edits, page_order=[3, 0]))
    copy, original = extract_text_lines(revised)["pages"]
    assert len(copy["annotations"]) == 4
    assert copy["annotations"][-1]["content"] == "Revised"
    assert copy["annotations"][-1]["author"] == "Sam"
    assert original["annotations"] == entries
