import numpy as np
from fastapi.testclient import TestClient

from backend.main import app

client = TestClient(app)


def post(rgb):
    return client.post("/api/image/foreground", content=rgb,
                       headers={"Content-Type": "application/octet-stream"})


def test_foreground_keeps_subject_and_removes_background():
    pixels = np.full((320, 320, 3), 255, dtype=np.uint8)
    pixels[80:240, 80:240] = [190, 15, 35]
    response = post(pixels.tobytes())
    assert response.status_code == 200
    alpha = np.frombuffer(response.content, dtype=np.uint8).reshape(320, 320)
    assert alpha[160, 160] > 240
    assert alpha[0, 0] < 10
    assert alpha[-1, -1] < 10


def test_foreground_rejects_malformed_and_skips_blank_thumbnails():
    assert post(b"invalid").status_code == 400
    assert post(bytes(320 * 320 * 3)).status_code == 204
