import * as pdfjsLib from "/vendor/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.mjs";

let documentFonts = new Map();
const state = {
  file: null,
  pdfDoc: null,
  zoom: 1.0,
  tool: "select",
  spacePanning: false,
  color: "#2563eb",
  size: 16,
  pendingImageDataUrl: null,
  pendingSignatureDataUrl: null,
  pageOrder: [],
  rotations: {},
  deleted: new Set(),
  crops: {},
  textLinesByPage: {},
  cleanBgPages: new Set(),
  hoveredLineKey: null,
  searchMatches: [], // { pageIndex, x, y, width, height }
  activeSearchIdx: -1,
  items: [], // text, textReplace, markup, draw, shape, image, redact
  selectedId: null,
  undoStack: [],
  redoStack: [],
};

const appShell = document.querySelector(".app-shell");
const pdfUpload = document.getElementById("pdf-upload");
document.getElementById("choose-local-file").addEventListener("click", () => pdfUpload.click());
const imageUpload = document.getElementById("image-upload");
const fileNameEl = document.getElementById("file-name");
const backBtn = document.getElementById("back-btn");
const emptyStateEl = document.getElementById("empty-state");
const viewportEl = document.getElementById("viewport");
const pagesContainer = document.getElementById("pages-container");
const thumbnailsList = document.getElementById("thumbnails-list");
const sidebarEl = document.getElementById("sidebar");
const sidebarToggleBtn = document.getElementById("sidebar-toggle-btn");
const pageCountBadge = document.getElementById("page-count-badge");
const pagePillBar = document.getElementById("page-pill-bar");
const prevPageBtn = document.getElementById("prev-page-btn");
const nextPageBtn = document.getElementById("next-page-btn");
const pageJumpInput = document.getElementById("page-jump-input");
const pageTotalLabel = document.getElementById("page-total-label");
const toolsBar = document.getElementById("tools-bar");
const headerActions = document.getElementById("header-actions");
const editHeaderActions = document.getElementById("edit-header-actions");
const editUndoBtn = document.getElementById("edit-undo-btn");
const editRedoBtn = document.getElementById("edit-redo-btn");
const editDeleteBtn = document.getElementById("edit-delete-btn");
const editDoneBtn = document.getElementById("edit-done-btn");
const textFormatDock = document.getElementById("text-format-dock");
const formatSubrow = document.getElementById("format-subrow");
const fmtColorInput = document.getElementById("fmt-color-input");
const fmtBoldBtn = document.getElementById("fmt-bold-btn");
const fmtItalicBtn = document.getElementById("fmt-italic-btn");
const fmtUnderlineBtn = document.getElementById("fmt-underline-btn");
const colorPicker = document.getElementById("color-picker");
const sizeInput = document.getElementById("size-input");
const undoBtn = document.getElementById("undo-btn");
const redoBtn = document.getElementById("redo-btn");
const deleteItemBtn = document.getElementById("delete-item-btn");
const zoomOutBtn = document.getElementById("zoom-out-btn");
const zoomInBtn = document.getElementById("zoom-in-btn");
const zoomLabel = document.getElementById("zoom-label");
const exportBtn = document.getElementById("export-btn");

const searchToggleBtn = document.getElementById("search-toggle-btn");
const searchBar = document.getElementById("search-bar");
const searchInput = document.getElementById("search-input");
const searchCount = document.getElementById("search-count");
const searchPrevBtn = document.getElementById("search-prev-btn");
const searchNextBtn = document.getElementById("search-next-btn");
const searchCloseBtn = document.getElementById("search-close-btn");

const textSelectionMenu = document.getElementById("text-selection-menu");
const signatureModal = document.getElementById("signature-modal");
const signaturePad = document.getElementById("signature-pad");
const sigCloseBtn = document.getElementById("sig-close-btn");
const sigClearBtn = document.getElementById("sig-clear-btn");
const sigUseBtn = document.getElementById("sig-use-btn");
const toastEl = document.getElementById("toast");

let pendingSelectionData = null;

function showToast(msg, ms = 2400) {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toastEl.classList.add("hidden"), ms);
}

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function pushHistory() {
  state.undoStack.push(JSON.stringify(state.items));
  state.redoStack = [];
  syncHistoryButtons();
}

function syncHistoryButtons() {
  syncShapeOptions();
  undoBtn.disabled = state.undoStack.length === 0;
  redoBtn.disabled = state.redoStack.length === 0;
  if (deleteItemBtn) deleteItemBtn.disabled = !state.selectedId;
}

const shapeOptions = document.querySelector("#shape-options");
const shapePicker = document.querySelector("#shape-kind");
const shapeTypes = new Set(Array.from(shapePicker.querySelectorAll("input"), input => input.value));
const borderPicker = document.querySelector("#shape-border");
const fillPicker = document.querySelector("#shape-fill");
const transparentFill = document.querySelector("#shape-transparent");
const shapeDefaults = { color: borderPicker.value, fillColor: null };

function syncShapeOptions() {
  const selected = state.tool === "select" ? getSelectedItem() : null;
  const shape = selected?.kind === "shape" ? selected.shape : state.tool;
  const visible = state.pdfDoc && shapeTypes.has(shape);
  shapeOptions.classList.toggle("hidden", !visible);
  if (!visible) return;
  shapePicker.classList.toggle("hidden", !!selected);
  const style = selected || shapeDefaults;
  borderPicker.value = style.color;
  if (style.fillColor) fillPicker.value = style.fillColor;
  transparentFill.checked = !style.fillColor;
  shapeOptions.style.setProperty("--shape-border-color", borderPicker.value);
  shapeOptions.style.setProperty("--shape-fill-color", style.fillColor || "transparent");
  for (const input of [fillPicker, transparentFill]) input.parentElement.classList.toggle("hidden", shape === "arrow" || shape === "line");
}

shapeOptions.addEventListener("change", event => {
  if (shapePicker.contains(event.target)) {
    setActiveTool(event.target.value);
    return;
  }
  const selected = state.tool === "select" ? getSelectedItem() : null;
  const style = selected?.kind === "shape" ? selected : shapeDefaults;
  if (style === selected) pushHistory();
  if (event.target === borderPicker) style.color = borderPicker.value;
  else style.fillColor = event.target === transparentFill && transparentFill.checked ? null : fillPicker.value;
  syncShapeOptions();
  redrawAllOverlays();
});

function showAnnotToolbar() { syncShapeOptions(); }
function hideAnnotToolbar() { syncShapeOptions(); }

function deleteSelectedItem() {
  if (!state.selectedId) return;
  const target = getSelectedItem();
  pushHistory();
  state.items = state.items.filter((it) => it.id !== state.selectedId);
  state.selectedId = null;
  syncHistoryButtons();
  if (target?.kind === "textReplace") {
    refreshCleanPageBackground(target.pageIndex);
  }
  redrawAllOverlays();
}

deleteItemBtn?.addEventListener("click", deleteSelectedItem);

undoBtn.addEventListener("click", () => {
  if (!state.undoStack.length) return;
  state.redoStack.push(JSON.stringify(state.items));
  state.items = JSON.parse(state.undoStack.pop());
  state.selectedId = null;
  hideAnnotToolbar();
  syncHistoryButtons();
  refreshAllDirtyPages();
  redrawAllOverlays();
});

redoBtn.addEventListener("click", () => {
  if (!state.redoStack.length) return;
  state.undoStack.push(JSON.stringify(state.items));
  state.items = JSON.parse(state.redoStack.pop());
  state.selectedId = null;
  hideAnnotToolbar();
  syncHistoryButtons();
  refreshAllDirtyPages();
  redrawAllOverlays();
});

// Tool switching
toolsBar.addEventListener("click", (e) => {
  const btn = e.target.closest(".dock-btn");
  if (!btn) return;
  activeEditorSession?.commit();
  const tool = btn.dataset.toolName || btn.dataset.tool;

  if (tool === "signature") {
    openSignatureModal();
    return;
  }
  if (tool === "image") {
    imageUpload.click();
    return;
  }
  setActiveTool(tool === "shapes" ? shapePicker.querySelector(":checked").value : tool);
  if (tool === "editText") {
    showToast("Tap or drag any text on the PDF");
  }
});

function setActiveTool(tool) {
  state.tool = tool;
  document.querySelectorAll(".dock-btn").forEach((b) => {
    const t = b.dataset.toolName || b.dataset.tool;
    b.classList.toggle("active", t === tool || (t === "shapes" && shapeTypes.has(tool)));
  });
  syncShapeOptions();
  updateLayerInteractivity();
  hideTextSelectionMenu();
  if (tool !== "select") {
    state.selectedId = null;
    hideAnnotToolbar();
  }
  redrawAllOverlays();
}

function updateLayerInteractivity() {
  const isPan = state.tool === "pan" || state.spacePanning;
  viewportEl.classList.toggle("panning", isPan);
  document.querySelectorAll(".text-layer").forEach((tl) => {
    tl.classList.toggle("interactive", state.tool === "select" && !isPan);
  });
  document.querySelectorAll(".overlay-canvas").forEach((oc) => {
    // Lock touch-action in editText/drawing modes so finger drag moves text instead of scrolling
    const allowScroll = isPan || state.tool === "select";
    oc.classList.toggle("allow-touch-scroll", allowScroll);
  });
}

sidebarToggleBtn?.addEventListener("click", () => {
  sidebarEl.classList.toggle("open");
});

viewportEl.addEventListener("pointerdown", () => {
  if (sidebarEl.classList.contains("open")) {
    sidebarEl.classList.remove("open");
  }
});

colorPicker.addEventListener("input", (e) => {
  state.color = e.target.value;
});

sizeInput.addEventListener("input", (e) => {
  state.size = Math.max(1, Math.min(72, Number(e.target.value) || 16));
});

zoomInBtn.addEventListener("click", () => {
  state.zoom = Math.min(2.5, +(state.zoom + 0.15).toFixed(2));
  zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
  renderPages();
});

zoomOutBtn.addEventListener("click", () => {
  state.zoom = Math.max(0.4, +(state.zoom - 0.15).toFixed(2));
  zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
  renderPages();
});

function jumpToPageNumber(num) {
  const pages = visiblePages();
  if (!pages.length) return;
  const clamped = Math.max(1, Math.min(pages.length, Number(num) || 1));
  pageJumpInput.value = String(clamped);
  const origIdx = pages[clamped - 1];
  const target = document.querySelector(`.page-wrapper[data-page="${origIdx}"]`);
  target?.scrollIntoView({ behavior: "smooth", block: "start" });
}

pageJumpInput.addEventListener("change", () => jumpToPageNumber(pageJumpInput.value));
prevPageBtn?.addEventListener("click", () => jumpToPageNumber(Number(pageJumpInput.value) - 1));
nextPageBtn?.addEventListener("click", () => jumpToPageNumber(Number(pageJumpInput.value) + 1));


backBtn?.addEventListener("click", () => {
  if (activeEditorSession) {
    activeEditorSession.cancel();
    return;
  }
  if (!state.pdfDoc) return;
  state.pdfDoc = null;
  state.file = null;
  pagesContainer.innerHTML = "";
  thumbnailsList.innerHTML = "";
  emptyStateEl.classList.remove("hidden");
  pagePillBar?.classList.add("hidden");
  backBtn.classList.add("hidden");
  fileNameEl.textContent = "PDF Editor";
  exportBtn.disabled = true;
});

// Pan (Hand tool or Space + drag)
let panState = null;
viewportEl.addEventListener("pointerdown", (e) => {
  if (state.tool === "pan" || state.spacePanning) {
    panState = {
      x: e.clientX,
      y: e.clientY,
      sl: viewportEl.scrollLeft,
      st: viewportEl.scrollTop,
    };
    e.preventDefault();
  }
});
window.addEventListener("pointermove", (e) => {
  if (!panState) return;
  viewportEl.scrollLeft = panState.sl - (e.clientX - panState.x);
  viewportEl.scrollTop = panState.st - (e.clientY - panState.y);
});
window.addEventListener("pointerup", () => {
  panState = null;
});

// Image upload
imageUpload.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    state.pendingImageDataUrl = reader.result;
    setActiveTool("image");
    showToast("Click on a page to place the image");
  };
  reader.readAsDataURL(file);
  imageUpload.value = "";
});

// Smooth Signature Pad (quadratic bezier)
const sigCtx = signaturePad.getContext("2d");
let signingPointer = null;
let previousPoint = null;
let hasSignature = false;

function openSignatureModal() {
  signatureModal.classList.remove("hidden");
  sigUseBtn.disabled = !hasSignature;
}

sigCloseBtn.addEventListener("click", () => signatureModal.classList.add("hidden"));
sigClearBtn.addEventListener("click", () => {
  sigCtx.clearRect(0, 0, signaturePad.width, signaturePad.height);
  hasSignature = false;
  sigUseBtn.disabled = true;
});

function signaturePoint(event) {
  const rect = signaturePad.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * signaturePad.width / rect.width,
    y: (event.clientY - rect.top) * signaturePad.height / rect.height,
  };
}

signaturePad.addEventListener("pointerdown", event => {
  if (signingPointer !== null || event.button !== 0) return;
  event.preventDefault();
  signingPointer = event.pointerId;
  signaturePad.setPointerCapture(signingPointer);
  previousPoint = signaturePoint(event);
  sigCtx.fillStyle = sigCtx.strokeStyle = "#111827";
  sigCtx.lineWidth = 2.5;
  sigCtx.lineCap = sigCtx.lineJoin = "round";
  sigCtx.beginPath();
  sigCtx.arc(previousPoint.x, previousPoint.y, 1.25, 0, Math.PI * 2);
  sigCtx.fill();
  hasSignature = true;
  sigUseBtn.disabled = false;
});

function extendSignature(event) {
  if (signingPointer !== event.pointerId) return;
  const samples = event.getCoalescedEvents?.() || [];
  sigCtx.beginPath();
  sigCtx.moveTo(previousPoint.x, previousPoint.y);
  for (const sample of [...samples, event]) {
    previousPoint = signaturePoint(sample);
    sigCtx.lineTo(previousPoint.x, previousPoint.y);
  }
  sigCtx.stroke();
}
signaturePad.addEventListener("pointermove", extendSignature);
signaturePad.addEventListener("pointerup", extendSignature);
signaturePad.addEventListener("lostpointercapture", event => {
  if (event.pointerId === signingPointer) signingPointer = null;
});

sigUseBtn.addEventListener("click", () => {
  state.pendingSignatureDataUrl = signaturePad.toDataURL("image/png");
  signatureModal.classList.add("hidden");
  setActiveTool("signature");
  showToast("Click on a page to place your signature");
});

// Load PDF
let openRequest = 0;
pdfUpload.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    await loadPdfFile(file, ++openRequest);
  } catch (err) {
    console.error("Failed to open PDF:", err);
    showToast(`Failed to open PDF: ${err?.message || err}`, 5000);
  } finally {
    pdfUpload.value = "";
  }
});

async function fetchTextBlocks(file) {
  try {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch("/api/pdf/text-blocks", { method: "POST", body: fd });
    if (!res.ok) return;
    const data = await res.json();
    const fonts = new Map(Object.entries(data.font_families || {}));
    await Promise.all(Object.entries(data.fonts || {}).map(async ([name, encoded], index) => {
      const alias = "PdfFace" + uid() + index;
      try {
        const face = new FontFace(alias, "url(data:application/octet-stream;base64," + encoded + ")",
          { weight: String(data.font_weights?.[name] || 400) });
        document.fonts.add(await face.load());
        fonts.set(name, alias);
      } catch { /* Use the original installed face or the family fallback. */ }
    }));
    if (file !== state.file) return;
    for (const [source, face] of Object.entries(data.font_aliases || {})) {
      if (fonts.has(face)) fonts.set(source, fonts.get(face));
    }
    documentFonts = fonts;
    const map = {};
    for (const p of data.pages || []) {
      map[p.page_index] = p.lines || [];
    }
    state.textLinesByPage = map;
    redrawAllOverlays();
  } catch {
    // Non-fatal
  }
}

async function loadPdfFile(file, requestId) {
  const buffer = await file.arrayBuffer();
  if (requestId !== openRequest) return;
  const doc = await pdfjsLib.getDocument({ data: buffer }).promise;
  if (requestId !== openRequest) {
    await doc.destroy();
    return;
  }
  state.pdfDoc = doc;
  state.file = file;
  state.zoom = 1.0;
  zoomLabel.textContent = "100%";
  fileNameEl.textContent = file.name;
  state.pageOrder = Array.from({ length: state.pdfDoc.numPages }, (_, i) => i);
  state.rotations = {};
  state.deleted = new Set();
  state.crops = {};
  state.textLinesByPage = {};
  state.cleanBgPages = new Set();
  state.searchMatches = [];
  state.activeSearchIdx = -1;
  state.items = [];
  state.selectedId = null;
  state.undoStack = [];
  state.redoStack = [];
  syncHistoryButtons();
  hideAnnotToolbar();
  hideTextSelectionMenu();

  emptyStateEl.classList.add("hidden");
  backBtn?.classList.remove("hidden");
  pagePillBar?.classList.remove("hidden");
  exportBtn.disabled = false;
  pageJumpInput.disabled = false;

  // Auto-fit zoom on phone/tablet screens so the PDF fits cleanly inside viewport
  try {
    const firstPage = await state.pdfDoc.getPage(1);
    const baseVp = firstPage.getViewport({ scale: 1.35 });
    const availW = Math.max(240, viewportEl.clientWidth - 24);
    if (baseVp.width > availW) {
      state.zoom = Math.max(0.35, +(availW / baseVp.width).toFixed(2));
      zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
    }
  } catch {
    // Keep default zoom
  }

  fetchTextBlocks(file);
  await renderThumbnails();
  await renderPages();
}

function visiblePages() {
  return state.pageOrder.filter((idx) => !state.deleted.has(idx));
}

async function renderThumbnails() {
  thumbnailsList.innerHTML = "";
  const pages = visiblePages();
  pageCountBadge.textContent = String(pages.length);
  pageTotalLabel.textContent = `/ ${pages.length}`;
  pageJumpInput.max = String(pages.length);

  for (let pos = 0; pos < pages.length; pos++) {
    const origIdx = pages[pos];
    const page = await state.pdfDoc.getPage(origIdx + 1);
    const rot = (page.rotate + (state.rotations[origIdx] || 0)) % 360;
    const viewport = page.getViewport({ scale: 0.24, rotation: rot });

    const card = document.createElement("div");
    card.className = "thumb-card";

    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    canvas.addEventListener("click", () => {
      pageJumpInput.value = String(pos + 1);
      const target = document.querySelector(`.page-wrapper[data-page="${origIdx}"]`);
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    const actions = document.createElement("div");
    actions.className = "thumb-actions";
    actions.innerHTML = `<span>#${pos + 1}</span>`;

    const btns = document.createElement("div");
    btns.className = "thumb-btns";

    const rotBtn = document.createElement("button");
    rotBtn.textContent = "↻";
    rotBtn.title = "Rotate 90°";
    rotBtn.onclick = async () => {
      state.rotations[origIdx] = ((state.rotations[origIdx] || 0) + 90) % 360;
      await renderThumbnails();
      await renderPages();
    };

    const upBtn = document.createElement("button");
    upBtn.textContent = "↑";
    upBtn.title = "Move Up";
    upBtn.onclick = async () => {
      if (pos === 0) return;
      const a = state.pageOrder.indexOf(pages[pos]);
      const b = state.pageOrder.indexOf(pages[pos - 1]);
      [state.pageOrder[a], state.pageOrder[b]] = [state.pageOrder[b], state.pageOrder[a]];
      await renderThumbnails();
      await renderPages();
    };

    const downBtn = document.createElement("button");
    downBtn.textContent = "↓";
    downBtn.title = "Move Down";
    downBtn.onclick = async () => {
      if (pos === pages.length - 1) return;
      const a = state.pageOrder.indexOf(pages[pos]);
      const b = state.pageOrder.indexOf(pages[pos + 1]);
      [state.pageOrder[a], state.pageOrder[b]] = [state.pageOrder[b], state.pageOrder[a]];
      await renderThumbnails();
      await renderPages();
    };

    const delBtn = document.createElement("button");
    delBtn.className = "del-page";
    delBtn.textContent = "✕";
    delBtn.title = "Delete Page";
    delBtn.onclick = async () => {
      if (visiblePages().length <= 1) {
        showToast("Cannot delete the last remaining page");
        return;
      }
      state.deleted.add(origIdx);
      await renderThumbnails();
      await renderPages();
    };

    btns.append(rotBtn, upBtn, downBtn, delBtn);
    actions.append(btns);
    card.append(canvas, actions);
    thumbnailsList.append(card);
  }
}

async function renderPages() {
  if (!state.pdfDoc) return;
  pagesContainer.innerHTML = "";
  const pages = visiblePages();

  for (const origIdx of pages) {
    const page = await state.pdfDoc.getPage(origIdx + 1);
    const rot = (page.rotate + (state.rotations[origIdx] || 0)) % 360;
    const viewport = page.getViewport({ scale: 1.35 * state.zoom, rotation: rot });
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    const wrapper = document.createElement("div");
    wrapper.className = "page-wrapper";
    wrapper.dataset.page = String(origIdx);
    wrapper.style.width = `${viewport.width}px`;
    wrapper.style.height = `${viewport.height}px`;

    const pdfCanvas = document.createElement("canvas");
    pdfCanvas.className = "pdf-canvas";
    pdfCanvas.width = Math.floor(viewport.width * dpr);
    pdfCanvas.height = Math.floor(viewport.height * dpr);
    pdfCanvas.style.width = `${viewport.width}px`;
    pdfCanvas.style.height = `${viewport.height}px`;

    const overlayCanvas = document.createElement("canvas");
    overlayCanvas.className = "overlay-canvas";
    overlayCanvas.width = Math.floor(viewport.width * dpr);
    overlayCanvas.height = Math.floor(viewport.height * dpr);
    overlayCanvas.dataset.dpr = String(dpr);
    overlayCanvas.dataset.logicalW = String(viewport.width);
    overlayCanvas.dataset.logicalH = String(viewport.height);

    const textLayerDiv = document.createElement("div");
    textLayerDiv.className = "text-layer";
    textLayerDiv.dataset.page = String(origIdx);

    wrapper.append(pdfCanvas, overlayCanvas, textLayerDiv);
    pagesContainer.append(wrapper);

    await page.render({
      canvasContext: pdfCanvas.getContext("2d"),
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
    }).promise;
    await renderSelectableTextLayer(page, viewport, textLayerDiv);
    attachOverlayEvents(overlayCanvas, textLayerDiv, origIdx);
    if (state.items.some((it) => it.kind === "textReplace" && it.pageIndex === origIdx)) {
      refreshCleanPageBackground(origIdx);
    }
    drawOverlay(overlayCanvas, origIdx);
  }
  updateLayerInteractivity();
}

async function renderSelectableTextLayer(page, viewport, container) {
  const textContent = await page.getTextContent();
  container.innerHTML = "";
  for (const item of textContent.items) {
    if (!item.str) continue;
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontHeight = Math.hypot(tx[2], tx[3]);
    const angle = Math.atan2(tx[1], tx[0]);
    const span = document.createElement("span");
    span.textContent = item.str;
    span.style.left = `${tx[4]}px`;
    span.style.top = `${tx[5] - fontHeight}px`;
    span.style.fontSize = `${fontHeight}px`;
    span.style.fontFamily = "sans-serif";
    if (Math.abs(angle) > 0.01) {
      span.style.transform = `rotate(${angle}rad)`;
    }
    container.appendChild(span);
  }
}

// Text-Selection Floating Menu (Highlight, Underline, Strikeout, Redact, Copy)
function hideTextSelectionMenu() {
  textSelectionMenu.classList.add("hidden");
  pendingSelectionData = null;
}

document.addEventListener("mouseup", (e) => {
  if (state.tool !== "select" || state.spacePanning) return;
  if (textSelectionMenu.contains(e.target)) return;

  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.toString().trim()) {
    hideTextSelectionMenu();
    return;
  }

  const range = sel.getRangeAt(0);
  const anchorNode = range.commonAncestorContainer;
  const anchorEl = anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement;
  const textLayer = anchorEl?.closest(".text-layer");
  if (!textLayer) {
    hideTextSelectionMenu();
    return;
  }

  const pageIdx = Number(textLayer.dataset.page);
  const layerRect = textLayer.getBoundingClientRect();
  const clientRects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
  if (!clientRects.length) return;

  const normRects = clientRects.map((r) => ({
    x: Math.max(0, Math.min(1, (r.left - layerRect.left) / layerRect.width)),
    y: Math.max(0, Math.min(1, (r.top - layerRect.top) / layerRect.height)),
    width: Math.max(0.004, Math.min(1, r.width / layerRect.width)),
    height: Math.max(0.008, Math.min(1, r.height / layerRect.height)),
  }));

  pendingSelectionData = { pageIndex: pageIdx, rects: normRects, text: sel.toString() };
  const firstRect = clientRects[0];
  textSelectionMenu.style.left = `${Math.max(12, Math.min(window.innerWidth - 320, firstRect.left))}px`;
  textSelectionMenu.style.top = `${Math.max(54, firstRect.top - 44)}px`;
  textSelectionMenu.classList.remove("hidden");
});

textSelectionMenu.addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn || !pendingSelectionData) return;
  const action = btn.dataset.action;

  if (action === "copy") {
    navigator.clipboard?.writeText(pendingSelectionData.text);
    showToast("Copied selected text");
    window.getSelection()?.removeAllRanges();
    hideTextSelectionMenu();
    return;
  }

  if (action === "edit") {
    const selData = pendingSelectionData;
    const first = selData.rects[0];
    const wrapper = document.querySelector(`.page-wrapper[data-page="${selData.pageIndex}"]`);
    const canvas = wrapper?.querySelector(".overlay-canvas");
    window.getSelection()?.removeAllRanges();
    hideTextSelectionMenu();
    if (!wrapper || !canvas) return;

    const minX = Math.min(...selData.rects.map((r) => r.x));
    const minY = Math.min(...selData.rects.map((r) => r.y));
    const maxX = Math.max(...selData.rects.map((r) => r.x + r.width));
    const maxY = Math.max(...selData.rects.map((r) => r.y + r.height));
    const lines = (state.textLinesByPage[selData.pageIndex] || []).filter(line =>
      selData.rects.some(r => r.x < line.x + line.width && line.x < r.x + r.width &&
        r.y < line.y + line.height && line.y < r.y + r.height));
    const runs = selectedPdfRuns(lines, selData.text);
    const source = runs[0] || lines[0];
    const estFontSize = source?.font_size || Math.max(10, Math.round((first.height * 600) * 0.72));
    const style = { ...source, lineHeight: lines[0]?.line_height, originalPdfText: true, fontFamily: source?.font_family, width: maxX - minX,
      runs: runs.length ? runs : [{ ...source, text: selData.text }] };

    spawnInlineTextarea(wrapper, minX, minY, selData.text, estFontSize, style, (val, fmt) => {
      pushHistory();
      const id = uid();
      state.items.push({
        id,
        kind: "textReplace",
        pageIndex: selData.pageIndex,
        origX: minX,
        origY: minY,
        origWidth: maxX - minX,
        origHeight: maxY - minY,
        x: minX,
        y: minY,
        ...fmt,
        width: fmt.width,
        height: fmt.height,
        newText: val,
        fontSize: fmt.fontSize,
      });
      state.selectedId = id;
      syncHistoryButtons();
      refreshCleanPageBackground(selData.pageIndex);
      drawOverlay(canvas, selData.pageIndex);
    });
    return;
  }

  pushHistory();
  if (action === "redact") {
    for (const r of pendingSelectionData.rects) {
      state.items.push({
        id: uid(),
        kind: "redact",
        pageIndex: pendingSelectionData.pageIndex,
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        fillColor: "#000000",
      });
    }
    showToast("Redaction added (applied permanently on Export)");
  } else {
    const defaultColors = {
      highlight: "#ffd54f",
      underline: "#2563eb",
      strikeout: "#ef4444",
    };
    state.items.push({
      id: uid(),
      kind: "markup",
      markupKind: action,
      pageIndex: pendingSelectionData.pageIndex,
      rects: pendingSelectionData.rects,
      color: defaultColors[action] || state.color,
      opacity: action === "highlight" ? 0.45 : 1.0,
    });
  }

  window.getSelection()?.removeAllRanges();
  hideTextSelectionMenu();
  redrawAllOverlays();
});

function getSelectedItem() {
  return state.items.find((it) => it.id === state.selectedId) || null;
}

function fontFamilyCss(family, sourceFont) {
  if (sourceFont?.startsWith("Type3 (")) {
    const fallback = { sans: "Noto Sans", serif: "Noto Serif", mono: "Noto Sans Mono" }[family];
    const names = [documentFonts.get(sourceFont), fallback].filter(Boolean);
    return [...names.map(name => JSON.stringify(name)), fontFamilyCss(family)].join(", ");
  }
  if (sourceFont) return JSON.stringify(documentFonts.get(sourceFont) || sourceFont) + ", " + fontFamilyCss(family);
  if (family === "serif") return "'Times New Roman', Georgia, serif";
  if (family === "mono") return "'Courier New', Consolas, monospace";
  return "Helvetica, Arial, sans-serif";
}

function buildCanvasFont(fontSize, family = "sans", bold = false, italic = false, sourceFont = null, fontWeight = null) {
  const pxFont = fontSize * 1.35 * state.zoom;
  const weight = Number(fontWeight) || (bold ? 700 : 400);
  const style = `${italic ? "italic " : ""}${weight !== 400 ? `${weight} ` : ""}`;
  return { pxFont, css: `${style}${pxFont}px ${fontFamilyCss(family, sourceFont)}` };
}

function rgbCssToHex(rgb) {
  if (!rgb) return "#111827";
  if (rgb.startsWith("#")) return rgb;
  const m = rgb.match(/\d+/g);
  if (!m || m.length < 3) return "#111827";
  return (
    "#" +
    m
      .slice(0, 3)
      .map((n) => Number(n).toString(16).padStart(2, "0"))
      .join("")
  );
}

function textPaint(color, alpha = 255) {
  if (alpha === 255) return color;
  const hex = color.length === 4 ? "#" + [...color.slice(1)].map(c => c + c).join("") : color;
  return hex + alpha.toString(16).padStart(2, "0");
}

function cssAlpha(color) {
  const match = color.match(/^rgba\([^)]*,\s*([\d.]+)\)$/);
  return match ? Math.round(Number(match[1]) * 255) : 255;
}

function bgCssToHex(bg) {
  if (!bg || bg === "transparent" || bg === "none") return null;
  const rgba = bg.match(/^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgba && rgba[1] !== undefined && Number(rgba[1]) === 0) return null;
  return rgbCssToHex(bg);
}

function extractRunsFromEditor(editor, baseFmt) {
  const runs = [];
  const walk = (node, cur) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.nodeValue) runs.push({ ...cur, text: node.nodeValue });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.tagName === "BR") {
      runs.push({ ...cur, text: "\n" });
      return;
    }
    const st = node.style || {};
    const ds = node.dataset || {};
    const nextWeight =
      node.tagName === "B" || node.tagName === "STRONG" || st.fontWeight === "bold"
        ? 700
        : st.fontWeight === "normal"
          ? 400
          : Number(st.fontWeight) || cur.fontWeight || (cur.bold ? 700 : 400);
    const cssColor = getComputedStyle(node).color;
    const next = {
      sourceFont: ds.sourceFont ?? cur.sourceFont,
      fontSize: ds.ptSize ? Number(ds.ptSize) : parseFloat(getComputedStyle(node).fontSize) / (1.35 * state.zoom),
      fontFamily: ds.fontFamily || cur.fontFamily,
      fontWeight: nextWeight,
      bold: nextWeight >= 600,
      italic:
        node.tagName === "I" ||
        node.tagName === "EM" ||
        st.fontStyle === "italic"
          ? true
          : st.fontStyle === "normal"
            ? false
            : cur.italic,
      underline:
        node.tagName === "U" ||
        (st.textDecoration && st.textDecoration.includes("underline"))
          ? true
          : st.textDecoration === "none"
            ? false
            : cur.underline,
      color: rgbCssToHex(cssColor),
      alpha: cssAlpha(cssColor),
      bgColor: node !== editor && st.backgroundColor ? bgCssToHex(st.backgroundColor) : cur.bgColor,
    };
    const isBlock = node !== editor && (node.tagName === "DIV" || node.tagName === "P");
    if (isBlock && runs.length > 0 && !runs[runs.length - 1].text.endsWith("\n")) {
      runs.push({ ...cur, text: "\n" });
    }
    for (const child of node.childNodes) {
      walk(child, next);
    }
  };
  walk(editor, baseFmt);
  // Merge adjacent runs with identical style
  const merged = [];
  for (const r of runs) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.color === r.color && prev.alpha === r.alpha &&
      prev.bgColor === r.bgColor &&
      prev.bold === r.bold &&
      (prev.fontWeight || (prev.bold ? 700 : 400)) === (r.fontWeight || (r.bold ? 700 : 400)) &&
      prev.italic === r.italic &&
      prev.underline === r.underline &&
      Math.abs(prev.fontSize - r.fontSize) < 0.2 &&
      prev.sourceFont === r.sourceFont && prev.fontFamily === r.fontFamily
    ) {
      prev.text += r.text;
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

const LIST_PREFIX_RE = /^(?:[•◦▪✓]\s+|\d+\.\s+|[a-z]+\.\s+|[A-Z]+\.\s+|[ivxlcdm]+\.\s+)/;

function formatNumberPrefix(style, index) {
  const n = index + 1;
  if (style === "lower-alpha") return `${String.fromCharCode(97 + ((n - 1) % 26))}. `;
  if (style === "upper-alpha") return `${String.fromCharCode(65 + ((n - 1) % 26))}. `;
  if (style === "lower-roman") {
    const vals = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
    let rem = n;
    let res = "";
    for (const [v, sym] of vals) {
      while (rem >= v) { res += sym; rem -= v; }
    }
    return `${res}. `;
  }
  return `${n}. `;
}

function nextListPrefixForLine(lineText) {
  const bullet = lineText.match(/^([•◦▪✓]\s+)/);
  if (bullet) return bullet[1];
  const num = lineText.match(/^(\d+)\.\s+/);
  if (num) return `${Number(num[1]) + 1}. `;
  const roman = lineText.match(/^([ivxlcdm]+)\.\s+/);
  if (roman) {
    const map = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
    let total = 0;
    const s = roman[1];
    for (let i = 0; i < s.length; i++) {
      const cur = map[s[i]] || 0;
      const nxt = map[s[i + 1]] || 0;
      total += cur < nxt ? -cur : cur;
    }
    return formatNumberPrefix("lower-roman", total);
  }
  const alpha = lineText.match(/^([a-zA-Z])\.\s+/);
  if (alpha) {
    const ch = alpha[1];
    const isUpper = ch >= "A" && ch <= "Z";
    const base = isUpper ? 65 : 97;
    const idx = ch.charCodeAt(0) - base + 1;
    return `${String.fromCharCode(base + (idx % 26))}. `;
  }
  return null;
}

// Keep the API's PDF runs and the editor's saved runs interchangeable.
function editorRun(run, base) {
  const explicitWeight = run.font_weight ?? run.fontWeight;
  const weight = explicitWeight != null
    ? Number(explicitWeight)
    : run.bold == null
      ? Number(base.fontWeight) || 400
      : run.bold
        ? 700
        : 400;
  return {
    text: run.text,
    sourceFont: run.source_font ?? run.sourceFont,
    fontSize: Number(run.font_size ?? run.fontSize ?? base.fontSize),
    fontFamily: run.font_family ?? run.fontFamily ?? base.fontFamily,
    fontWeight: weight,
    bold: weight >= 600,
    italic: run.italic ?? base.italic,
    underline: run.underline ?? base.underline,
    color: run.color ?? base.color,
    alpha: run.alpha ?? base.alpha ?? 255,
    bgColor: run.bg_color ?? run.bgColor ?? null,
  };
}

function selectedPdfRuns(lines, text) {
  const runs = lines.flatMap((line, i) => {
    const lineRuns = Array.isArray(line.runs) ? line.runs : [];
    const newline = i && lineRuns.length
      ? [{ ...lineRuns[0], text: "\n" }]
      : i
        ? [{ ...line, text: "\n" }]
        : [];
    return [...newline, ...lineRuns];
  });
  const original = runs.map(run => run.text || "").join("");
  const wanted = text || "";
  let start = original.indexOf(wanted);

  // PDF.js can insert or omit whitespace relative to the PDF text runs.
  // Match the complete selection before taking styles from the source.
  if (start < 0) {
    const chars = [];
    for (const run of runs) {
      for (const char of run.text) {
        if (/\S/.test(char)) chars.push({ char, run });
      }
    }
    const compact = [...wanted].filter(char => /\S/.test(char)).join("");
    if (!compact) return [];
    const joined = chars.map(entry => entry.char).join("");
    const match = joined.indexOf(compact);
    if (match < 0) return [];
    let index = [...joined.slice(0, match)].length;
    let source = chars[index].run;
    const selected = [];
    for (const char of wanted) {
      if (/\S/.test(char)) source = chars[index++].run;
      if (selected.at(-1)?.source !== source) selected.push({ source, text: "" });
      selected.at(-1).text += char;
    }
    return selected.map(({ source, text }) => ({ ...source, text }));
  }
  let offset = 0;
  const selected = [];
  for (const run of runs) {
    const from = Math.max(0, start - offset);
    const to = Math.min(run.text.length, start + text.length - offset);
    if (from < to) selected.push({ ...run, text: run.text.slice(from, to) });
    offset += run.text.length;
  }
  return selected;
}

let activeEditorSession = null;

// Direct On-Page Rich Text Editor with Bottom Keyboard-Docked Formatting Bar (matches reference UI)
function spawnInlineTextarea(wrapper, normX, normY, initialText, fontSize, color, onCommit, onDelete = null) {
  if (activeEditorSession) activeEditorSession.cancel();
  document.querySelectorAll(".inline-editor-wrap").forEach((el) => el.remove());

  const styleOpts = typeof color === "object" ? { ...color } : { color };
  const firstRun = styleOpts.runs?.[0];
  const firstRunWeight = Number(firstRun?.font_weight ?? firstRun?.fontWeight);
  const fmt = {
    width: styleOpts.width,
    lineHeight: styleOpts.lineHeight,
    alignment: styleOpts.alignment || "left",
    sourceFont: firstRun?.source_font || firstRun?.sourceFont,
    fontSize: Number(fontSize) || 14,
    fontFamily: styleOpts.fontFamily || "sans",
    fontWeight: Number(styleOpts.fontWeight) || firstRunWeight || (styleOpts.bold ? 700 : 400),
    bold: !!(styleOpts.bold || firstRunWeight >= 600 || Number(styleOpts.fontWeight) >= 600),
    italic: !!styleOpts.italic,
    underline: !!styleOpts.underline,
    color: firstRun?.color || styleOpts.color || "#111827",
    alpha: firstRun?.alpha ?? styleOpts.alpha ?? 255,
    bgColor: styleOpts.bgColor || null,
  };
  const initialRuns = styleOpts.runs?.length
    ? styleOpts.runs.map(r => editorRun(r, fmt))
    : [{ ...fmt, text: initialText || "" }];

  const wrap = document.createElement("div");
  wrap.className = "inline-editor-wrap";
  wrap.style.left = normX * 100 + "%";
  wrap.style.top = normY * 100 + "%";
  wrap.style.maxWidth = Math.max(0, 1 - normX) * 100 + "%";
  const fixedWidth = styleOpts.width && (styleOpts.widthLocked || initialText.includes("\n") || fmt.alignment !== "left");
  wrap.style.width = fixedWidth ? styleOpts.width * 100 + "%" : "max-content";

  const editor = document.createElement("div");
  editor.className = "inline-page-textarea";
  editor.contentEditable = "true";
  editor.spellcheck = false;
  editor.addEventListener("paste", (event) => {
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain");
    if (text) document.execCommand("insertText", false, text);
  });

  editor.style.textAlign = fmt.alignment;
  if (fmt.lineHeight) {
    editor.style.lineHeight = String(fmt.lineHeight);
    editor.style.transform = `translateY(${(1.25 - fmt.lineHeight) / 2}em)`;
  }
  const basePx = fmt.fontSize * 1.35 * state.zoom;
  editor.style.fontSize = `${basePx}px`;
  editor.dataset.ptSize = String(fmt.fontSize);
  editor.style.fontFamily = fontFamilyCss(fmt.fontFamily, fmt.sourceFont);
  editor.style.color = textPaint(fmt.color, fmt.alpha);
  editor.style.fontWeight = String(fmt.fontWeight);
  editor.style.fontStyle = fmt.italic ? "italic" : "normal";

  const hex = fmt.color.replace("#", "");
  const r = parseInt(hex.slice(0, 2), 16) || 0;
  const g = parseInt(hex.slice(2, 4), 16) || 0;
  const b = parseInt(hex.slice(4, 6), 16) || 0;
  const isLightText = (0.299 * r + 0.587 * g + 0.114 * b) > 170;
  const defaultEditorBg = isLightText ? "rgba(15, 23, 42, 0.88)" : "rgba(255, 255, 255, 0.94)";
  editor.style.background = fmt.bgColor || defaultEditorBg;

  const renderRunsToEditor = (runsList) => {
    editor.innerHTML = "";
    for (const run of runsList) {
      const sp = document.createElement("span");
      sp.textContent = run.text;
      sp.dataset.sourceFont = run.sourceFont || "";
      sp.style.fontFamily = fontFamilyCss(run.fontFamily, run.sourceFont);
      sp.dataset.ptSize = String(run.fontSize);
      sp.dataset.fontFamily = run.fontFamily || fmt.fontFamily;
      sp.style.color = textPaint(run.color, run.alpha);
      if (run.bgColor) sp.style.backgroundColor = run.bgColor;
      sp.style.fontWeight = String(run.fontWeight || (run.bold ? 700 : 400));
      sp.style.fontStyle = run.italic ? "italic" : "normal";
      sp.style.textDecoration = run.underline ? "underline" : "none";
      const runPx = run.fontSize * 1.35 * state.zoom;
      sp.style.fontSize = `${runPx}px`;
      editor.appendChild(sp);
    }
  };
  renderRunsToEditor(initialRuns);

  const originalEditorHtml = editor.innerHTML;
  const originalAlignment = fmt.alignment;
  let savedRange = null;
  let activeTab = "weight";
  const saveSelection = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
      savedRange = sel.getRangeAt(0).cloneRange();
      const node = savedRange.startContainer;
      const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
      const selectedSize = Number(element.closest("[data-pt-size]")?.dataset.ptSize);
      if (selectedSize && selectedSize !== fmt.fontSize) {
        fmt.fontSize = selectedSize;
        if (activeTab === "size") renderFormatSubrow();
      }
      const weight = Number(getComputedStyle(element).fontWeight);
      if (weight && weight !== fmt.fontWeight) {
        fmt.fontWeight = weight;
        fmt.bold = weight >= 600;
        fmtBoldBtn.classList.toggle("active", fmt.bold);
        if (activeTab === "weight") renderFormatSubrow();
      }
    }
  };
  document.addEventListener("selectionchange", saveSelection);

  const applyStyleToSelection = (cssProp, cssVal, datasetUpdates = null) => {
    if (cssProp === "color" && savedRange?.collapsed) {
      editor.focus();
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(savedRange);
      document.execCommand("foreColor", false, cssVal);
      return;
    }
    const sel = window.getSelection();
    if (savedRange && sel) {
      sel.removeAllRanges();
      sel.addRange(savedRange);
    }
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed && editor.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      const span = document.createElement("span");
      span.style[cssProp] = cssVal;
      if (datasetUpdates) Object.assign(span.dataset, datasetUpdates);
      span.appendChild(range.extractContents());
      // Propagate new style to any nested spans inside the extracted fragment
      span.querySelectorAll("span").forEach((inner) => {
        inner.style[cssProp] = cssVal;
        if (datasetUpdates) Object.assign(inner.dataset, datasetUpdates);
      });
      range.insertNode(span);
      sel.removeAllRanges();
      const newRange = document.createRange();
      newRange.selectNodeContents(span);
      sel.addRange(newRange);
      savedRange = newRange.cloneRange();
    } else {
      editor.querySelectorAll("span").forEach((sp) => {
        sp.style[cssProp] = cssVal;
        if (datasetUpdates) Object.assign(sp.dataset, datasetUpdates);
      });
      editor.style[cssProp] = cssVal;
      if (datasetUpdates) Object.assign(editor.dataset, datasetUpdates);
    }
  };

  const renderFormatSubrow = () => {
    formatSubrow.innerHTML = "";
    if (activeTab === "weight") {
      const weights = [
        { label: "w100", weight: 100 },
        { label: "w200", weight: 200 },
        { label: "w300", weight: 300 },
        { label: "w350", weight: 350 },
        { label: "w400", weight: 400 },
        { label: "w450", weight: 450 },
        { label: "w500", weight: 500 },
        { label: "w550", weight: 550 },
        { label: "w600", weight: 600 },
        { label: "w650", weight: 650 },
        { label: "w700", weight: 700 },
        { label: "w750", weight: 750 },
        { label: "w800", weight: 800 },
        { label: "w850", weight: 850 },
        { label: "w900", weight: 900 },
        { label: "w950", weight: 950 },
      ];
      weights.forEach((w) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sub-pill";
        btn.textContent = w.label;
        btn.classList.toggle("active", fmt.fontWeight === w.weight);
        btn.addEventListener("pointerdown", (e) => e.preventDefault());
        btn.addEventListener("click", () => {
          fmt.fontWeight = w.weight;
          fmt.bold = w.weight >= 600;
          fmtBoldBtn.classList.toggle("active", fmt.bold);
          applyStyleToSelection("fontWeight", String(w.weight));
          renderFormatSubrow();
        });
        formatSubrow.appendChild(btn);
      });
      ["sans", "serif", "mono"].forEach((fam) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sub-pill";
        btn.textContent = fam === "sans" ? "Sans" : fam === "serif" ? "Serif" : "Mono";
        btn.classList.toggle("active", fmt.fontFamily === fam);
        btn.addEventListener("pointerdown", (e) => e.preventDefault());
        btn.addEventListener("click", () => {
          fmt.fontFamily = fam;
          fmt.sourceFont = "";
          applyStyleToSelection("fontFamily", fontFamilyCss(fam), { fontFamily: fam, sourceFont: "" });
          renderFormatSubrow();
        });
        formatSubrow.appendChild(btn);
      });
    } else if (activeTab === "size") {
      const sizes = new Set([fmt.fontSize, 8, 9, 10, 11, 12, 14, 16, 18, 19, 20, 21, 22, 23, 24, 28, 32, 36]);
      [...sizes].sort((a, b) => a - b).forEach((sz) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sub-pill";
        btn.textContent = String(sz);
        btn.classList.toggle("active", fmt.fontSize === sz);
        btn.addEventListener("pointerdown", (e) => e.preventDefault());
        btn.addEventListener("click", () => {
          fmt.fontSize = sz;
          const visPx = sz * 1.35 * state.zoom;
          applyStyleToSelection("fontSize", `${visPx}px`, {
            ptSize: String(sz),
          });
          renderFormatSubrow();
        });
        formatSubrow.appendChild(btn);
      });
    } else if (activeTab === "align") {
      for (const alignment of ["left", "center", "right", "justify"]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "sub-pill";
        button.textContent = alignment[0].toUpperCase() + alignment.slice(1);
        button.classList.toggle("active", fmt.alignment === alignment);
        button.setAttribute("aria-pressed", String(fmt.alignment === alignment));
        button.onpointerdown = e => e.preventDefault();
        button.onclick = () => {
          fmt.alignment = alignment;
          fmt.width = styleOpts.width || Math.min(0.4, 1 - normX);
          wrap.style.width = fmt.width * 100 + "%";
          editor.style.minWidth = "0";
          editor.style.width = "100%";
          editor.style.textAlign = alignment;
          renderFormatSubrow();
        };
        formatSubrow.appendChild(button);
      }
    } else if (activeTab === "color") {
      ["#111827", "#e5322d", "#2563eb", "#16a34a", "#7c3aed", "#d97706", "#ffffff"].forEach((col) => {
        const sw = document.createElement("button");
        sw.type = "button";
        sw.className = "sub-swatch";
        sw.style.background = col;
        sw.classList.toggle("active", fmt.color.toLowerCase() === col.toLowerCase());
        sw.addEventListener("pointerdown", (e) => e.preventDefault());
        sw.addEventListener("click", () => {
          fmt.color = col;
          fmtColorInput.value = col;
          applyStyleToSelection("color", col);
          renderFormatSubrow();
        });
        formatSubrow.appendChild(sw);
      });
    } else if (activeTab === "bg") {
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "sub-pill";
      clearBtn.textContent = "None";
      clearBtn.classList.toggle("active", !fmt.bgColor);
      clearBtn.addEventListener("pointerdown", (e) => e.preventDefault());
      clearBtn.addEventListener("click", () => {
        fmt.bgColor = null;
        applyStyleToSelection("backgroundColor", "transparent");
        editor.style.background = defaultEditorBg;
        renderFormatSubrow();
      });
      formatSubrow.appendChild(clearBtn);

      ["#fef08a", "#bbf7d0", "#bfdbfe", "#fbcfe8", "#fed7aa", "#e5e7eb", "#111827", "#ffffff"].forEach((col) => {
        const sw = document.createElement("button");
        sw.type = "button";
        sw.className = "sub-swatch";
        sw.style.background = col;
        sw.classList.toggle("active", !!fmt.bgColor && fmt.bgColor.toLowerCase() === col.toLowerCase());
        sw.addEventListener("pointerdown", (e) => e.preventDefault());
        sw.addEventListener("click", () => {
          fmt.bgColor = col;
          fmtColorInput.value = col;
          applyStyleToSelection("backgroundColor", col);
          renderFormatSubrow();
        });
        formatSubrow.appendChild(sw);
      });
    } else if (activeTab === "bullets" || activeTab === "numbers") {
      const applyList = (mode, styleVal) => {
        const curRuns = extractRunsFromEditor(editor, fmt);
        // Split runs into lines preserving per-run formatting
        const lines = [[]];
        for (const r of curRuns) {
          const parts = (r.text || "").split("\n");
          parts.forEach((part, idx) => {
            if (idx > 0) lines.push([]);
            if (part) lines[lines.length - 1].push({ ...r, text: part });
          });
        }
        const newRuns = [];
        lines.forEach((lineRuns, lineIdx) => {
          if (lineIdx > 0) newRuns.push({ ...(lineRuns[0] || fmt), text: "\n" });
          const lineStr = lineRuns.map((lr) => lr.text).join("");
          const match = lineStr.match(LIST_PREFIX_RE);
          let stripped = lineRuns.map((lr) => ({ ...lr }));
          if (match) {
            let toRemove = match[0].length;
            while (toRemove > 0 && stripped.length) {
              if (stripped[0].text.length <= toRemove) {
                toRemove -= stripped[0].text.length;
                stripped.shift();
              } else {
                stripped[0].text = stripped[0].text.slice(toRemove);
                toRemove = 0;
              }
            }
          }
          if (mode !== "none") {
            const prefix = mode === "bullet" ? styleVal : formatNumberPrefix(styleVal, lineIdx);
            const alreadySame = match && match[0] === prefix;
            if (!alreadySame) {
              const baseRun = stripped[0] || lineRuns[0] || { ...fmt };
              stripped.unshift({ ...baseRun, text: prefix });
            }
          }
          newRuns.push(...stripped);
        });
        renderRunsToEditor(newRuns.length ? newRuns : [{ ...fmt, text: mode === "bullet" ? styleVal : mode === "number" ? formatNumberPrefix(styleVal, 0) : "" }]);
        editor.focus();
      };

      const options =
        activeTab === "bullets"
          ? [
              { label: "• Bullet", mode: "bullet", val: "• " },
              { label: "◦ Circle", mode: "bullet", val: "◦ " },
              { label: "▪ Square", mode: "bullet", val: "▪ " },
              { label: "✓ Check", mode: "bullet", val: "✓ " },
              { label: "None", mode: "none", val: "" },
            ]
          : [
              { label: "1. 2. 3.", mode: "number", val: "decimal" },
              { label: "a. b. c.", mode: "number", val: "lower-alpha" },
              { label: "A. B. C.", mode: "number", val: "upper-alpha" },
              { label: "i. ii. iii.", mode: "number", val: "lower-roman" },
              { label: "None", mode: "none", val: "" },
            ];
      options.forEach((opt) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sub-pill";
        btn.textContent = opt.label;
        btn.addEventListener("pointerdown", (e) => e.preventDefault());
        btn.addEventListener("click", () => applyList(opt.mode, opt.val));
        formatSubrow.appendChild(btn);
      });
    }
  };

  // Switch top & bottom bars into Edit Formatting Mode
  headerActions.classList.add("hidden");
  editHeaderActions.classList.remove("hidden");
  editDeleteBtn.classList.toggle("hidden", !onDelete);
  toolsBar.classList.add("editing-text");
  pagePillBar?.classList.add("hidden");
  textFormatDock.classList.remove("hidden");

  fmtColorInput.value = fmt.color;
  fmtBoldBtn.classList.toggle("active", fmt.bold);
  fmtItalicBtn.classList.toggle("active", fmt.italic);
  fmtUnderlineBtn.classList.toggle("active", fmt.underline);
  textFormatDock.querySelectorAll(".fmt-circle").forEach((c) => {
    c.classList.toggle("active", c.dataset.tab === activeTab);
  });
  renderFormatSubrow();

  const onTabClick = (e) => {
    const c = e.target.closest(".fmt-circle");
    if (!c) return;
    activeTab = c.dataset.tab;
    textFormatDock.querySelectorAll(".fmt-circle").forEach((b) => b.classList.toggle("active", b === c));
    fmtColorInput.value = activeTab === "bg" ? (fmt.bgColor || "#fef08a") : fmt.color;
    renderFormatSubrow();
  };
  const onBold = () => {
    fmt.bold = !fmt.bold;
    fmt.fontWeight = fmt.bold ? 700 : 400;
    fmtBoldBtn.classList.toggle("active", fmt.bold);
    applyStyleToSelection("fontWeight", String(fmt.fontWeight));
    if (activeTab === "weight") renderFormatSubrow();
  };
  const onItalic = () => {
    fmt.italic = !fmt.italic;
    fmtItalicBtn.classList.toggle("active", fmt.italic);
    applyStyleToSelection("fontStyle", fmt.italic ? "italic" : "normal");
  };
  const onUnderline = () => {
    fmt.underline = !fmt.underline;
    fmtUnderlineBtn.classList.toggle("active", fmt.underline);
    applyStyleToSelection("textDecoration", fmt.underline ? "underline" : "none");
  };
  const onColorInput = () => {
    if (activeTab === "bg") {
      fmt.bgColor = fmtColorInput.value;
      applyStyleToSelection("backgroundColor", fmt.bgColor);
      renderFormatSubrow();
      return;
    }
    fmt.color = fmtColorInput.value;
    applyStyleToSelection("color", fmt.color);
  };
  const preventFocusLoss = (e) => e.preventDefault();

  const keepEditorSelection = (event) => {
    if (event.target.closest(".fmt-circle")) event.preventDefault();
  };
  textFormatDock.addEventListener("pointerdown", keepEditorSelection);
  textFormatDock.addEventListener("click", onTabClick);
  fmtBoldBtn.addEventListener("pointerdown", preventFocusLoss);
  fmtItalicBtn.addEventListener("pointerdown", preventFocusLoss);
  fmtUnderlineBtn.addEventListener("pointerdown", preventFocusLoss);
  fmtBoldBtn.addEventListener("click", onBold);
  fmtItalicBtn.addEventListener("click", onItalic);
  fmtUnderlineBtn.addEventListener("click", onUnderline);
  fmtColorInput.addEventListener("input", onColorInput);

  wrap.appendChild(editor);
  wrapper.appendChild(wrap);
  wrap.addEventListener("pointerdown", (e) => e.stopPropagation());
  wrap.addEventListener("pointerup", (e) => e.stopPropagation());
  wrap.addEventListener("click", (e) => e.stopPropagation());

  let done = false;
  const cleanup = () => {
    document.removeEventListener("selectionchange", saveSelection);
    textFormatDock.removeEventListener("pointerdown", keepEditorSelection);
    textFormatDock.removeEventListener("click", onTabClick);
    fmtBoldBtn.removeEventListener("pointerdown", preventFocusLoss);
    fmtItalicBtn.removeEventListener("pointerdown", preventFocusLoss);
    fmtUnderlineBtn.removeEventListener("pointerdown", preventFocusLoss);
    fmtBoldBtn.removeEventListener("click", onBold);
    fmtItalicBtn.removeEventListener("click", onItalic);
    fmtUnderlineBtn.removeEventListener("click", onUnderline);
    fmtColorInput.removeEventListener("input", onColorInput);
    editDoneBtn.onclick = null;
    editDeleteBtn.onclick = null;
    editUndoBtn.onclick = null;
    editRedoBtn.onclick = null;

    editHeaderActions.classList.add("hidden");
    headerActions.classList.remove("hidden");
    textFormatDock.classList.add("hidden");
    toolsBar.classList.remove("editing-text");
    if (state.pdfDoc) pagePillBar?.classList.remove("hidden");
    activeEditorSession = null;
  };

  const finish = (commit) => {
    if (done) return;
    done = true;
    const unchanged = editor.innerHTML === originalEditorHtml && fmt.alignment === originalAlignment;
    const runs = extractRunsFromEditor(editor, fmt);
    const plain = runs.map((rn) => rn.text).join("");
    const box = wrap.getBoundingClientRect();
    const page = wrapper.getBoundingClientRect();
    fmt.width = Math.min(1, Math.max(1, box.width) / page.width);
    fmt.height = Math.min(1, Math.max(1, box.height) / page.height);
    wrap.remove();
    cleanup();
    if (commit && !(styleOpts.originalPdfText && unchanged)) onCommit(plain, { ...fmt, runs });
  };

  activeEditorSession = { commit: () => finish(true), cancel: () => finish(false) };

  editDoneBtn.onclick = () => finish(true);
  editDeleteBtn.onclick = () => {
    done = true;
    wrap.remove();
    cleanup();
    if (onDelete) onDelete();
  };
  editUndoBtn.onclick = () => document.execCommand("undo");
  editRedoBtn.onclick = () => document.execCommand("redo");

  editor.focus();
  editor.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    }
  });

  editor.addEventListener("beforeinput", (e) => {
    if (e.isComposing || !e.cancelable ||
        !["insertParagraph", "insertLineBreak"].includes(e.inputType)) return;
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return;

    const before = range.cloneRange();
    before.selectNodeContents(editor);
    before.setEnd(range.startContainer, range.startOffset);
    const line = before.toString().split("\n").pop();
    const prefix = nextListPrefixForLine(line) || "";
    e.preventDefault();
    document.execCommand("insertLineBreak");
    if (prefix) document.execCommand("insertText", false, prefix);
  });
}

async function refreshCleanPageBackground(pageIdx) {
  if (!state.file) return;
  const wrapper = document.querySelector(`.page-wrapper[data-page="${pageIdx}"]`);
  const pdfCanvas = wrapper?.querySelector(".pdf-canvas");
  if (!pdfCanvas) return;

  const rects = state.items
    .filter((it) => it.kind === "textReplace" && it.pageIndex === pageIdx)
    .map((it) => ({
      x: it.origX,
      y: it.origY,
      width: it.origWidth,
      height: it.origHeight,
    }));

  try {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const fd = new FormData();
    fd.append("file", state.file);
    fd.append(
      "payload",
      JSON.stringify({
        page_index: pageIdx,
        rotation_delta: state.rotations[pageIdx] || 0,
        scale: 1.35 * state.zoom * dpr,
        rects,
      }),
    );
    const res = await fetch("/api/pdf/render-clean-page", { method: "POST", body: fd });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const ctx = pdfCanvas.getContext("2d");
      ctx.clearRect(0, 0, pdfCanvas.width, pdfCanvas.height);
      ctx.drawImage(img, 0, 0, pdfCanvas.width, pdfCanvas.height);
      URL.revokeObjectURL(url);
      if (rects.length > 0) state.cleanBgPages.add(pageIdx);
      else state.cleanBgPages.delete(pageIdx);
      const overlay = wrapper.querySelector(".overlay-canvas");
      if (overlay) drawOverlay(overlay, pageIdx);
    };
    img.src = url;
  } catch {
    // Non-fatal
  }
}

function refreshAllDirtyPages() {
  for (const pageIdx of visiblePages()) {
    const hasReplace = state.items.some((it) => it.kind === "textReplace" && it.pageIndex === pageIdx);
    if (hasReplace || state.cleanBgPages.has(pageIdx)) {
      refreshCleanPageBackground(pageIdx);
    }
  }
}

function redrawAllOverlays() {
  document.querySelectorAll(".overlay-canvas").forEach((canvas) => {
    const pageIdx = Number(canvas.parentElement.dataset.page);
    drawOverlay(canvas, pageIdx);
  });
}

function drawSmoothStroke(ctx, points, w, h) {
  if (points.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(points[0][0] * w, points[0][1] * h);
  if (points.length === 2) {
    ctx.lineTo(points[1][0] * w, points[1][1] * h);
  } else {
    for (let i = 1; i < points.length - 1; i++) {
      const mx = ((points[i][0] + points[i + 1][0]) / 2) * w;
      const my = ((points[i][1] + points[i + 1][1]) / 2) * h;
      ctx.quadraticCurveTo(points[i][0] * w, points[i][1] * h, mx, my);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last[0] * w, last[1] * h);
  }
  ctx.stroke();
}

function drawRichRuns(ctx, runs, startX, startY, maxWidthPx, fallback) {
  const list = Array.isArray(runs) && runs.length
    ? runs
    : [{
        text: fallback.text || "",
        fontSize: fallback.fontSize || 12,
        fontFamily: fallback.fontFamily || "sans",
        fontWeight: fallback.fontWeight || (fallback.bold ? 700 : 400),
        bold: !!fallback.bold,
        italic: !!fallback.italic,
        underline: !!fallback.underline,
        color: fallback.color || "#111827",
        bgColor: fallback.bgColor || null,
      }];

  const tokens = [];
  for (const r of list) {
    const parts = (r.text || "").split(/(\n|[^\S\n]+)/);
    for (const p of parts) {
      if (p) tokens.push({ ...r, text: p });
    }
  }

  let y = startY;
  let line = [];
  let width = 0;
  ctx.textBaseline = "top";
  function paint(wrapped) {
    while (line.length && !line.at(-1).text.trim()) width -= line.pop().width;
    const spare = Math.max(0, (maxWidthPx || width) - width);
    const gaps = line.filter(token => !token.text.trim()).length;
    let x = startX;
    if (fallback.alignment === "center") x += spare / 2;
    if (fallback.alignment === "right") x += spare;
    let height = (fallback.fontSize || 12) * 1.35 * state.zoom;
    for (const token of line) {
      ctx.font = token.css;
      if (token.bgColor && !fallback.bgColor) {
        ctx.fillStyle = token.bgColor;
        ctx.fillRect(x, y, token.width, Math.max(height, token.pxFont) * 1.15);
      }
      ctx.fillStyle = textPaint(token.color || "#111827", token.alpha);
      ctx.fillText(token.text, x, y);
      if (token.underline) ctx.fillRect(x, y + token.pxFont, token.width, Math.max(1, token.pxFont * 0.07));
      height = Math.max(height, token.pxFont);
      x += token.width;
      if (wrapped && fallback.alignment === "justify" && !token.text.trim()) x += spare / gaps;
    }
    y += height * (fallback.lineHeight || 1.25);
    line = [];
    width = 0;
  }
  for (const token of tokens) {
    if (token.text === "\n") { paint(false); continue; }
    const font = buildCanvasFont(token.fontSize, token.fontFamily, token.bold, token.italic, token.sourceFont || token.source_font, token.fontWeight || token.font_weight);
    ctx.font = font.css;
    const advance = ctx.measureText(token.text).width;
    if (maxWidthPx && line.length && token.text.trim() && width + advance > maxWidthPx) paint(true);
    if (!line.length && !token.text.trim()) continue;
    line.push({ ...token, ...font, width: advance });
    width += advance;
  }
  paint(false);
}

function drawOverlay(canvas, pageIdx, previewItem = null) {
  const ctx = canvas.getContext("2d");
  const dpr = Number(canvas.dataset.dpr || 1);
  const w = Number(canvas.dataset.logicalW || canvas.width);
  const h = Number(canvas.dataset.logicalH || canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Search match highlights
  state.searchMatches.forEach((m, idx) => {
    if (m.pageIndex !== pageIdx) return;
    ctx.save();
    ctx.fillStyle = idx === state.activeSearchIdx ? "rgba(249, 115, 22, 0.45)" : "rgba(250, 204, 21, 0.35)";
    ctx.fillRect(m.x * w, m.y * h, m.width * w, m.height * h);
    ctx.restore();
  });

  // Highlight only the currently hovered untouched text line in editText mode
  if (state.tool === "editText") {
    const lines = state.textLinesByPage[pageIdx] || [];
    lines.forEach((ln, idx) => {
      if (findReplacedItemForLine(pageIdx, ln)) return;
      const key = `${pageIdx}:${idx}`;
      if (state.hoveredLineKey !== key) return;
      ctx.save();
      ctx.strokeStyle = "#3b82f6";
      ctx.fillStyle = "rgba(59, 130, 246, 0.14)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 2]);
      ctx.fillRect(ln.x * w, ln.y * h, ln.width * w, ln.height * h);
      ctx.strokeRect(ln.x * w, ln.y * h, ln.width * w, ln.height * h);
      ctx.restore();
    });
  }

  const crop = state.crops[pageIdx];
  if (crop) {
    ctx.save();
    ctx.fillStyle = "rgba(15, 23, 42, 0.45)";
    ctx.fillRect(0, 0, w, h);
    ctx.clearRect(crop.x * w, crop.y * h, crop.width * w, crop.height * h);
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(crop.x * w, crop.y * h, crop.width * w, crop.height * h);
    ctx.restore();
  }

  const resizeGrip = canvas.parentElement.querySelector(".resize-grip");
  if (resizeGrip) resizeGrip.hidden = true;
  const pageItems = state.items.filter((it) => it.pageIndex === pageIdx);
  const textLayer = canvas.parentElement.querySelector(".text-layer");
  if (textLayer && window.matchMedia("(any-pointer: coarse)").matches) {
    const targets = new Map(Array.from(textLayer.querySelectorAll(".item-touch-target"), el => [el.dataset.id, el]));
    for (const item of pageItems) {
      if (state.tool !== "select" || state.spacePanning) break;
      const box = getItemBounds(item);
      let target = targets.get(item.id);
      if (!target) {
        target = document.createElement("div");
        target.className = "item-touch-target";
        target.dataset.id = item.id;
        textLayer.appendChild(target);
      }
      targets.delete(item.id);
      Object.assign(target.style, {
        left: (box.x * w - 4) + "px", top: (box.y * h - 4) + "px",
        width: (box.w * w + 8) + "px", height: (box.h * h + 8) + "px",
      });
    }
    for (const target of targets.values()) target.remove();
  }
  if (previewItem) pageItems.push(previewItem);

  for (const item of pageItems) {
    ctx.save();
    ctx.globalAlpha = item.opacity ?? 1.0;

    if (item.kind === "markup") {
      for (const r of item.rects) {
        if (item.markupKind === "highlight") {
          ctx.fillStyle = item.color;
          ctx.fillRect(r.x * w, r.y * h, r.width * w, r.height * h);
        } else if (item.markupKind === "underline") {
          ctx.strokeStyle = item.color;
          ctx.lineWidth = Math.max(1.5, 2 * state.zoom);
          ctx.beginPath();
          ctx.moveTo(r.x * w, (r.y + r.height) * h);
          ctx.lineTo((r.x + r.width) * w, (r.y + r.height) * h);
          ctx.stroke();
        } else if (item.markupKind === "strikeout") {
          ctx.strokeStyle = item.color;
          ctx.lineWidth = Math.max(1.5, 2 * state.zoom);
          ctx.beginPath();
          ctx.moveTo(r.x * w, (r.y + r.height / 2) * h);
          ctx.lineTo((r.x + r.width) * w, (r.y + r.height / 2) * h);
          ctx.stroke();
        }
      }
    } else if (item.kind === "textReplace") {
      ctx.globalAlpha = 1.0;
      if (item.newText.trim() || (item.runs && item.runs.length)) {
        if (item.bgColor) {
          ctx.fillStyle = item.bgColor;
          ctx.fillRect(item.x * w, item.y * h, (item.width || item.origWidth) * w, (item.height || item.origHeight) * h);
        }
        drawRichRuns(ctx, item.runs, item.x * w, item.y * h, (item.width || item.origWidth) * w, {
          alignment: item.alignment,
          lineHeight: item.lineHeight,
          text: item.newText,
          fontSize: item.fontSize,
          fontFamily: item.fontFamily,
          fontWeight: item.fontWeight || (item.bold ? 700 : 400),
          bold: item.bold,
          italic: item.italic,
          underline: item.underline,
          color: item.color,
          bgColor: item.bgColor || null,
        });
      }
    } else if (item.kind === "draw") {
      ctx.strokeStyle = item.color;
      ctx.lineWidth = item.strokeWidth * state.zoom;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.globalAlpha = item.isHighlight ? Math.min(0.4, item.opacity ?? 0.35) : (item.opacity ?? 1.0);
      drawSmoothStroke(ctx, item.points, w, h);
    } else if (item.kind === "shape") {
      if (item.fillColor) ctx.fillStyle = item.fillColor;
      ctx.strokeStyle = item.color;
      ctx.lineWidth = item.strokeWidth * state.zoom;
      const x0 = item.x * w;
      const y0 = item.y * h;
      const x1 = (item.x + item.width) * w;
      const y1 = (item.y + item.height) * h;
      if (item.shape === "rect") {
        if (item.fillColor) ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      } else if (item.shape === "circle") {
        ctx.beginPath();
        ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
        if (item.fillColor) ctx.fill();
        ctx.stroke();
      } else if (item.shape === "triangle") {
        ctx.beginPath();
        ctx.moveTo((x0 + x1) / 2, Math.min(y0, y1));
        ctx.lineTo(x1, Math.max(y0, y1));
        ctx.lineTo(x0, Math.max(y0, y1));
        ctx.closePath();
        if (item.fillColor) ctx.fill();
        ctx.stroke();
      } else if (item.shape === "line") {
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      } else if (item.shape === "arrow") {
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        const angle = Math.atan2(y1 - y0, x1 - x0);
        const head = Math.max(12, item.strokeWidth * 4);
        ctx.lineTo(x1 + head * Math.cos(angle + Math.PI * 0.82), y1 + head * Math.sin(angle + Math.PI * 0.82));
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1 + head * Math.cos(angle - Math.PI * 0.82), y1 + head * Math.sin(angle - Math.PI * 0.82));
        ctx.stroke();
      }
    } else if (item.kind === "redact") {
      ctx.fillStyle = item.fillColor === "#ffffff" ? "#ffffff" : "rgba(0, 0, 0, 0.88)";
      ctx.fillRect(item.x * w, item.y * h, item.width * w, item.height * h);
      ctx.strokeStyle = item.fillColor === "#ffffff" ? "#94a3b8" : "#ef4444";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(item.x * w, item.y * h, item.width * w, item.height * h);
    } else if (item.kind === "text") {
      if (item.bgColor) {
        ctx.fillStyle = item.bgColor;
        ctx.fillRect(item.x * w, item.y * h, item.width * w, item.height * h);
      }
      drawRichRuns(ctx, item.runs, item.x * w, item.y * h, item.width * w, {
        alignment: item.alignment,
        lineHeight: item.lineHeight,
        text: item.text,
        fontSize: item.fontSize,
        fontFamily: item.fontFamily,
        fontWeight: item.fontWeight || (item.bold ? 700 : 400),
        bold: item.bold,
        italic: item.italic,
        underline: item.underline,
        color: item.color,
        bgColor: item.bgColor || null,
      });
    } else if (item.kind === "image") {
      if (!(item._img instanceof HTMLImageElement)) {
        const img = new Image();
        img.onload = () => drawOverlay(canvas, pageIdx);
        img.src = item.dataUrl;
        item._img = img;
      }
      if (item._img.complete) {
        ctx.drawImage(item._img, item.x * w, item.y * h, item.width * w, item.height * h);
      }
    }

    if (item.id && item.id === state.selectedId) {
      ctx.globalAlpha = 1.0;
      const box = getItemBounds(item);
      if (box) {
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(box.x * w - 4, box.y * h - 4, box.w * w + 8, box.h * h + 8);
        if (item.kind !== "draw" && item.kind !== "markup") {
          if (resizeGrip && (state.tool === "select" || state.tool === "editText") && !state.spacePanning) {
            resizeGrip.style.left = Math.min(w, (box.x + box.w) * w + 4) + "px";
            resizeGrip.style.top = Math.min(h, (box.y + box.h) * h + 4) + "px";
            resizeGrip.hidden = false;
          }
          ctx.setLineDash([]);
          ctx.fillStyle = "#38bdf8";
          ctx.fillRect((box.x + box.w) * w - 1, (box.y + box.h) * h - 1, 9, 9);
        }
      }
    }
    ctx.restore();
  }
}

function wrapCanvasText(ctx, text, maxWidthPx) {
  const out = [];
  for (const para of (text || "").split("\n")) {
    if (!maxWidthPx || maxWidthPx <= 0) {
      out.push(para);
      continue;
    }
    const words = para.split(/\s+/);
    let line = "";
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidthPx && line) {
        out.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    out.push(line);
  }
  return out;
}

function isMultiLineBlock(origHeight, fontSize, canvas) {
  const h = Number(canvas.dataset.logicalH || canvas.height);
  const oneLinePx = fontSize * 1.35 * state.zoom * 1.75;
  return origHeight * h > oneLinePx;
}

function measureTextBoxNorm(canvas, text, fontSize, maxNormWidth = null, fontFamily = "sans", bold = false, italic = false) {
  const ctx = canvas.getContext("2d");
  const w = Number(canvas.dataset.logicalW || canvas.width);
  const h = Number(canvas.dataset.logicalH || canvas.height);
  const { pxFont, css } = buildCanvasFont(fontSize, fontFamily, bold, italic);
  ctx.save();
  ctx.font = css;
  const maxPxW = maxNormWidth ? maxNormWidth * w : null;
  const lines = wrapCanvasText(ctx, text || " ", maxPxW);
  const measuredMaxW = Math.max(24, ...lines.map((l) => ctx.measureText(l || " ").width));
  ctx.restore();
  const totalPxH = Math.max(pxFont * 1.15, lines.length * pxFont * 1.25);
  return {
    width: Math.min(0.95, (maxPxW ? Math.max(maxPxW, measuredMaxW * 0.9) : measuredMaxW) / w),
    height: Math.min(0.95, totalPxH / h),
  };
}

function getItemBounds(item) {
  if (item.kind === "draw") {
    const xs = item.points.map((p) => p[0]);
    const ys = item.points.map((p) => p[1]);
    return {
      x: Math.min(...xs),
      y: Math.min(...ys),
      w: Math.max(...xs) - Math.min(...xs),
      h: Math.max(...ys) - Math.min(...ys),
    };
  }
  if (item.kind === "markup") {
    const xs = item.rects.flatMap((r) => [r.x, r.x + r.width]);
    const ys = item.rects.flatMap((r) => [r.y, r.y + r.height]);
    return {
      x: Math.min(...xs),
      y: Math.min(...ys),
      w: Math.max(...xs) - Math.min(...xs),
      h: Math.max(...ys) - Math.min(...ys),
    };
  }
  if (item.kind === "text") {
    return { x: item.x, y: item.y, w: item.width || 0.15, h: item.height || 0.025 };
  }
  if (item.kind === "textReplace") {
    return { x: item.x, y: item.y, w: item.width, h: item.height };
  }
  return {
    x: Math.min(item.x, item.x + item.width),
    y: Math.min(item.y, item.y + item.height),
    w: Math.abs(item.width),
    h: Math.abs(item.height),
  };
}

function hitTest(pageIdx, nx, ny) {
  const candidates = state.items.filter((it) => it.pageIndex === pageIdx).reverse();
  for (const item of candidates) {
    const b = getItemBounds(item);
    if (!b) continue;
    const pad = item.kind === "text" || item.kind === "textReplace" ? 0.002 : 0.008;
    if (nx >= b.x - pad && nx <= b.x + b.w + pad && ny >= b.y - pad && ny <= b.y + b.h + pad) {
      return item;
    }
  }
  return null;
}

function hitResizeHandle(item, nx, ny) {
  if (!item || item.kind === "draw" || item.kind === "markup") return false;
  const b = getItemBounds(item);
  return Math.abs(nx - (b.x + b.w)) < 0.025 && Math.abs(ny - (b.y + b.h)) < 0.025;
}

function resizeSnapshot(item) {
  return {
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
  };
}

function resizeTextItem(item, start, dx, dy) {
  const width = start.width || 0.03;
  const height = start.height || 0.02;
  if (dx) item.widthLocked = true;
  item.width = Math.max(Math.min(width, 0.01), Math.min(width + dx, Math.max(width, 1 - start.x)));
  item.height = Math.max(Math.min(height, 0.01), Math.min(height + dy, Math.max(height, 1 - start.y)));
}

function findExistingTextLine(pageIdx, nx, ny, touchPad = 0) {
  const lines = state.textLinesByPage[pageIdx] || [];
  let best = null;
  let bestExact = false;
  let bestDist = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (findReplacedItemForLine(pageIdx, ln)) continue;
    const exact = nx >= ln.x && nx <= ln.x + ln.width && ny >= ln.y && ny <= ln.y + ln.height;
    const padded =
      exact ||
      (nx >= ln.x - touchPad &&
        nx <= ln.x + ln.width + touchPad &&
        ny >= ln.y - touchPad &&
        ny <= ln.y + ln.height + touchPad);
    if (!padded) continue;
    const cx = ln.x + ln.width / 2;
    const cy = ln.y + ln.height / 2;
    const dist = Math.hypot(nx - cx, ny - cy);
    if ((exact && !bestExact) || (exact === bestExact && dist < bestDist)) {
      bestExact = exact;
      bestDist = dist;
      best = { line: ln, index: i };
    }
  }
  return best;
}

function findReplacedItemForLine(pageIdx, ln) {
  return state.items.find(
    (it) =>
      it.kind === "textReplace" &&
      it.pageIndex === pageIdx &&
      Math.abs(it.origX - ln.x) < 0.002 &&
      Math.abs(it.origY - ln.y) < 0.002,
  );
}

function attachOverlayEvents(canvas, textLayerDiv, pageIdx) {
  let activeDraft = null;
  let dragTarget = null;
  let dragMode = null;
  let dragStart = null;
  let pendingEditLine = null;
  let suppressNextClick = false;
  const wrapper = canvas.parentElement;

  const normCoords = (e) => {
    const rect = canvas.getBoundingClientRect();
    return {
      nx: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      ny: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  // In 'select' mode, textLayer sits on top for text selection, so listen on wrapper too
  wrapper.addEventListener("dblclick", (e) => {
    if (state.tool !== "select") return;
    const { nx, ny } = normCoords(e);
    const hit = hitTest(pageIdx, nx, ny);
    if (hit && hit.kind === "text") {
      const styleObj = {
        alignment: hit.alignment,
        lineHeight: hit.lineHeight,
        color: hit.color,
        bgColor: hit.bgColor || null,
        fontFamily: hit.fontFamily || "sans",
        fontWeight: hit.fontWeight || (hit.bold ? 700 : 400),
        bold: !!hit.bold,
        italic: !!hit.italic,
        underline: !!hit.underline,
        width: hit.width,
        widthLocked: hit.widthLocked,
        runs: hit.runs,
      };
      spawnInlineTextarea(wrapper, hit.x, hit.y, hit.text, hit.fontSize, styleObj, (val, fmt) => {
        pushHistory();
        hit.text = val;
        hit.alignment = fmt.alignment;
        hit.runs = fmt.runs || [];
        hit.fontSize = fmt.fontSize;
        hit.fontFamily = fmt.fontFamily;
        hit.fontWeight = fmt.fontWeight;
        hit.bold = fmt.bold;
        hit.italic = fmt.italic;
        hit.underline = fmt.underline;
        hit.color = fmt.color;
        hit.bgColor = fmt.bgColor || null;
        hit.width = fmt.width;
        hit.height = fmt.height;
        drawOverlay(canvas, pageIdx);
      }, () => deleteSelectedItem());
    } else if (hit && hit.kind === "textReplace") {
      const styleObj = {
        alignment: hit.alignment,
        lineHeight: hit.lineHeight,
        color: hit.color,
        bgColor: hit.bgColor || null,
        fontFamily: hit.fontFamily || "sans",
        fontWeight: hit.fontWeight || (hit.bold ? 700 : 400),
        bold: !!hit.bold,
        italic: !!hit.italic,
        underline: !!hit.underline,
        width: hit.width,
        widthLocked: hit.widthLocked,
        runs: hit.runs,
      };
      spawnInlineTextarea(wrapper, hit.x, hit.y, hit.newText, hit.fontSize, styleObj, (val, fmt) => {
        pushHistory();
        hit.newText = val;
        hit.alignment = fmt.alignment;
        hit.runs = fmt.runs || [];
        hit.fontSize = fmt.fontSize;
        hit.fontFamily = fmt.fontFamily;
        hit.fontWeight = fmt.fontWeight;
        hit.bold = fmt.bold;
        hit.italic = fmt.italic;
        hit.underline = fmt.underline;
        hit.color = fmt.color;
        hit.bgColor = fmt.bgColor || null;
        hit.width = fmt.width;
        hit.height = fmt.height;
        drawOverlay(canvas, pageIdx);
      }, () => deleteSelectedItem());
    } else {
      const touchPad = e.pointerType === "touch" ? 0.02 : 0.008;
      const found = findExistingTextLine(pageIdx, nx, ny, touchPad);
      if (found) {
        const ln = found.line;
        const styleObj = {
          originalPdfText: true,
          color: ln.color || "#111827",
          fontFamily: ln.font_family || "sans",
          bold: !!ln.bold,
          italic: !!ln.italic,
          width: ln.width,
          lineHeight: ln.line_height,
          runs: ln.runs || [],
        };
        spawnInlineTextarea(wrapper, ln.x, ln.y, ln.text, ln.font_size || 12, styleObj, (val, fmt) => {
          pushHistory();
          const id = uid();
          state.items.push({
            id,
            kind: "textReplace",
            pageIndex: pageIdx,
            origX: ln.x,
            origY: ln.y,
            origWidth: ln.width,
            origHeight: ln.height,
            x: ln.x,
            y: ln.y,
            width: fmt.width,
            height: fmt.height,
            newText: val,
            alignment: fmt.alignment,
            lineHeight: fmt.lineHeight,
            runs: fmt.runs || [],
            fontSize: fmt.fontSize,
            fontFamily: fmt.fontFamily,
            fontWeight: fmt.fontWeight,
            bold: fmt.bold,
            italic: fmt.italic,
            underline: fmt.underline,
            color: fmt.color,
            bgColor: fmt.bgColor || null,
          });
          state.selectedId = id;
          syncHistoryButtons();
          refreshCleanPageBackground(pageIdx);
          drawOverlay(canvas, pageIdx);
        });
      }
    }
  });

  const grip = document.createElement("div");
  grip.className = "resize-grip";
  grip.hidden = true;
  wrapper.appendChild(grip);
  let resize = null;
  grip.addEventListener("pointerdown", (event) => {
    const item = getSelectedItem();
    if (!item || resize || !["select", "editText"].includes(state.tool) || state.spacePanning) return;
    event.preventDefault();
    event.stopPropagation();
    grip.setPointerCapture(event.pointerId);
    const rect = canvas.getBoundingClientRect();
    resize = { item, pointer: event.pointerId, x: event.clientX, y: event.clientY,
      width: item.width, height: item.height, pageWidth: rect.width, pageHeight: rect.height,
      start: item.kind === "text" || item.kind === "textReplace" ? resizeSnapshot(item) : null,
      changed: false };
  });
  grip.addEventListener("pointermove", (event) => {
    if (resize?.pointer !== event.pointerId) return;
    const { item, width, height, pageWidth, pageHeight } = resize;
    const dx = (event.clientX - resize.x) / pageWidth;
    const dy = (event.clientY - resize.y) / pageHeight;
    if (!resize.changed) {
      if (!dx && !dy) return;
      pushHistory();
      resize.changed = true;
    }
    const bounds = getItemBounds(item);
    if (resize.start) {
      resizeTextItem(item, resize.start, dx, dy);
      drawOverlay(canvas, pageIdx);
      return;
    }
    const nextWidth = Math.min(1 - bounds.x, Math.max(0.03, Math.abs(width) + dx));
    const nextHeight = Math.min(1 - bounds.y, Math.max(0.02, Math.abs(height) + dy));
    if (width < 0) item.x = bounds.x + nextWidth;
    if (height < 0) item.y = bounds.y + nextHeight;
    item.width = width < 0 ? -nextWidth : nextWidth;
    item.height = height < 0 ? -nextHeight : nextHeight;
    drawOverlay(canvas, pageIdx);
  });
  grip.addEventListener("lostpointercapture", (event) => {
    if (resize?.pointer === event.pointerId) resize = null;
  });

  // In 'select' mode, clicking an annotation on textLayer selects/drags it cleanly
  textLayerDiv.addEventListener("pointerdown", (e) => {
    if (state.tool !== "select" || state.spacePanning) return;
    const { nx, ny } = normCoords(e);
    if (!e.isPrimary) return;
    const touchId = e.pointerType === "touch" && e.target.closest(".item-touch-target")?.dataset.id;
    if (touchId) {
      const item = state.items.find(it => it.id === touchId);
      if (!item) return;
      e.preventDefault();
      textLayerDiv.setPointerCapture(e.pointerId);
      state.selectedId = item.id;
      dragTarget = item;
      dragMode = "touch-move";
      dragStart = { nx, ny, pointer: e.pointerId };
      syncHistoryButtons();
      redrawAllOverlays();
      return;
    }
    const selectedItem = state.items.find((it) => it.id === state.selectedId && it.pageIndex === pageIdx);
    const hit = hitTest(pageIdx, nx, ny);

    if ((selectedItem && hitResizeHandle(selectedItem, nx, ny)) || hit) {
      e.preventDefault();
      if (selectedItem && hitResizeHandle(selectedItem, nx, ny)) {
        textLayerDiv.setPointerCapture(e.pointerId);
        dragTarget = selectedItem;
        dragMode = "resize";
      } else {
        state.selectedId = hit.id;
        dragTarget = hit;
        dragMode = "move";
        showAnnotToolbar(hit, canvas);
      }
      dragStart = {
        nx,
        ny,
        originNx: nx,
        originNy: ny,
        resize: dragMode === "resize" &&
          (dragTarget.kind === "text" || dragTarget.kind === "textReplace")
          ? resizeSnapshot(dragTarget)
          : null,
      };
      pushHistory();
      drawOverlay(canvas, pageIdx);
    } else if (state.selectedId) {
      state.selectedId = null;
      hideAnnotToolbar();
      drawOverlay(canvas, pageIdx);
    }
  });

  // Use trusted 'click' event for tap-to-edit so iOS/iPadOS opens the virtual keyboard reliably
  canvas.addEventListener("click", (e) => {
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    if (state.tool !== "editText") return;
    const { nx, ny } = normCoords(e);
    const hitReplaced = hitTest(pageIdx, nx, ny);
    if (hitReplaced && hitReplaced.kind === "textReplace") {
      state.selectedId = hitReplaced.id;
      const styleObj = {
        alignment: hitReplaced.alignment,
        lineHeight: hitReplaced.lineHeight,
        color: hitReplaced.color,
        bgColor: hitReplaced.bgColor || null,
        fontFamily: hitReplaced.fontFamily || "sans",
        fontWeight: hitReplaced.fontWeight || (hitReplaced.bold ? 700 : 400),
        bold: !!hitReplaced.bold,
        italic: !!hitReplaced.italic,
        underline: !!hitReplaced.underline,
        width: hitReplaced.width,
        widthLocked: hitReplaced.widthLocked,
        runs: hitReplaced.runs,
      };
      spawnInlineTextarea(
        wrapper,
        hitReplaced.x,
        hitReplaced.y,
        hitReplaced.newText,
        hitReplaced.fontSize,
        styleObj,
        (val, fmt) => {
          pushHistory();
          hitReplaced.newText = val;
          hitReplaced.alignment = fmt.alignment;
          hitReplaced.runs = fmt.runs || [];
          hitReplaced.fontSize = fmt.fontSize;
          hitReplaced.fontFamily = fmt.fontFamily;
          hitReplaced.color = fmt.color;
          hitReplaced.bgColor = fmt.bgColor || null;
          hitReplaced.fontWeight = fmt.fontWeight;
          hitReplaced.bold = fmt.bold;
          hitReplaced.italic = fmt.italic;
          hitReplaced.underline = fmt.underline;
          hitReplaced.width = fmt.width;
          hitReplaced.height = fmt.height;
          drawOverlay(canvas, pageIdx);
        },
        () => deleteSelectedItem(),
      );
      return;
    }

    const touchPad = e.pointerType === "touch" || window.innerWidth <= 1024 ? 0.02 : 0.008;
    const found = findExistingTextLine(pageIdx, nx, ny, touchPad);
    if (found) {
      const ln = found.line;
      const styleObj = {
        originalPdfText: true,
        color: ln.color || "#111827",
        fontFamily: ln.font_family || "sans",
        bold: !!ln.bold,
        italic: !!ln.italic,
        width: ln.width,
        lineHeight: ln.line_height,
          runs: ln.runs || [],
      };
      spawnInlineTextarea(wrapper, ln.x, ln.y, ln.text, ln.font_size || 12, styleObj, (val, fmt) => {
        pushHistory();
        const id = uid();
        state.items.push({
          id,
          kind: "textReplace",
          pageIndex: pageIdx,
          origX: ln.x,
          origY: ln.y,
          origWidth: ln.width,
          origHeight: ln.height,
          x: ln.x,
          y: ln.y,
          width: fmt.width,
          height: fmt.height,
          newText: val,
          alignment: fmt.alignment,
          lineHeight: fmt.lineHeight,
          runs: fmt.runs || [],
          fontSize: fmt.fontSize,
          fontFamily: fmt.fontFamily,
          fontWeight: fmt.fontWeight,
          bold: fmt.bold,
          italic: fmt.italic,
          underline: fmt.underline,
          color: fmt.color,
          bgColor: fmt.bgColor || null,
        });
        state.selectedId = id;
        syncHistoryButtons();
        refreshCleanPageBackground(pageIdx);
        drawOverlay(canvas, pageIdx);
      });
    }
  });

  canvas.addEventListener("pointerdown", (e) => {
    if (state.tool === "pan" || state.spacePanning) return;
    const { nx, ny } = normCoords(e);

    if (state.tool === "editText") {
      // Do NOT preventDefault or setPointerCapture on initial touch so 'click' fires cleanly on iPad/phone
      const hitReplaced = hitTest(pageIdx, nx, ny);
      if (hitReplaced && hitReplaced.kind === "textReplace") {
        state.selectedId = hitReplaced.id;
        pendingEditLine = {
          existingItem: hitReplaced,
          startNx: nx,
          startNy: ny,
          moved: false,
        };
        dragTarget = hitReplaced;
        dragMode = "move";
        dragStart = { nx, ny };
        pushHistory();
        drawOverlay(canvas, pageIdx);
        return;
      }

      const touchPad = e.pointerType === "touch" || window.innerWidth <= 1024 ? 0.02 : 0.008;
      const found = findExistingTextLine(pageIdx, nx, ny, touchPad);
      if (found) {
        const ln = found.line;
        const existing = findReplacedItemForLine(pageIdx, ln);
        if (existing) {
          state.selectedId = existing.id;
          pendingEditLine = {
            existingItem: existing,
            startNx: nx,
            startNy: ny,
            moved: false,
          };
          dragTarget = existing;
          dragMode = "move";
          dragStart = { nx, ny };
          pushHistory();
          drawOverlay(canvas, pageIdx);
          return;
        }
        pendingEditLine = {
          line: ln,
          startNx: nx,
          startNy: ny,
          moved: false,
        };
      }
      return;
    }

    try { canvas.setPointerCapture(e.pointerId); } catch {}

    if (state.tool === "text") {
      e.preventDefault();
      spawnInlineTextarea(wrapper, nx, ny, "", state.size, state.color, (val, fmt) => {
        if (!val.trim()) return;
        pushHistory();
        const id = uid();
        state.items.push({
          id,
          kind: "text",
          pageIndex: pageIdx,
          x: nx,
          y: ny,
          width: fmt.width,
          height: fmt.height,
          text: val,
          alignment: fmt.alignment,
          lineHeight: fmt.lineHeight,
          runs: fmt.runs || [],
          fontSize: fmt.fontSize,
          fontFamily: fmt.fontFamily,
          fontWeight: fmt.fontWeight,
          bold: fmt.bold,
          italic: fmt.italic,
          underline: fmt.underline,
          color: fmt.color,
          bgColor: fmt.bgColor || null,
          opacity: 1.0,
        });
        state.selectedId = id;
        syncHistoryButtons();
        drawOverlay(canvas, pageIdx);
      });
      return;
    }

    if (state.tool === "signature" || state.tool === "image") {
      const dataUrl =
        state.tool === "signature" ? state.pendingSignatureDataUrl : state.pendingImageDataUrl;
      if (!dataUrl) {
        showToast(state.tool === "signature" ? "Draw a signature first" : "Pick an image first");
        return;
      }
      pushHistory();
      const id = uid();
      const item = {
        id,
        kind: "image",
        pageIndex: pageIdx,
        x: Math.max(0, nx - 0.1),
        y: Math.max(0, ny - 0.05),
        width: 0.22,
        height: state.tool === "signature"
          ? 0.22 * canvas.clientWidth / canvas.clientHeight * signaturePad.height / signaturePad.width
          : 0.1,
        dataUrl,
      };
      state.items.push(item);
      state.selectedId = id;
      syncHistoryButtons();
      setActiveTool("select");
      drawOverlay(canvas, pageIdx);
      showAnnotToolbar(item, canvas);
      return;
    }

    if (state.tool === "draw" || state.tool === "highlight") {
      activeDraft = {
        id: uid(),
        kind: "draw",
        pageIndex: pageIdx,
        points: [[nx, ny]],
        color: state.color,
        strokeWidth: state.tool === "highlight" ? Math.max(12, state.size) : Math.max(2, state.size / 4),
        isHighlight: state.tool === "highlight",
        opacity: state.tool === "highlight" ? 0.35 : 1.0,
      };
      return;
    }

    if (shapeTypes.has(state.tool)) {
      activeDraft = {
        id: uid(),
        kind: "shape",
        shape: state.tool,
        pageIndex: pageIdx,
        x: nx,
        y: ny,
        width: 0,
        height: 0,
        color: shapeDefaults.color,
        fillColor: ["arrow", "line"].includes(state.tool) ? null : shapeDefaults.fillColor,
        strokeWidth: Math.max(2, state.size / 5),
        opacity: 1.0,
      };
      return;
    }

    if (state.tool === "redact" || state.tool === "whiteout") {
      activeDraft = {
        id: uid(),
        kind: "redact",
        pageIndex: pageIdx,
        x: nx,
        y: ny,
        width: 0,
        height: 0,
        fillColor: state.tool === "whiteout" ? "#ffffff" : "#000000",
      };
      return;
    }

    if (state.tool === "crop") {
      activeDraft = { kind: "crop", x: nx, y: ny, width: 0, height: 0 };
    }
  });

  wrapper.addEventListener("pointermove", (e) => {
    const { nx, ny } = normCoords(e);

    if (state.tool === "editText") {
      if (pendingEditLine) {
        const dist = Math.hypot(nx - pendingEditLine.startNx, ny - pendingEditLine.startNy);
        if (!pendingEditLine.moved && dist > 0.006) {
          pendingEditLine.moved = true;
          try { canvas.setPointerCapture(e.pointerId); } catch {}
          if (!pendingEditLine.existingItem && pendingEditLine.line) {
            const ln = pendingEditLine.line;
            pushHistory();
            const id = uid();
            const wrapW = isMultiLineBlock(ln.height, ln.font_size || 12, canvas) ? ln.width : null;
            const measured = measureTextBoxNorm(canvas, ln.text, ln.font_size || 12, wrapW);
            const newItem = {
              id,
              kind: "textReplace",
              pageIndex: pageIdx,
              origX: ln.x,
              origY: ln.y,
              origWidth: ln.width,
              origHeight: ln.height,
              x: ln.x,
              y: ln.y,
              width: Math.max(ln.width, measured.width),
              height: Math.max(ln.height, measured.height),
              newText: ln.text,
              lineHeight: ln.line_height,
              runs: ln.runs.map(run => editorRun(run, {})),
              fontFamily: ln.font_family,
              bold: ln.bold,
              italic: ln.italic,
              fontSize: ln.font_size || 12,
              color: ln.color || "#111827",
            };
            state.items.push(newItem);
            state.selectedId = id;
            syncHistoryButtons();
            refreshCleanPageBackground(pageIdx);
            dragTarget = newItem;
            dragMode = "move";
            dragStart = { nx: pendingEditLine.startNx, ny: pendingEditLine.startNy };
          }
        }
      }

      if (dragTarget && dragStart) {
        const dx = nx - dragStart.nx;
        const dy = ny - dragStart.ny;
        dragStart = { nx, ny };
        dragTarget.x = Math.max(0, Math.min(0.98, dragTarget.x + dx));
        dragTarget.y = Math.max(0, Math.min(0.98, dragTarget.y + dy));
        canvas.style.cursor = "grabbing";
        drawOverlay(canvas, pageIdx);
        return;
      }

      const hitReplaced = hitTest(pageIdx, nx, ny);
      const touchPad = e.pointerType === "touch" ? 0.02 : 0.008;
      const found = findExistingTextLine(pageIdx, nx, ny, touchPad);
      const nextKey = found ? `${pageIdx}:${found.index}` : null;
      canvas.style.cursor = (hitReplaced?.kind === "textReplace" || found) ? "grab" : "default";
      if (nextKey !== state.hoveredLineKey) {
        state.hoveredLineKey = nextKey;
        drawOverlay(canvas, pageIdx);
      }
      return;
    }

    if (dragTarget && dragStart) {
      if (dragStart.pointer != null && dragStart.pointer !== e.pointerId) return;
      let dx = nx - dragStart.nx;
      let dy = ny - dragStart.ny;
      if (dragMode === "touch-move") {
        if (!dragStart.moved) {
          const rect = canvas.getBoundingClientRect();
          if (Math.hypot(dx * rect.width, dy * rect.height) < 3) return;
          pushHistory();
          dragStart.moved = true;
        }
        const box = getItemBounds(dragTarget);
        dx = Math.max(-box.x, Math.min(1 - box.x - box.w, dx));
        dy = Math.max(-box.y, Math.min(1 - box.y - box.h, dy));
      }
      Object.assign(dragStart, { nx, ny });
      if (dragMode === "resize") {
        if (dragStart.resize) {
          resizeTextItem(
            dragTarget,
            dragStart.resize,
            nx - dragStart.originNx,
            ny - dragStart.originNy,
          );
        } else {
          dragTarget.width = Math.max(0.03, (dragTarget.width || 0.2) + dx);
          dragTarget.height = Math.max(0.02, (dragTarget.height || 0.05) + dy);
        }
      } else if (dragTarget.kind === "draw") {
        dragTarget.points = dragTarget.points.map(([px, py]) => [px + dx, py + dy]);
      } else if (dragTarget.kind === "markup") {
        dragTarget.rects = dragTarget.rects.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy }));
      } else {
        dragTarget.x += dx;
        dragTarget.y += dy;
      }
      drawOverlay(canvas, pageIdx);
      showAnnotToolbar(dragTarget, canvas);
      return;
    }

    if (!activeDraft) return;
    if (activeDraft.kind === "draw") {
      activeDraft.points.push([nx, ny]);
    } else if (activeDraft.kind === "crop") {
      activeDraft.width = nx - activeDraft.x;
      activeDraft.height = ny - activeDraft.y;
      state.crops[pageIdx] = normalizeRect(activeDraft);
      drawOverlay(canvas, pageIdx);
      return;
    } else {
      activeDraft.width = nx - activeDraft.x;
      activeDraft.height = ny - activeDraft.y;
    }
    drawOverlay(canvas, pageIdx, activeDraft);
  });

  const finishPointer = (event) => {
    if (dragStart?.pointer != null && dragStart.pointer !== event.pointerId) return;
    if (pendingEditLine) {
      const info = pendingEditLine;
      pendingEditLine = null;
      if (!info.moved) {
        // Pop speculative history if existingItem; the 'click' handler opens the inline editor
        if (info.existingItem && state.undoStack.length) {
          state.undoStack.pop();
          syncHistoryButtons();
        }
      } else if (dragTarget) {
        suppressNextClick = true;
        setTimeout(() => { suppressNextClick = false; }, 120);
        showAnnotToolbar(dragTarget, canvas);
      }
      dragTarget = null;
      dragMode = null;
      dragStart = null;
      return;
    }

    if (dragTarget) {
      dragTarget = null;
      dragMode = null;
      dragStart = null;
      return;
    }
    if (!activeDraft) return;

    if (activeDraft.kind === "crop") {
      const norm = normalizeRect(activeDraft);
      if (norm.width > 0.05 && norm.height > 0.05) {
        state.crops[pageIdx] = norm;
        showToast("Crop region set for this page");
      } else {
        delete state.crops[pageIdx];
      }
      activeDraft = null;
      drawOverlay(canvas, pageIdx);
      return;
    }

    if (activeDraft.kind === "draw" && activeDraft.points.length < 2) {
      activeDraft = null;
      return;
    }

    if (activeDraft.kind === "redact") {
      const norm = normalizeRect(activeDraft);
      if (norm.width < 0.01 || norm.height < 0.01) {
        activeDraft = null;
        return;
      }
      Object.assign(activeDraft, norm);
    }

    pushHistory();
    state.items.push(activeDraft);
    state.selectedId = activeDraft.id;
    syncHistoryButtons();
    const created = activeDraft;
    activeDraft = null;
    drawOverlay(canvas, pageIdx);
    if (state.tool !== "draw" && state.tool !== "highlight") {
      showAnnotToolbar(created, canvas);
    }
  };

  window.addEventListener("pointerup", finishPointer);
  window.addEventListener("pointercancel", finishPointer);
}

function normalizeRect(r) {
  return {
    x: Math.min(r.x, r.x + r.width),
    y: Math.min(r.y, r.y + r.height),
    width: Math.abs(r.width),
    height: Math.abs(r.height),
  };
}

// Search (Ctrl+F)
function runSearch(query) {
  const q = query.trim().toLowerCase();
  state.searchMatches = [];
  state.activeSearchIdx = -1;
  if (!q) {
    searchCount.textContent = "0 matches";
    redrawAllOverlays();
    return;
  }
  for (const [pStr, lines] of Object.entries(state.textLinesByPage)) {
    const pIdx = Number(pStr);
    for (const ln of lines) {
      if (ln.text.toLowerCase().includes(q)) {
        state.searchMatches.push({
          pageIndex: pIdx,
          x: ln.x,
          y: ln.y,
          width: ln.width,
          height: ln.height,
        });
      }
    }
  }
  if (state.searchMatches.length > 0) {
    state.activeSearchIdx = 0;
    scrollToSearchMatch(0);
  }
  searchCount.textContent = `${state.searchMatches.length} matches`;
  redrawAllOverlays();
}

function scrollToSearchMatch(idx) {
  const m = state.searchMatches[idx];
  if (!m) return;
  const wrapper = document.querySelector(`.page-wrapper[data-page="${m.pageIndex}"]`);
  wrapper?.scrollIntoView({ behavior: "smooth", block: "center" });
}

searchToggleBtn.addEventListener("click", () => {
  searchBar.classList.toggle("hidden");
  if (!searchBar.classList.contains("hidden")) searchInput.focus();
});
searchCloseBtn.addEventListener("click", () => {
  searchBar.classList.add("hidden");
  runSearch("");
});
searchInput.addEventListener("input", () => runSearch(searchInput.value));
searchNextBtn.addEventListener("click", () => {
  if (!state.searchMatches.length) return;
  state.activeSearchIdx = (state.activeSearchIdx + 1) % state.searchMatches.length;
  scrollToSearchMatch(state.activeSearchIdx);
  redrawAllOverlays();
});
searchPrevBtn.addEventListener("click", () => {
  if (!state.searchMatches.length) return;
  state.activeSearchIdx = (state.activeSearchIdx - 1 + state.searchMatches.length) % state.searchMatches.length;
  scrollToSearchMatch(state.activeSearchIdx);
  redrawAllOverlays();
});

// Keyboard shortcuts
window.addEventListener("keydown", (e) => {
  const active = document.activeElement;
  const isTyping =
    ["INPUT", "TEXTAREA"].includes(active?.tagName) ||
    Boolean(active?.isContentEditable);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
    e.preventDefault();
    searchBar.classList.remove("hidden");
    searchInput.focus();
    return;
  }
  if (isTyping) return;

  if (e.code === "Space" && !state.spacePanning) {
    e.preventDefault();
    state.spacePanning = true;
    updateLayerInteractivity();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    undoBtn.click();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
    e.preventDefault();
    redoBtn.click();
  } else if (e.key === "Delete" && state.selectedId) {
    deleteSelectedItem();
  }
});

window.addEventListener("keyup", (e) => {
  if (e.code === "Space" && state.spacePanning) {
    state.spacePanning = false;
    updateLayerInteractivity();
  }
});

function serializeRun(r) {
  const explicitWeight = r.fontWeight ?? r.font_weight;
  const fontWeight = explicitWeight != null
    ? Number(explicitWeight)
    : r.bold
      ? 700
      : 400;
  return {
    text: r.text || "",
    source_font: r.sourceFont ?? r.source_font ?? null,
    font_size: Number(r.fontSize ?? r.font_size ?? 12),
    font_family: r.fontFamily || r.font_family || "sans",
    font_weight: fontWeight,
    bold: !!(r.bold || fontWeight >= 600),
    italic: !!r.italic,
    underline: !!r.underline,
    color: r.color || "#111827",
    alpha: r.alpha ?? 255,
    bg_color: r.bgColor ?? r.bg_color ?? null,
  };
}

function syncViewportHeight() {
  if (!appShell) return;
  if (window.visualViewport) {
    appShell.style.height = `${window.visualViewport.height}px`;
    if (window.visualViewport.offsetTop > 0) {
      window.scrollTo(0, 0);
    }
  }
}

window.visualViewport?.addEventListener("resize", syncViewportHeight);
window.visualViewport?.addEventListener("scroll", syncViewportHeight);

// Export PDF
exportBtn.addEventListener("click", async () => {
  if (!state.file) return;
  exportBtn.disabled = true;
  exportBtn.textContent = "Exporting...";

  try {
    const pages = [];
    for (let i = 0; i < state.pdfDoc.numPages; i++) {
      const rot = state.rotations[i] || 0;
      const del = state.deleted.has(i);
      const crop = state.crops[i] || null;
      if (rot !== 0 || del || crop) {
        pages.push({ page_index: i, rotate_delta: rot, delete: del, crop });
      }
    }

    const payload = {
      page_order: state.pageOrder,
      pages,
      texts: state.items
        .filter((it) => it.kind === "text")
        .map((it) => ({
          page_index: it.pageIndex,
          x: it.x,
          y: it.y,
          width: it.width,
          height: it.height,
          text: it.text,
          runs: (it.runs || []).map(serializeRun),
          alignment: it.alignment || "left",
          font_size: it.fontSize,
          font_family: it.fontFamily || "sans",
          font_weight: it.fontWeight || (it.bold ? 700 : 400),
          bold: !!it.bold,
          italic: !!it.italic,
          underline: !!it.underline,
          color: it.color,
          bg_color: it.bgColor || null,
          opacity: it.opacity ?? 1.0,
        })),
      text_replacements: state.items
        .filter((it) => it.kind === "textReplace")
        .map((it) => ({
          page_index: it.pageIndex,
          orig_x: it.origX,
          orig_y: it.origY,
          orig_width: it.origWidth,
          orig_height: it.origHeight,
          x: it.x,
          y: it.y,
          width: it.width,
          height: it.height,
          new_text: it.newText,
          line_height: it.lineHeight,
          runs: (it.runs || []).map(serializeRun),
          alignment: it.alignment || "left",
          font_size: it.fontSize,
          font_family: it.fontFamily || "sans",
          font_weight: it.fontWeight || (it.bold ? 700 : 400),
          bold: !!it.bold,
          italic: !!it.italic,
          underline: !!it.underline,
          color: it.color,
          bg_color: it.bgColor || null,
        })),
      text_markups: state.items
        .filter((it) => it.kind === "markup")
        .map((it) => ({
          page_index: it.pageIndex,
          kind: it.markupKind,
          rects: it.rects,
          color: it.color,
          opacity: it.opacity ?? 0.6,
        })),
      draws: state.items
        .filter((it) => it.kind === "draw")
        .map((it) => ({
          page_index: it.pageIndex,
          points: it.points,
          color: it.color,
          stroke_width: it.strokeWidth,
          opacity: it.opacity ?? 1.0,
          is_highlight: it.isHighlight,
        })),
      shapes: state.items
        .filter((it) => it.kind === "shape")
        .map((it) => ({
          page_index: it.pageIndex,
          shape: it.shape,
          x: it.x,
          y: it.y,
          width: it.width,
          height: it.height,
          stroke_color: it.color,
          fill_color: it.fillColor || null,
          stroke_width: it.strokeWidth,
          opacity: it.opacity ?? 1.0,
        })),
      images: state.items
        .filter((it) => it.kind === "image")
        .map((it) => ({
          page_index: it.pageIndex,
          x: it.x,
          y: it.y,
          width: it.width,
          height: it.height,
          data_url: it.dataUrl,
        })),
      redactions: state.items
        .filter((it) => it.kind === "redact")
        .map((it) => ({
          page_index: it.pageIndex,
          x: it.x,
          y: it.y,
          width: it.width,
          height: it.height,
          fill_color: it.fillColor || "#000000",
        })),
    };

    const formData = new FormData();
    formData.append("file", state.file);
    formData.append("operations", JSON.stringify(payload));

    const res = await fetch("/api/pdf/apply", {
      method: "POST",
      body: formData,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(errText || `HTTP ${res.status}`);
    }

    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = state.file.name.replace(/\.pdf$/i, "") + "_edited.pdf";
    a.click();
    URL.revokeObjectURL(url);
    showToast("Exported edited PDF!");
  } catch (err) {
    showToast(`Export failed: ${err.message}`, 4000);
  } finally {
    exportBtn.disabled = false;
    exportBtn.textContent = "Export PDF";
  }
});

async function openLinkedPdf() {
  const source = new URLSearchParams(location.search).get("pdf");
  if (!source) return;
  const requestId = ++openRequest;
  try {
    const url = new URL(source, location.href);
    if (!["https:", "http:"].includes(url.protocol)) {
      throw new Error("Use an HTTP or HTTPS PDF link.");
    }
    const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
    if (!response.ok) throw new Error(`PDF server returned HTTP ${response.status}.`);
    const blob = await response.blob();
    if (requestId !== openRequest) return;
    const filename = decodeURIComponent(url.pathname.split("/").pop() || "document.pdf");
    await loadPdfFile(new File([blob], filename, { type: "application/pdf" }), requestId);
  } catch (err) {
    if (requestId === openRequest) {
      console.error("Linked PDF could not be opened:", err);
      showToast("Could not open the linked PDF. Check the file URL and its sharing settings, or choose My File.", 7000);
    }
  }
}

openLinkedPdf();
