// Keep the frame and the four sliders on the same whole-percent grid.
const minimum = 5;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function dragAxis(a, b, start, end, mode, first, last) {
  const delta = end - start;
  if (mode === "move") {
    const shift = clamp(delta, -a, b);
    return [a + shift, b - shift];
  }
  if (mode === "new") {
    const low = clamp(Math.min(start, end), 0, 100 - minimum);
    const high = clamp(Math.max(start, end), low + minimum, 100);
    return [low, 100 - high];
  }
  if (mode.includes(first)) a = clamp(a + delta, 0, 100 - minimum - b);
  if (mode.includes(last)) b = clamp(b - delta, 0, 100 - minimum - a);
  return [a, b];
}

export function dragCrop(crop, mode, start, end) {
  const [left, right] = dragAxis(crop.left, crop.right, start.x, end.x, mode, "w", "e");
  const [top, bottom] = dragAxis(crop.top, crop.bottom, start.y, end.y, mode, "n", "s");
  return { left, right, top, bottom };
}

export function setupImageCrop(dialog) {
  const stage = dialog.querySelector(".crop-stage");
  const preview = dialog.querySelector("canvas");
  const sliders = [...dialog.querySelectorAll('input[type="range"]')];
  const opposite = { left: "right", right: "left", top: "bottom", bottom: "top" };
  let crop;
  let drag = null;

  function render(next) {
    crop = next;
    stage.style.setProperty("--crop-inset", [crop.top, crop.right, crop.bottom, crop.left].map(n => n + "%").join(" "));
    stage.classList.toggle("full-image", sliders.every(slider => !crop[slider.name]));
    for (const slider of sliders) {
      const value = crop[slider.name];
      slider.value = value;
      slider.nextElementSibling.value = value + "%";
      slider.setAttribute("aria-valuetext", value + "%");
      slider.style.setProperty("--progress", 100 * value / slider.max + "%");
    }
  }

  function restore(saved) {
    render(Object.fromEntries(sliders.map(({ name }) => [name, Math.round((saved?.[name] || 0) * 100)])));
  }

  for (const slider of sliders) {
    slider.addEventListener("input", () => {
      const limit = 100 - minimum - crop[opposite[slider.name]];
      render({ ...crop, [slider.name]: Math.min(slider.valueAsNumber, limit) });
    });
  }
  dialog.querySelector("#image-crop-reset").onclick = () => restore();

  function point(event) {
    const rect = preview.getBoundingClientRect();
    return {
      x: Math.round(100 * (event.clientX - rect.left) / rect.width),
      y: Math.round(100 * (event.clientY - rect.top) / rect.height),
    };
  }

  stage.addEventListener("pointerdown", event => {
    if (drag || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    const start = point(event);
    const inside = start.x >= crop.left && start.x <= 100 - crop.right &&
      start.y >= crop.top && start.y <= 100 - crop.bottom;
    const move = inside && !stage.classList.contains("full-image");
    const mode = event.shiftKey ? "new" : event.target.dataset.edge || (move ? "move" : "new");
    drag = { id: event.pointerId, crop, mode, start };
    stage.setPointerCapture(event.pointerId);
    stage.style.cursor = mode === "move" ? "grabbing" : mode === "new" ? "crosshair" : mode + "-resize";
  });

  function update(event) {
    if (drag?.id !== event.pointerId) return;
    const end = point(event);
    if (drag.mode === "new" && end.x === drag.start.x && end.y === drag.start.y) {
      render(drag.crop);
      return;
    }
    render(dragCrop(drag.crop, drag.mode, drag.start, end));
  }
  function finish() {
    drag = null;
    stage.style.cursor = "";
  }
  stage.addEventListener("pointermove", update);
  stage.addEventListener("pointerup", event => {
    if (drag?.id !== event.pointerId) return;
    update(event);
    finish();
  });
  stage.addEventListener("lostpointercapture", event => {
    if (drag?.id !== event.pointerId) return;
    render(drag.crop);
    finish();
  });
  dialog.addEventListener("close", finish);

  return function showImageCrop(image, saved, apply) {
    const scale = Math.min(1200 / image.width, 900 / image.height);
    preview.width = Math.max(1, Math.round(image.width * scale));
    preview.height = Math.max(1, Math.round(image.height * scale));
    preview.getContext("2d").drawImage(image, 0, 0, preview.width, preview.height);
    stage.style.setProperty("--aspect", image.width / image.height);
    restore(saved);
    dialog.returnValue = "";
    dialog.showModal();
    dialog.addEventListener("close", () => {
      if (dialog.returnValue !== "apply") return;
      apply(Object.fromEntries(sliders.map(({ name }) => [name, crop[name] / 100])));
    }, { once: true });
  };
}
