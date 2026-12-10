import base64
import json
import pymupdf as fitz
from fastapi.testclient import TestClient

from backend.main import app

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


def test_frontend_served():
    res = client.get("/")
    assert res.status_code == 200
    assert "PDF Editor" in res.text


def test_pdf_info():
    raw = make_sample_pdf()
    res = client.post("/api/pdf/info", files={"file": ("sample.pdf", raw, "application/pdf")})
    assert res.status_code == 200
    data = res.json()
    assert data["page_count"] == 3
    assert data["pages"][0]["width"] == 400.0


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
