// Keep the grab point and size in screen pixels throughout one drag. Page
// coordinates are fractions of the full page, including any cropped margins.
export function textBoxPosition(grab, pointer, page, crop) {
  const x = (pointer.clientX - page.left - grab.x) / page.width;
  const y = (pointer.clientY - page.top - grab.y) / page.height;
  return fitToCrop(x, y, grab.width / page.width, grab.height / page.height, crop);
}

// Keep the physical size unless the entire box cannot fit the visible sheet.
// Remember the fit factor so returning to a larger page restores the original.
export function relocateTextBox(box, from, page, crop) {
  const previous = box.fitScale || 1;
  const w = box.width * from.width / page.width / previous;
  const h = box.height * from.height / page.height / previous;
  const fit = Math.min(1, (crop?.width ?? 1) / w, (crop?.height ?? 1) / h);
  const position = fitToCrop(box.x, box.y, w * fit, h * fit, crop);
  if (box.kind === "image") return position;
  if (Math.abs(fit - previous) < 1e-8) return position;
  const factor = fit / previous;
  const resize = size => Math.max(1.01, Math.min(200, size * factor));
  return {
    ...position, fitScale: fit, fontSize: resize(box.fontSize),
    runs: box.runs.map(run => ({ ...run, fontSize: resize(run.fontSize) })),
    lineLayout: box.lineLayout?.map(line => ({
      ...line, dx: line.dx * factor, dy: line.dy * factor, height: line.height * factor,
    })),
  };
}

function fitToCrop(x, y, w, h, crop = { x: 0, y: 0, width: 1, height: 1 }) {
  const width = Math.min(crop.width, w);
  const height = Math.min(crop.height, h);
  return {
    x: Math.max(crop.x, Math.min(crop.x + crop.width - width, x)),
    y: Math.max(crop.y, Math.min(crop.y + crop.height - height, y)),
    width, height,
  };
}

export function textDragScroll(pointer, view) {
  const edge = Math.min(64, view.height / 5);
  const { clientX: x, clientY: y } = pointer;
  if (x < view.left || x > view.right || y < view.top - edge || y > view.bottom + edge) return 0;
  const distance = Math.max(0, y - view.bottom + edge) - Math.max(0, view.top + edge - y);
  return Math.sign(distance) * Math.min(20, Math.ceil(Math.abs(distance) / 3));
}

// Keep the font unchanged. When another line would cross the page boundary,
// stop narrowing at the smallest width that still fits the whole paragraph.
export function resizeTextBox(box, dx, dy, crop, measure) {
  const bounds = crop || { x: 0, y: 0, width: 1, height: 1 };
  const maxWidth = bounds.x + bounds.width - box.x;
  const maxHeight = bounds.y + bounds.height - box.y;
  let width = Math.max(0.001, Math.min(maxWidth, box.width + dx));
  const fits = w => {
    const metrics = measure(w);
    return metrics.width <= w && metrics.height <= maxHeight;
  };
  if (!fits(width)) {
    if (!fits(maxWidth)) return null;
    let low = width, high = maxWidth;
    for (let i = 0; i < 12; i++) {
      const mid = (low + high) / 2;
      if (fits(mid)) high = mid;
      else low = mid;
    }
    width = high;
  }
  const height = Math.min(maxHeight, Math.max(box.height + dy, measure(width).height));
  return { width, height, widthLocked: true };
}
