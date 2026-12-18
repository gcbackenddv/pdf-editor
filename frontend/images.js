// Keep source pixels out of undo snapshots. Only a changed placement needs
// decoding or a replacement image in the saved PDF.
export function setupImages({
  state, getSelectedItem, currentPage, setActiveTool, placeCenteredImage,
  pushHistory, syncHistoryButtons, redraw, refreshBackground, deleteSelectedItem,
  rotateRect, showToast, uid, openCopyDialog,
}) {
  const tools = document.querySelector("#image-tools");
  const options = document.querySelector("#image-options");
  const opacity = document.querySelector("#image-opacity");
  const upload = document.querySelector("#image-upload");
  const dialog = document.querySelector("#image-crop");
  const form = dialog.querySelector("form");
  const preview = dialog.querySelector("canvas");
  const catalog = new Map();
  const assets = new Map();
  let picking = false;
  let replacement = null;
  let cropItem = null;
  let editingOpacity = false;
  let selectedId = null;
  let assetNumber = 0;

  function reset() {
    selectedId = null;
    catalog.clear();
    assets.clear();
    picking = false;
    replacement = cropItem = null;
    state.imagesReady = false;
  }

  function register(pages) {
    for (const page of pages) {
      for (const { index, transform, ...box } of page.images || []) {
        const id = copyId(page.page_index, index);
        catalog.set(id, {
          id, kind: "image", pageIndex: page.page_index, imageIndex: index,
          source: id, transform, ...box,
        });
      }
    }
    syncCopies();
    state.imagesReady = true;
    return originals();
  }

  // Copies have independent placements but share the original decoded pixels.
  function syncCopies() {
    for (const [id, item] of catalog) {
      if (item.pageIndex >= state.pdfDoc.numPages) catalog.delete(id);
    }
    const sources = new Map();
    for (const item of catalog.values()) {
      if (!sources.has(item.pageIndex)) sources.set(item.pageIndex, []);
      sources.get(item.pageIndex).push(item);
    }
    state.pages.forEach(({source_page}, pageIndex) => {
      if (source_page == null) return;
      for (const item of sources.get(source_page) || []) {
        const id = copyId(pageIndex, item.imageIndex);
        catalog.set(id, { ...item, id, pageIndex });
      }
    });
  }

  function copyId(pageIndex, imageIndex) {
    return "pdf-image-" + pageIndex + "-" + imageIndex;
  }

  function originals() {
    return Array.from(catalog.values(), original => {
      const rotation = state.rotations[original.pageIndex] || 0;
      return { ...original, ...rotateRect(original, rotation), rotation };
    });
  }

  function isOriginal(item) {
    return item.imageIndex != null && !item.modified;
  }

  function removals(pageIndex) {
    const untouched = new Set(state.items.filter(isOriginal).map(it => it.id));
    return Array.from(catalog.values())
      .filter(it => (pageIndex == null || it.pageIndex === pageIndex) && !untouched.has(it.id))
      .map(it => ({ page_index: it.pageIndex, image_index: it.imageIndex }));
  }

  function markChanged(item) {
    if (!isOriginal(item)) return;
    item.modified = true;
    refreshBackground(item.pageIndex);
  }

  function selected() {
    const item = getSelectedItem();
    return state.tool === "select" && item?.kind === "image" && !item.signMark ? item : null;
  }

  function sync() {
    const item = selected();
    if (!state.pdfDoc || state.tool !== "select") picking = false;
    tools.classList.toggle("hidden", !item && !picking);
    options.classList.toggle("hidden", !item);
    document.querySelector("#image-hint").classList.toggle("hidden", !!item);
    if (selectedId !== item?.id) {
      tools.querySelector(".image-actions").scrollLeft = 0;
      selectedId = item?.id;
      editingOpacity = false;
      if (item) load(item).catch(report);
    }
    if (!item) return;
    opacity.value = Math.round((item.opacity ?? 1) * 100);
    opacity.nextElementSibling.value = opacity.value + "%";
    tools.querySelector('[data-image="lock"]').setAttribute("aria-pressed", String(!item.freeResize));
    tools.querySelector('[data-image="reset"]').hidden = item.imageIndex == null;
  }

  function report(error) {
    if (error.name !== "AbortError") showToast(error.message || "Could not edit this image");
  }

  async function decode(blob) {
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (image.naturalWidth * image.naturalHeight > 40000000) {
        throw new Error("Choose an image smaller than 40 megapixels");
      }
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function canvas(width, height) {
    const output = document.createElement("canvas");
    output.width = Math.max(1, Math.round(width));
    output.height = Math.max(1, Math.round(height));
    return output;
  }

  async function fetchOriginal(source) {
    const data = new FormData();
    data.append("file", state.file);
    data.append("page_index", source.pageIndex);
    data.append("image_index", source.imageIndex);
    const response = await fetch("/api/pdf/image", { method: "POST", body: data });
    if (!response.ok) throw new Error((await response.json()).detail || "Image unavailable");
    const image = await decode(await response.blob());
    const [a, b, c, d, e, f] = source.transform;
    if (a === 1 && d === 1 && !b && !c && !e && !f) return image;
    const sideways = Math.abs(b) > Math.abs(a);
    const output = canvas(sideways ? image.height : image.width, sideways ? image.width : image.height);
    const ctx = output.getContext("2d");
    ctx.scale(output.width, output.height);
    ctx.transform(a, b, c, d, e, f);
    ctx.drawImage(image, 0, 0, 1, 1);
    return output;
  }

  function load(item) {
    const key = item.source;
    if (!assets.has(key)) {
      const entry = {};
      assets.set(key, entry);
      entry.ready = fetchOriginal(catalog.get(key)).then(image => {
        entry.image = image;
        if (assets.get(key) === entry) redraw();
        return image;
      });
    }
    return assets.get(key).ready;
  }

  function drawPixels(ctx, image, item, width, height) {
    const { left = 0, right = 0, top = 0, bottom = 0 } = item.crop || {};
    ctx.save();
    ctx.scale(item.flipX ? -1 : 1, item.flipY ? -1 : 1);
    ctx.drawImage(image, left * image.width, top * image.height,
      (1 - left - right) * image.width, (1 - top - bottom) * image.height,
      -width / 2, -height / 2, width, height);
    ctx.restore();
  }

  function draw(ctx, item, w, h) {
    if (isOriginal(item)) return;
    const image = assets.get(item.source)?.image;
    if (!image) {
      load(item).catch(() => {});
      return;
    }
    const sideways = (item.rotation || 0) % 180 !== 0;
    ctx.translate((item.x + item.width / 2) * w, (item.y + item.height / 2) * h);
    ctx.rotate((item.rotation || 0) * Math.PI / 180);
    drawPixels(ctx, image, item, sideways ? item.height * h : item.width * w,
      sideways ? item.width * w : item.height * h);
  }

  async function encode(item, mode = "overlay") {
    const image = await load(item);
    const { left = 0, right = 0, top = 0, bottom = 0 } = item.crop || {};
    const w = image.width * (1 - left - right), h = image.height * (1 - top - bottom);
    let output;
    if (mode === "replace") {
      // PDF applies its existing placement matrix to the new pixels. Undo
      // that orientation first, so a rotated page does not rotate them twice.
      const transform = catalog.get(item.id).transform.map(Math.round);
      const inverse = new DOMMatrix(transform).inverse();
      const angle = (item.rotation || 0) - (state.rotations[item.pageIndex] || 0);
      const sideways = Boolean(transform[1]) !== Boolean(angle % 180);
      output = sideways ? canvas(h, w) : canvas(w, h);
      const ctx = output.getContext("2d");
      ctx.scale(output.width, output.height);
      ctx.transform(inverse.a, inverse.b, inverse.c, inverse.d, inverse.e, inverse.f);
      ctx.translate(0.5, 0.5);
      ctx.rotate(angle * Math.PI / 180);
      ctx.globalAlpha = item.opacity ?? 1;
      drawPixels(ctx, image, item, 1, 1);
    } else {
      const radians = mode === "download" ? ((item.rotation || 0) + (item.angle || 0)) * Math.PI / 180 : 0;
      const c = Math.abs(Math.cos(radians)), s = Math.abs(Math.sin(radians));
      output = canvas(w * c + h * s, w * s + h * c);
      const ctx = output.getContext("2d");
      ctx.translate(output.width / 2, output.height / 2);
      ctx.rotate(radians);
      ctx.globalAlpha = item.opacity ?? 1;
      drawPixels(ctx, image, item, w, h);
    }
    const data = output.toDataURL("image/png");
    if (data === "data:,") throw new Error("Image too large to export");
    return data;
  }

  function inPlace(item) {
    if (!item.modified || item.imageIndex == null || item.angle) return false;
    const original = catalog.get(item.id);
    const delta = state.rotations[item.pageIndex] || 0;
    const box = rotateRect(original, delta);
    // An in-place replacement retains PDF clipping and layer order.
    // Skewed or partially off-page sources require a new overlay.
    const [a, b, c, d, e, f] = original.transform.map(Math.round);
    return ["x", "y", "width", "height"].every(k => Math.abs(item[k] - box[k]) < 1e-6)
      && original.transform.every(n => Math.abs(n - Math.round(n)) < 1e-5)
      && Math.abs(a * d - b * c) === 1 && Math.abs(a) + Math.abs(c) === 1
      && Math.abs(b) + Math.abs(d) === 1 && a + c + 2 * e === 1 && b + d + 2 * f === 1;
  }

  async function changes(items, pageIndex) {
    const edits = removals(pageIndex);
    for (const item of items.filter(inPlace)) {
      const edit = edits.find(op => op.page_index === item.pageIndex && op.image_index === item.imageIndex);
      if (edit) edit.data_url = await encode(item, "replace");
    }
    return edits;
  }

  async function operations() {
    const images = [];
    for (const item of state.items) {
      if (item.kind !== "image" || isOriginal(item) || inPlace(item) || state.deleted.has(item.pageIndex)) continue;
      const delta = state.rotations[item.pageIndex] || 0;
      images.push({
        page_index: item.pageIndex, ...rotateRect(item, -delta),
        data_url: item.signMark ? item.dataUrl : await encode(item),
        rotation: ((item.rotation || 0) - delta + 360) % 360, angle: item.angle || 0,
      });
    }
    return { images, image_changes: await changes(state.items) };
  }

  function chooseFile(target = null) {
    replacement = target;
    upload.click();
  }

  async function insert(file, target) {
    const doc = state.pdfDoc;
    if (!doc || !file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      throw new Error("Choose a PNG, JPEG or WebP image");
    }
    const image = await decode(file);
    if (doc !== state.pdfDoc || (target && !state.items.includes(target))) return;
    const source = "upload-" + ++assetNumber;
    assets.set(source, { image, ready: Promise.resolve(image) });
    if (target) {
      pushHistory();
      markChanged(target);
      Object.assign(target, { source, crop: null, flipX: false, flipY: false, rotation: 0 });
      redraw();
    } else {
      placeCenteredImage({ source, aspect: image.width / image.height });
    }
  }

  upload.addEventListener("cancel", () => { replacement = null; });
  upload.addEventListener("change", () => {
    insert(upload.files[0], replacement).catch(report);
    replacement = null;
    upload.value = "";
  });
  document.addEventListener("paste", event => {
    if (!state.pdfDoc || event.target.closest("input, textarea, [contenteditable], dialog")) return;
    const file = event.clipboardData.files[0];
    if (!file?.type.startsWith("image/")) return;
    event.preventDefault();
    insert(file).catch(report);
  });
  const viewport = document.querySelector("#viewport");
  viewport.addEventListener("dragover", event => {
    if (state.pdfDoc && event.dataTransfer.types.includes("Files")) event.preventDefault();
  });
  viewport.addEventListener("drop", event => {
    if (!state.pdfDoc || !event.dataTransfer.files.length) return;
    event.preventDefault();
    if (document.querySelector(".inline-editor-wrap")) return showToast("Finish editing text first");
    insert(event.dataTransfer.files[0]).catch(report);
  });

  function change(item, values) {
    pushHistory();
    markChanged(item);
    Object.assign(item, values);
    sync();
    redraw();
  }

  function cropValues() {
    return Object.fromEntries(Array.from(form.querySelectorAll("input"), el => [el.name, el.value / 100]));
  }

  function previewCrop() {
    const image = assets.get(cropItem.source).image;
    const { left, right, top, bottom } = cropValues();
    const ctx = preview.getContext("2d");
    const { width, height } = preview;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    ctx.fillStyle = "#0009";
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.rect(left * width, top * height, (1-left-right) * width, (1-top-bottom) * height);
    ctx.fill("evenodd");
    ctx.strokeStyle = "white";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  form.addEventListener("input", event => {
    const opposite = { left:"right", right:"left", top:"bottom", bottom:"top" };
    const slider = event.target;
    slider.value = Math.min(Number(slider.value), 95 - Number(form.elements[opposite[slider.name]].value));
    previewCrop();
  });
  document.querySelector("#image-crop-reset").onclick = () => {
    for (const slider of form.querySelectorAll("input")) slider.value = 0;
    previewCrop();
  };
  dialog.addEventListener("close", () => {
    if (dialog.returnValue === "apply" && cropItem && cropItem === selected()) {
      const item = cropItem, crop = cropValues(), old = item.crop || {};
      const ratio = (a, b) => (1 - crop[a] - crop[b]) / (1 - (old[a] || 0) - (old[b] || 0));
      const sideways = (item.rotation || 0) % 180 !== 0;
      const rx = ratio("left", "right"), ry = ratio("top", "bottom");
      const width = Math.min(1, item.width * (sideways ? ry : rx));
      const height = Math.min(1, item.height * (sideways ? rx : ry));
      const x = Math.max(0, Math.min(1 - width, item.x + (item.width - width) / 2));
      const y = Math.max(0, Math.min(1 - height, item.y + (item.height - height) / 2));
      change(item, { crop, width, height, x, y });
    }
    cropItem = null;
  });

  opacity.addEventListener("input", () => {
    const item = selected();
    if (!item) return;
    const value = Number(opacity.value);
    if (!editingOpacity) pushHistory();
    editingOpacity = true;
    markChanged(item);
    item.opacity = value / 100;
    opacity.value = value;
    opacity.nextElementSibling.value = opacity.value + "%";
    redraw();
  });
  opacity.addEventListener("change", () => { editingOpacity = false; });

  function finish() {
    state.selectedId = null;
    picking = false;
    setActiveTool("select");
    syncHistoryButtons();
  }

  function nextImage() {
    const page = currentPage();
    const choices = state.items.filter(it => it.pageIndex === page && it.kind === "image" && !it.signMark);
    if (!choices.length) return showToast("No images on this page");
    const next = choices[(choices.indexOf(selected()) + 1) % choices.length];
    state.selectedId = next.id;
    syncHistoryButtons();
    redraw();
  }

  async function perform(action) {
    const item = selected();
    if (action === "done") return finish();
    if (action === "add") return chooseFile();
    if (action === "next") return nextImage();
    if (!item) return;
    if (action === "replace") return chooseFile(item);
    if (action === "delete") return deleteSelectedItem();
    if (action === "copy") return openCopyDialog();
    if (action === "lock") {
      item.freeResize = !item.freeResize;
      sync();
    } else if (action === "reset") {
      pushHistory();
      state.items[state.items.indexOf(item)] = originals().find(it => it.id === item.id);
      refreshBackground(item.pageIndex);
      sync();
      redraw();
    } else if (action === "duplicate") {
      pushHistory();
      const copy = { ...item, id: uid(), imageIndex: null,
        x: Math.min(1 - item.width, item.x + 0.04), y: Math.min(1 - item.height, item.y + 0.04) };
      state.items.push(copy);
      state.selectedId = copy.id;
      syncHistoryButtons();
      redraw();
    } else if (action === "flipX" || action === "flipY") {
      change(item, { [action]: !item[action] });
    } else if (action === "rotate") {
      change(item, { angle: ((item.angle || 0) + 90) % 360 });
    } else if (action === "download") {
      const link = document.createElement("a");
      link.href = await encode(item, "download");
      link.download = "page-" + (item.pageIndex + 1) + "-image.png";
      link.click();
    } else if (action === "crop") {
      const image = await load(item);
      if (selected() !== item) return;
      cropItem = item;
      for (const slider of form.querySelectorAll("input")) slider.value = (item.crop?.[slider.name] || 0) * 100;
      const scale = Math.min(800 / image.width, 600 / image.height);
      preview.width = Math.max(1, Math.round(image.width * scale));
      preview.height = Math.max(1, Math.round(image.height * scale));
      previewCrop();
      dialog.returnValue = "";
      dialog.showModal();
    }
  }
  tools.addEventListener("click", event => {
    const action = event.target.closest("button")?.dataset.image;
    if (action) perform(action).catch(report);
  });

  function open() {
    if (!state.items.some(it => it.kind === "image" && !it.signMark) && state.imagesReady) {
      chooseFile();
      return;
    }
    setActiveTool("select");
    picking = true;
    sync();
    redraw();
  }

  return {
    register, reset, syncCopies, copyId, originals, removals, inPlace, changes, markChanged, isOriginal,
    draw, sync, operations, open, chooseFile, finish,
    stopPicking: () => { picking = false; }, picking: () => picking,
  };
}
