"""Compute a U²-Net foreground mask for a fixed-size RGB thumbnail."""

from functools import cache
from pathlib import Path
from threading import Lock

import numpy as np

SIZE = 320
_inference = Lock()


@cache
def _session():
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    return ort.InferenceSession(
        str(Path(__file__).parent / "assets" / "u2netp.onnx"),
        sess_options=options, providers=["CPUExecutionProvider"],
    )


def foreground_mask(rgb: bytes) -> bytes | None:
    if len(rgb) != SIZE * SIZE * 3:
        raise ValueError("Expected a 320 by 320 RGB thumbnail")
    pixels = np.frombuffer(rgb, dtype=np.uint8).reshape(SIZE, SIZE, 3)
    if np.ptp(pixels, axis=(0, 1)).max() < 8:
        return None
    data = pixels.astype(np.float32) / max(1, int(pixels.max()))
    data -= (0.485, 0.456, 0.406)
    data /= (0.229, 0.224, 0.225)
    with _inference:
        model = _session()
        mask = model.run([model.get_outputs()[0].name], {
            model.get_inputs()[0].name: data.transpose(2, 0, 1)[None],
        })[0][0, 0]
    # Avoid amplifying weak predictions into a false cutout.
    if not np.isfinite(mask).all() or np.ptp(mask) < 0.35:
        return None
    alpha = (mask - mask.min()) / np.ptp(mask)
    return (np.clip((alpha - 0.04) / 0.92, 0, 1) * 255).round().astype(np.uint8).tobytes()
