// Convert visible page numbers to stable document IDs before saving a watermark.
export function watermarkPages(mode, range, pages, current) {
  if (mode === "current") return pages.includes(current) ? [current] : [];
  if (mode === "all") return pages;
  if (mode === "odd" || mode === "even") return pages.filter((_, i) => i % 2 === (mode === "odd" ? 0 : 1));
  const selected = new Set();
  for (const part of range.split(",")) {
    const match = part.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!match) return [];
    const start = Number(match[1]), end = Number(match[2] ?? match[1]);
    if (start < 1 || end > pages.length || start > end) return [];
    for (let i = start; i <= end; i++) selected.add(pages[i - 1]);
  }
  return [...selected];
}

// Preview and export use the same normalized rectangles on the visible crop.
export function watermarkTiles(mark, stamp, width, height) {
  const n = mark.repeat;
  const scale = Math.min(width / stamp.width, height / stamp.height) * mark.size / (100 * n);
  const w = stamp.width * scale / width, h = stamp.height * scale / height;
  const left = (.04 + mark.position % 3 * .46) * (1 / n - w);
  const top = (.04 + Math.floor(mark.position / 3) * .46) * (1 / n - h);
  return Array.from({ length: n * n }, (_, i) => ({
    x: left + (i % n) / n, y: top + Math.floor(i / n) / n, width: w, height: h,
  }));
}

const names = { note: "Sticky note", highlight: "Highlight", underline: "Underline", strikeout: "Strikeout", squiggly: "Squiggly" };
const colors = { note: "#f59e0b", highlight: "#ffdb32", underline: "#2563eb", strikeout: "#ed3449", squiggly: "#795cdd" };

function makeStamp(mark, image, family) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const font = (mark.italic ? "italic " : "") + (mark.bold ? "700 " : "400 ") + "180px " + family;
  let w, h, offsetX, offsetY;
  if (image) {
    w = image.width;
    h = image.height;
  } else {
    ctx.font = font;
    ctx.textAlign = "center";
    const m = ctx.measureText(mark.text);
    w = m.actualBoundingBoxLeft + m.actualBoundingBoxRight + 12;
    h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent + 12;
    offsetX = (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2;
    offsetY = (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
  }
  const angle = mark.angle * Math.PI / 180;
  const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  const scale = Math.min(1, 2048 / Math.max(w * c + h * s, w * s + h * c));
  canvas.width = Math.ceil((w * c + h * s) * scale);
  canvas.height = Math.ceil((w * s + h * c) * scale);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(scale, scale);
  ctx.rotate(angle);
  ctx.globalAlpha = mark.opacity / 100;
  if (image) ctx.drawImage(image, -w / 2, -h / 2);
  else {
    ctx.font = font;
    ctx.textAlign = "center";
    ctx.fillStyle = mark.color;
    ctx.fillText(mark.text, offsetX, offsetY);
  }
  return canvas;
}

export function setupReview({ storeAsset, state, uid, visiblePages, sourceIndex, currentPage, pageViewport, pushHistory,
  syncHistoryButtons, redraw, setTool, updateLayers, jump, toast, fontFamilyCss, familyOptions, rotateRect }) {
  const el = id => document.getElementById(id);
  const wm = el("watermark-panel"), panel = el("annotate-panel"), form = el("wm-form");
  const dialog = el("annotation-dialog");
  for (const [section, tool] of [[wm, "watermark"], [panel, "annotate"], [dialog, "annotate"]]) {
    section.querySelector(".inspector-icon").append(document.querySelector('[data-tool="' + tool + '"] svg').cloneNode(true));
    const close = section.querySelector("[data-close]");
    if (close) close.onclick = () => setTool("select");
  }
  function sliders(root) {
    for (const input of root.querySelectorAll('input[type="range"]')) {
      input.nextElementSibling.textContent = input.value + (input.id === "wm-angle" ? "°" : "%");
      input.style.setProperty("--progress", 100 * (input.valueAsNumber - input.min) / (input.max - input.min) + "%");
    }
  }
  function row(parent, title, subtitle, edit, remove, color) {
    const entry = document.createElement("div");
    const button = document.createElement("button");
    const label = document.createElement("strong");
    label.textContent = title;
    label.dir = "auto";
    const detail = document.createElement("small");
    detail.textContent = subtitle;
    button.append(label, detail);
    button.onclick = edit;
    button.title = "Edit " + title;
    const trash = document.createElement("button");
    trash.title = "Delete " + title;
    trash.setAttribute("aria-label", trash.title);
    trash.append(el("type-remove").querySelector("svg").cloneNode(true));
    trash.onclick = remove;
    entry.style.setProperty("--entry-color", color);
    entry.append(button, trash);
    parent.append(entry);
  }

  // Keep image pixels outside history snapshots, including on documents with many pages.
  const assets = new Map(), stamps = new Map();
  for (const { key, label } of familyOptions(false)) el("wm-font").add(new Option(label, key));
  let draft, preview, editing, imageKey, generation = 0;
  const fields = ["text", "font", "color", "bold", "italic", "size", "opacity", "angle", "repeat", "position"];
  function stopDraft() {
    generation++;
    draft = preview = editing = imageKey = null;
    form.hidden = true;
    el("wm-new").hidden = false;
    el("wm-logo").removeAttribute("src");
  }
  function editMark(mark) {
    stopDraft();
    form.reset();
    editing = mark?.id;
    if (mark) {
      for (const name of fields) {
        const input = el("wm-" + name);
        if (input.type === "checkbox") input.checked = mark[name];
        else input.value = mark[name];
      }
      if (mark.asset) {
        imageKey = mark.asset;
        form.elements.source.value = "image";
        el("wm-logo").src = assets.get(imageKey).src;
      }
      if (mark.pages) {
        el("wm-pages").value = "custom";
        const pages = visiblePages();
        el("wm-range").value = mark.pages.map(id => pages.indexOf(id) + 1).filter(Boolean).join(", ");
      }
    }
    form.hidden = false;
    el("wm-new").hidden = true;
    el("wm-apply").textContent = mark ? "Update watermark" : "Apply watermark";
    refreshDraft();
  }
  function refreshDraft() {
    const token = ++generation;
    const image = form.elements.source.value === "image";
    el("wm-words").hidden = image;
    el("wm-picture").hidden = !image;
    el("wm-logo").hidden = !imageKey;
    const mode = el("wm-pages").value;
    el("wm-range").hidden = mode !== "custom";
    sliders(form);
    const ids = watermarkPages(mode, el("wm-range").value, visiblePages(), currentPage());
    const mark = { pages: mode === "all" ? null : ids, asset: image ? imageKey : null };
    for (const name of fields) {
      const input = el("wm-" + name);
      mark[name] = input.type === "checkbox" ? input.checked :
        input.type === "range" || name === "repeat" || name === "position" ? Number(input.value) : input.value.trim();
    }
    const invalid = !ids.length ? "Choose a valid page range." :
      image && !imageKey ? "Choose a PNG, JPEG or WebP image." : !image && !mark.text ? "Enter watermark text." : "";
    el("wm-status").textContent = invalid || `Preview on ${ids.length} page${ids.length === 1 ? "" : "s"}`;
    el("wm-status").classList.toggle("error", !!invalid);
    el("wm-apply").disabled = !!invalid;
    draft = invalid ? null : mark;
    preview = null;
    if (draft) {
      const family = fontFamilyCss(mark.font, null, true);
      const paint = () => {
        if (token !== generation) return;
        preview = makeStamp(mark, image ? assets.get(mark.asset) : null, family);
        redraw();
      };
      const font = (mark.italic ? "italic " : "") + (mark.bold ? "700 " : "400 ") + "180px " + family;
      if (!image && !document.fonts.check(font, mark.text)) {
        el("wm-apply").disabled = true;
        document.fonts.load(font, mark.text).catch(() => {}).then(() => {
          if (generation === token) { paint(); el("wm-apply").disabled = false; }
        });
        return;
      }
      paint();
    } else redraw();
  }
  form.oninput = event => { if (event.target.type !== "file") refreshDraft(); };
  el("wm-file").onchange = async event => {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = "";
    const image = new Image();
    const doc = state.pdfDoc;
    const url = URL.createObjectURL(file);
    image.src = url;
    try {
      await image.decode();
      if (doc !== state.pdfDoc || form.hidden) return;
      imageKey = uid();
      assets.set(imageKey, image);
      storeAsset("wm-" + imageKey, file);
      el("wm-logo").src = url;
      refreshDraft();
    } catch {
      toast("Could not open this image.");
    } finally {
      if (!assets.has(imageKey) || assets.get(imageKey) !== image) URL.revokeObjectURL(url);
    }
  };
  function library() {
    const list = el("wm-library");
    list.replaceChildren();
    for (const mark of state.watermarks) {
      const count = mark.pages?.filter(id => !state.deleted.has(id)).length;
      row(list, mark.asset ? "Image watermark" : mark.text,
        mark.pages ? count + (count === 1 ? " page" : " pages") : "All pages",
        () => editMark(mark), () => {
          pushHistory();
          state.watermarks = state.watermarks.filter(m => m !== mark);
          if (editing === mark.id) stopDraft();
          library();
          redraw();
        }, mark.asset ? "#64748b" : mark.color);
    }
  }
  el("wm-new").onclick = () => editMark();
  el("wm-cancel").onclick = () => { stopDraft(); redraw(); };
  form.onsubmit = event => {
    event.preventDefault();
    if (!draft || !preview) return;
    const index = state.watermarks.findIndex(m => m.id === editing);
    const mark = { ...draft, id: uid() };
    stamps.set(mark.id, preview);
    storeAsset("stamp-" + mark.id, preview);
    pushHistory();
    if (index < 0) state.watermarks.push(mark);
    else state.watermarks[index] = mark;
    stopDraft();
    library();
    redraw();
    toast("Watermark applied");
  };

  function dimensions(index) {
    const crop = state.crops[index] || { x: 0, y: 0, width: 1, height: 1 };
    const page = pageViewport(index, 1);
    return { crop, width: page.width * crop.width, height: page.height * crop.height };
  }
  function drawWatermarks(ctx, index, w, h) {
    function render(mark, stamp) {
      if (!stamp || (mark.pages && !mark.pages.includes(index))) return;
      const { crop, width, height } = dimensions(index);
      for (const r of watermarkTiles(mark, stamp, width, height)) {
        ctx.drawImage(stamp, (crop.x + r.x * crop.width) * w, (crop.y + r.y * crop.height) * h,
          r.width * crop.width * w, r.height * crop.height * h);
      }
    }
    for (const mark of state.watermarks) {
      if (mark.id !== editing) render(mark, stamps.get(mark.id));
    }
    if (draft) render(draft, preview);
  }
  function operations(items) {
    const pages = visiblePages();
    const watermarks = [];
    for (const mark of state.watermarks) {
      const stamp = stamps.get(mark.id);
      const placements = [];
      for (const index of mark.pages || pages) {
        if (state.deleted.has(index)) continue;
        const { width, height } = dimensions(index);
        for (const pos of watermarkTiles(mark, stamp, width, height)) {
          placements.push({ page_index: index, ...pos });
        }
      }
      if (placements.length) watermarks.push({ data_url: stamp.toDataURL(), placements });
    }
    const notes = items.filter(item => item.kind === "note").map(item => {
      const box = rotateRect(item, -(state.rotations[item.pageIndex] || 0));
      return { page_index: item.pageIndex, x: box.x + box.width / 2, y: box.y + box.height / 2,
        author: item.author, content: item.content, color: item.color };
    });
    return { watermarks, notes, annotation_changes: state.annotationChanges.filter(change => !state.deleted.has(change.page_index)) };
  }

  let mode = "note";
  let commentTarget;
  const originals = new Map();
  function imported(pageIndex) {
    const entries = originals.get(sourceIndex(pageIndex)) || [];
    const items = [];
    for (const entry of entries) {
      const change = state.annotationChanges.find(c => c.page_index === pageIndex && c.index === entry.index);
      if (change?.delete) continue;
      const rect = rotateRect(entry, state.rotations[pageIndex] || 0);
      const type = entry.kind === "text" ? { kind: "note" } : { kind: "markup", markupKind: entry.kind };
      items.push({ ...entry, ...change, ...rect, ...type, pageIndex });
    }
    return items;
  }
  function changeOriginal(item, remove) {
    const { pageIndex, index, author, color, content, opacity } = item;
    state.annotationChanges = state.annotationChanges.filter(c => c.page_index !== pageIndex || c.index !== index);
    state.annotationChanges.push({ page_index: pageIndex, index, author, color, content, opacity, delete: remove });
  }
  function selectMode(next) {
    mode = next;
    for (const button of panel.querySelectorAll("[data-mark]")) {
      button.setAttribute("aria-pressed", String(button.dataset.mark === next));
    }
    el("annotation-hint").textContent = next === "note" ?
      "Tap the page to leave a comment. Use Select to move a note." :
      "Drag across text to mark it. Select an entry below to add a comment.";
    el("annotation-color").value = colors[mode];
    el("annotation-fade").hidden = mode === "note";
    el("annotation-opacity").value = mode === "highlight" ? 50 : 100;
    sliders(panel);
    updateLayers();
  }
  for (const button of panel.querySelectorAll("[data-mark]")) button.onclick = () => selectMode(button.dataset.mark);
  el("annotation-opacity").oninput = () => sliders(panel);
  el("comment-opacity").oninput = () => sliders(dialog);
  function removeComment(item) {
    pushHistory();
    if (item.index != null) changeOriginal(item, true);
    else state.items = state.items.filter(it => it.id !== item.id);
    if (state.selectedId === item.id) state.selectedId = null;
    syncHistoryButtons();
    redraw();
  }
  function editComment(item) {
    commentTarget = item;
    const note = item.kind === "note";
    el("annotation-title").textContent = note ? "Sticky note" : "Edit markup";
    el("comment-type-label").hidden = note || item.index != null;
    el("comment-fade").hidden = note;
    el("comment-author").value = item.author || "";
    el("comment-text").value = item.content || "";
    el("comment-text").required = note;
    el("comment-text").setCustomValidity("");
    el("comment-color").value = item.color;
    el("comment-delete").hidden = item.index == null && !state.items.includes(item);
    if (!note) {
      el("comment-type").value = item.markupKind;
      el("comment-opacity").value = Math.round(item.opacity * 100);
      sliders(dialog);
    }
    dialog.showModal();
    el("comment-text").focus();
  }
  function addNote(index, x, y) {
    const previous = imported(index).find(it => it.kind === "note" &&
      x >= it.x && x <= it.x + it.width && y >= it.y && y <= it.y + it.height);
    if (previous) return editComment(previous);
    const { crop } = dimensions(index);
    const page = pageViewport(index, 1);
    const width = Math.min(crop.width, 24.3 / page.width);
    const height = Math.min(crop.height, 24.3 / page.height);
    editComment({ id: uid(), pageIndex: index, kind: "note", width, height,
      x: Math.max(crop.x, Math.min(crop.x + crop.width - width, x - width / 2)),
      y: Math.max(crop.y, Math.min(crop.y + crop.height - height, y - height / 2)),
      color: el("annotation-color").value, author: el("annotation-author").value.trim() });
  }
  el("comment-text").oninput = event => event.target.setCustomValidity("");
  el("annotation-cancel").onclick = () => dialog.close();
  el("comment-delete").onclick = () => { dialog.close(); removeComment(commentTarget); };
  el("annotation-form").onsubmit = event => {
    event.preventDefault();
    const item = commentTarget;
    const content = el("comment-text").value.trim();
    if (item.kind === "note" && !content) {
      el("comment-text").setCustomValidity("Write a comment first.");
      el("comment-text").reportValidity();
      return;
    }
    pushHistory();
    item.color = el("comment-color").value;
    item.author = el("comment-author").value.trim();
    item.content = content;
    if (item.kind === "markup") {
      item.markupKind = el("comment-type").value;
      item.opacity = el("comment-opacity").valueAsNumber / 100;
    }
    if (item.index != null) changeOriginal(item, false);
    else if (!state.items.includes(item)) {
      state.items.push(item);
      el("annotation-author").value = item.author;
    }
    dialog.close();
    syncHistoryButtons();
    redraw();
  };
  function listComments() {
    const pages = visiblePages();
    const items = state.items.filter(it => ["note", "markup"].includes(it.kind) && !state.deleted.has(it.pageIndex));
    for (const page of pages) items.push(...imported(page));
    const list = el("annotation-list");
    el("annotation-count").textContent = items.length;
    list.replaceChildren();
    for (const item of items.sort((a,b) => pages.indexOf(a.pageIndex) - pages.indexOf(b.pageIndex))) {
      const page = pages.indexOf(item.pageIndex) + 1;
      const kind = names[item.markupKind || "note"];
      row(list, item.content || kind, ["Page " + page, item.content && kind, item.author].filter(Boolean).join(" · "),
        () => {
          jump({ pageIndex: item.pageIndex, ...(item.rects?.[0] || item) });
          editComment(item);
        }, () => removeComment(item), item.color);
    }
    if (!items.length) list.textContent = "New notes and text marks will appear here.";
  }

  function sync() {
    const opening = wm.classList.contains("hidden") && state.tool === "watermark";
    wm.classList.toggle("hidden", state.tool !== "watermark");
    panel.classList.toggle("hidden", state.tool !== "annotate");
    if (state.tool === "watermark") {
      library();
      if (opening && !state.watermarks.length) editMark();
    } else if (!form.hidden) stopDraft();
    if (state.tool === "annotate") listComments();
  }

  function reset() {
    stopDraft();
    stamps.clear();
    originals.clear();
    state.annotationChanges = [];
    for (const asset of assets.values()) URL.revokeObjectURL(asset.src);
    assets.clear();
    state.watermarks = [];
    el("annotation-author").value = "";
    el("wm-library").replaceChildren();
    el("annotation-list").replaceChildren();
    selectMode("note");
  }
  reset();
  return {
    reset, sync, operations, drawWatermarks, addNote, editComment,
    restoreAsset(key, image, blob) {
      if (key.startsWith("wm-")) {
        image.src = URL.createObjectURL(blob);
        assets.set(key.slice(3), image);
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext("2d").drawImage(image, 0, 0);
      stamps.set(key.slice(6), canvas);
    },
    register(pages) {
      for (const page of pages) originals.set(page.page_index, page.annotations || []);
      if (state.tool === "annotate") listComments();
    },
    marking: () => state.tool === "annotate" && mode !== "note",
    markup: () => ({ markupKind: mode, color: el("annotation-color").value,
      opacity: el("annotation-opacity").valueAsNumber / 100, author: el("annotation-author").value.trim() }),
    pageChanged() {
      if (state.tool === "watermark" && !form.hidden) refreshDraft();
    },
    restored() {
      stopDraft();
      sync();
    },
    pending: () => state.tool === "watermark" && !form.hidden,
  };
}

export function drawNote(ctx, item, width, height) {
  ctx.translate(item.x * width, item.y * height);
  ctx.scale(item.width * width / 20, item.height * height / 20);
  ctx.fillStyle = item.color;
  ctx.strokeStyle = "#20242d";
  ctx.lineWidth = 1.3;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(1, 1);
  ctx.lineTo(19, 1);
  ctx.lineTo(19, 15);
  ctx.lineTo(9, 15);
  ctx.lineTo(3, 19);
  ctx.lineTo(3, 15);
  ctx.lineTo(1, 15);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(5, 6);
  ctx.lineTo(15, 6);
  ctx.moveTo(5, 10);
  ctx.lineTo(12, 10);
  ctx.stroke();
}
