import base64
import json

import pymupdf as fitz
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend.models import EditRequest
from backend.pdf_service import apply_edits


client = TestClient(app)


def picture(color):
    pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 80, 60), False)
    pix.set_rect(pix.irect, color)
    return pix.tobytes("png")


def sample(rotation=0):
    with fitz.open() as doc:
        page = doc.new_page(width=400, height=500)
        page.draw_rect(page.rect, fill=(0, 1, 0))
        xref = page.insert_image((20, 30, 180, 150), stream=picture((255, 0, 0)))
        page.insert_image((200, 30, 360, 150), xref=xref)
        page.insert_text((30, 110), "Text above photo")
        page.set_rotation(rotation)
        page = doc.new_page(width=400, height=500)
        page.insert_image((20, 30, 180, 150), xref=xref)
        return doc.tobytes()


def placement(raw, index=0):
    response = client.post("/api/pdf/text-blocks", files={"file": ("sample.pdf", raw)})
    assert response.status_code == 200, response.text
    return response.json()["pages"][0]["images"][index]


def test_extract_clean_and_remove_one_occurrence():
    raw = sample()
    location = placement(raw, 1)
    assert location["x"] == pytest.approx(0.5)
    assert location["index"] == 1
    files = {"file": ("sample.pdf", raw)}
    response = client.post("/api/pdf/image", files=files, data={"page_index": 0, "image_index": 1})
    assert response.status_code == 200
    pix = fitz.Pixmap(response.content)
    assert (pix.width, pix.height) == (80, 60)
    assert pix.pixel(10, 10) == (255, 0, 0)
    response = client.post("/api/pdf/render-clean-page", files=files, data={
        "payload": json.dumps(dict(page_index=0, remove_images=[0], scale=1))
    })
    assert response.status_code == 200
    assert fitz.Pixmap(response.content).pixel(50, 50) == (0, 255, 0)
    result = apply_edits(raw, EditRequest(image_changes=[dict(page_index=0, image_index=0)]))
    with fitz.open(stream=result, filetype="pdf") as doc:
        assert "Text above photo" in doc[0].get_text()
        assert len(doc[0].get_image_info()) == 1
        assert doc[0].get_pixmap().pixel(50, 50) == (0, 255, 0)
        assert doc[0].get_pixmap().pixel(250, 50) == (255, 0, 0)
        assert doc[1].get_pixmap().pixel(50, 50) == (255, 0, 0)


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
def test_replace_on_rotated_page(rotation):
    raw = sample(rotation)
    box = placement(raw)
    blue = base64.b64encode(picture((0, 0, 255))).decode()
    result = apply_edits(raw, EditRequest(
        image_changes=[dict(page_index=0, image_index=0)],
        images=[dict(page_index=0, data_url=blue, **box)],
    ))
    with fitz.open(stream=result, filetype="pdf") as doc:
        page = doc[0]
        x = int((box["x"] + box["width"] / 2) * page.rect.width)
        y = int((box["y"] + box["height"] / 2) * page.rect.height)
        assert page.get_pixmap().pixel(x, y) == (0, 0, 255)
        assert len(page.get_image_info()) == 2


def test_remove_nested_image_from_one_shared_form():
    with fitz.open(stream=sample(), filetype="pdf") as source, fitz.open() as doc:
        page = doc.new_page(width=800, height=500)
        for x in (0, 400):
            page.show_pdf_page(fitz.Rect(x, 0, x + 400, 500), source, 0)
        raw = doc.tobytes()
    edited = apply_edits(raw, EditRequest(image_changes=[dict(page_index=0, image_index=2)]))
    with fitz.open(stream=edited, filetype="pdf") as doc:
        pix = doc[0].get_pixmap()
        assert pix.pixel(50, 50) == (255, 0, 0)
        assert pix.pixel(450, 50) == (0, 255, 0)
        assert pix.pixel(650, 50) == (255, 0, 0)


def test_reject_unknown_image():
    with pytest.raises(ValueError, match="Invalid image index"):
        apply_edits(sample(), EditRequest(image_changes=[dict(page_index=0, image_index=5)]))


def test_replace_in_place_keeps_text_above_image_and_shared_copies():
    raw = sample()
    replacement = base64.b64encode(picture((0, 0, 255))).decode()
    result = apply_edits(raw, EditRequest(image_changes=[
        dict(page_index=0, image_index=0, data_url=replacement)
    ]))
    with fitz.open(stream=result, filetype="pdf") as doc:
        pix = doc[0].get_pixmap()
        assert pix.pixel(60, 60) == (0, 0, 255)
        assert pix.pixel(210, 60) == (255, 0, 0)
        assert doc[1].get_pixmap().pixel(60, 60) == (255, 0, 0)
        assert any(pix.pixel(x, y)[2] < 100 for x in range(30, 110) for y in range(100, 110))


def test_redaction_applies_to_new_image():
    blue = base64.b64encode(picture((0, 0, 255))).decode()
    result = apply_edits(sample(), EditRequest(
        images=[dict(page_index=0, data_url=blue, x=0, y=0, width=0.5, height=0.5)],
        redactions=[dict(page_index=0, x=0, y=0, width=0.25, height=0.25)],
    ))
    with fitz.open(stream=result, filetype="pdf") as doc:
        pix = doc[0].get_pixmap()
        assert pix.pixel(50, 50) == (0, 0, 0)
        assert pix.pixel(150, 150) == (0, 0, 255)


def test_extract_transparent_picture():
    pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 20, 20), True)
    pix.set_rect(pix.irect, (0, 0, 128, 128))
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_image((0, 0, 20, 20), stream=pix.tobytes("png"))
        raw = doc.tobytes()
    response = client.post("/api/pdf/image", files={"file": ("a.pdf", raw)},
                           data={"page_index": 0, "image_index": 0})
    assert response.status_code == 200
    pixels = fitz.Pixmap(response.content)
    assert pixels.alpha
    assert pixels.pixel(10, 10)[3] == 128


def test_image_index_is_not_a_resource_identifier():
    response = client.post("/api/pdf/image", files={"file": ("a.pdf", sample())},
                           data={"page_index": 0, "image_index": 20})
    assert response.status_code == 400


@pytest.mark.parametrize(("quality", "width"), [("low", 100), ("medium", 200), ("high", 400)])
def test_export_quality_preserves_text_and_scales_large_images(quality, width):
    with fitz.open() as source:
        page = source.new_page()
        page.insert_text((30, 30), "Selectable text")
        pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 400, 400), False)
        pix.set_rect(pix.irect, (50, 100, 200))
        page.insert_image(fitz.Rect(0, 72, 72, 144), pixmap=pix)
        data = source.tobytes()

    result = apply_edits(data, EditRequest(quality=quality))
    if quality == "high":
        assert result == data
    with fitz.open(stream=result, filetype="pdf") as output:
        assert output[0].get_text().strip() == "Selectable text"
        assert output[0].get_image_info()[0]["width"] == pytest.approx(width, abs=1)
