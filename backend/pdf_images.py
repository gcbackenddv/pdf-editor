"""Work with individual image placements, including repeated XObjects."""

import pymupdf as fitz


def image_placements(page: fitz.Page) -> list[dict]:
    bounds = page.rect
    placements = []
    for index, info in enumerate(page.get_image_info()):
        matrix = fitz.Matrix(info["transform"]) * page.rotation_matrix
        box = fitz.Rect(0, 0, 1, 1) * matrix
        visible = box & bounds
        if visible.is_empty or box.is_infinite:
            continue
        # Map the source unit square to the visible placement, including flips,
        # rotation and any part of the image outside the page.
        orientation = matrix * visible.torect(fitz.Rect(0, 0, 1, 1))
        placements.append({
            "index": index,
            "x": (visible.x0 - bounds.x0) / bounds.width,
            "y": (visible.y0 - bounds.y0) / bounds.height,
            "width": visible.width / bounds.width,
            "height": visible.height / bounds.height,
            "transform": list(orientation),
        })
    return placements


def extract_image_png(raw: bytes, page_index: int, image_index: int) -> bytes:
    with fitz.open(stream=raw, filetype="pdf") as doc:
        if not 0 <= page_index < len(doc):
            raise ValueError("Invalid image page")
        page = doc[page_index]
        # Use the display order, not the resource name. Inline images do not
        # have an xref, and multiple placements can share the same xref.
        blocks = page.get_text("dict", flags=fitz.TEXT_PRESERVE_IMAGES, clip=fitz.INFINITE_RECT())["blocks"]
        images = [block for block in blocks if block["type"] == 1]
        if not 0 <= image_index < len(images):
            raise ValueError("Invalid image index")
        block = images[image_index]
        if block["width"] * block["height"] > 40_000_000:
            raise ValueError("Image exceeds the 40 megapixel editing limit")
        pixels = fitz.Pixmap(block["image"])
        if pixels.colorspace and pixels.colorspace.n > 3:
            pixels = fitz.Pixmap(fitz.csRGB, pixels)
        if block.get("mask"):
            mask = fitz.Pixmap(block["mask"])
            if (mask.width, mask.height) != (pixels.width, pixels.height):
                mask = fitz.Pixmap(mask, pixels.width, pixels.height, None)
            if pixels.alpha:
                pixels = fitz.Pixmap(pixels, 0)
            pixels = fitz.Pixmap(pixels, mask)
        return pixels.tobytes("png")


class _ImageFilter(fitz.mupdf.PdfSanitizeFilterOptions2):
    """Filter individual paint operations without changing shared resources."""

    def __init__(self, changes: dict[int, bytes | None]):
        super().__init__()
        self.images = {
            index: fitz.mupdf.fz_new_image_from_buffer(fitz.mupdf.fz_new_buffer_from_copied_data(data))
            if data is not None else None
            for index, data in changes.items()
        }
        self.boxes = []
        self.use_virtual_image_filter()

    def image_filter(self, context, ctm, name, image, scissor):
        index = len(self.boxes)
        matrix = fitz.Matrix(ctm.a, ctm.b, ctm.c, ctm.d, ctm.e, ctm.f)
        self.boxes.append(fitz.Rect(0, 0, 1, 1) * matrix)
        if index in self.images:
            replacement = self.images[index]
            if replacement is None:
                return None
            image = replacement.m_internal
        # The filter owns a reference to its result.
        return fitz.mupdf.ll_fz_keep_image(image)


def change_images(page: fitz.Page, changes: dict[int, bytes | None]) -> None:
    if not changes:
        return
    images = page.get_image_info()
    if any(i < 0 or i >= len(images) for i in changes):
        raise ValueError("Invalid image index")
    # Use the same MuPDF filter as Page.clean_contents, with a per-placement
    # callback. Instance shared forms before changing them.
    selector = _ImageFilter(changes)
    options = fitz._make_PdfFilterOptions(sanitize=1, instance_forms=1, sopts=selector)
    pdf_page = fitz._as_pdf_page(page.this)
    fitz.mupdf.pdf_filter_page_contents(pdf_page.doc(), pdf_page, options)
    # A hidden layer or unusual clipping can give the two passes different
    # image lists. Reject the edit instead of changing a different picture.
    if len(selector.boxes) != len(images):
        raise ValueError("Cannot safely isolate the selected PDF image")
    for i in changes:
        actual = selector.boxes[i] * page.transformation_matrix
        if any(abs(a - b) > 0.1 for a, b in zip(actual, images[i]["bbox"])):
            raise ValueError("The selected PDF image has an unsupported placement")
