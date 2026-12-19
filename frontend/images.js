import { removePaper } from "/ink.js?v=1";

// Keep source pixels out of undo snapshots. Only a changed placement needs
// decoding or a replacement image in the saved PDF.
export function setupImages({
  state, getSelectedItem, currentPage, setActiveTool, placeCenteredImage,
  pushHistory, syncHistoryButtons, redraw, refreshBackground, deleteSelectedItem,
  rotateRect, showToast, uid, openCopyDialog, showImageCrop, storeAsset,
}) {
  const tools = document.querySelector("#image-tools");
  const options = document.querySelector("#image-options");
  const title = tools.querySelector("h2");
  const icon = tools.querySelector(".inspector-icon");
  const imageIcon = icon.firstElementChild;
  const signTitle = document.querySelector("#sign-dock h2");
  const signIcon = document.querySelector("#sign-dock .inspector-icon");
  const signingIcons = {
    Signature: document.querySelector('[data-sign="sign"] svg'),
    Stamp: document.querySelector('[data-sign="stamp"] svg'),
    Image: imageIcon,
  };
  const thumbnail = document.querySelector("#image-preview");
  const background = tools.querySelector('[data-image="background"]');
  const opacity = document.querySelector("#image-opacity");
  const upload = document.querySelector("#image-upload");
  const catalog = new Map();
  const assets = new Map();
  let picking = false;
  let replacement = null;
  const pendingImports = new Set();
  let editingOpacity = false;
  let selectedId = null;
  let thumbnailKey = null;
  let assetNumber = 0;

  function reset() {
    selectedId = null;
    thumbnailKey = null;
    catalog.clear();
    assets.clear();
    pendingImports.clear();
    picking = false;
    replacement = null;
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
    return item.imageIndex != null && !item.modified && !item.backgroundSource;
  }

  function removals(pageIndex) {
    const untouched = new Set(state.items.filter(isOriginal).map(it => it.id));
    return Array.from(catalog.values())
      .filter(it => (pageIndex == null || it.pageIndex === pageIndex) && !untouched.has(it.id))
      .map(it => ({ page_index: it.pageIndex, image_index: it.imageIndex }));
  }

  function markChanged(item) {
    if (item.imageIndex == null || item.modified) return;
    item.modified = true;
    if (!item.backgroundSource) refreshBackground(item.pageIndex);
  }

  function isEditable(item) {
    return item?.kind === "image" && item.signMark?.name !== "date";
  }

  function selected() {
    const item = getSelectedItem();
    return state.tool === "select" && isEditable(item) ? item : null;
  }

  function transformPatch(item, action) {
    if (action === "rotate") return { angle: ((item.angle || 0) + 90) % 360 };
    if (action === "lock") return { freeResize: !item.freeResize };
    if (action === "lock-position") return { positionLocked: !item.positionLocked };
    if (action === "flipX" || action === "flipY") return { [action]: !item[action] };
  }

  function syncTransforms(root, item) {
    const slider = root.querySelector('input[type="range"]');
    slider.value = Math.round((item.opacity ?? 1) * 100);
    syncOpacity(slider);
    const pressed = { flipX: item.flipX, flipY: item.flipY, lock: !item.freeResize, "lock-position": item.positionLocked };
    for (const button of root.querySelectorAll(".image-transform [aria-pressed]")) {
      button.setAttribute("aria-pressed", String(!!pressed[button.dataset.image || button.dataset.adjust]));
    }
  }

  function syncOpacity(opacity) {
    opacity.nextElementSibling.value = opacity.value + "%";
    const fraction = (opacity.value - opacity.min) / (opacity.max - opacity.min);
    opacity.style.setProperty("--progress", fraction * 100 + "%");
  }

  function sync() {
    const item = selected();
    if (!state.pdfDoc || state.tool !== "select") picking = false;
    tools.classList.toggle("hidden", !item && !picking);
    const mark = item?.signMark?.name;
    const heading = mark === "signature" ? "Signature" : mark === "stamp" ? "Stamp" : "Image";
    const signHeading = item ? heading : "Sign";
    if (signTitle.textContent !== signHeading) {
      signTitle.textContent = signHeading;
      signIcon.replaceChildren((signingIcons[signHeading] || signingIcons.Signature).cloneNode(true));
    }
    if (title.textContent !== heading) {
      title.textContent = heading;
      icon.replaceChildren(signingIcons[heading].cloneNode(true));
    }
    options.classList.toggle("hidden", !item);
    document.querySelector("#image-hint").classList.toggle("hidden", !!item);
    if (selectedId !== item?.id) {
      tools.scrollTop = 0;
      selectedId = item?.id;
      editingOpacity = false;
      if (item) {
        load(item).catch(report);
        // The mobile controls reduce the page viewport after the mark is placed.
        if (item.signMark && matchMedia("(max-width: 900px)").matches) {
          requestAnimationFrame(() => {
            if (selected() !== item) return;
            const frame = viewport.querySelector(".shape-selection:not([hidden])");
            if (!frame) return;
            const box = frame.getBoundingClientRect(), view = viewport.getBoundingClientRect();
            if (box.bottom + 18 > view.bottom || box.top - 18 < view.top) {
              viewport.scrollTop += (box.top + box.bottom - view.top - view.bottom) / 2;
            }
          });
        }
      }
    }
    if (!item) return;
    syncTransforms(tools, item);
    background.classList.toggle("active", !!item.backgroundSource);
    background.querySelector("span").textContent = item.backgroundSource ? "Restore background" : "Remove background";
    background.title = item.backgroundSource ? "Restore the original background" : "Remove a plain or paper background";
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

  // Page images and signing marks share the same immutable pixels. Copies and
  // history entries only need source keys and their own transform settings.
  function storeImage(original, transparent = null, file = original) {
    const key = "upload-" + ++assetNumber;
    storeAsset(key, file);
    if (transparent) storeAsset("cutout-" + key, transparent);
    assets.set(key, { image: original, ready: Promise.resolve(original) });
    if (transparent) assets.set("cutout-" + key, { image: transparent, ready: Promise.resolve(transparent) });
    return key;
  }

  function imageSource(key, removeBackground) {
    return removeBackground && assets.has("cutout-" + key)
      ? { source: "cutout-" + key, backgroundSource: key }
      : { source: key, backgroundSource: null };
  }

  function getSources(item) {
    const key = item.backgroundSource || item.source;
    return { key, original: assets.get(key).image, transparent: assets.get("cutout-" + key)?.image };
  }

  function aspect(item) {
    const { original } = getSources(item);
    const { left = 0, right = 0, top = 0, bottom = 0 } = item.crop || {};
    return original.width * (1 - left - right) / (original.height * (1 - top - bottom));
  }

  function cutoutImage(image) {
    const result = canvas(image.width, image.height);
    const ctx = result.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, result.width, result.height);
    if (!removePaper(pixels)) return null;
    ctx.putImageData(pixels, 0, 0);
    return result;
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

  async function toggleBackground(item) {
    const original = item.backgroundSource || item.source;
    const cutout = "cutout-" + original;
    if (!item.backgroundSource && !assets.has(cutout)) {
      background.disabled = true;
      try {
        const image = await load(item);
        if (selected() !== item || item.source !== original) return;
        const result = cutoutImage(image);
        if (!result) {
          showToast("No clear background found. Try an image with a plain background.");
          return;
        }
        storeAsset(cutout, result);
        assets.set(cutout, { image: result, ready: Promise.resolve(result) });
      } finally {
        background.disabled = false;
      }
    }
    pushHistory();
    Object.assign(item, imageSource(original, !item.backgroundSource));
    // Restoring an otherwise untouched PDF image reuses its original PDF object.
    if (item.imageIndex != null && !item.modified) refreshBackground(item.pageIndex);
    sync();
    redraw();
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

  function drawCentered(ctx, image, item, width, height) {
    const sideways = (item.rotation || 0) % 180 !== 0;
    ctx.rotate((item.rotation || 0) * Math.PI / 180);
    drawPixels(ctx, image, item, sideways ? height : width, sideways ? width : height);
  }

  function syncPreview(item, w, h) {
    const image = assets.get(item.source)?.image;
    const width = item.width * w, height = item.height * h;
    // Moving an image on the page doesn't change its preview.
    const key = JSON.stringify([item.source, !!image, width, height, item.angle,
      item.rotation, item.flipX, item.flipY, item.crop, item.opacity]);
    if (thumbnailKey === key) return;
    thumbnailKey = key;
    const ctx = thumbnail.getContext("2d");
    ctx.clearRect(0, 0, thumbnail.width, thumbnail.height);
    if (!image || !width || !height) return;
    const angle = (item.angle || 0) * Math.PI / 180;
    const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
    const scale = Math.min((thumbnail.width - 32) / (width * c + height * s),
      (thumbnail.height - 32) / (width * s + height * c));
    ctx.save();
    ctx.translate(thumbnail.width / 2, thumbnail.height / 2);
    ctx.scale(scale, scale);
    ctx.rotate(angle);
    ctx.globalAlpha = item.opacity ?? 1;
    drawCentered(ctx, image, item, width, height);
    ctx.restore();
  }

  function draw(ctx, item, w, h) {
    if (isOriginal(item)) return;
    const image = assets.get(item.source)?.image;
    if (!image) {
      load(item).catch(() => {});
      return;
    }
    ctx.translate((item.x + item.width / 2) * w, (item.y + item.height / 2) * h);
    drawCentered(ctx, image, item, item.width * w, item.height * h);
  }

  // Import previews and saved PNGs bake in rotation. PDF overlays apply it on the page.
  function renderImage(image, item, rotate = true) {
    const { left = 0, right = 0, top = 0, bottom = 0 } = item.crop || {};
    const w = image.width * (1 - left - right), h = image.height * (1 - top - bottom);
    const radians = rotate ? ((item.rotation || 0) + (item.angle || 0)) * Math.PI / 180 : 0;
    const c = Math.abs(Math.cos(radians)), s = Math.abs(Math.sin(radians));
    const output = canvas(w * c + h * s, w * s + h * c);
    const ctx = output.getContext("2d");
    ctx.translate(output.width / 2, output.height / 2);
    ctx.rotate(radians);
    ctx.globalAlpha = item.opacity ?? 1;
    drawPixels(ctx, image, item, w, h);
    return output;
  }

  async function encode(item, mode = "overlay") {
    const image = await load(item);
    let output;
    if (mode === "replace") {
      const { left = 0, right = 0, top = 0, bottom = 0 } = item.crop || {};
      const w = image.width * (1 - left - right), h = image.height * (1 - top - bottom);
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
      output = renderImage(image, item, mode === "download");
    }
    const data = output.toDataURL("image/png");
    if (data === "data:,") throw new Error("Image too large to export");
    return data;
  }

  function inPlace(item) {
    if (item.imageIndex == null || isOriginal(item) || item.angle) return false;
    const original = catalog.get(item.id);
    if (!original || item.pageIndex !== original.pageIndex) return false;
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
    await Promise.all(pendingImports);
    const images = [];
    for (const item of state.items) {
      if (item.kind !== "image" || isOriginal(item) || inPlace(item) || state.deleted.has(item.pageIndex)) continue;
      const delta = state.rotations[item.pageIndex] || 0;
      images.push({
        page_index: item.pageIndex, ...rotateRect(item, -delta),
        data_url: await encode(item),
        rotation: ((item.rotation || 0) - delta + 360) % 360, angle: item.angle || 0,
      });
    }
    return { images, image_changes: await changes(state.items) };
  }

  function chooseFile(target = null) {
    replacement = target;
    upload.click();
  }

  // Only the Image picker uses segmentation. Keep full-resolution colors on
  // the client and send just a thumbnail to the editor's own server.
  async function automaticCutout(image) {
    const size = 320;
    const preview = canvas(size, size);
    const ctx = preview.getContext("2d");
    ctx.drawImage(image, 0, 0, size, size);
    const pixels = ctx.getImageData(0, 0, size, size);
    const rgb = new Uint8Array(size * size * 3);
    for (let i = 0, j = 0; i < pixels.data.length; i += 4) {
      if (pixels.data[i + 3] < 250) return null;
      rgb[j++] = pixels.data[i];
      rgb[j++] = pixels.data[i + 1];
      rgb[j++] = pixels.data[i + 2];
    }
    showToast("Removing background…", 1500);
    const response = await fetch("/api/image/foreground", {
      method: "POST", headers: { "Content-Type": "application/octet-stream" },
      body: rgb, signal: AbortSignal.timeout(15000),
    });
    if (response.status === 204) return cutoutImage(image);
    if (!response.ok) throw new Error("Background removal unavailable");
    const mask = new Uint8Array(await response.arrayBuffer());
    if (mask.length !== size * size) throw new Error("Invalid background mask");
    for (let i = 0; i < mask.length; i++) pixels.data[i * 4 + 3] = mask[i];
    ctx.putImageData(pixels, 0, 0);
    const result = canvas(image.width, image.height);
    const output = result.getContext("2d");
    output.drawImage(image, 0, 0);
    output.globalCompositeOperation = "destination-in";
    output.drawImage(preview, 0, 0, image.width, image.height);
    return result;
  }

  async function insert(file, target, fromPicker = false) {
    const doc = state.pdfDoc;
    if (!doc || !file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      throw new Error("Choose a PNG, JPEG or WebP image");
    }
    const image = await decode(file);
    if (doc !== state.pdfDoc || (target && !state.items.includes(target))) return;
    let transparent = null;
    if (target?.signMark) {
      transparent = cutoutImage(image);
    } else if (fromPicker) {
      const previous = target?.source;
      try {
        transparent = await automaticCutout(image);
      } catch {
        transparent = cutoutImage(image);
      }
      if (doc !== state.pdfDoc || (target && (!state.items.includes(target) || target.source !== previous))) return;
      showToast(transparent ? "Background removed" : "Original image kept. No background to remove.");
    }
    const source = storeImage(image, transparent, file);
    const placement = imageSource(source, !!transparent);
    if (target) {
      pushHistory();
      markChanged(target);
      Object.assign(target, placement, { crop: null, flipX: false, flipY: false, rotation: 0 });
      if (target.signMark) {
        const name = target.signMark.name;
        target.signMark = { name, mode: name === "stamp" ? "stamp" : "import" };
      }
      sync();
      redraw();
    } else {
      placeCenteredImage({ ...placement, aspect: image.width / image.height });
    }
  }

  upload.addEventListener("cancel", () => { replacement = null; });
  upload.addEventListener("change", () => {
    const pending = insert(upload.files[0], replacement, true);
    pendingImports.add(pending);
    pending.catch(report).finally(() => pendingImports.delete(pending));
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

  function applyCrop(item, crop) {
    if (item !== selected()) return;
    const old = item.crop || {};
    if (Object.keys(crop).every(side => crop[side] === (old[side] ?? 0))) return;
    const ratio = (a, b) => (1 - crop[a] - crop[b]) / (1 - (old[a] || 0) - (old[b] || 0));
    const sideways = (item.rotation || 0) % 180 !== 0;
    const rx = ratio("left", "right"), ry = ratio("top", "bottom");
    const width = Math.min(1, item.width * (sideways ? ry : rx));
    const height = Math.min(1, item.height * (sideways ? rx : ry));
    const x = Math.max(0, Math.min(1 - width, item.x + (item.width - width) / 2));
    const y = Math.max(0, Math.min(1 - height, item.y + (item.height - height) / 2));
    change(item, { crop, width, height, x, y });
  }

  opacity.addEventListener("input", () => {
    const item = selected();
    if (!item) return;
    const value = Number(opacity.value);
    if (!editingOpacity) pushHistory();
    editingOpacity = true;
    markChanged(item);
    item.opacity = value / 100;
    opacity.value = value;
    syncOpacity(opacity);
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
    const choices = state.items.filter(it => it.pageIndex === page && isEditable(it));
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
    if (action === "background") return toggleBackground(item);
    if (action === "delete") return deleteSelectedItem();
    if (action === "copy") return openCopyDialog();
    if (action === "lock" || action === "lock-position") {
      pushHistory();
      Object.assign(item, transformPatch(item, action));
      syncHistoryButtons();
    } else if (action === "reset") {
      pushHistory();
      const original = originals().find(it => it.id === item.id);
      state.items[state.items.indexOf(item)] = { ...original, positionLocked: item.positionLocked, freeResize: item.freeResize };
      refreshBackground(original.pageIndex);
      sync();
      redraw();
    } else if (action === "duplicate") {
      pushHistory();
      const copy = { ...item, id: uid(), imageIndex: null, positionLocked: false,
        x: Math.min(1 - item.width, item.x + 0.04), y: Math.min(1 - item.height, item.y + 0.04) };
      state.items.push(copy);
      state.selectedId = copy.id;
      syncHistoryButtons();
      redraw();
    } else if (action === "flipX" || action === "flipY" || action === "rotate") {
      change(item, transformPatch(item, action));
    } else if (action === "download") {
      const link = document.createElement("a");
      link.href = await encode(item, "download");
      link.download = "page-" + (item.pageIndex + 1) + "-image.png";
      link.click();
    } else if (action === "crop") {
      const image = await load(item);
      if (selected() !== item) return;
      showImageCrop(image, item.crop, crop => applyCrop(item, crop));
    }
  }
  tools.addEventListener("click", event => {
    const action = event.target.closest("button")?.dataset.image;
    if (action) perform(action).catch(report);
  });

  function open() {
    if (!state.items.some(isEditable) && state.imagesReady) {
      chooseFile();
      return;
    }
    setActiveTool("select");
    picking = true;
    sync();
    redraw();
  }

  return {
    decode,
    restoreAsset(key, image) {
      assets.set(key, { image, ready: Promise.resolve(image) });
      if (key.startsWith("upload-")) assetNumber = Math.max(assetNumber, Number(key.slice(7)));
    },
    register, reset, syncCopies, copyId, originals, removals, inPlace, changes, markChanged, isOriginal,
    draw, sync, syncPreview, operations, open, chooseFile, finish,
    isEditable, storeImage, getSources, imageSource, cutoutImage, aspect,
    transformPatch, syncTransforms, renderImage,
    stopPicking: () => { picking = false; }, picking: () => picking,
  };
}
