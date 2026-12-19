from typing import Literal
from pydantic import BaseModel, Field, model_validator


FontFamily = Literal[
    "sans", "serif", "mono", "montserrat", "nunito", "raleway", "playfair", "lora",
    "jetbrains", "bengalisans", "bengaliserif",
]


class CropBox(BaseModel):
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    width: float = Field(gt=0.0, le=1.0)
    height: float = Field(gt=0.0, le=1.0)


class BlankPage(BaseModel):
    source_page: int | None = Field(default=None, ge=0)
    width: float = Field(gt=0, allow_inf_nan=False)
    height: float = Field(gt=0, allow_inf_nan=False)


class PageOp(BaseModel):
    page_index: int = Field(ge=0)
    rotate_delta: int = 0
    delete: bool = False
    crop: CropBox | None = None


class TextRun(BaseModel):
    source_font: str | None = None
    text: str
    font_size: float = Field(gt=1.0, le=200.0, default=12.0)
    font_family: FontFamily = "sans"
    bold: bool = False
    font_weight: int | None = Field(ge=100, le=1000, default=None)
    italic: bool = False
    underline: bool = False
    strike: bool = False
    color: str = "#111827"
    alpha: int = Field(default=255, ge=0, le=255)
    bg_color: str | None = None


class TextOp(BaseModel):
    auto_width: bool = False
    font_page: int | None = Field(default=None, ge=0)
    source_box: CropBox | None = None
    source_scale: float = Field(default=1, gt=0, le=1)
    rotation_delta: Literal[0, 90, 180, 270] = 0
    baseline_offset: float | None = Field(default=None, ge=0, le=4)
    line_height: float | None = Field(default=None, ge=0.5, le=4)
    alignment: Literal["left", "center", "right", "justify"] = "left"
    page_index: int = Field(ge=0)
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    width: float = Field(gt=0.0, le=1.0, default=0.3)
    height: float = Field(gt=0.0, le=1.0, default=0.08)
    text: str
    runs: list[TextRun] = Field(default_factory=list)
    font_size: float = Field(gt=1.0, le=200.0, default=16.0)
    font_family: FontFamily = "sans"
    bold: bool = False
    font_weight: int | None = Field(ge=100, le=1000, default=None)
    italic: bool = False
    underline: bool = False
    color: str = "#111827"
    bg_color: str | None = None
    opacity: float = Field(ge=0.05, le=1.0, default=1.0)


class DrawOp(BaseModel):
    angle: float = Field(default=0, ge=0, le=360)
    page_index: int = Field(ge=0)
    points: list[tuple[float, float]] = Field(min_length=2)
    color: str = "#ef4444"
    fill_color: str | None = None
    stroke_width: float = Field(gt=0.2, le=80.0, default=3.0)
    opacity: float = Field(ge=0.05, le=1.0, default=1.0)
    is_highlight: bool = False


class ShapeOp(BaseModel):
    angle: float = Field(default=0, ge=0, le=360)
    rotation: Literal[0, 90, 180, 270] = 0
    page_index: int = Field(ge=0)
    shape: Literal["rect", "rounded_rect", "circle", "line", "triangle", "hexagon", "arrow"]
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    width: float = Field(ge=-1.0, le=1.0)
    height: float = Field(ge=-1.0, le=1.0)
    stroke_color: str | None = "#2563eb"
    fill_color: str | None = None
    stroke_width: float = Field(gt=0.2, le=50.0, default=2.5)
    opacity: float = Field(ge=0.05, le=1.0, default=1.0)

    @model_validator(mode="after")
    def validate_visible_shape(self):
        if self.stroke_color is None and (not self.fill_color or self.shape in ("line", "arrow")):
            raise ValueError("A shape without a stroke requires a visible fill.")
        return self


class ImageChange(BaseModel):
    """Replace one painted image, or remove it when no pixels are supplied."""
    data_url: str | None = None
    page_index: int = Field(ge=0)
    image_index: int = Field(ge=0)


class ImageOp(BaseModel):
    angle: float = Field(default=0, ge=0, le=360)
    rotation: Literal[0, 90, 180, 270] = 0
    page_index: int = Field(ge=0)
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    width: float = Field(gt=0.0, le=1.0)
    height: float = Field(gt=0.0, le=1.0)
    data_url: str


class RedactOp(BaseModel):
    label: str = Field(default="", max_length=120)
    page_index: int = Field(ge=0)
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    width: float = Field(gt=0.0, le=1.0)
    height: float = Field(gt=0.0, le=1.0)
    fill_color: str = "#000000"


class TextReplaceOp(BaseModel):
    baseline_offset: float | None = Field(default=None, ge=0, le=4)
    auto_width: bool = False
    line_height: float | None = Field(default=None, ge=0.5, le=4)
    alignment: Literal["left", "center", "right", "justify"] = "left"
    page_index: int = Field(ge=0)
    orig_x: float = Field(ge=0.0, le=1.0)
    orig_y: float = Field(ge=0.0, le=1.0)
    orig_width: float = Field(gt=0.0, le=1.0)
    orig_height: float = Field(gt=0.0, le=1.0)
    x: float = Field(ge=0.0, le=1.0)
    y: float = Field(ge=0.0, le=1.0)
    width: float = Field(gt=0.0, le=1.0)
    height: float = Field(gt=0.0, le=1.0)
    new_text: str
    runs: list[TextRun] = Field(default_factory=list)
    font_size: float = Field(gt=1.0, le=200.0, default=12.0)
    font_family: FontFamily = "sans"
    bold: bool = False
    font_weight: int | None = Field(ge=100, le=1000, default=None)
    italic: bool = False
    underline: bool = False
    color: str = "#111827"
    bg_color: str | None = None


class WatermarkPlacement(CropBox):
    page_index: int = Field(ge=0)


class WatermarkOp(BaseModel):
    data_url: str
    placements: list[WatermarkPlacement] = Field(min_length=1)


class NoteOp(BaseModel):
    page_index: int = Field(ge=0)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    content: str = Field(min_length=1, max_length=4000)
    author: str = Field(default="", max_length=100)
    color: str = "#f59e0b"


class TextMarkupOp(BaseModel):
    content: str = Field(default="", max_length=4000)
    author: str = Field(default="", max_length=100)
    angle: float = Field(default=0, ge=0, le=360)
    page_index: int = Field(ge=0)
    kind: Literal["highlight", "underline", "strikeout", "squiggly"]
    rects: list[CropBox] = Field(min_length=1)
    color: str = "#ffd54f"
    opacity: float = Field(ge=0.05, le=1.0, default=0.6)


class AnnotationChange(BaseModel):
    page_index: int = Field(ge=0)
    index: int = Field(ge=0)
    delete: bool = False
    content: str = Field(default="", max_length=4000)
    author: str = Field(default="", max_length=100)
    color: str = "#f59e0b"
    opacity: float = Field(ge=0.05, le=1, default=1)


class CleanPageRequest(BaseModel):
    remove_images: set[int] = Field(default_factory=set)
    page_index: int = Field(ge=0)
    rotation_delta: int = 0
    scale: float = Field(gt=0.1, le=8.0, default=1.35)
    rects: list[CropBox] = Field(default_factory=list)


class EditRequest(BaseModel):
    annotation_changes: list[AnnotationChange] = Field(default_factory=list)
    watermarks: list[WatermarkOp] = Field(default_factory=list)
    notes: list[NoteOp] = Field(default_factory=list)
    quality: Literal["low", "medium", "high"] = "high"
    blank_pages: list[BlankPage] = Field(default_factory=list)
    page_order: list[int] | None = None
    pages: list[PageOp] = Field(default_factory=list)
    texts: list[TextOp] = Field(default_factory=list)
    text_replacements: list[TextReplaceOp] = Field(default_factory=list)
    text_markups: list[TextMarkupOp] = Field(default_factory=list)
    draws: list[DrawOp] = Field(default_factory=list)
    shapes: list[ShapeOp] = Field(default_factory=list)
    image_changes: list[ImageChange] = Field(default_factory=list)
    images: list[ImageOp] = Field(default_factory=list)
    redactions: list[RedactOp] = Field(default_factory=list)
