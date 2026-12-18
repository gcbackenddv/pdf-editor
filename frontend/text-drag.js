// Keep the grab point and size in screen pixels throughout one drag. Page
// coordinates are fractions of the full page, including any cropped margins.
export function textBoxPosition(grab, pointer, page, crop = { x: 0, y: 0, width: 1, height: 1 }) {
  const width = Math.min(crop.width, grab.width / page.width);
  const height = Math.min(crop.height, grab.height / page.height);
  const x = (pointer.clientX - page.left - grab.x) / page.width;
  const y = (pointer.clientY - page.top - grab.y) / page.height;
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
