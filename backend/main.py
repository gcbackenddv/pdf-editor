from hashlib import sha256
from pathlib import Path
import re

from fastapi import Body, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError

from backend.background import foreground_mask
from backend.pdf_images import extract_image_png
from backend.models import CleanPageRequest, EditRequest
from backend.pdf_service import apply_edits, find_redaction_matches, extract_text_lines, inspect_pdf, render_clean_page_png

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"

app = FastAPI(title="PDF Editor API", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/pdf/info")
def pdf_info(file: UploadFile = File(...)) -> dict:
    raw = file.file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty PDF file.")
    try:
        return inspect_pdf(raw)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid PDF: {exc}") from exc


@app.post("/api/pdf/text-blocks")
def pdf_text_blocks(file: UploadFile = File(...), group_paragraphs: bool = True) -> dict:
    raw = file.file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty PDF file.")
    try:
        return extract_text_lines(raw, group_paragraphs=group_paragraphs)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid PDF: {exc}") from exc


@app.post("/api/pdf/redaction-matches")
def redaction_matches(file: UploadFile = File(...), query: str = Form(..., min_length=1, max_length=256)) -> dict:
    try:
        return {"matches": find_redaction_matches(file.file.read(), query)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/image/foreground")
def image_foreground(rgb: bytes = Body(media_type="application/octet-stream")) -> Response:
    try:
        mask = foreground_mask(rgb)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if mask is None:
        return Response(status_code=204)
    return Response(content=mask, media_type="application/octet-stream")


@app.post("/api/pdf/image")
def pdf_image(
    file: UploadFile = File(...),
    page_index: int = Form(..., ge=0),
    image_index: int = Form(..., ge=0),
) -> Response:
    try:
        image = extract_image_png(file.file.read(), page_index, image_index)
        return Response(content=image, media_type="image/png")
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/pdf/render-clean-page")
def pdf_render_clean_page(
    file: UploadFile = File(...),
    payload: str = Form(...),
) -> Response:
    raw = file.file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty PDF file.")
    try:
        req = CleanPageRequest.model_validate_json(payload)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors()) from exc

    try:
        png_bytes = render_clean_page_png(
            raw,
            page_index=req.page_index,
            rects=req.rects,
            image_indexes=req.remove_images,
            rotation_delta=req.rotation_delta,
            scale=req.scale,
        )
        return Response(content=png_bytes, media_type="image/png")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to render page: {exc}") from exc


@app.post("/api/pdf/apply")
def pdf_apply(
    file: UploadFile = File(...),
    operations: UploadFile | str = File(...),
) -> Response:
    raw = file.file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty PDF file.")

    try:
        payload = operations if isinstance(operations, str) else operations.file.read()
        edit_req = EditRequest.model_validate_json(payload)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors()) from exc

    try:
        output_bytes = apply_edits(raw, edit_req)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to process PDF: {exc}") from exc

    filename = Path(file.filename or "document.pdf").stem + "_edited.pdf"
    return Response(
        content=output_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


if FRONTEND_DIR.exists():
    @app.get("/", include_in_schema=False)
    @app.get("/index.html", include_in_schema=False)
    def editor_page() -> HTMLResponse:
        # Keep markup and its styles/scripts in sync even during local edits.
        def versioned(match: re.Match) -> str:
            name = match[1]
            digest = sha256((FRONTEND_DIR / name).read_bytes()).hexdigest()[:16]
            return f"/{name}?v={digest}"

        html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
        html = re.sub(r"/(styles\.css|studio\.css|app\.js)\?v=\d+", versioned, html)
        return HTMLResponse(html, headers={"Cache-Control": "no-store"})

    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
