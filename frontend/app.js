import { createDraft } from "/draft.js?v=2";
import { families, familyOptions, weightOptions } from "/fonts.js?v=2";
import { setupStudio, listStyles, listChoices, backgrounds } from "/studio.js?v=12";
import { reorderedPages, setupPageDrag } from "/page-order.js?v=1";
import { resizeTextBox, relocateTextBox, textBoxPosition, textDragScroll } from "/text-drag.js?v=5";
import { setupImageCrop } from "/image-crop.js?v=2";
import { setupImages } from "/images.js?v=10";
import { setupSigning } from "/signing.js?v=8";
import { setupReview, drawNote } from "/review.js?v=2";
import * as pdfjsLib from "/vendor/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.mjs";

let documentFonts = new Map();
const state = {
  file: null,
  pdfDoc: null,
  zoom: 1.0,
  fitWidth: true,
  fitPage: false,
  initialFit: true,
  pages: [],
  tool: "select",
  spacePanning: false,
  color: "#2563eb",
  size: 16,
  pageOrder: [],
  rotations: {},
  deleted: new Set(),
  crops: {},
  textLinesByPage: {},
  cleanBgPages: new Set(),
  hoveredLineKey: null,
  selectedLine: null,
  searchMatches: [], // { pageIndex, x, y, width, height }
  activeSearchIdx: -1,
  watermarks: [],
  annotationChanges: [],
  items: [], // note, text, textReplace, markup, draw, shape, image, redact
  selectedId: null,
  undoStack: [],
  redoStack: [],
};

const appShell = document.querySelector(".app-shell");
const pdfUpload = document.getElementById("pdf-upload");
const uploadNewPdf = document.getElementById("upload-new-pdf");
for (const button of [document.getElementById("choose-local-file"), uploadNewPdf]) {
  button.addEventListener("click", () => pdfUpload.click());
}
const fileNameEl = document.getElementById("file-name");
const backBtn = document.getElementById("back-btn");
const emptyStateEl = document.getElementById("empty-state");
const viewportEl = document.getElementById("viewport");
const pagesContainer = document.getElementById("pages-container");
const thumbnailsList = document.getElementById("thumbnails-list");
const sidebarEl = document.getElementById("sidebar");
const sidebarToggleBtn = document.getElementById("sidebar-toggle-btn");
const pageCountBadge = document.getElementById("page-count-badge");
const addPageBtn = document.getElementById("add-page-btn");
const removePageBtn = document.getElementById("remove-page-btn");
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
const printBtn = document.getElementById("print-btn");
const exportBtn = document.getElementById("export-btn");

const searchToggleBtn = document.getElementById("search-toggle-btn");
const searchBar = document.getElementById("search-bar");
const searchInput = document.getElementById("search-input");
const searchCount = document.getElementById("search-count");
const searchPrevBtn = document.getElementById("search-prev-btn");
const searchNextBtn = document.getElementById("search-next-btn");
const searchCloseBtn = document.getElementById("search-close-btn");

const textSelectionMenu = document.getElementById("text-selection-menu");
const toastEl = document.getElementById("toast");

let pendingSelectionData = null;
let sampleCoverId = null;

function showToast(msg, ms = 2400) {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toastEl.classList.add("hidden"), ms);
}

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

// Appended pages are serializable descriptors, never PDF.js page proxies.
function sourceIndex(index) {
  return state.pages[index]?.source_page ?? index;
}

function blankPages() {
  return state.pages.slice(state.pdfDoc.numPages);
}

function documentSnapshot() {
  return {
    watermarks: state.watermarks, annotationChanges: state.annotationChanges,
    items: state.items, imagesReady: state.imagesReady, rotations: state.rotations, crops: state.crops,
    pageOrder: state.pageOrder, deleted: [...state.deleted], blanks: blankPages(), current: currentPageIndex(),
  };
}

function historySnapshot() {
  return JSON.stringify(documentSnapshot());
}

function restoreHistory(snapshot, initial = false) {
  const { watermarks, annotationChanges, items, rotations, imagesReady, crops, pageOrder, deleted, blanks, current } = initial ? snapshot : JSON.parse(snapshot);
  setCropSelection(null);
  const layoutChanged = initial || JSON.stringify(crops) !== JSON.stringify(state.crops) ||
    pageOrder.join() !== state.pageOrder.join() ||
    deleted.join() !== [...state.deleted].join() ||
    JSON.stringify(rotations) !== JSON.stringify(state.rotations);
  state.watermarks = watermarks;
  state.annotationChanges = annotationChanges;
  state.rotations = rotations;
  state.crops = crops;
  if (layoutChanged) {
    state.pages = state.pages.slice(0, state.pdfDoc.numPages).concat(blanks);
    state.pageOrder = pageOrder;
    state.deleted = new Set(deleted);
    images.syncCopies();
  }
  state.items = imagesReady ? items : [...images.originals(), ...items];
  review.restored();
  if (layoutChanged && !initial) {
    refreshPageList(current);
  }
}

function appendHistory(stack, snapshot) {
  const entries = stack === "undo" ? state.undoStack : state.redoStack;
  draft.record(stack, entries.length, snapshot);
  entries.push(snapshot);
}

function pushHistory(snapshot = historySnapshot()) {
  appendHistory("undo", snapshot);
  if (state.redoStack.length) draft.discardRedo();
  state.redoStack = [];
  syncHistoryButtons();
}

function syncHistoryButtons() {
  syncPageTransfer();
  review.sync();
  syncShapeOptions();
  undoBtn.disabled = state.undoStack.length === 0;
  redoBtn.disabled = state.redoStack.length === 0;
  if (deleteItemBtn) deleteItemBtn.disabled = !state.selectedId;
}

let editingShapeId = null;
const shapeOptions = document.querySelector("#shape-options");
const shapePicker = document.querySelector("#shape-kind");
const shapeTypes = new Set(Array.from(shapePicker.querySelectorAll("input"), input => input.value));
const shapeDefaults = { color: "#000000", fillColor: null, strokeWidth: 3, opacity: 0.8 };
const highlightDefaults = { color: "#ffeb36", opacity: 0.45 };
const drawDefaults = { color: "#000000", fillColor: null, strokeWidth: 4, opacity: 1 };
const shapeWidth = document.querySelector("#shape-width");
const shapeOpacity = document.querySelector("#shape-opacity");
const palettes = shapeOptions.querySelectorAll(".paint-colors");
const paintTitle = document.getElementById("paint-title");
const paintIcon = document.getElementById("paint-icon");
const paintSample = document.getElementById("paint-sample");
const swatches = [
  ["Black", "#000000"], ["Gray", "#bfbfbf"], ["White", "#ffffff"],
  ["Red", "#ff0000"], ["Orange", "#ff942e"], ["Yellow", "#ffeb36"],
  ["Lime", "#a5cf36"], ["Teal", "#12b59a"], ["Blue", "#2196f3"],
  ["Indigo", "#5359e8"], ["Purple", "#7b1fa2"], ["Magenta", "#df39ee"],
];

for (const palette of palettes) {
  const grid = palette.querySelector(".shape-colors");
  for (const [name, color] of swatches) {
    const button = document.createElement("button");
    button.type = "button";
    button.title = name;
    button.setAttribute("aria-label", name);
    button.dataset.color = color;
    button.style.backgroundColor = color;
    const [r, g, b] = rgbFromHex(color);
    button.style.color = (r * 299 + g * 587 + b * 114) > 150000 ? "#20242d" : "white";
    grid.append(button);
  }
}

function updatePaintPreview(style) {
  for (const slider of [shapeWidth, shapeOpacity]) {
    const progress = (slider.valueAsNumber - Number(slider.min)) / (slider.max - slider.min);
    slider.style.setProperty("--progress", (100 * progress) + "%");
    const value = slider.value + (slider === shapeWidth ? " pt" : "%");
    slider.nextElementSibling.value = value;
    slider.setAttribute("aria-valuetext", value);
  }
  if (!shapeOptions.classList.contains("draw-options")) return;
  paintSample.style.stroke = style.color || "none";
  paintSample.style.fill = style.fillColor || "none";
  paintSample.style.strokeWidth = shapeWidth.value;
  paintSample.style.opacity = shapeOpacity.valueAsNumber / 100;
}

function isPlacedText(item) {
  return item?.kind === "text" || item?.kind === "textReplace";
}

function isTextHighlight(item) {
  return item?.kind === "markup" && item.markupKind === "highlight";
}

function isDragLocked(item) {
  return isTextHighlight(item) || (item?.kind === "image" && item.positionLocked);
}

function hasCornerControls(item) {
  return ["image", "shape", "redact", "draw"].includes(item?.kind)
    || (item?.kind === "markup" && ["highlight", "underline"].includes(item.markupKind));
}

function selectedPaintItem() {
  const item = state.tool === "select" ? getSelectedItem() : null;
  return hasCornerControls(item) ? item : null;
}

function activePaintStyle() {
  if (state.tool === "highlight") return highlightDefaults;
  return selectedPaintItem() || (state.tool === "draw" ? drawDefaults : shapeDefaults);
}

function syncToolHeading(icon, title, tool) {
  if (icon.dataset.toolName === tool) return;
  const button = toolsBar.querySelector(`[data-tool="${tool}"]`);
  icon.replaceChildren(button.querySelector("svg").cloneNode(true));
  icon.dataset.toolName = tool;
  title.textContent = button.querySelector(".dock-label").textContent;
}

function syncShapeOptions() {
  images.sync();
  syncCoverTools();
  const style = activePaintStyle();
  if (editingShapeId !== style.id) editingShapeId = null;
  const editing = editingShapeId !== null;
  document.querySelector("#shape-type-label").textContent = editing ? "Edit shape" : "Shape type";
  const shape = style.shape || state.tool;
  const drawing = state.tool === "draw" || (style.kind === "draw" && !style.isHighlight);
  const highlighting = state.tool === "highlight" || style.markupKind === "highlight";
  const visible = state.pdfDoc && (highlighting || drawing || shapeTypes.has(shape));
  shapeOptions.classList.toggle("hidden", !visible);
  if (!visible) return;
  const tool = highlighting ? "highlight" : drawing ? "draw" : "shapes";
  syncToolHeading(paintIcon, paintTitle, tool);
  shapeOptions.classList.toggle("draw-options", drawing);
  shapeWidth.parentElement.classList.toggle("hidden", highlighting);
  shapePicker.parentElement.classList.toggle("hidden", drawing || highlighting);
  document.querySelector("#stroke-color-label").textContent = highlighting ? "Highlight color" : "Stroke color";
  if (!drawing && !highlighting) shapePicker.querySelector(`input[value="${shape}"]`).checked = true;
  for (const palette of palettes) {
    const property = palette.dataset.property;
    const color = style[property] || "";
    for (const button of palette.querySelectorAll("[data-color]")) {
      button.setAttribute("aria-pressed", String(button.dataset.color === color));
    }
    const none = palette.querySelector('[data-color=""]');
    const strokePalette = property === "color";
    none.classList.toggle("hidden", strokePalette && (highlighting || drawing || ["line", "arrow"].includes(shape)));
    none.disabled = strokePalette ? !style.fillColor : !style.color;
    const custom = palette.querySelector(".custom-color");
    custom.textContent = color ? color.toUpperCase() : "None";
    palette.classList.toggle("hidden", property === "fillColor" && (highlighting || ["arrow", "line"].includes(shape)));
  }
  shapeWidth.disabled = !style.color;
  if (!highlighting) shapeWidth.value = style.strokeWidth;
  shapeOpacity.value = Math.round((style.opacity ?? 1) * 100);
  updatePaintPreview(style);
}

function changePaint(property, value) {
  const style = activePaintStyle();
  if (style[property] === value) return;
  if (style.kind) pushHistory();
  style[property] = value;
  syncShapeOptions();
  redrawAllOverlays();
}

const colorDialog = document.querySelector("#shape-color-dialog");
const colorPlane = document.querySelector("#color-plane");
const colorHue = document.querySelector("#color-hue");
const colorFormat = document.querySelector("#color-format");
const rgbFields = [...document.querySelectorAll("#color-rgb input")];
const hexField = document.querySelector("#color-hex");
let colorProperty = "color";
let saturation = 1;
let brightness = 1;

function colorHex(rgb) {
  return "#" + rgb.map(channel => channel.toString(16).padStart(2, "0")).join("");
}

function rgbFromHex(value) {
  return value.replace("#", "").match(/../g).map(pair => parseInt(pair, 16));
}

function syncColorControls(rgb, source) {
  const hex = colorHex(rgb);
  const marker = document.querySelector("#color-marker");
  marker.style.left = saturation * 100 + "%";
  marker.style.top = (1 - brightness) * 100 + "%";
  colorPlane.style.backgroundColor = `hsl(${colorHue.value} 100% 50%)`;
  document.querySelector("#color-preview").style.backgroundColor = hex;
  if (source !== "rgb") rgbFields.forEach((field, i) => { field.value = rgb[i]; });
  if (source !== "hex") hexField.value = hex;
}

function setColorFromRgb(rgb, source) {
  const [r, g, b] = rgb;
  const max = Math.max(...rgb);
  const delta = max - Math.min(...rgb);
  brightness = max / 255;
  saturation = max ? delta / max : 0;
  if (delta) {
    let sector;
    if (max === r) sector = (g - b) / delta;
    else if (max === g) sector = 2 + (b - r) / delta;
    else sector = 4 + (r - g) / delta;
    colorHue.value = (sector * 60 + 360) % 360;
  }
  syncColorControls(rgb, source);
}

function setColorFromPlane() {
  const sector = Number(colorHue.value) / 60;
  function channel(offset) {
    const k = (offset + sector) % 6;
    return Math.round(255 * brightness * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1))));
  }
  syncColorControls([channel(5), channel(3), channel(1)]);
}

function switchColorFormat() {
  const showHex = colorFormat.value === "HEX";
  document.querySelector("#color-rgb").hidden = showHex;
  rgbFields.forEach(field => { field.disabled = showHex; });
  hexField.parentElement.hidden = !showHex;
  hexField.disabled = !showHex;
  if (showHex && !hexField.validity.valid) setColorFromPlane();
  if (!showHex && rgbFields.some(field => !field.validity.valid)) setColorFromPlane();
}

function openShapeColor(property) {
  colorProperty = property;
  const style = activePaintStyle();
  colorHue.value = 0;
  setColorFromRgb(rgbFromHex(style[property] || "#ff0000"));
  colorFormat.value = "RGB";
  switchColorFormat();
  colorDialog.showModal();
}

function pickColorAt(event) {
  const rect = colorPlane.getBoundingClientRect();
  saturation = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  brightness = 1 - Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
  setColorFromPlane();
}

colorPlane.addEventListener("pointerdown", event => {
  if (!event.isPrimary || event.button !== 0) return;
  colorPlane.setPointerCapture(event.pointerId);
  pickColorAt(event);
});
colorPlane.addEventListener("pointermove", event => {
  if (colorPlane.hasPointerCapture(event.pointerId)) pickColorAt(event);
});
colorHue.addEventListener("input", setColorFromPlane);
colorFormat.addEventListener("change", switchColorFormat);
for (const field of rgbFields) {
  field.addEventListener("input", () => {
    if (rgbFields.every(input => input.validity.valid)) setColorFromRgb(rgbFields.map(input => input.valueAsNumber), "rgb");
  });
}
hexField.addEventListener("input", () => {
  if (hexField.validity.valid) setColorFromRgb(rgbFromHex(hexField.value), "hex");
});
document.querySelector("#color-cancel").addEventListener("click", () => colorDialog.close());
document.querySelector("#shape-color-form").addEventListener("submit", event => {
  event.preventDefault();
  const hex = colorHex(rgbFields.map(field => field.valueAsNumber));
  changePaint(colorProperty, hex);
  colorDialog.close();
});

shapePicker.addEventListener("click", ({ target }) => {
  if (!target.matches('input[type="radio"]')) return;
  const item = selectedPaintItem();
  if (!editingShapeId || item?.id !== editingShapeId) {
    setActiveTool(target.value);
    return;
  }
  if (item.shape === target.value) return;
  pushHistory();
  item.shape = target.value;
  if (item.shape === "line" || item.shape === "arrow") {
    item.fillColor = null;
    item.color ||= "#000000";
  }
  syncShapeOptions();
  redrawAllOverlays();
});

shapeOptions.addEventListener("click", event => {
  const custom = event.target.closest(".custom-color");
  if (custom) openShapeColor(custom.parentElement.dataset.property);
  const button = event.target.closest("button[data-color]");
  if (button) changePaint(button.closest(".paint-colors").dataset.property, button.dataset.color || null);
});
shapeOptions.addEventListener("input", ({ target }) => {
  if (target.type === "range") updatePaintPreview(activePaintStyle());
});
shapeOptions.addEventListener("change", ({ target }) => {
  if (target === shapeWidth) changePaint("strokeWidth", Number(target.value));
  else if (target === shapeOpacity) changePaint("opacity", Number(target.value) / 100);
});
function finishInspector(tool) {
  state.selectedId = null;
  setActiveTool("select");
  syncHistoryButtons();
  toolsBar.querySelector(`[data-tool="${tool}"]`).focus({ preventScroll: true });
}
document.querySelector("#shape-done").addEventListener("click", () => finishInspector(paintIcon.dataset.toolName));
document.querySelector("#cover-done").addEventListener("click", () => finishInspector(document.querySelector("#cover-icon").dataset.toolName));
document.querySelector("#cover-color").addEventListener("click", () => openShapeColor("fillColor"));

function showAnnotToolbar() { syncShapeOptions(); }
function hideAnnotToolbar() { syncShapeOptions(); }

function deleteSelectedItem() {
  if (!state.selectedId) return;
  const target = getSelectedItem();
  pushHistory();
  state.items = state.items.filter((it) => it.id !== state.selectedId);
  state.selectedId = null;
  syncHistoryButtons();
  if (target?.kind === "textReplace" || target?.imageIndex != null) {
    refreshCleanPageBackground(target.pageIndex);
  }
  redrawAllOverlays();
}

deleteItemBtn?.addEventListener("click", deleteSelectedItem);

undoBtn.addEventListener("click", () => {
  if (!state.undoStack.length) return;
  appendHistory("redo", historySnapshot());
  restoreHistory(state.undoStack.pop());
  state.selectedId = null;
  hideAnnotToolbar();
  syncHistoryButtons();
  refreshAllDirtyPages();
  redrawAllOverlays();
});

redoBtn.addEventListener("click", () => {
  if (!state.redoStack.length) return;
  appendHistory("undo", historySnapshot());
  restoreHistory(state.redoStack.pop());
  state.selectedId = null;
  hideAnnotToolbar();
  syncHistoryButtons();
  refreshAllDirtyPages();
  redrawAllOverlays();
});

// Reuse the toolbar artwork with a precise hotspot and a white outline
// that keeps the pointer visible on dark PDF pages.
function toolCursor(icon, fallback = "crosshair") {
  const drawing = `<path d="M1 6h10M6 1v10"/><g transform="translate(9 9) scale(.85)">${icon.innerHTML}</g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"
      fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
    <g color="white" stroke-width="4">${drawing}</g>
    <g color="#111827" stroke-width="2">${drawing}</g>
  </svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 6 6, ${fallback}`;
}

// The tip of the Select toolbar arrow is at (5, 3) in its 24px viewBox.
const selectArrow = toolsBar.querySelector('[data-tool="select"] svg').innerHTML;
const selectSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"
    fill="#ed2029" stroke-linejoin="round">
  <g stroke="white" stroke-width="4">${selectArrow}</g>
  <g stroke="#bc151e" stroke-width="1">${selectArrow}</g>
</svg>`;
const toolCursors = {
  select: `url("data:image/svg+xml,${encodeURIComponent(selectSvg)}") 5 3, default`,
  annotate: "crosshair", pan: "grab", text: "text",
};
for (const tool of ["editText", "highlight", "draw", "whiteout", "redact", "crop"]) {
  const icon = toolsBar.querySelector(`[data-tool="${tool}"] svg`);
  toolCursors[tool] = toolCursor(icon, tool === "highlight" || tool === "editText" ? "text" : "crosshair");
}
for (const input of shapePicker.querySelectorAll("input")) {
  toolCursors[input.value] = toolCursor(input.nextElementSibling);
}

// Tool switching
toolsBar.addEventListener("click", chooseTool);
function chooseTool(e) {
  const btn = e.target.closest(".dock-btn");
  if (!btn) return;
  activeEditorSession?.commit();
  if (compactLayout.matches) studio.show(false);
  const tool = btn.dataset.toolName || btn.dataset.tool;

  if (tool === "signature") {
    if (state.pdfDoc) startSigning();
    return;
  }
  if (tool === "image") {
    if (appShell.classList.contains("signing")) endSigning();
    if (!state.pdfDoc) { showToast("Open a PDF first"); return; }
    images.open();
    return;
  }
  // Switching tools clears the selection. Keep the text the user just placed.
  const selected = getSelectedItem();
  setActiveTool(tool === "shapes" ? shapePicker.querySelector(":checked").value : tool);
  if (tool === "editText") {
    if (isPlacedText(selected)) {
      const canvas = pagesContainer.querySelector(`.page-wrapper[data-page="${selected.pageIndex}"] .overlay-canvas`);
      if (canvas) {
        const page = canvas.getBoundingClientRect();
        const view = viewportEl.getBoundingClientRect();
        const x = page.left + selected.x * page.width;
        const y = page.top + selected.y * page.height;
        if (x < view.right && x + selected.width * page.width > view.left &&
            y < view.bottom && y + selected.height * page.height > view.top) {
          editPlacedText(selected, canvas);
          return;
        }
      }
    }
    showToast("Tap or drag any text on the PDF");
  } else if (tool === "select") {
    showToast(e.pointerType === "touch"
      ? "Drag text to move it. Use Hand to scroll."
      : "Drag to move text · Shift + drag to select for copying");
  }
}

function setActiveTool(tool) {
  // Keep selection and drag handles available for placing and moving signatures.
  const isSigning = tool === "signature";
  appShell.classList.toggle("signing", isSigning);
  signDock.classList.toggle("hidden", !isSigning);
  signTool.setAttribute("aria-expanded", String(isSigning));
  if (isSigning) tool = "select";
  images.stopPicking();
  if ((tool === "line" || tool === "arrow") && !shapeDefaults.color) shapeDefaults.color = "#000000";
  setCropSelection(null);
  state.tool = tool;
  state.selectedLine = null;
  review.sync();
  document.getElementById("crop-controls").classList.toggle("hidden", tool !== "crop");
  if (!compactLayout.matches) studio.show(tool === "editText" || tool === "text");
  state.hoveredLineKey = null;
  document.querySelectorAll(".dock-btn").forEach((b) => {
    const t = b.dataset.toolName || b.dataset.tool;
    b.classList.toggle("active", isSigning ? b === signTool : t === tool || (t === "shapes" && shapeTypes.has(tool)));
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

function updateLayerInteractivity(root = pagesContainer) {
  const isPan = state.tool === "pan" || state.spacePanning;
  viewportEl.classList.toggle("panning", isPan);
  viewportEl.style.setProperty("--tool-cursor", isPan ? "grab" : toolCursors[state.tool]);
  root.querySelectorAll(".text-layer").forEach((tl) => {
    const marking = state.tool === "highlight" || review.marking();
    tl.classList.toggle("interactive", (state.tool === "select" || marking) && !isPan);
    tl.classList.toggle("highlighting", marking && !isPan);
    tl.parentElement.style.removeProperty("--hover-cursor");
  });
  root.querySelectorAll(".overlay-canvas").forEach((oc) => {
    // Lock touch-action in editText/drawing modes so finger drag moves text instead of scrolling
    const allowScroll = isPan || ["select", "watermark", "annotate"].includes(state.tool);
    oc.classList.toggle("allow-touch-scroll", allowScroll);
  });
}

const compactLayout = matchMedia("(max-width: 900px)");
const workspace = document.querySelector(".workspace");
let copiedTextBox = null;
let copiedImage = null;
const studio = setupStudio({
  compact: compactLayout,
  alignSelected: alignSelectedText,
  addText: () => toolsBar.querySelector('[data-tool="text"]').click(),
  apply: () => editDoneBtn.click(),
  remove: () => editDeleteBtn.click(),
  copy: () => activeEditorSession?.copyBox(),
  duplicate: duplicateSelectedText,
  hasCopy: () => !!copiedTextBox,
  paste: () => pasteTextBox(),
});
const ribbon = document.getElementById("ribbon");
const zoomControls = document.getElementById("zoom-controls");
const canvasArea = document.querySelector(".canvas-area");

function syncSidebar() {
  const expanded = compactLayout.matches
    ? sidebarEl.classList.contains("open")
    : !sidebarEl.classList.contains("collapsed");
  sidebarToggleBtn.setAttribute("aria-expanded", String(expanded));
}

function closeMobileSidebar() {
  sidebarEl.classList.remove("open");
  syncSidebar();
}

const zoomRange = document.getElementById("zoom-range");
const downloadName = document.getElementById("download-name");
const signDock = document.getElementById("sign-dock");
const signTool = toolsBar.querySelector('[data-tool="signature"]');
const toolPanels = ["watermark-panel", "annotate-panel", "sign-dock", "image-tools", "cover-tools", "shape-options"].map(id => {
  const panel = document.getElementById(id);
  const home = document.createComment(id);
  panel.before(home);
  return {panel, home};
});

let cropSelection = null;
const cropPanel = document.getElementById("crop-controls");
const applyCrop = document.getElementById("apply-crop");

function setCropSelection(selection) {
  cropSelection = selection;
  applyCrop.disabled = !selection || selection.rect.width <= 0 || selection.rect.height <= 0;
}

function commitCrop(index, rect) {
  const position = visiblePages().indexOf(index);
  if (position < 0) return;
  pushHistory();
  if (rect) state.crops[index] = rect;
  else delete state.crops[index];
  setActiveTool("select");
  refreshPageList(position);
}

applyCrop.onclick = () => {
  if (cropSelection && !applyCrop.disabled) commitCrop(cropSelection.index, cropSelection.rect);
};
document.getElementById("cancel-crop").onclick = () => setActiveTool("select");
document.getElementById("reset-crop").onclick = () => {
  const index = cropSelection?.index ?? visiblePages()[currentPageIndex()];
  if (state.crops[index]) commitCrop(index, null);
  else {
    setCropSelection(null);
    redrawAllOverlays();
  }
};

document.getElementById("rotate-page-btn").onclick = () => {
  rotatePage(visiblePages()[currentPageIndex()]);
};

function syncLayout() {
  closeMobileSidebar();
  updateSearchControls();
  if (compactLayout.matches) {
    workspace.before(searchBar);
    for (const {panel, home} of toolPanels) home.after(panel);
    document.getElementById("styles-toggle").before(exportBtn);
    sidebarEl.querySelector(".page-actions").append(printBtn);
    backBtn.after(sidebarToggleBtn);
    appShell.append(cropPanel, toolsBar, textFormatDock);
    workspace.after(pagePillBar);
    pagePillBar.append(zoomControls);
  } else {
    document.getElementById("inspector").prepend(searchBar);
    document.getElementById("panel-actions").append(cropPanel, ...toolPanels.map(t => t.panel));
    document.getElementById("download-panel").append(exportBtn);
    document.getElementById("main-header").append(printBtn);
    ribbon.append(sidebarToggleBtn, toolsBar);
    canvasArea.append(pagePillBar, zoomControls);
    studio.show(["editText", "text"].includes(state.tool) || !!document.querySelector(".inline-editor-wrap"));
  }
}

compactLayout.addEventListener("change", syncLayout);
syncLayout();
sidebarToggleBtn.addEventListener("click", () => {
  sidebarEl.classList.toggle(compactLayout.matches ? "open" : "collapsed");
  syncSidebar();
});
document.getElementById("sidebar-backdrop").addEventListener("click", closeMobileSidebar);

colorPicker.addEventListener("input", (e) => {
  state.color = e.target.value;
});

sizeInput.addEventListener("input", (e) => {
  state.size = Math.max(1, Math.min(72, Number(e.target.value) || 16));
});

const maxZoom = 2.5;
let pageObserver;
const mountedPages = new Map();
let resizeTimer;
let scrollFrame;

function scaledPage(index, scale) {
  const page = state.pages[sourceIndex(index)];
  const delta = state.rotations[index] || 0;
  if (sourceIndex(index) < state.pdfDoc.numPages) {
    return page.getViewport({ scale, rotation: (page.rotate + delta) % 360 });
  }
  const { width, height } = page;
  return delta % 180 ? { width: height * scale, height: width * scale }
    : { width: width * scale, height: height * scale };
}

function pageViewport(index, zoom) {
  return scaledPage(index, 1.35 * zoom);
}

function fitZoom() {
  const css = getComputedStyle(viewportEl);
  const available = Math.min(viewportEl.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight),
    compactLayout.matches || !state.initialFit ? Infinity : 860);
  const widest = visiblePages().reduce((width, idx) => Math.max(width, pageViewport(idx, 1).width * (state.crops[idx]?.width ?? 1)), 1);
  const widthZoom = Math.min(maxZoom, Math.max(1, available) / widest);
  if (!state.fitPage) return widthZoom;
  const height = viewportEl.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
  const tallest = visiblePages().reduce((h, idx) => Math.max(h, pageViewport(idx, 1).height * (state.crops[idx]?.height ?? 1)), 1);
  return Math.min(widthZoom, Math.max(1, height) / tallest);
}

function changeZoom(delta) {
  if (!state.pdfDoc || activeEditorSession) return;
  state.initialFit = false;
  state.fitWidth = delta === 0;
  if (delta) {
    state.zoom = Math.min(maxZoom, Math.max(Math.min(0.25, fitZoom()), state.zoom + delta));
  }
  renderPages();
}

zoomRange.addEventListener("input", () => {
  if (!state.pdfDoc || activeEditorSession) {
    zoomRange.value = Math.round(state.zoom * 100);
    return;
  }
  const delta = Number(zoomRange.value) / 100 - state.zoom;
  if (delta) changeZoom(delta);
});
zoomInBtn.addEventListener("click", () => changeZoom(0.15));
zoomOutBtn.addEventListener("click", () => changeZoom(-0.15));
zoomLabel.addEventListener("click", () => { state.fitPage = false; changeZoom(0); });
document.getElementById("fit-page").onclick = () => { state.fitPage = true; changeZoom(0); };

function scheduleRefit() {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!state.pdfDoc || activeEditorSession || !state.fitWidth) return;
    if (Math.abs(fitZoom() - state.zoom) > 0.0001) renderPages();
  }, 100);
}
new ResizeObserver(() => {
  scheduleRefit();
  trackVisiblePage();
  if (activeEditorSession) {
    document.querySelector(".inline-editor-wrap")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}).observe(viewportEl);

// Several short pages can share the same scroll position. Keep an explicit
// jump (including Add Page) active until the user scrolls away.
let pageJump = null;
function currentPageIndex() {
  const pages = pagesContainer.children;
  if (!pages.length) return -1;
  if (pageJump && pages[pageJump.index] === pageJump.page &&
      Math.abs(viewportEl.scrollTop - pageJump.top) < 1) return pageJump.index;
  pageJump = null;
  if (viewportEl.scrollTop > 0 && viewportEl.scrollTop + viewportEl.clientHeight >= viewportEl.scrollHeight - 1) {
    return pages.length - 1;
  }
  // Look just inside the viewport so the gap between pages is skipped.
  return pageIndexAtY(viewportEl.getBoundingClientRect().top + 24);
}

function pageIndexAtY(top) {
  const pages = pagesContainer.children;
  let low = 0, high = pages.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (pages[mid].getBoundingClientRect().bottom <= top) low = mid + 1;
    else high = mid;
  }
  return low;
}

function showPageNumber(index) {
  if (index < 0) return;
  if (document.activeElement !== pageJumpInput) pageJumpInput.value = String(index + 1);
  prevPageBtn.disabled = index === 0;
  nextPageBtn.disabled = index === pagesContainer.childElementCount - 1;
  const card = thumbnailsList.children[index];
  if (card && !card.hasAttribute("aria-current")) {
    thumbnailsList.querySelector("[aria-current]")?.removeAttribute("aria-current");
    card.setAttribute("aria-current", "page");
  }
}

function trackVisiblePage() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = null;
    showPageNumber(currentPageIndex());
    if (state.tool === "watermark" && document.getElementById("wm-pages").value === "current") review.pageChanged();
  });
}
viewportEl.addEventListener("scroll", trackVisiblePage, { passive: true });

function jumpToPageNumber(num) {
  const pages = pagesContainer.children;
  if (!pages.length) return;
  const index = Math.min(pages.length - 1, Math.max(0, Math.trunc(Number(num) || 1) - 1));
  pageJumpInput.value = String(index + 1);
  pages[index].scrollIntoView({ block: "start", inline: "nearest" });
  pageJump = { index, page: pages[index], top: viewportEl.scrollTop };
  showPageNumber(index);
}

pageJumpInput.addEventListener("change", () => jumpToPageNumber(pageJumpInput.value));
pageJumpInput.addEventListener("keydown", event => {
  if (event.key === "Enter") pageJumpInput.blur();
});
prevPageBtn.addEventListener("click", () => jumpToPageNumber(Number(pageJumpInput.value) - 1));
nextPageBtn.addEventListener("click", () => jumpToPageNumber(Number(pageJumpInput.value) + 1));

function showDocument(visible) {
  emptyStateEl.classList.toggle("hidden", visible);
  for (const control of [backBtn, printBtn, pagePillBar, zoomControls, document.getElementById("inspector")]) {
    control.classList.toggle("hidden", !visible);
  }
}

backBtn?.addEventListener("click", () => {
  if (activeEditorSession) {
    activeEditorSession.cancel();
    return;
  }
  if (appShell.classList.contains("signing")) { endSigning(); return; }
  if (!state.pdfDoc) return;
  ++openRequest;
  draft.clear();
  state.undoStack = [];
  state.redoStack = [];
  clearPages();
  closeMobileSidebar();
  setSearchVisible(false);
  state.pdfDoc.destroy();
  state.pages = [];
  images.reset();
  signing.reset();
  review.reset();
  copiedTextBox = null;
  copiedImage = null;
  studio.resetStyle();
  state.items = [];
  state.pdfDoc = null;
  releasePrintFrame?.();
  state.file = null;
  state.selectedId = null;
  setActiveTool("select");
  thumbnailsList.innerHTML = "";
  showDocument(false);
  clearTimeout(showToast._timer);
  toastEl.classList.add("hidden");
  downloadName.value = "";
  fileNameEl.textContent = "PDF Editor";
  exportBtn.disabled = true;
});

// Pan (Hand tool or Space + drag)
let panState = null;
viewportEl.addEventListener("pointerdown", (e) => {
  if (e.pointerType === "touch" || !e.isPrimary || e.button !== 0) return;
  if (state.tool === "pan" || state.spacePanning) {
    viewportEl.setPointerCapture(e.pointerId);
    viewportEl.classList.add("dragging-page");
    panState = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      sl: viewportEl.scrollLeft,
      st: viewportEl.scrollTop,
    };
    e.preventDefault();
  }
});
window.addEventListener("pointermove", (e) => {
  if (panState?.pointer !== e.pointerId) return;
  viewportEl.scrollLeft = panState.sl - (e.clientX - panState.x);
  viewportEl.scrollTop = panState.st - (e.clientY - panState.y);
});
viewportEl.addEventListener("lostpointercapture", e => {
  if (panState?.pointer !== e.pointerId) return;
  panState = null;
  viewportEl.classList.remove("dragging-page");
});

const draft = createDraft(showToast);
const review = setupReview({
  storeAsset: draft.storeAsset,
  state, uid, visiblePages, sourceIndex, pageViewport, pushHistory, syncHistoryButtons, fontFamilyCss, familyOptions,
  currentPage: () => visiblePages()[currentPageIndex()], redraw: redrawAllOverlays, setTool: setActiveTool,
  updateLayers: updateLayerInteractivity, jump: scrollToBox, toast: showToast, rotateRect: rotateCoverRect,
});

const showImageCrop = setupImageCrop(document.querySelector("#image-crop"));
const images = setupImages({
  storeAsset: draft.storeAsset,
  showImageCrop,
  state, getSelectedItem, setActiveTool, placeCenteredImage, pushHistory,
  syncHistoryButtons, deleteSelectedItem, showToast, uid, openCopyDialog,
  currentPage: () => Number(pagesContainer.children[currentPageIndex()]?.dataset.page),
  rotateRect: rotateCoverRect, redraw: redrawAllOverlays, refreshBackground: refreshCleanPageBackground,
});

function signMarkSettings(mark) {
  return {...mark.settings, name: mark.name, widthPt: mark.widthPt};
}

function placeCenteredImage(image) {
  state.selectedId = null;
  if (!image.settings || !appShell.classList.contains("signing")) setActiveTool("select");
  const viewport = viewportEl.getBoundingClientRect();
  const centerX = viewport.left + viewportEl.clientWidth / 2;
  const centerY = viewport.top + viewportEl.clientHeight / 2;
  let best = null;
  for (const page of pagesContainer.querySelectorAll(".page-wrapper")) {
    const rect = page.getBoundingClientRect();
    const bounds = page.closest(".cropped-page")?.getBoundingClientRect() || rect;
    const left = Math.max(bounds.left, viewport.left), right = Math.min(bounds.right, viewport.right);
    const top = Math.max(bounds.top, viewport.top), bottom = Math.min(bounds.bottom, viewport.bottom);
    if (right <= left || bottom <= top) continue;
    const area = (right - left) * (bottom - top);
    if (!best || area > best.area) best = {page, rect, left, right, top, bottom, area};
  }
  if (!best) {
    showToast("Scroll to a PDF page and try again");
    return;
  }
  const { page, rect, left, right, top, bottom } = best;
  const widthPx = image.widthPt ? image.widthPt * 1.35 * state.zoom : rect.width * 0.22;
  const width = Math.min(widthPx, right - left, (bottom - top) * image.aspect);
  const height = width / image.aspect;
  const x = Math.max(left, Math.min(right - width, centerX - width / 2));
  const y = Math.max(top, Math.min(bottom - height, centerY - height / 2));
  const item = {
    id: uid(), kind: "image", pageIndex: Number(page.dataset.page), source: image.source,
    crop: image.crop, backgroundSource: image.backgroundSource, ...image.adjustments,
    width: width / rect.width, height: height / rect.height,
    x: (x - rect.left) / rect.width, y: (y - rect.top) / rect.height,
  };
  if (image.settings) item.signMark = signMarkSettings(image);
  pushHistory();
  state.items.push(item);
  state.selectedId = item.id;
  syncHistoryButtons();
  redrawAllOverlays();
}

const signing = setupSigning((mark, editingId) => {
  if (editingId) {
    const item = state.items.find(it => it.id === editingId);
    if (!item?.signMark) return;
    pushHistory();
    const previous = item.signMark;
    const widthScale = mark.widthPt && previous.widthPt ? mark.widthPt / previous.widthPt : 1;
    const heightScale = widthScale * images.aspect(item) / mark.aspect;
    const sideways = (item.rotation || 0) % 180 !== 0;
    const width = item.width * (sideways ? heightScale : widthScale);
    const height = item.height * (sideways ? widthScale : heightScale);
    const scale = 1 / Math.max(1, width, height);
    item.width = width * scale;
    item.height = height * scale;
    item.x = Math.min(item.x, 1 - item.width);
    item.y = Math.min(item.y, 1 - item.height);
    item.source = mark.source;
    item.backgroundSource = mark.backgroundSource;
    item.crop = mark.crop;
    Object.assign(item, mark.adjustments);
    item.signMark = signMarkSettings(mark);
    syncHistoryButtons();
    redrawAllOverlays();
    return;
  }
  placeCenteredImage(mark);
}, showImageCrop, images);

function startSigning() {
  state.selectedId = null;
  hideAnnotToolbar();
  setActiveTool("signature");
  syncHistoryButtons();
  signDock.querySelector("[data-sign]").focus({ preventScroll: true });
}

function endSigning() {
  if (getSelectedItem()?.kind === "image") images.finish();
  else setActiveTool("select");
}

document.getElementById("styles-toggle").addEventListener("click", () => {
  if (appShell.classList.contains("signing")) endSigning();
  // Dismiss the tap-to-edit hint when the user opens the mobile style drawer.
  if (compactLayout.matches && state.tool === "editText" && !activeEditorSession) toastEl.classList.add("hidden");
}, { capture: true });

signDock.addEventListener("click", event => {
  const button = event.target.closest("[data-sign]");
  if (button) signing.open(button.dataset.sign);
});
document.getElementById("sign-done").addEventListener("click", endSigning);

// Load PDF
let openRequest = 0;
pdfUpload.addEventListener("change", () => openFile(pdfUpload.files[0]));
emptyStateEl.addEventListener("dragover", event => {
  event.preventDefault();
  emptyStateEl.classList.add("dragging");
});
emptyStateEl.addEventListener("dragleave", event => {
  if (!emptyStateEl.contains(event.relatedTarget)) emptyStateEl.classList.remove("dragging");
});
emptyStateEl.addEventListener("drop", event => {
  event.preventDefault();
  emptyStateEl.classList.remove("dragging");
  openFile(event.dataTransfer.files[0]);
});

async function openFile(file) {
  if (!file) return;
  try {
    await loadPdfFile(file, ++openRequest);
  } catch (err) {
    console.error("Failed to open PDF:", err);
    showToast(`Failed to open PDF: ${err?.message || err}`, 5000);
  } finally {
    pdfUpload.value = "";
  }
}

async function fetchTextBlocks(file) {
  try {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch("/api/pdf/text-blocks", { method: "POST", body: fd });
    if (!res.ok) return;
    const data = await res.json();
    if (file !== state.file) return;
    review.register(data.pages);
    const fonts = new Map(Object.entries(data.font_families || {}));
    await Promise.all(Object.entries(data.fonts || {}).map(async ([name, encoded], index) => {
      const alias = "PdfFace" + uid() + index;
      try {
        const face = new FontFace(alias, "url(data:application/octet-stream;base64," + encoded + ")",
          { weight: String(data.font_weights?.[name] || 400),
            style: /italic|oblique|slant/i.test(name) ? "italic" : "normal" });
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
    state.items = [...images.register(data.pages), ...state.items];
    if (searchInput.value && !searchBar.classList.contains("hidden")) runSearch(searchInput.value);
    else redrawAllOverlays();
  } catch {
    // Non-fatal
  }
}

function confirmPdfReplacement(name) {
  const dialog = document.getElementById("replace-pdf");
  document.getElementById("replace-filename").textContent = name;
  // Escape closes a dialog without setting a new return value.
  dialog.returnValue = "cancel";
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "open"), { once: true });
  });
}

async function loadPdfFile(file, requestId, saved = null) {
  const buffer = await file.arrayBuffer();
  if (requestId !== openRequest) return;
  const doc = await pdfjsLib.getDocument({ data: buffer }).promise;
  if (requestId !== openRequest) {
    await doc.destroy();
    return;
  }
  const pages = await Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)));
  if (requestId !== openRequest) {
    await doc.destroy();
    return;
  }
  // Validate the replacement first so a bad file never costs the current draft.
  const hasWork = state.undoStack.length || state.redoStack.length || activeEditorSession || review.pending();
  const approved = !state.file || !hasWork || await confirmPdfReplacement(file.name);
  if (!approved || requestId !== openRequest) {
    await doc.destroy();
    return;
  }
  activeEditorSession?.cancel();
  if (appShell.classList.contains("signing")) endSigning();
  clearPages();
  closeMobileSidebar();
  state.pdfDoc?.destroy();
  images.reset();
  signing.reset();
  review.reset();
  copiedTextBox = null;
  copiedImage = null;
  studio.resetStyle(saved?.snapshot?.textStyle);
  state.pdfDoc = doc;
  state.pages = pages;
  state.file = file;
  if (!saved) draft.open(file);
  state.fitWidth = true;
  state.fitPage = false;
  state.initialFit = true;
  pageJumpInput.value = "1";
  setSearchVisible(false);
  searchInput.value = "";
  searchCount.textContent = "0 matches";
  fileNameEl.textContent = file.name;
  downloadName.value = file.name.replace(/\.pdf$/i, "");
  document.querySelector('#quality input[value="high"]').checked = true;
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
  state.undoStack = saved?.undo ?? [];
  state.redoStack = saved?.redo ?? [];
  syncHistoryButtons();
  hideAnnotToolbar();
  hideTextSelectionMenu();

  const snapshot = saved?.snapshot;
  if (snapshot) {
    const results = await Promise.allSettled([fetchTextBlocks(file), ...saved.assets.map(async ({ key, blob }) => {
      const image = await images.decode(blob);
      if (requestId !== openRequest) return;
      if (key.startsWith("wm-") || key.startsWith("stamp-")) review.restoreAsset(key, image, blob);
      else images.restoreAsset(key, image);
    })]);
    if (requestId !== openRequest) return;
    if (results.some(result => result.status === "rejected")) showToast("Some draft images could not be restored.", 6000);
    restoreHistory(snapshot.history, true);
    Object.assign(state, snapshot.view);
    downloadName.value = snapshot.name;
    for (const input of document.querySelectorAll("#quality input")) input.checked = input.value === snapshot.quality;
  } else fetchTextBlocks(file);
  showDocument(true);
  exportBtn.disabled = false;
  pageJumpInput.disabled = false;
  setActiveTool("select");
  renderPages();
  if (snapshot) jumpToPageNumber(snapshot.history.current + 1);
  await renderThumbnails(snapshot?.history.current);
}

function visiblePages() {
  return state.pageOrder.filter((idx) => !state.deleted.has(idx));
}

function refreshPageList(focusIndex) {
  state.selectedLine = null;
  setCropSelection(null);
  state.selectedId = null;
  state.hoveredLineKey = null;
  hideTextSelectionMenu();
  syncHistoryButtons();
  renderPages();
  if (focusIndex != null) jumpToPageNumber(focusIndex + 1);
  renderThumbnails(focusIndex);
  review.pageChanged();
  if (searchInput.value && !searchBar.classList.contains("hidden")) runSearch(searchInput.value, false);
}

addPageBtn.addEventListener("click", () => {
  activeEditorSession?.commit();
  const pos = currentPageIndex();
  const after = visiblePages()[pos];
  if (after == null) return;
  pushHistory();
  // Blank IDs follow the original PDF indices, independent of display order.
  const { width, height } = scaledPage(after, 1);
  const index = state.pages.push({ width, height }) - 1;
  state.pageOrder.splice(state.pageOrder.indexOf(after) + 1, 0, index);
  closeMobileSidebar();
  refreshPageList(pos + 1);
  showToast(`Added blank page ${pos + 2}`);
});

document.getElementById("duplicate-page-btn").onclick = () => {
  activeEditorSession?.commit();
  const position = currentPageIndex();
  const from = visiblePages()[position];
  if (from == null) return;
  pushHistory();
  const source = sourceIndex(from);
  const { width, height } = source >= state.pdfDoc.numPages ? state.pages[from] : scaledPage(source, 1);
  const pageIndex = state.pages.push({
    width, height, source_page: source < state.pdfDoc.numPages ? source : null,
  }) - 1;
  state.pageOrder.splice(state.pageOrder.indexOf(from) + 1, 0, pageIndex);
  state.rotations[pageIndex] = state.rotations[from] || 0;
  if (state.crops[from]) state.crops[pageIndex] = { ...state.crops[from] };
  images.syncCopies();
  for (const mark of state.watermarks) {
    if (mark.pages?.includes(from)) mark.pages.push(pageIndex);
  }
  for (const change of state.annotationChanges.filter(it => it.page_index === from)) {
    state.annotationChanges.push({ ...change, page_index: pageIndex });
  }
  for (const item of state.items.filter(it => it.pageIndex === from)) {
    const linkedImage = item.imageIndex != null && item.id === images.copyId(from, item.imageIndex);
    const id = linkedImage ? images.copyId(pageIndex, item.imageIndex) : uid();
    const copy = { ...structuredClone(item), id, pageIndex };
    if (!linkedImage && item.imageIndex != null) copy.imageIndex = null;
    state.items.push(copy);
  }
  closeMobileSidebar();
  refreshPageList(position + 1);
  showToast("Page duplicated");
};

function removePage(index) {
  activeEditorSession?.commit();
  const pages = visiblePages();
  const pos = pages.indexOf(index);
  if (pos < 0 || pages.length <= 1) return;
  pushHistory();
  const current = currentPageIndex();
  state.deleted.add(index);
  refreshPageList(current === pos ? Math.min(pos, pages.length - 2) : undefined);
  showToast(`Removed page ${pos + 1} · Undo to restore`);
}

removePageBtn.addEventListener("click", () => removePage(visiblePages()[currentPageIndex()]));

async function rotatePage(origIdx) {
  if (origIdx == null) return;
  activeEditorSession?.commit();
  pushHistory();
  for (const item of state.items) {
    if (item.pageIndex !== origIdx) continue;
    if (item.kind === "markup") item.rects = item.rects.map(rect => rotateCoverRect(rect, 90));
    if (!["redact", "image", "note"].includes(item.kind)) continue;
    Object.assign(item, rotateCoverRect(item, 90));
    if (item.kind === "image") item.rotation = ((item.rotation || 0) + 90) % 360;
  }
  setCropSelection(null);
  if (state.crops[origIdx]) state.crops[origIdx] = rotateCoverRect(state.crops[origIdx], 90);
  state.rotations[origIdx] = ((state.rotations[origIdx] || 0) + 90) % 360;
  renderPages();
  await renderThumbnails();
}

function movePage(source, target) {
  const next = reorderedPages(state.pageOrder, source, target);
  if (next === state.pageOrder) return;
  activeEditorSession?.commit();
  pushHistory();
  state.pageOrder = next;
  refreshPageList(visiblePages().indexOf(source));
}

const cancelPageDrag = setupPageDrag(thumbnailsList, movePage);

async function renderThumbnails(focusIndex) {
  cancelPageDrag();
  thumbnailsList.innerHTML = "";
  const pages = visiblePages();
  removePageBtn.disabled = pages.length <= 1;
  pageCountBadge.textContent = String(pages.length);
  pageJumpInput.style.setProperty("--page-digits", String(pages.length).length);
  pageTotalLabel.textContent = `/${pages.length}`;
  pageJumpInput.max = String(pages.length);

  for (let pos = 0; pos < pages.length; pos++) {
    const origIdx = pages[pos];
    const page = state.pages[sourceIndex(origIdx)];
    const viewport = scaledPage(origIdx, 0.24);

    const card = document.createElement("div");
    card.className = "thumb-card";
    card.dataset.page = String(origIdx);
    if (pages.length > 1) card.title = "Drag to reorder pages";

    const canvas = document.createElement("canvas");
    const crop = state.crops[origIdx];
    canvas.width = Math.max(1, Math.round(viewport.width * (crop?.width ?? 1)));
    canvas.height = Math.max(1, Math.round(viewport.height * (crop?.height ?? 1)));
    canvas.tabIndex = 0;
    canvas.setAttribute("role", "button");
    canvas.setAttribute("aria-label", "Go to page " + (pos + 1));
    canvas.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        canvas.click();
      }
    });
    canvas.addEventListener("click", () => {
      closeMobileSidebar();
      jumpToPageNumber(pos + 1);
    });

    const actions = document.createElement("div");
    actions.className = "thumb-actions";
    actions.innerHTML = `<span>${String(pos + 1).padStart(2, "0")}</span>`;

    const btns = document.createElement("div");
    btns.className = "thumb-btns";

    const rotBtn = document.createElement("button");
    rotBtn.textContent = "↻";
    rotBtn.title = "Rotate 90°";
    rotBtn.onclick = () => rotatePage(origIdx);

    const upBtn = document.createElement("button");
    upBtn.textContent = "↑";
    upBtn.title = "Move Up";
    upBtn.disabled = pos === 0;

    const downBtn = document.createElement("button");
    downBtn.textContent = "↓";
    downBtn.title = "Move Down";
    downBtn.disabled = pos === pages.length - 1;
    upBtn.onclick = () => movePage(origIdx, pages[pos - 1]);
    downBtn.onclick = () => movePage(origIdx, pages[pos + 1]);

    const delBtn = document.createElement("button");
    delBtn.className = "del-page";
    delBtn.textContent = "✕";
    delBtn.title = "Remove page " + (pos + 1);
    delBtn.setAttribute("aria-label", delBtn.title);
    delBtn.disabled = pages.length <= 1;
    delBtn.onclick = () => removePage(origIdx);

    btns.append(rotBtn, upBtn, downBtn, delBtn);
    actions.append(btns);
    card.append(canvas, actions);
    thumbnailsList.append(card);
    if (Number(pageJumpInput.value) === pos + 1) card.setAttribute("aria-current", "page");
    if (pos === focusIndex) card.scrollIntoView({ block: "nearest" });
    if (sourceIndex(origIdx) >= state.pdfDoc.numPages) continue;
    try {
      await page.render({
        canvasContext: canvas.getContext("2d"), viewport,
        transform: crop ? [1, 0, 0, 1, -crop.x * viewport.width, -crop.y * viewport.height] : null,
      }).promise;
    } catch (error) {
      if (card.isConnected) throw error;
    }
    if (!card.isConnected) return;
  }
}

function releasePage(wrapper) {
  const controller = mountedPages.get(wrapper);
  if (!controller) return;
  controller.abort();
  mountedPages.delete(wrapper);
  const overlay = wrapper.querySelector(".overlay-canvas");
  if (overlay) syncTextPreview(overlay, Number(wrapper.dataset.page), []);
  wrapper.replaceChildren();
}

function clearPages() {
  pageJump = null;
  pageObserver?.disconnect();
  for (const wrapper of mountedPages.keys()) releasePage(wrapper);
  pagesContainer.replaceChildren();
}

function renderPages() {
  if (!state.pdfDoc) return;
  const index = currentPageIndex();
  const anchor = pagesContainer.children[index];
  const rect = anchor?.getBoundingClientRect();
  const view = viewportEl.getBoundingClientRect();
  const x = rect ? (view.left + viewportEl.clientWidth / 2 - rect.left) / rect.width : 0.5;
  const y = rect ? (view.top - rect.top) / rect.height : 0;
  const fit = fitZoom();
  if (state.fitWidth) state.zoom = fit;
  zoomRange.min = Math.max(1, Math.floor(Math.min(0.25, fit) * 100));
  zoomRange.value = Math.round(state.zoom * 100);
  zoomLabel.textContent = Math.round(state.zoom * 100) + "%";
  zoomInBtn.disabled = state.zoom >= maxZoom;
  zoomOutBtn.disabled = state.zoom <= Math.min(0.25, fit);

  clearPages();
  // Reserve every page's space immediately, but paint only near the viewport.
  pageObserver = new IntersectionObserver((entries, observer) => {
    if (observer !== pageObserver) return;
    for (const { target, isIntersecting } of entries) {
      if (!target.isConnected) continue;
      if (!isIntersecting) {
        if (!target.querySelector(".inline-editor-wrap")) releasePage(target);
        continue;
      }
      if (mountedPages.has(target)) continue;
      const controller = new AbortController();
      mountedPages.set(target, controller);
      paintPage(target, controller.signal).catch(error => {
        if (controller.signal.aborted) return;
        console.error(error);
        showToast("Could not display PDF page");
      });
    }
  }, { root: viewportEl, rootMargin: "500px 0px" });

  for (const origIdx of visiblePages()) {
    const viewport = pageViewport(origIdx, state.zoom);
    const wrapper = document.createElement("div");
    wrapper.className = "page-wrapper";
    wrapper.dataset.page = String(origIdx);
    wrapper.style.width = viewport.width + "px";
    wrapper.style.height = viewport.height + "px";
    // Clip every layer together while preserving full-page editing coordinates.
    const crop = state.crops[origIdx];
    if (crop) {
      const frame = document.createElement("div");
      frame.className = "cropped-page";
      frame.dataset.page = wrapper.dataset.page;
      frame.style.width = viewport.width * crop.width + "px";
      frame.style.height = viewport.height * crop.height + "px";
      wrapper.style.left = -viewport.width * crop.x + "px";
      wrapper.style.top = -viewport.height * crop.y + "px";
      frame.append(wrapper);
      pagesContainer.append(frame);
    } else {
      pagesContainer.append(wrapper);
    }
    pageObserver.observe(wrapper);
  }

  if (anchor) {
    const next = pagesContainer.querySelector('[data-page="' + anchor.dataset.page + '"]')
      || pagesContainer.children[Math.min(index, pagesContainer.childElementCount - 1)];
    const box = next.getBoundingClientRect();
    viewportEl.scrollTop += box.top - view.top + y * box.height;
    viewportEl.scrollLeft += box.left - view.left + x * box.width - viewportEl.clientWidth / 2;
  } else {
    viewportEl.scrollTo(0, 0);
  }
  trackVisiblePage();
}

async function paintPage(wrapper, signal) {
  const origIdx = Number(wrapper.dataset.page);
  const page = state.pages[sourceIndex(origIdx)];
  const viewport = pageViewport(origIdx, state.zoom);
  // Supersample small PDF glyphs without increasing the cost of every drag.
  const deviceScale = window.devicePixelRatio || 1;
  const limit = Math.min(8192 / Math.max(viewport.width, viewport.height),
    Math.sqrt(8000000 / (viewport.width * viewport.height)));
  const pdfScale = Math.min(Math.max(2, deviceScale), 3, limit);
  const overlayScale = Math.min(deviceScale, 3, limit);

  const pdfCanvas = document.createElement("canvas");
  pdfCanvas.className = "pdf-canvas";
  pdfCanvas.width = Math.max(1, Math.round(viewport.width * pdfScale));
  pdfCanvas.height = Math.max(1, Math.round(viewport.height * pdfScale));
  pdfCanvas.style.width = `${viewport.width}px`;
  pdfCanvas.style.height = `${viewport.height}px`;

  const overlayCanvas = document.createElement("canvas");
  overlayCanvas.className = "overlay-canvas";
  overlayCanvas.width = Math.max(1, Math.round(viewport.width * overlayScale));
  overlayCanvas.height = Math.max(1, Math.round(viewport.height * overlayScale));
  overlayCanvas.dataset.logicalW = String(viewport.width);
  overlayCanvas.dataset.logicalH = String(viewport.height);

  const textLayerDiv = document.createElement("div");
  textLayerDiv.className = "text-layer";
  textLayerDiv.dataset.page = String(origIdx);

  wrapper.append(pdfCanvas, overlayCanvas, textLayerDiv);

  const context = pdfCanvas.getContext("2d");
  if (sourceIndex(origIdx) >= state.pdfDoc.numPages) {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, pdfCanvas.width, pdfCanvas.height);
  } else {
    const task = page.render({
      canvasContext: context, viewport,
      transform: [pdfCanvas.width / viewport.width, 0, 0, pdfCanvas.height / viewport.height, 0, 0],
    });
    const cancel = () => task.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await task.promise;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    if (signal.aborted) return;
    await renderSelectableTextLayer(page, viewport, textLayerDiv);
  }
  if (signal.aborted) return;
  attachOverlayEvents(overlayCanvas, textLayerDiv, origIdx, signal);
  if (images.removals(origIdx).length || state.items.some((it) => it.kind === "textReplace" && it.pageIndex === origIdx)) {
    refreshCleanPageBackground(origIdx);
  }
  drawOverlay(overlayCanvas, origIdx);
  updateLayerInteractivity(wrapper);
}

async function renderSelectableTextLayer(page, viewport, container) {
  const textContent = await page.getTextContent();
  container.innerHTML = "";
  const measure = document.createElement("canvas").getContext("2d");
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
    const family = textContent.styles[item.fontName]?.fontFamily || "sans-serif";
    span.style.fontFamily = family;
    measure.font = `${fontHeight}px ${family}`;
    const measured = measure.measureText(item.str).width;
    const scaleX = measured && item.width ? item.width * viewport.scale / measured : 1;
    span.style.transform = `rotate(${angle}rad) scaleX(${scaleX})`;
    container.appendChild(span);
  }
}

// Text-Selection Floating Menu (Highlight, Underline, Strikeout, Redact, Copy)
function hideTextSelectionMenu() {
  textSelectionMenu.classList.add("hidden");
  pendingSelectionData = null;
}

textSelectionMenu.addEventListener("pointerdown", event => event.preventDefault());
document.addEventListener("selectionchange", showTextSelectionMenu);
document.addEventListener("mouseup", event => {
  if (!textSelectionMenu.contains(event.target)) showTextSelectionMenu();
});
function showTextSelectionMenu() {
  if (state.tool !== "select" || state.spacePanning || document.querySelector("dialog[open]")) return;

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

  const normRects = clientRects.filter((r, i) => !clientRects.slice(0, i).some(other =>
    other.left === r.left && other.top === r.top && other.width === r.width && other.height === r.height)).map((r) => ({
    x: Math.max(0, Math.min(1, (r.left - layerRect.left) / layerRect.width)),
    y: Math.max(0, Math.min(1, (r.top - layerRect.top) / layerRect.height)),
    width: Math.max(0.004, Math.min(1, r.width / layerRect.width)),
    height: Math.max(0.008, Math.min(1, r.height / layerRect.height)),
  }));

  pendingSelectionData = { pageIndex: pageIdx, rects: normRects, text: sel.toString() };
  const firstRect = clientRects[0];
  textSelectionMenu.classList.remove("hidden");
  const maxLeft = window.innerWidth - textSelectionMenu.offsetWidth - 12;
  textSelectionMenu.style.left = Math.max(12, Math.min(maxLeft, firstRect.left)) + "px";
  textSelectionMenu.style.top = Math.max(54, firstRect.top - textSelectionMenu.offsetHeight - 6) + "px";
}

textSelectionMenu.addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn || !pendingSelectionData) return;
  const action = btn.dataset.action;

  if (action === "edit" || action === "copy") {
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
    const lines = (state.textLinesByPage[sourceIndex(selData.pageIndex)] || []).filter(line =>
      selData.rects.some(r => r.x < line.x + line.width && line.x < r.x + r.width &&
        r.y < line.y + line.height && line.y < r.y + r.height));
    const runs = selectedPdfRuns(lines, selData.text);
    const source = runs[0] || lines[0];
    const estFontSize = source?.font_size || Math.max(10, Math.round((first.height * 600) * 0.72));
    const style = { ...source, needs_review: lines.some(l => l.needs_review), lineHeight: lines[0]?.line_height, originalPdfText: true, fontFamily: source?.font_family, width: maxX - minX, height: maxY - minY,
      runs: runs.length ? runs : [{ ...source, text: selData.text }] };

    if (action === "copy") {
      const base = { fontFamily: "sans", fontSize: estFontSize, color: "#111827" };
      const formatted = style.runs.map(run => editorRun(run, base));
      copyTextBox({ ...formatted[0], runs: formatted, text: selData.text, alignment: "left",
        lineHeight: style.lineHeight, width: style.width, height: style.height,
        pageIndex: selData.pageIndex, x: minX, y: minY });
      return;
    }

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
  if (action === "redact" || action === "whiteout") {
    for (const r of pendingSelectionData.rects) {
      state.items.push({
        id: uid(),
        kind: "redact",
        pageIndex: pendingSelectionData.pageIndex,
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        coverTool: action,
        fillColor: action === "whiteout" ? "#ffffff" : "#000000",
      });
    }
    state.selectedId = state.items.at(-1).id;
    syncHistoryButtons();
  } else {
    const defaultColors = {
      highlight: highlightDefaults.color,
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
      opacity: action === "highlight" ? highlightDefaults.opacity : 1.0,
    });
    const markup = state.items.at(-1);
    if (hasCornerControls(markup)) {
      state.selectedId = markup.id;
      syncHistoryButtons();
    }
  }

  window.getSelection()?.removeAllRanges();
  hideTextSelectionMenu();
  redrawAllOverlays();
});

function getSelectedItem() {
  return state.items.find((it) => it.id === state.selectedId) || null;
}

function fontFamilyCss(family, sourceFont, addedText = false) {
  const font = families[family];
  const generic = font?.type || "sans";
  if (!sourceFont && font && (addedText || !["sans", "serif", "mono"].includes(family))) {
    const latin = font.css || font.file;
    const bengali = generic === "serif" ? "EditorBengaliSerif" : "EditorBengaliSans";
    return [...new Set([latin, "EditorScripts", bengali, fontFamilyCss(generic)])].join(", ");
  }
  if (sourceFont?.startsWith("Type3 (")) {
    const fallback = { sans: "Noto Sans", serif: "Noto Serif", mono: "Noto Sans Mono" }[family];
    const names = [documentFonts.get(sourceFont), fallback].filter(Boolean);
    return [...names.map(name => JSON.stringify(name)), fontFamilyCss(family)].join(", ");
  }
  if (sourceFont) {
    // A PDF subset may be missing newly typed characters. Try the installed
    // face before falling back to the generic family, as the exporter does.
    const names = [documentFonts.get(sourceFont), sourceFont].filter(Boolean);
    return [...names.map(name => JSON.stringify(name)), fontFamilyCss(family)].join(", ");
  }
  if (family === "serif") return "'Times New Roman', Georgia, EditorScripts, EditorBengaliSerif, serif";
  if (family === "mono") return "'Courier New', Consolas, EditorScripts, EditorBengaliSans, monospace";
  return "Helvetica, Arial, EditorScripts, EditorBengaliSans, sans-serif";
}

function buildCanvasFont(fontSize, family = "sans", bold = false, italic = false, sourceFont = null, fontWeight = null, addedText = false) {
  const pxFont = fontSize * 1.35 * state.zoom;
  const weight = Number(fontWeight) || (bold ? 700 : 400);
  const style = `${italic ? "italic " : ""}${weight !== 400 ? `${weight} ` : ""}`;
  return { pxFont, css: `${style}${pxFont}px ${fontFamilyCss(family, sourceFont, addedText)}` };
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
      underline: node.tagName === "U" || (st.textDecorationLine ? st.textDecorationLine.includes("underline") : cur.underline),
      strike: st.textDecorationLine ? st.textDecorationLine.includes("line-through") : cur.strike,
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
      prev.underline === r.underline && prev.strike === r.strike &&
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

const LIST_PREFIX_RE = /^(?:[•◦▪✓]|(?:\d+|[a-zA-Z]|[ivxlcdm]+)\.)[^\S\n]+/;

function detectListStyle(text) {
  const prefix = text.match(LIST_PREFIX_RE)?.[0].trim();
  if (!prefix) return "none";
  for (const [key, style] of Object.entries(listStyles)) {
    if (style.bullet === prefix) return key;
  }
  if (/^\d/.test(prefix)) return "decimal";
  if (/^[ivxlcdm]+\./.test(prefix)) return "lower-roman";
  return /^[A-Z]/.test(prefix) ? "upper-alpha" : "lower-alpha";
}

function listPrefix(style, index) {
  if (style === "none") return "";
  const bullet = listStyles[style].bullet;
  return bullet ? bullet + " " : formatNumberPrefix(style, index);
}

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
    strike: !!run.strike,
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

function textRunSpan(run, addedText, clipboard = false) {
  const sp = document.createElement("span");
  sp.textContent = run.text;
  sp.dataset.sourceFont = run.sourceFont || "";
  sp.style.fontFamily = fontFamilyCss(run.fontFamily, run.sourceFont, addedText);
  sp.dataset.ptSize = String(run.fontSize);
  sp.dataset.fontFamily = run.fontFamily || "sans";
  sp.style.color = textPaint(run.color, run.alpha);
  if (run.bgColor) sp.style.backgroundColor = run.bgColor;
  sp.style.fontWeight = String(run.fontWeight || (run.bold ? 700 : 400));
  sp.style.fontStyle = run.italic ? "italic" : "normal";
  sp.style.textDecoration = run.strike ? "line-through" : run.underline ? "underline" : "none";
  sp.style.fontSize = clipboard ? `${run.fontSize}pt` : `${run.fontSize * 1.35 * state.zoom}px`;
  return sp;
}

async function copyTextBox(box) {
  const token = `pdf-text-${uid()}`;
  copiedTextBox = { box, token, page: pageViewport(box.pageIndex, 1) };
  studio.sync();
  try {
    if (navigator.clipboard?.write && window.ClipboardItem) {
      const div = document.createElement("div");
      div.dataset.pdfText = token;
      div.dir = "auto";
      div.style.whiteSpace = "pre-wrap";
      div.style.textAlign = box.alignment;
      div.style.lineHeight = String(box.lineHeight || 1.25);
      if (box.bgColor) div.style.backgroundColor = box.bgColor;
      div.append(...box.runs.map(run => textRunSpan(run, true, true)));
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([box.text], { type: "text/plain" }),
        "text/html": new Blob([div.outerHTML], { type: "text/html" }),
      })]);
    } else {
      await navigator.clipboard.writeText(box.text);
    }
    showToast("Copied text box. Use Paste text box to keep formatting.");
  } catch {
    showToast("Copied in this PDF only. Use Paste text box.");
  }
}

function matchesTextCopy(data) {
  if (!copiedTextBox || !data || data.files.length) return false;
  const html = data.getData("text/html");
  return html ? html.includes(copiedTextBox.token) :
    data.getData("text/plain").replace(/\r\n/g, "\n") === copiedTextBox.box.text;
}

const moveText = document.getElementById("move-text");
const movePageInput = document.getElementById("move-text-page");
const moveTotal = document.getElementById("move-text-total");

const copyPagesButton = document.getElementById("type-copy-pages");
copyPagesButton.onclick = () => {
  if (activeEditorSession) activeEditorSession.copyPages();
  else openCopyDialog(selectedTextBox());
};

function syncPageTransfer() {
  const item = getSelectedItem();
  if (item || activeEditorSession) state.selectedLine = null;
  studio.showSelection(isPlacedText(item) || !!state.selectedLine,
    isPlacedText(item) ? item.fontSize : state.selectedLine?.line.font_size,
    isPlacedText(item) ? item.alignment || "left" : state.selectedLine ? "left" : null);
  const canCopyText = activeEditorSession || state.selectedLine || isPlacedText(item);
  const image = images.isEditable(item) && !item.positionLocked;
  const pages = canCopyText || image ? visiblePages() : [];
  copyPagesButton.hidden = !canCopyText || pages.length < 2;
  const number = pages.indexOf(item?.pageIndex) + 1;
  const visible = number && pages.length > 1 && !activeEditorSession && (item.kind === "text" || image);
  if (visible) moveText.querySelector("label").textContent = image ? "Move image to page" : "Move text to page";
  if (visible && (moveText.hidden || moveText.dataset.item !== item.id || movePageInput.defaultValue !== String(number))) {
    moveText.dataset.item = item.id;
    movePageInput.max = pages.length;
    movePageInput.defaultValue = movePageInput.value = number;
    moveTotal.textContent = "of " + pages.length;
  }
  moveText.hidden = !visible;
}

movePageInput.addEventListener("focus", () => movePageInput.select());
moveText.addEventListener("submit", event => {
  event.preventDefault();
  const item = getSelectedItem();
  const pageIndex = visiblePages()[movePageInput.valueAsNumber - 1];
  if (pageIndex == null || (item?.kind !== "text" && (!images.isEditable(item) || item.positionLocked))) return;
  movePageInput.blur();
  if (item.pageIndex !== pageIndex) {
    const position = relocateTextBox(item, pageViewport(item.pageIndex, 1), pageViewport(pageIndex, 1), state.crops[pageIndex]);
    pushHistory();
    if (item.kind === "image") images.markChanged(item);
    Object.assign(item, position, { pageIndex });
    redrawAllOverlays();
  }
  scrollToBox(item);
});

function addTextBox(box) {
  pushHistory();
  const item = { ...box, id: uid(), kind: "text", opacity: box.opacity ?? 1 };
  state.items.push(item);
  state.selectedId = item.id;
  if (!compactLayout.matches) studio.show(true);
  syncHistoryButtons();
}

function sourceLineLayout(source, pageIndex) {
  if (!source?.source_lines?.length) return;
  const page = pageViewport(pageIndex, 1);
  return source.source_lines.map(line => ({
    dx: (line.x - source.x) * page.width, dy: (line.y - source.y) * page.height,
    baseline: line.baseline_offset, height: line.height * page.height,
    sourceBox: { x: line.x, y: line.y, width: line.width, height: line.height },
  }));
}

function duplicateSelectedText() {
  if (activeEditorSession) return activeEditorSession.duplicateBox();
  const box = selectedTextBox();
  if (box) placeTextCopy(box, box.pageIndex);
}

function selectedTextBox() {
  const item = getSelectedItem();
  if (isPlacedText(item)) {
    const { origX, origY, origWidth, origHeight, newText, ...box } = item;
    return { ...box, kind: "text", text: newText ?? item.text };
  } else if (state.selectedLine) {
    const { line, pageIndex } = state.selectedLine;
    const runs = line.runs.map(run => editorRun(run, {}));
    return { ...runs[0], kind: "text", runs, pageIndex, text: line.text, alignment: "left",
      x: line.x, y: line.y, width: line.width, height: line.height,
      lineHeight: line.line_height, baselineOffset: line.source_lines?.[0]?.baseline_offset,
      lineLayout: sourceLineLayout(line, pageIndex) };
  }
}

function placeTextCopy(source, pageIndex, from = pageViewport(source.pageIndex, 1)) {
  const bounds = state.crops[pageIndex] || { x: 0, y: 0, width: 1, height: 1 };
  const page = pageViewport(pageIndex, 1);
  const placement = relocateTextBox(source, from, page, bounds);
  const { x, y: anchor, height } = placement;
  const lastY = bounds.y + bounds.height - height;
  const step = height + 8 / page.height;
  // Search below, then above, including when the source is near the page bottom.
  const occupied = state.items.filter(it => isPlacedText(it) && it.pageIndex === pageIndex && Math.abs(it.x - x) < .001);
  const taken = y => occupied.some(it => Math.abs(it.y - y) < .001);
  let y = source.pageIndex === pageIndex ? anchor + step : anchor;
  while (y <= lastY && taken(y)) y += step;
  if (y > lastY) {
    y = anchor - step;
    while (y >= bounds.y && taken(y)) y -= step;
    if (y < bounds.y) y = anchor - bounds.y > lastY - anchor ? bounds.y : lastY;
  }
  const fontPage = source.fontPage ?? sourceIndex(source.pageIndex);
  addTextBox({ ...structuredClone(source), ...placement, pageIndex, y,
    fontPage: fontPage < state.pdfDoc.numPages && source.runs.some(run => run.sourceFont) ? fontPage : undefined });
  setActiveTool("select");
  studio.show(!compactLayout.matches);
}

function pasteTextBox() {
  const pageIndex = activeEditorSession?.pageIdx ?? visiblePages()[currentPageIndex()];
  if (!copiedTextBox || pageIndex == null) return;
  activeEditorSession?.commit();
  placeTextCopy(copiedTextBox.box, pageIndex, copiedTextBox.page);
  scrollToBox(getSelectedItem());
}

function pageClipboardEvent(event) {
  return state.pdfDoc && !event.defaultPrevented && !activeEditorSession && event.clipboardData &&
    !event.target.closest("input, textarea, select, [contenteditable], dialog") &&
    !document.querySelector("dialog[open]");
}

document.addEventListener("copy", event => {
  if (!pageClipboardEvent(event) || !window.getSelection()?.isCollapsed) return;
  const item = getSelectedItem();
  const box = selectedTextBox();
  if (!box && !images.isEditable(item)) return;
  event.preventDefault();
  const source = box || item;
  const token = uid();
  const entry = { box: structuredClone(source), page: pageViewport(source.pageIndex, 1), token };
  if (box) {
    copiedTextBox = entry;
    event.clipboardData.setData("text/plain", box.text);
    studio.sync();
  } else {
    copiedImage = entry;
    // Store only a reference on the system clipboard, never the whole PDF.
    event.clipboardData.setData("application/x-pdf-editor-image", token);
  }
  showToast("Copied. Go to another page and paste.");
});

document.addEventListener("paste", event => {
  if (!pageClipboardEvent(event)) return;
  if (copiedImage && event.clipboardData.getData("application/x-pdf-editor-image") === copiedImage.token) {
    event.preventDefault();
    const pageIndex = visiblePages()[currentPageIndex()];
    if (pageIndex != null) copyToPages(copiedImage.box, [pageIndex], copiedImage.page);
  } else if (matchesTextCopy(event.clipboardData)) {
    event.preventDefault();
    pasteTextBox();
  }
});

let activeEditorSession = null;

// Direct On-Page Rich Text Editor with Bottom Keyboard-Docked Formatting Bar (matches reference UI)
function spawnInlineTextarea(wrapper, normX, normY, initialText, fontSize, color, onCommit, onDelete = null) {
  if (appShell.classList.contains("signing")) endSigning();
  if (activeEditorSession) activeEditorSession.commit();
  document.querySelectorAll(".inline-editor-wrap").forEach((el) => el.remove());

  const styleOpts = typeof color === "object" ? { ...color } : { color };
  if (styleOpts.needs_review || initialText?.includes("\ufffd")) {
    showToast("Some letters were reconstructed from PDF glyphs. Check the text before saving.", 6000);
  }
  const firstRun = styleOpts.runs?.[0];
  const firstRunWeight = Number(firstRun?.font_weight ?? firstRun?.fontWeight);
  const fmt = {
    width: styleOpts.width,
    widthLocked: !!styleOpts.widthLocked,
    lineHeight: styleOpts.lineHeight,
    baselineOffset: styleOpts.baselineOffset,
    alignment: styleOpts.alignment || "left",
    sourceFont: firstRun?.source_font || firstRun?.sourceFont || styleOpts.sourceFont,
    fontSize: Number(fontSize) || 14,
    fontFamily: styleOpts.fontFamily || "sans",
    fontWeight: Number(styleOpts.fontWeight) || firstRunWeight || (styleOpts.bold ? 700 : 400),
    bold: !!(styleOpts.bold || firstRunWeight >= 600 || Number(styleOpts.fontWeight) >= 600),
    italic: !!styleOpts.italic,
    underline: !!styleOpts.underline,
    strike: !!styleOpts.strike,
    color: firstRun?.color || styleOpts.color || "#111827",
    alpha: firstRun?.alpha ?? styleOpts.alpha ?? 255,
    bgColor: styleOpts.bgColor || null,
    listStyle: detectListStyle(initialText || ""),
  };
  const initialRuns = styleOpts.runs?.length
    ? styleOpts.runs.map(r => editorRun(r, fmt))
    : [{ ...fmt, text: initialText || "" }];
  const originalFormat = { ...fmt, runs: initialRuns, height: styleOpts.height };

  const wrap = document.createElement("div");
  wrap.className = "inline-editor-wrap";
  wrap.style.left = normX * 100 + "%";
  wrap.style.top = normY * 100 + "%";
  wrap.style.maxWidth = Math.max(0, 1 - normX) * 100 + "%";
  const fixedWidth = styleOpts.width && (styleOpts.widthLocked || fmt.alignment !== "left");
  wrap.style.width = fixedWidth ? styleOpts.width * 100 + "%" : "fit-content";
  if (styleOpts.widthLocked) wrap.style.minHeight = styleOpts.height * 100 + "%";

  const editor = document.createElement("div");
  editor.className = "inline-page-textarea";
  editor.contentEditable = "true";
  editor.dir = "auto";
  editor.spellcheck = false;
  editor.addEventListener("paste", (event) => {
    event.preventDefault();
    if (matchesTextCopy(event.clipboardData)) {
      // Rebuild from trusted runs, never insert HTML supplied by another app.
      const box = copiedTextBox.box;
      const content = document.createElement("div");
      for (const run of box.runs) {
        const span = textRunSpan(run, true);
        if (box.bgColor && !run.bgColor) span.style.backgroundColor = box.bgColor;
        content.append(span);
      }
      if (!editor.textContent && box.alignment !== fmt.alignment) alignText(box.alignment);
      document.execCommand("insertHTML", false, content.innerHTML);
      return;
    }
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
  editor.style.fontFamily = fontFamilyCss(fmt.fontFamily, fmt.sourceFont, styleOpts.addedText);
  editor.dataset.fontFamily = fmt.fontFamily;
  if (fmt.sourceFont) editor.dataset.sourceFont = fmt.sourceFont;
  editor.style.color = textPaint(fmt.color, fmt.alpha);
  editor.style.fontWeight = String(fmt.fontWeight);
  editor.style.fontStyle = fmt.italic ? "italic" : "normal";
  editor.style.textDecoration = initialText ? "none" : fmt.strike ? "line-through" : fmt.underline ? "underline" : "none";

  const hex = fmt.color.replace("#", "");
  const r = parseInt(hex.slice(0, 2), 16) || 0;
  const g = parseInt(hex.slice(2, 4), 16) || 0;
  const b = parseInt(hex.slice(4, 6), 16) || 0;
  const isLightText = (0.299 * r + 0.587 * g + 0.114 * b) > 170;
  const defaultEditorBg = styleOpts.originalPdfText || styleOpts.itemId ? "transparent" :
    isLightText ? "rgba(15, 23, 42, 0.88)" : "rgba(255, 255, 255, 0.94)";
  editor.style.background = fmt.bgColor || defaultEditorBg;

  const renderRunsToEditor = runs => {
    editor.replaceChildren(...runs.map(run => textRunSpan(run, styleOpts.addedText)));
  };
  // A blank span can intercept the first keystroke with stale styling.
  if (initialText || styleOpts.runs?.length) renderRunsToEditor(initialRuns);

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
      const computed = getComputedStyle(element);
      const weight = Number(computed.fontWeight);
      const family = element.closest("[data-font-family]")?.dataset.fontFamily || fmt.fontFamily;
      if (weight !== fmt.fontWeight || family !== fmt.fontFamily) {
        fmt.fontFamily = family;
        fmt.fontWeight = weight;
        fmt.bold = weight >= 600;
        fmtBoldBtn.classList.toggle("active", fmt.bold);
        if (activeTab === "weight") renderFormatSubrow();
      }
      fmt.italic = computed.fontStyle === "italic";
      // Text decoration is painted by ancestors but isn't inherited in CSS.
      let decoration = element;
      while (decoration !== editor && !decoration.style.textDecorationLine && decoration.tagName !== "U") {
        decoration = decoration.parentElement;
      }
      fmt.strike = decoration.style.textDecorationLine.includes("line-through");
      fmt.underline = decoration.tagName === "U" || decoration.style.textDecorationLine.includes("underline");
      fmtItalicBtn.classList.toggle("active", fmt.italic);
      fmtUnderlineBtn.classList.toggle("active", fmt.underline);
      fmt.sourceFont = element.closest("[data-source-font]")?.dataset.sourceFont || "";
      fmt.color = rgbCssToHex(computed.color);
      let background = element;
      while (background !== editor && !background.style.backgroundColor) background = background.parentElement;
      fmt.selectionBg = background === editor ? fmt.bgColor : bgCssToHex(background.style.backgroundColor);
      studio.sync();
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

  const alignText = alignment => {
    fmt.alignment = alignment;
    fmt.width = fmt.width || Math.min(0.4, 1 - normX);
    wrap.style.width = fmt.width * 100 + "%";
    editor.style.minWidth = "0";
    editor.style.width = "100%";
    editor.style.textAlign = alignment;
  };

  const applyBackground = color => {
    const partial = savedRange && !savedRange.collapsed && savedRange.toString() !== editor.textContent;
    fmt.selectionBg = color;
    if (partial) {
      // Keep the rest of the box unpainted when only a word was selected.
      if (fmt.bgColor) {
        editor.style.background = defaultEditorBg;
        fmt.bgColor = null;
      }
      applyStyleToSelection("backgroundColor", color || "transparent");
    } else {
      fmt.bgColor = color;
      editor.style.background = color || defaultEditorBg;
      for (const span of editor.querySelectorAll("span, font")) span.style.backgroundColor = color || "";
    }
    if (activeTab === "bg") fmtColorInput.value = color || backgrounds[0];
    renderFormatSubrow();
  };

  const applyList = style => {
    // Strip the old markers even when their text crosses a formatting boundary.
    const lines = [[]];
    for (const run of extractRunsFromEditor(editor, fmt)) {
      run.text.split("\n").forEach((text, index) => {
        if (index) lines.push([]);
        if (text) lines.at(-1).push({ ...run, text });
      });
    }
    const runs = [];
    lines.forEach((line, index) => {
      const first = line[0] || fmt;
      if (index) runs.push({ ...first, text: "\n" });
      const text = line.map(run => run.text).join("");
      // PDFs often use a spaced dash as the list marker.
      const marker = text.match(LIST_PREFIX_RE) || text.match(/^[-–—][^\S\n]+/);
      let skip = marker?.[0].length || 0;
      const prefix = listPrefix(style, index);
      if (prefix) runs.push({ ...first, text: prefix });
      for (const run of line) {
        const content = run.text.slice(skip);
        skip = Math.max(0, skip - run.text.length);
        if (content) runs.push({ ...run, text: content });
      }
    });
    fmt.listStyle = style;
    renderRunsToEditor(runs);
    editor.focus();
    const selection = window.getSelection();
    selection.selectAllChildren(editor);
    selection.collapseToEnd();
    saveSelection();
    renderFormatSubrow();
  };

  const renderFormatSubrow = () => {
    studio.sync();
    formatSubrow.dataset.tab = activeTab;
    formatSubrow.innerHTML = "";
    if (activeTab === "weight") {
      weightOptions(fmt).forEach((w) => {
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
      familyOptions(!styleOpts.addedText).forEach(({ key: fam, label }) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sub-pill";
        btn.textContent = label;
        btn.classList.toggle("active", fmt.fontFamily === fam);
        btn.addEventListener("pointerdown", (e) => e.preventDefault());
        btn.addEventListener("click", () => studio.chooseFamily(fam));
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
          alignText(alignment);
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
      const bg = fmt.selectionBg !== undefined ? fmt.selectionBg : fmt.bgColor;
      for (const color of [null, ...backgrounds]) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = color ? "sub-swatch" : "sub-pill";
        if (color) btn.style.background = color;
        else btn.textContent = "None";
        btn.title = color || "No background";
        btn.classList.toggle("active", bg === color);
        btn.onpointerdown = e => e.preventDefault();
        btn.onclick = () => applyBackground(color);
        formatSubrow.appendChild(btn);
      }
    } else if (activeTab === "bullets" || activeTab === "numbers") {
      for (const [style, option] of [...listChoices(activeTab), ["none", { label: "None" }]]) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sub-pill";
        btn.textContent = option.label;
        btn.classList.toggle("active", fmt.listStyle === style);
        btn.onpointerdown = e => e.preventDefault();
        btn.onclick = () => applyList(style);
        formatSubrow.appendChild(btn);
      }
    }
  };

  if (!compactLayout.matches) studio.show(true);
  studio.bind(fmt, (key, value) => {
    if (key === "bgColor") return applyBackground(value);
    if (key === "listStyle") return applyList(value);
    if (key === "alignment") alignText(value);
    else if (key === "fontFamily") {
      applyStyleToSelection(key, fontFamilyCss(value, null, styleOpts.addedText), { fontFamily: value, sourceFont: "" });
    } else if (key === "fontSize") {
      applyStyleToSelection(key, value * 1.35 * state.zoom + "px", { ptSize: String(value) });
    } else if (key === "italic") applyStyleToSelection("fontStyle", value ? "italic" : "normal");
    else if (key === "underline" || key === "strike") {
      applyStyleToSelection("textDecoration", fmt.strike ? "line-through" : fmt.underline ? "underline" : "none");
    }
    else if (key === "color" && savedRange?.collapsed) {
      // A palette choice with no selected range styles the full box.
      editor.style.color = value;
      editor.querySelectorAll("span,font").forEach(node => node.style.color = value);
    } else applyStyleToSelection(key, String(value));
    fmtBoldBtn.classList.toggle("active", fmt.bold);
    fmtItalicBtn.classList.toggle("active", fmt.italic);
    fmtUnderlineBtn.classList.toggle("active", fmt.underline);
    renderFormatSubrow();
  }, !styleOpts.addedText);
  toastEl.classList.add("hidden");
  headerActions.classList.add("hidden");
  editHeaderActions.classList.remove("hidden");
  editDeleteBtn.classList.toggle("hidden", !onDelete && !styleOpts.originalPdfText);
  toolsBar.classList.add("editing-text");
  if (compactLayout.matches) pagePillBar?.classList.add("hidden");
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
    fmtColorInput.value = activeTab === "bg" ? ((fmt.selectionBg ?? fmt.bgColor) || backgrounds[0]) : fmt.color;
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
    fmt.strike = false;
    fmt.underline = !fmt.underline;
    fmtUnderlineBtn.classList.toggle("active", fmt.underline);
    applyStyleToSelection("textDecoration", fmt.underline ? "underline" : "none");
  };
  const onColorInput = () => {
    if (activeTab === "bg") {
      return applyBackground(fmtColorInput.value);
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

  const pageIdx = Number(wrapper.dataset.page);
  const overlay = wrapper.querySelector(".overlay-canvas");
  const sourceMask = styleOpts.originalPdfText
    ? maskOriginalText(wrapper, pageIdx, { x: normX, y: normY, width: styleOpts.width, height: styleOpts.height })
    : null;
  wrap.appendChild(editor);
  wrapper.appendChild(wrap);
  if (Number.isFinite(fmt.baselineOffset) && fmt.sourceFont) {
    // Measure the browser's actual first-line baseline, including line-height.
    const probe = document.createElement("span");
    probe.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
    editor.prepend(probe);
    const baseline = probe.getBoundingClientRect().top - editor.getBoundingClientRect().top;
    probe.remove();
    editor.style.transform = `translateY(${fmt.baselineOffset * basePx - baseline}px)`;
  }
  wrap.addEventListener("pointerdown", (e) => e.stopPropagation());
  wrap.addEventListener("pointerup", (e) => e.stopPropagation());
  wrap.addEventListener("click", (e) => e.stopPropagation());

  let done = false;
  const onOutsidePointerDown = (e) => {
    if (done) return;
    const target = e.target;
    if (
      backBtn.contains(target) ||
      studio.contains(target) ||
      wrap.contains(target) ||
      textFormatDock.contains(target) ||
      editHeaderActions.contains(target)
    ) {
      return;
    }
    finish(true);
  };
  document.addEventListener("pointerdown", onOutsidePointerDown, true);

  const cleanup = (applying = false) => {
    document.removeEventListener("pointerdown", onOutsidePointerDown, true);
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
    studio.bind(null);
    syncPageTransfer();
    // End one-shot placement before an outside pointerdown reaches the page.
    if (state.tool === "text") setActiveTool("select");
    scheduleRefit();
    wrapper.classList.remove("editing-item");
    if (sourceMask) {
      // On commit, refreshCleanPageBackground installs the persistent mask
      // synchronously before the next paint.
      sourceMask.remove();
      if (!applying) cleanRenders.delete(wrapper.querySelector(".pdf-canvas"));
    }
    if (styleOpts.itemId || sourceMask) drawOverlay(overlay, pageIdx);
  };

  const readBox = () => {
    const runs = extractRunsFromEditor(editor, fmt);
    const plain = runs.map((rn) => rn.text).join("");
    const box = wrap.getBoundingClientRect();
    const page = wrapper.getBoundingClientRect();
    // Allow for subpixel rounding between the browser and PDF text metrics.
    const autoWidth = styleOpts.addedText && !fmt.widthLocked && fmt.alignment === "left";
    const width = autoWidth ? Math.min(box.width + 1, (1 - normX) * page.width) : box.width;
    const format = {
      ...fmt, runs,
      width: Math.min(1, Math.max(1, width) / page.width),
      height: Math.min(1, Math.max(1, box.height) / page.height),
    };
    return { text: plain, format };
  };

  let resized = false;
  const unchanged = () => !resized && editor.innerHTML === originalEditorHtml && fmt.alignment === originalAlignment
    && fmt.bgColor === (styleOpts.bgColor || null);

  // The inline editor covers the canvas handle. Let the user resize the
  // untouched PDF paragraph without typing or creating an edit on a tap.
  if (styleOpts.originalPdfText || styleOpts.itemId) {
    const handle = document.createElement("div");
    handle.className = "resize-grip";
    handle.title = "Resize text box";
    wrap.append(handle);
    let drag;
    handle.addEventListener("pointerdown", event => {
      if (!event.isPrimary || event.button !== 0 || drag) return;
      event.preventDefault();
      const { format, text } = readBox();
      const original = styleOpts.originalPdfText;
      const start = { ...styleOpts, ...format, kind: styleOpts.addedText ? "text" : "textReplace",
        pageIndex: pageIdx, x: normX, y: normY, newText: text, text };
      if (original) Object.assign(start, {
        origX: normX, origY: normY, origWidth: styleOpts.width, origHeight: styleOpts.height,
      });
      drag = { start, page: wrapper.getBoundingClientRect(), id: event.pointerId,
        x: event.clientX, y: event.clientY };
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", event => {
      if (drag?.id !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 2) return;
      const patch = resizedText(drag.start, dx / drag.page.width, dy / drag.page.height);
      if (!patch) {
        if (!drag.warned) showToast("Move the text higher or widen the box to fit.");
        drag.warned = true;
        return;
      }
      if (!drag.moved && patch.newText !== drag.start.newText) {
        renderRunsToEditor(patch.runs);
        savedRange = null;
      }
      drag.moved = resized = true;
      fmt.widthLocked = true;
      fmt.width = patch.width;
      wrap.style.width = patch.width * 100 + "%";
      wrap.style.minHeight = patch.height * 100 + "%";
    });
    handle.addEventListener("lostpointercapture", () => { drag = null; });
  }

  const finish = (commit, snapshot) => {
    if (done) return;
    done = true;
    const applying = commit && !((styleOpts.originalPdfText || styleOpts.itemId) && unchanged());
    if (applying) {
      snapshot ??= readBox();
      if (snapshot.text.trim()) {
        const page = styleOpts.fontPage ?? sourceIndex(pageIdx);
        studio.rememberStyle(snapshot.format, page < state.pdfDoc.numPages ? page : undefined);
      }
    }
    wrap.remove();
    cleanup(applying);
    if (applying) onCommit(snapshot.text, snapshot.format);
  };

  const copyBox = action => {
    // Measuring a pristine box in the DOM would replace PDF metrics with
    // browser font metrics and add a rounding allowance on every duplicate.
    const pristine = (styleOpts.originalPdfText || styleOpts.itemId) && unchanged();
    const snapshot = pristine ? { text: initialText, format: originalFormat } : readBox();
    if (!snapshot.text.trim()) return showToast("Enter text first.");
    // A copy is always new text. Never copy a replacement's source removal area.
    const box = { ...snapshot.format, text: snapshot.text, widthLocked: fmt.widthLocked,
      pageIndex: pageIdx, x: normX, y: normY, fontPage: styleOpts.fontPage };
    if (pristine) {
      box.fitScale = styleOpts.fitScale;
      const source = styleOpts.originalPdfText && originalParagraph(pageIdx, {
        x: normX, y: normY, width: styleOpts.width, height: styleOpts.height,
      });
      box.lineLayout = styleOpts.lineLayout ?? sourceLineLayout(source, pageIdx);
    }
    if (action === "copy") return copyTextBox(box);
    finish(true, snapshot);
    if (action === "pages") return openCopyDialog({ ...box, kind: "text" });
    placeTextCopy(box, pageIdx);
  };

  activeEditorSession = {
    pageIdx, itemId: styleOpts.itemId, commit: () => finish(true), cancel: () => finish(false),
    copyBox: () => copyBox("copy"), duplicateBox: () => copyBox("duplicate"), copyPages: () => copyBox("pages"),
  };
  syncPageTransfer();
  if (styleOpts.itemId || sourceMask) {
    wrapper.classList.add("editing-item");
    state.hoveredLineKey = null;
    drawOverlay(overlay, pageIdx);
  }

  editDoneBtn.onclick = () => finish(true);
  editDeleteBtn.onclick = () => {
    done = true;
    wrap.remove();
    cleanup();
    if (onDelete) onDelete();
    else if (styleOpts.originalPdfText) onCommit("", { ...fmt, height: styleOpts.height, runs: [] });
  };
  editUndoBtn.onclick = () => document.execCommand("undo");
  editRedoBtn.onclick = () => document.execCommand("redo");

  editor.focus();
  if (!initialText && styleOpts.addedText && styleOpts.listStyle && styleOpts.listStyle !== "none") {
    applyList(styleOpts.listStyle);
  }
  if (styleOpts.itemId) {
    const selection = window.getSelection();
    const point = styleOpts.caretPoint;
    const position = point && document.caretPositionFromPoint?.(point.x, point.y);
    const range = point && !position && document.caretRangeFromPoint?.(point.x, point.y);
    const node = position?.offsetNode || range?.startContainer;
    if (node && editor.contains(node)) {
      selection.collapse(node, position?.offset ?? range.startOffset);
    } else {
      selection.selectAllChildren(editor);
      selection.collapseToEnd();
    }
    saveSelection();
  }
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

// Reuse the same clean render when an inline edit is applied. A temporary
// render must never overwrite the page if the user cancels the edit.
const cleanRenders = new WeakMap();

function originalParagraph(pageIdx, rect) {
  return state.textLinesByPage[sourceIndex(pageIdx)]?.find(line =>
    line.x === rect.x && line.y === rect.y && line.width === rect.width && line.height === rect.height);
}

// MuPDF removes each glyph intersecting the rectangle. Tall font bounds
// can overlap adjacent rows, so target the middle of a known single line.
function removalRect(pageIdx, rect, singleLine = false) {
  if (!singleLine && originalParagraph(pageIdx, rect)?.source_lines?.length !== 1) return rect;
  return { ...rect, y: rect.y + rect.height * 0.375, height: rect.height * 0.25 };
}

function cleanPageImage(pdfCanvas, pageIdx, sourceRect = null) {
  const rects = state.items
    .filter(it => it.kind === "textReplace" && it.pageIndex === pageIdx)
    .map(it => ({ x: it.origX, y: it.origY, width: it.origWidth, height: it.origHeight }));
  if (sourceRect) rects.push(sourceRect);
  const removed = images.removals(pageIdx);
  const payload = JSON.stringify({
    page_index: sourceIndex(pageIdx),
    rotation_delta: state.rotations[pageIdx] || 0,
    scale: Math.min(8, Math.max(0.11, pdfCanvas.width / parseFloat(pdfCanvas.style.width) * 1.35 * state.zoom)),
    rects: rects.map(rect => removalRect(pageIdx, rect)),
    remove_images: removed.map(item => item.image_index),
  });
  const previous = cleanRenders.get(pdfCanvas);
  if (previous?.payload === payload) return previous;
  const fd = new FormData();
  fd.append("file", state.file);
  fd.append("payload", payload);
  const image = fetch("/api/pdf/render-clean-page", { method: "POST", body: fd })
    .then(async res => {
      if (!res.ok) throw new Error("Clean background unavailable");
      const url = URL.createObjectURL(await res.blob());
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        return img;
      } finally {
        URL.revokeObjectURL(url);
      }
    });
  const render = { payload, image, hasReplacements: rects.length > 0 || removed.length > 0 };
  cleanRenders.set(pdfCanvas, render);
  return render;
}

function sourceCover(pdf, rect) {
  // Keep the mask independent of the editor, which shrinks while typing.
  const x = Math.max(0, Math.floor(rect.x * pdf.width) - 1);
  const y = Math.max(0, Math.floor(rect.y * pdf.height) - 1);
  const mask = document.createElement("canvas");
  mask.className = "inline-source-mask";
  mask.width = Math.min(pdf.width, Math.ceil((rect.x + rect.width) * pdf.width) + 1) - x;
  mask.height = Math.min(pdf.height, Math.ceil((rect.y + rect.height) * pdf.height) + 1) - y;
  Object.assign(mask.style, {
    left: x / pdf.width * 100 + "%", top: y / pdf.height * 100 + "%",
    width: mask.width / pdf.width * 100 + "%", height: mask.height / pdf.height * 100 + "%",
  });
  const ctx = mask.getContext("2d");
  // Hide the entire source immediately, even on a slow connection.
  ctx.drawImage(pdf, x, y, 1, 1, 0, 0, mask.width, mask.height);
  return { mask, ctx, x, y };
}

function maskOriginalText(wrapper, pageIdx, rect) {
  const pdf = wrapper.querySelector(".pdf-canvas");
  const { mask, ctx, x, y } = sourceCover(pdf, rect);
  wrapper.appendChild(mask);
  const render = cleanPageImage(pdf, pageIdx, rect);
  render.image.then(img => {
    if (mask.isConnected) ctx.drawImage(img, -x, -y, pdf.width, pdf.height);
  }).catch(() => {
    if (cleanRenders.get(pdf) === render) cleanRenders.delete(pdf);
  });
  return mask;
}

const backgroundRequests = new WeakMap();
const cleanedText = new WeakMap();

async function refreshCleanPageBackground(pageIdx) {
  if (!state.file) return;
  const wrapper = document.querySelector(`.page-wrapper[data-page="${pageIdx}"]`);
  const pdfCanvas = wrapper?.querySelector(".pdf-canvas");
  if (!pdfCanvas) return;

  // A PDF.js repaint (zoom, page remount) restores the original ink. Keep
  // covers below the PDF preview until this specific canvas is cleaned.
  const replacements = state.items.filter(it => it.kind === "textReplace" && it.pageIndex === pageIdx);
  const cleaned = cleanedText.get(pdfCanvas);
  wrapper.querySelectorAll("[data-source-cover]").forEach(mask => mask.remove());
  for (const item of replacements) {
    if (cleaned?.has(item.id)) continue;
    const { mask } = sourceCover(pdfCanvas, {
      x: item.origX, y: item.origY, width: item.origWidth, height: item.origHeight,
    });
    mask.dataset.sourceCover = item.id;
    pdfCanvas.after(mask);
  }
  const render = cleanPageImage(pdfCanvas, pageIdx);
  backgroundRequests.set(pdfCanvas, render);
  try {
    const img = await render.image;
    if (!pdfCanvas.isConnected || backgroundRequests.get(pdfCanvas) !== render) return;
    const ctx = pdfCanvas.getContext("2d");
    ctx.drawImage(img, 0, 0, pdfCanvas.width, pdfCanvas.height);
    cleanedText.set(pdfCanvas, new Set(replacements.map(item => item.id)));
    wrapper.querySelectorAll("[data-source-cover]").forEach(mask => mask.remove());
    if (render.hasReplacements) state.cleanBgPages.add(pageIdx);
    else state.cleanBgPages.delete(pageIdx);
    drawOverlay(wrapper.querySelector(".overlay-canvas"), pageIdx);
  } catch {
    if (pdfCanvas.isConnected && images.removals(pageIdx).length) showToast("Unable to isolate this PDF image");
  } finally {
    if (cleanRenders.get(pdfCanvas) === render) cleanRenders.delete(pdfCanvas);
    if (backgroundRequests.get(pdfCanvas) === render) backgroundRequests.delete(pdfCanvas);
  }
}

function refreshAllDirtyPages() {
  for (const pageIdx of visiblePages()) {
    const hasReplace = state.items.some((it) => it.kind === "textReplace" && it.pageIndex === pageIdx);
    const pdf = document.querySelector(`.page-wrapper[data-page="${pageIdx}"] .pdf-canvas`);
    if (hasReplace || images.removals(pageIdx).length || state.cleanBgPages.has(pageIdx) ||
        backgroundRequests.has(pdf) || pdf?.parentElement.querySelector("[data-source-cover]")) {
      refreshCleanPageBackground(pageIdx);
    }
  }
}

function redrawAllOverlays() {
  syncPageTransfer();
  document.querySelectorAll(".overlay-canvas").forEach((canvas) => {
    const pageIdx = Number(canvas.parentElement.dataset.page);
    drawOverlay(canvas, pageIdx);
  });
}

function drawSmoothStroke(ctx, points, w, h, fillColor) {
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
  if (fillColor) {
    ctx.fillStyle = fillColor;
    ctx.fill();
  }
  ctx.stroke();
}

function drawRichRuns(ctx, runs, startX, startY, maxWidthPx, fallback, measureOnly = false) {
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
  let longestWord = 0;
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
      height = Math.max(height, token.pxFont);
      if (measureOnly) continue;
      ctx.font = token.css;
      if (token.bgColor && !fallback.bgColor) {
        ctx.fillStyle = token.bgColor;
        ctx.fillRect(x, y, token.width, Math.max(height, token.pxFont) * 1.15);
      }
      ctx.fillStyle = textPaint(token.color || "#111827", token.alpha);
      ctx.fillText(token.text, x, y);
      if (token.strike) ctx.fillRect(x, y + token.pxFont * .59, token.width, Math.max(1, token.pxFont * .06));
      if (token.underline) ctx.fillRect(x, y + token.pxFont, token.width, Math.max(1, token.pxFont * 0.07));
      x += token.width;
      if (wrapped && fallback.alignment === "justify" && !token.text.trim()) x += spare / gaps;
    }
    y += height * (fallback.lineHeight || 1.25);
    line = [];
    width = 0;
  }
  for (const token of tokens) {
    if (token.text === "\n") { paint(false); continue; }
    const font = buildCanvasFont(token.fontSize, token.fontFamily, token.bold, token.italic, token.sourceFont || token.source_font, token.fontWeight || token.font_weight, fallback.addedText);
    ctx.font = font.css;
    const advance = ctx.measureText(token.text).width;
    if (token.text.trim()) longestWord = Math.max(longestWord, advance);
    if (maxWidthPx && line.length && token.text.trim() && width + advance > maxWidthPx) paint(true);
    if (!line.length && !token.text.trim()) continue;
    line.push({ ...token, ...font, width: advance });
    width += advance;
  }
  paint(false);
  return { width: longestWord, height: y - startY };
}

function runsByLine(runs) {
  const lines = [[]];
  for (const run of runs) {
    run.text.split("\n").forEach((text, i) => {
      if (i) lines.push([]);
      if (!text) return;
      const current = lines.at(-1);
      const previous = current.at(-1);
      const part = serializeRun({ ...run, text });
      if (previous && Object.keys(part).every(k => k === "text" || part[k] === previous[k])) {
        previous.text += text;
      } else current.push(part);
    });
  }
  return lines;
}

// A paragraph can have variable leading and indents. For in-place edits
// with intact line breaks, leave unchanged PDF lines completely untouched.
function changedSourceLines(item) {
  if (item.widthLocked || item.bgColor || item.x !== item.origX || item.y !== item.origY ||
      (item.alignment && item.alignment !== "left") || !item.newText?.includes("\n")) return [item];
  const source = originalParagraph(item.pageIndex, {
    x: item.origX, y: item.origY, width: item.origWidth, height: item.origHeight,
  });
  const boxes = source?.source_lines;
  if (!boxes?.length || boxes.some((box, i) => i && box.y < boxes[i-1].y + boxes[i-1].height)) return [item];
  const before = runsByLine(source.runs);
  const after = runsByLine(item.runs || []);
  if (before.length !== boxes.length || after.length !== boxes.length ||
      after.some((line, i) => !line.length || line[0].font_size !== before[i][0]?.font_size)) return [item];
  const changes = [];
  boxes.forEach((box, i) => {
    if (JSON.stringify(before[i]) === JSON.stringify(after[i])) return;
    changes.push({ ...item, singleLine: true, x: box.x, y: box.y, origX: box.x, origY: box.y,
      origWidth: box.width, origHeight: box.height, height: box.height,
      width: Math.min(1 - box.x, Math.max(box.width, item.width)),
      baselineOffset: box.baseline_offset, lineHeight: undefined,
      newText: after[i].map(run => run.text).join(""), runs: after[i] });
  });
  return changes;
}

// Keep the original indents and variable leading until the copy is reflowed.
function copiedTextLines(item) {
  if (!item.lineLayout?.length || item.widthLocked || item.bgColor || item.alignment !== "left") return [item];
  const lines = runsByLine(item.runs);
  if (lines.length !== item.lineLayout.length || lines.some(line => !line.length)) return [item];
  const page = pageViewport(item.pageIndex, 1);
  const parts = item.lineLayout.map(({ dx, dy, baseline, height, sourceBox }, i) => ({
    ...item, x: item.x + dx / page.width, y: item.y + dy / page.height,
    baselineOffset: baseline, height: height / page.height, lineHeight: undefined, sourceBox,
    text: lines[i].map(run => run.text).join(""), runs: lines[i],
  }));
  return parts.some(p => p.x < 0 || p.y < 0 || p.x >= 1 || p.y >= 1) ? [item] : parts;
}

function textOperations(items) {
  return {
    texts: items
      .filter((it) => it.kind === "text")
      .flatMap(copiedTextLines)
      .map((it) => ({
        page_index: it.pageIndex,
        font_page: it.fontPage,
        source_box: it.sourceBox,
        source_scale: it.fitScale,
        rotation_delta: state.rotations[it.pageIndex] || 0,
        auto_width: !it.widthLocked,
        x: it.x,
        y: it.y,
        width: it.width,
        height: it.height,
        text: it.text,
        line_height: it.lineHeight,
        baseline_offset: it.baselineOffset,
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
    text_replacements: items
      .filter((it) => it.kind === "textReplace")
      .flatMap(changedSourceLines)
      .map(it => {
        const rect = removalRect(it.pageIndex, {
          x: it.origX, y: it.origY, width: it.origWidth, height: it.origHeight,
        }, it.singleLine);
        return { ...it, origY: rect.y, origHeight: rect.height };
      })
      .map((it) => ({
        baseline_offset: it.baselineOffset,
        page_index: it.pageIndex,
        auto_width: !it.widthLocked,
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
  };
}

async function requestEditedPdf(file, payload, signal) {
  const formData = new FormData();
  formData.append("file", file);
  const operations = new Blob([JSON.stringify(payload)], { type: "application/json" });
  formData.append("operations", operations, "operations.json");
  const res = await fetch("/api/pdf/apply", { method: "POST", body: formData, signal });
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
  return res.blob();
}

// Draw directly during edits. Once idle, render text and in-place image
// replacements with the same fonts and stacking order used by Save.
const textPreviews = new WeakMap();

function syncTextPreview(canvas, pageIdx, items) {
  const edits = items.filter(it => it.kind === "text" || it.kind === "textReplace");
  const previous = textPreviews.get(canvas);
  const replacements = items.filter(images.inPlace);
  const annotationChanges = state.annotationChanges.filter(change => change.page_index === pageIdx);
  const needsPreview = edits.length || replacements.length || annotationChanges.length;
  if (!needsPreview && !previous) return false;
  const removed = images.removals(pageIdx);
  const key = JSON.stringify([edits, removed, replacements, annotationChanges]);
  if (previous?.key === key) return !!previous.layer;
  if (previous) {
    clearTimeout(previous.timer);
    previous.controller.abort();
    previous.layer?.remove();
    textPreviews.delete(canvas);
  }
  if (!needsPreview || !state.file) return false;

  const file = state.file;
  const zoom = state.zoom;
  const rotation = state.rotations[pageIdx] || 0;
  const blanks = pageIdx >= state.pdfDoc.numPages ? blankPages() : [];
  const preview = { key, controller: new AbortController() };
  const current = () => canvas.isConnected && file === state.file && textPreviews.get(canvas) === preview;
  textPreviews.set(canvas, preview);
  preview.timer = setTimeout(async () => {
    if (!current()) return;
    let task;
    try {
      const blob = await requestEditedPdf(file, {
        blank_pages: blanks,
        page_order: [pageIdx],
        annotation_changes: annotationChanges,
        image_changes: await images.changes(replacements, pageIdx),
        ...textOperations(edits),
      }, preview.controller.signal);
      if (!current()) return;
      task = pdfjsLib.getDocument({ data: await blob.arrayBuffer() });
      const doc = await task.promise;
      if (!current()) return;
      const page = await doc.getPage(1);
      const pdf = canvas.parentElement.querySelector(".pdf-canvas");
      const viewport = page.getViewport({ scale: 1.35 * zoom, rotation: (page.rotate + rotation) % 360 });
      const layer = document.createElement("canvas");
      layer.className = "text-preview";
      layer.width = pdf.width;
      layer.height = pdf.height;
      await page.render({ canvasContext: layer.getContext("2d"), viewport,
        transform: [layer.width / viewport.width, 0, 0, layer.height / viewport.height, 0, 0],
      }).promise;
      if (!current()) return;
      preview.layer = layer;
      canvas.before(layer);
      drawOverlay(canvas, pageIdx);
    } catch (error) {
      if (current() && error.name !== "AbortError") {
        showToast("PDF preview unavailable. Showing approximate placement.");
      }
    } finally {
      await task?.destroy();
    }
  }, 250);
  return false;
}

function drawOverlay(canvas, pageIdx, previewItem = null) {
  if (!canvas.isConnected) return;
  const ctx = canvas.getContext("2d");
  const w = Number(canvas.dataset.logicalW || canvas.width);
  const h = Number(canvas.dataset.logicalH || canvas.height);
  ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Search match highlights
  state.searchMatches.forEach((m, idx) => {
    if (m.pageIndex !== pageIdx) return;
    ctx.save();
    ctx.fillStyle = idx === state.activeSearchIdx ? "rgba(249, 115, 22, 0.45)" : "rgba(250, 204, 21, 0.35)";
    ctx.fillRect(m.x * w, m.y * h, m.width * w, m.height * h);
    ctx.restore();
  });

  let hoveredLine;
  if ((state.tool === "editText" || state.selectedLine?.pageIndex === pageIdx) && activeEditorSession?.pageIdx !== pageIdx) {
    const lines = state.textLinesByPage[sourceIndex(pageIdx)] || [];
    lines.forEach((ln, idx) => {
      if (findReplacedItemForLine(pageIdx, ln)) return;
      const key = `${pageIdx}:${idx}`;
      if (state.hoveredLineKey !== key && state.selectedLine?.line !== ln) return;
      if (state.hoveredLineKey === key) hoveredLine = ln;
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

  const crop = cropSelection?.index === pageIdx ? cropSelection.rect : null;
  if (crop) {
    ctx.save();
    ctx.fillStyle = "rgba(15, 23, 42, 0.45)";
    ctx.fillRect(0, 0, w, h);
    ctx.clearRect(crop.x * w, crop.y * h, crop.width * w, crop.height * h);
    ctx.strokeStyle = "#ed2029";
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(crop.x * w, crop.y * h, crop.width * w, crop.height * h);
    ctx.restore();
  }

  const resizeGrip = canvas.parentElement.querySelector(".resize-grip");
  if (resizeGrip) {
    const line = state.tool === "editText" && !getSelectedItem() ? hoveredLine :
      state.selectedLine?.pageIndex === pageIdx && state.selectedLine.line;
    resizeGrip.hidden = true;
    resizeGrip.pdfLine = line;
    if (line && !activeEditorSession && !state.spacePanning) {
      showTextGrip(line.x + line.width, line.y + line.height);
      ctx.save();
      ctx.fillStyle = "#38bdf8";
      ctx.fillRect((line.x + line.width) * w - 1, (line.y + line.height) * h - 1, 9, 9);
      ctx.restore();
    }
  }
  function showTextGrip(x, y) {
    resizeGrip.style.left = Math.min(w, x * w + 4) + "px";
    resizeGrip.style.top = Math.min(h, y * h + 4) + "px";
    resizeGrip.hidden = false;
  }
  const frame = canvas.parentElement.querySelector(".shape-selection");
  const selected = selectedPaintItem();
  if (images.isEditable(selected) && selected.pageIndex === pageIdx) {
    images.syncPreview(selected, w, h);
  }
  if (frame) {
    frame.hidden = selected?.pageIndex !== pageIdx || state.spacePanning;
    if (!frame.hidden) {
      frame.querySelector('[data-action="resize"]').classList.toggle("hidden", selected.kind === "markup");
      frame.querySelector('[data-action="rotate"]').classList.toggle("hidden", isTextHighlight(selected));
      const editButton = frame.querySelector('[data-action="edit"]');
      editButton.title = selected.signMark ? `Edit ${selected.signMark.name}` : { image: "Replace image", shape: "Edit shape" }[selected.kind] || "Edit color";
      editButton.setAttribute("aria-label", editButton.title);
      const box = getItemBounds(selected);
      // Leave room between handles even on a short line or a tiny shape.
      const padding = 8 + (selected.kind === "draw" ? selected.strokeWidth * state.zoom : 0);
      const width = Math.min(w, Math.max(44, box.w * w + padding));
      const height = Math.min(h, Math.max(44, box.h * h + padding));
      Object.assign(frame.style, {
        left: Math.max(0, Math.min(w - width, (box.x + box.w / 2) * w - width / 2)) + "px",
        top: Math.max(0, Math.min(h - height, (box.y + box.h / 2) * h - height / 2)) + "px",
        width: width + "px", height: height + "px",
        transform: `rotate(${selected.angle || 0}deg)`,
      });
    }
  }
  const editingId = activeEditorSession?.itemId;
  const pageItems = state.items.filter(it => it.pageIndex === pageIdx && it.id !== editingId);
  const hasTextPreview = !canvas.parentElement.classList.contains("editing-item")
    && syncTextPreview(canvas, pageIdx, pageItems);
  const textLayer = canvas.parentElement.querySelector(".text-layer");
  if (textLayer && window.matchMedia("(any-pointer: coarse)").matches) {
    const targets = new Map(Array.from(textLayer.querySelectorAll(".item-touch-target"), el => [el.dataset.id, el]));
    for (const item of pageItems) {
      if (images.picking() && !images.isEditable(item)) continue;
      // Leave large page backgrounds scrollable until explicitly selected.
      if (images.isOriginal(item) && item.id !== state.selectedId && !images.picking()
          && item.width * item.height > 0.45) continue;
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
        transform: `rotate(${item.angle || 0}deg)`,
      });
    }
    for (const target of targets.values()) target.remove();
  }
  if (previewItem) pageItems.push(previewItem);
  if (images.picking()) {
    ctx.save();
    ctx.strokeStyle = "#2196f3";
    ctx.setLineDash([5, 3]);
    for (const item of pageItems) {
      if (images.isEditable(item) && item.id !== state.selectedId) {
        ctx.strokeRect(item.x * w, item.y * h, item.width * w, item.height * h);
      }
    }
    ctx.restore();
  }

  for (const item of pageItems) {
    ctx.save();
    ctx.globalAlpha = item.opacity ?? 1.0;
    if (item.angle) {
      const bounds = getItemBounds(item);
      const cx = (bounds.x + bounds.w / 2) * w;
      const cy = (bounds.y + bounds.h / 2) * h;
      ctx.translate(cx, cy);
      ctx.rotate(item.angle * Math.PI / 180);
      ctx.translate(-cx, -cy);
    }

    if (item.kind === "note") {
      drawNote(ctx, item, w, h);
    } else if (item.kind === "markup") {
      if (item.markupKind === "highlight") {
        ctx.fillStyle = item.color;
        ctx.globalCompositeOperation = "multiply";
        ctx.beginPath();
        for (const r of item.rects) {
          const rx = r.x * w;
          const ry = r.y * h;
          const rw = r.width * w;
          const rh = r.height * h;
          const radius = Math.min(3 * state.zoom, rh * 0.25, rw * 0.25);
          if (typeof ctx.roundRect === "function") {
            ctx.roundRect(rx, ry, rw, rh, radius);
          } else {
            ctx.rect(rx, ry, rw, rh);
          }
        }
        ctx.fill();
      } else {
        for (const r of item.rects) {
          if (item.markupKind === "underline") {
            ctx.strokeStyle = item.color;
            ctx.lineWidth = Math.max(1.5, 2 * state.zoom);
            ctx.beginPath();
            ctx.moveTo(r.x * w, (r.y + r.height) * h);
            ctx.lineTo((r.x + r.width) * w, (r.y + r.height) * h);
            ctx.stroke();
          } else if (item.markupKind === "squiggly") {
            ctx.strokeStyle = item.color;
            ctx.lineWidth = Math.max(1, state.zoom);
            const y = (r.y + r.height) * h;
            const step = Math.max(2, r.height * h / 8);
            ctx.beginPath();
            ctx.moveTo(r.x * w, y);
            for (let i = 1; i * step < r.width * w; i++) ctx.lineTo(r.x * w + i * step, y - (i % 2) * step);
            ctx.lineTo((r.x + r.width) * w, y);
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
      }
    } else if (item.kind === "textReplace" && !hasTextPreview) {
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
      drawSmoothStroke(ctx, item.points, w, h, item.fillColor);
    } else if (item.kind === "shape") {
      if (item.fillColor) ctx.fillStyle = item.fillColor;
      ctx.strokeStyle = item.color;
      ctx.lineWidth = item.strokeWidth * state.zoom;
      const angle = item.rotation || 0;
      const cx = (item.x + item.width / 2) * w;
      const cy = (item.y + item.height / 2) * h;
      const sideways = angle % 180 !== 0;
      const width = sideways ? Math.sign(item.width || 1) * Math.abs(item.height * h) : item.width * w;
      const height = sideways ? Math.sign(item.height || 1) * Math.abs(item.width * w) : item.height * h;
      ctx.translate(cx, cy);
      ctx.rotate(angle * Math.PI / 180);
      const x0 = -width / 2, x1 = width / 2;
      const y0 = -height / 2, y1 = height / 2;
      ctx.beginPath();
      if (item.shape === "rect") {
        ctx.rect(x0, y0, x1 - x0, y1 - y0);
      } else if (item.shape === "rounded_rect") {
        const radius = Math.min(Math.abs(width), Math.abs(height)) * 0.2;
        ctx.roundRect(x0, y0, width, height, radius);
      } else if (item.shape === "circle") {
        ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
      } else if (item.shape === "hexagon") {
        const dx = (x1 - x0) / 4;
        const mid = (y0 + y1) / 2;
        ctx.moveTo(x0, mid);
        ctx.lineTo(x0 + dx, y0);
        ctx.lineTo(x1 - dx, y0);
        ctx.lineTo(x1, mid);
        ctx.lineTo(x1 - dx, y1);
        ctx.lineTo(x0 + dx, y1);
        ctx.closePath();
      } else if (item.shape === "triangle") {
        ctx.moveTo((x0 + x1) / 2, Math.min(y0, y1));
        ctx.lineTo(x1, Math.max(y0, y1));
        ctx.lineTo(x0, Math.max(y0, y1));
        ctx.closePath();
      } else if (item.shape === "line") {
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
      } else if (item.shape === "arrow") {
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        const angle = Math.atan2(y1 - y0, x1 - x0);
        const head = Math.max(12, item.strokeWidth * 4);
        ctx.lineTo(x1 + head * Math.cos(angle + Math.PI * 0.82), y1 + head * Math.sin(angle + Math.PI * 0.82));
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1 + head * Math.cos(angle - Math.PI * 0.82), y1 + head * Math.sin(angle - Math.PI * 0.82));
      }
      if (item.fillColor) ctx.fill();
      if (item.color) ctx.stroke();
    } else if (item.kind === "redact") {
      ctx.fillStyle = item.fillColor || "#000000";
      ctx.fillRect(item.x * w, item.y * h, item.width * w, item.height * h);
      if (item.label) {
        const [r, g, b] = rgbFromHex(item.fillColor);
        ctx.fillStyle = 0.299*r + 0.587*g + 0.114*b > 127.5 ? "black" : "white";
        ctx.font = Math.max(1, Math.min(item.height * h * 0.8, 16 * state.zoom)) + "px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillText(item.label, (item.x + item.width / 2) * w, item.y * h, item.width * w);
      }
      ctx.strokeStyle = item.fillColor === "#ffffff" ? "#94a3b8" : "#ef4444";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(item.x * w, item.y * h, item.width * w, item.height * h);
    } else if (item.kind === "text" && !hasTextPreview) {
      if (item.bgColor) {
        ctx.fillStyle = item.bgColor;
        ctx.fillRect(item.x * w, item.y * h, item.width * w, item.height * h);
      }
      drawRichRuns(ctx, item.runs, item.x * w, item.y * h, item.width * w, {
        alignment: item.alignment,
        lineHeight: item.lineHeight,
        text: item.text,
        addedText: true,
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
      if (!hasTextPreview || !images.inPlace(item)) images.draw(ctx, item, w, h);
    }

    if (item !== selected && item.id && item.id === state.selectedId) {
      ctx.globalAlpha = 1.0;
      const box = getItemBounds(item);
      if (box) {
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(box.x * w - 4, box.y * h - 4, box.w * w + 8, box.h * h + 8);
        if (!["note", "draw", "markup"].includes(item.kind)) {
          if (resizeGrip && (state.tool === "select" || state.tool === "editText") && !state.spacePanning) {
            showTextGrip(box.x + box.w, box.y + box.h);
          }
          ctx.setLineDash([]);
          ctx.fillStyle = "#38bdf8";
          ctx.fillRect((box.x + box.w) * w - 1, (box.y + box.h) * h - 1, 9, 9);
        }
      }
    }
    ctx.restore();
  }
  review.drawWatermarks(ctx, pageIdx, w, h);
}

// Keep the source line breaks. Tight PDF bounds may be narrower than the
// same words rendered with the embedded fonts in the editor and exporter.
function movablePdfText(canvas, pageIdx, line) {
  const runs = line.runs.map(run => editorRun(run, {}));
  const ctx = canvas.getContext("2d");
  let width = 0;
  let advance = 0;
  ctx.save();
  for (const run of runs) {
    ctx.font = buildCanvasFont(run.fontSize, run.fontFamily, run.bold, run.italic, run.sourceFont, run.fontWeight).css;
    for (const part of run.text.split(/(\n)/)) {
      if (part === "\n") advance = 0;
      else advance += ctx.measureText(part).width;
      width = Math.max(width, advance);
    }
  }
  ctx.restore();
  return {
    id: uid(), kind: "textReplace", pageIndex: pageIdx,
    origX: line.x, origY: line.y, origWidth: line.width, origHeight: line.height,
    x: line.x, y: line.y,
    width: Math.min(1, Math.max(line.width, (width + 1) / Number(canvas.dataset.logicalW))),
    height: line.height, newText: line.text, lineHeight: line.line_height, runs,
    baselineOffset: line.source_lines?.[0]?.baseline_offset,
    fontSize: line.font_size, fontFamily: line.font_family, fontWeight: line.font_weight,
    bold: line.bold, italic: line.italic, color: line.color,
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

function hitTest(pageIdx, nx, ny, canvas) {
  const candidates = state.items.filter(it => it.pageIndex === pageIdx &&
    (!images.picking() || images.isEditable(it))).reverse();
  for (const item of candidates) {
    const b = getItemBounds(item);
    if (!b) continue;
    const pad = item.kind === "text" || item.kind === "textReplace" ? 0.002 : 0.008;
    let x = nx, y = ny;
    if (item.angle) {
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      const aspect = canvas.clientWidth / canvas.clientHeight;
      const rad = -item.angle * Math.PI / 180;
      x = cx + (nx - cx) * Math.cos(rad) - (ny - cy) * Math.sin(rad) / aspect;
      y = cy + (nx - cx) * Math.sin(rad) * aspect + (ny - cy) * Math.cos(rad);
    }
    if (x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad) {
      return item;
    }
  }
  return null;
}

function hitResizeHandle(item, nx, ny) {
  // Images use the dedicated corner handle, which respects the aspect lock.
  if (!item || item.kind === "note" || item.angle || item.kind === "image" || item.kind === "draw" || item.kind === "markup") return false;
  const b = getItemBounds(item);
  return Math.abs(nx - (b.x + b.w)) < 0.025 && Math.abs(ny - (b.y + b.h)) < 0.025;
}

// PDF extraction inserts a newline for each printed line. Allow those breaks
// to flow again, but keep explicit returns in typed text and separate list items.
function reflowRuns(item) {
  const runs = item.runs || [];
  const source = item.kind === "textReplace" ? originalParagraph(item.pageIndex, {
    x: item.origX, y: item.origY, width: item.origWidth, height: item.origHeight,
  }) : null;
  const lines = (item.newText ?? item.text ?? "").split("\n");
  if (item.widthLocked || lines.length < 2 ||
      (source?.source_lines?.length !== lines.length && item.lineLayout?.length !== lines.length)) return runs;
  let index = 0;
  return runs.map(run => ({ ...run, text: run.text.replace(/\n/g, () => {
    const before = lines[index++], after = lines[index];
    if (!before?.trim() || !after?.trim() || LIST_PREFIX_RE.test(after) || /^[-–—]\s/.test(after)) return "\n";
    return /[\s-]$/.test(before) || /^\s/.test(after) ? "" : " ";
  }) }));
}

const textMeasureContext = document.createElement("canvas").getContext("2d");

function resizedText(start, dx, dy) {
  const page = pageViewport(start.pageIndex, state.zoom);
  const runs = reflowRuns(start);
  const fallback = { ...start, addedText: start.kind === "text", text: start.newText ?? start.text };
  const bounds = resizeTextBox(start, dx, dy, state.crops[start.pageIndex], width => {
    const metrics = drawRichRuns(textMeasureContext, runs, 0, 0, width * page.width, fallback, true);
    return { width: (metrics.width + 2) / page.width, height: (metrics.height + 2) / page.height };
  });
  if (!bounds) return null;
  const patch = { ...bounds, runs, lineLayout: undefined, fitScale: undefined };
  if (runs.length) patch[start.kind === "text" ? "text" : "newText"] = runs.map(run => run.text).join("");
  return patch;
}

function alignSelectedText(alignment) {
  const selected = state.selectedLine;
  const canvas = selected && pagesContainer.querySelector(`.page-wrapper[data-page="${selected.pageIndex}"] .overlay-canvas`);
  const item = canvas ? movablePdfText(canvas, selected.pageIndex, selected.line) : getSelectedItem();
  if (!isPlacedText(item)) return false;
  if ((item.alignment || "left") === alignment) return true;
  const next = resizedText(item, 0, 0);
  if (!next) {
    showToast("Move the text higher or widen the box to fit.");
    return true;
  }
  pushHistory();
  Object.assign(item, next, { alignment });
  if (canvas) {
    state.items.push(item);
    state.selectedId = item.id;
    refreshCleanPageBackground(item.pageIndex);
  }
  redrawAllOverlays();
  return true;
}

function findExistingTextLine(pageIdx, nx, ny, touchPad = 0) {
  const lines = state.textLinesByPage[sourceIndex(pageIdx)] || [];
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

function editPlacedText(item, canvas, event) {
  const addedText = item.kind === "text";
  const key = addedText ? "text" : "newText";
  state.selectedId = item.id;
  const caretPoint = event && { x: event.clientX, y: event.clientY };
  const style = { ...item, addedText, itemId: item.id, caretPoint };
  spawnInlineTextarea(canvas.parentElement, item.x, item.y, item[key], item.fontSize, style, (val, fmt) => {
    if (addedText && !val.trim()) {
      deleteSelectedItem();
      return;
    }
    pushHistory();
    delete item.lineLayout;
    delete item.fitScale;
    Object.assign(item, fmt, { [key]: val });
    syncHistoryButtons();
    drawOverlay(canvas, item.pageIndex);
  }, deleteSelectedItem);
}

function attachOverlayEvents(canvas, textLayerDiv, pageIdx, signal) {
  let activeDraft = null;
  let dragTarget = null;
  let dragMode = null;
  let dragStart = null;
  let pendingEditLine = null;
  let suppressNextClick = false;
  const wrapper = canvas.parentElement;

  const normCoords = (e) => {
    const rect = canvas.getBoundingClientRect();
    const crop = state.tool === "crop" && state.crops[pageIdx];
    return {
      nx: Math.max(crop ? crop.x : 0, Math.min(crop ? crop.x + crop.width : 1, (e.clientX - rect.left) / rect.width)),
      ny: Math.max(crop ? crop.y : 0, Math.min(crop ? crop.y + crop.height : 1, (e.clientY - rect.top) / rect.height)),
    };
  };

  wrapper.addEventListener("dblclick", (e) => {
    if (activeEditorSession || state.tool !== "select" || images.picking()) return;
    const { nx, ny } = normCoords(e);
    const hit = hitTest(pageIdx, nx, ny, canvas);
    if (isPlacedText(hit)) {
      editPlacedText(hit, canvas, e);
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
          height: ln.height,
          needs_review: ln.needs_review, lineHeight: ln.line_height, baselineOffset: ln.source_lines?.[0]?.baseline_offset,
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
            width: fmt.width, widthLocked: fmt.widthLocked,
            height: fmt.height,
            newText: val,
            alignment: fmt.alignment,
            lineHeight: fmt.lineHeight, baselineOffset: fmt.baselineOffset,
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
  }, { signal });

  const grip = document.createElement("div");
  grip.className = "resize-grip";
  grip.hidden = true;
  wrapper.appendChild(grip);
  const frame = document.querySelector("#shape-selection-template").content.firstElementChild.cloneNode(true);
  frame.hidden = true;
  wrapper.appendChild(frame);
  frame.addEventListener("click", event => {
    const action = event.target.closest("button")?.dataset.action;
    const item = selectedPaintItem();
    if (item?.pageIndex !== pageIdx) return;
    if (action === "delete") deleteSelectedItem();
    if (action === "edit") {
      if (item.signMark) {
        signing.open(item.signMark.name, item);
      } else if (item.kind === "image") {
        images.chooseFile(item);
      } else if (item.kind === "shape") {
        if (appShell.classList.contains("signing")) endSigning();
        editingShapeId = item.id;
        syncShapeOptions();
        shapePicker.querySelector(":checked").focus();
      } else {
        openShapeColor(item.kind === "redact" ? "fillColor" : "color");
      }
    }
  });

  const rotateHandle = frame.querySelector('[data-action="rotate"]');
  let rotationDrag = null;
  let suppressRotateClick = false;

  function rotationOrigin(item, rect) {
    const bounds = getItemBounds(item);
    return {
      item, bounds, rect,
      cx: rect.left + (bounds.x + bounds.w / 2) * rect.width,
      cy: rect.top + (bounds.y + bounds.h / 2) * rect.height,
      startAngle: item.angle || 0,
    };
  }

  function rotateBy(origin, degrees) {
    const { item, bounds, rect } = origin;
    images.markChanged(item);
    if (item.kind === "redact") {
      // PDF redaction regions are axis-aligned. Snap their geometry as the handle moves.
      const sideways = Math.abs(Math.round(degrees / 90)) % 2 === 1;
      const width = sideways ? bounds.h * rect.height / rect.width : bounds.w;
      const height = sideways ? bounds.w * rect.width / rect.height : bounds.h;
      const scale = 1 / Math.max(1, width, height);
      item.width = width * scale;
      item.height = height * scale;
      item.x = Math.max(0, Math.min(1 - item.width, bounds.x + (bounds.w - item.width) / 2));
      item.y = Math.max(0, Math.min(1 - item.height, bounds.y + (bounds.h - item.height) / 2));
    } else {
      item.angle = (origin.startAngle + degrees + 720) % 360;
    }
    drawOverlay(canvas, pageIdx);
  }

  rotateHandle.addEventListener("pointerdown", event => {
    const item = selectedPaintItem();
    if (event.button !== 0 || !item || isTextHighlight(item) || rotationDrag) return;
    const origin = rotationOrigin(item, canvas.getBoundingClientRect());
    rotationDrag = { ...origin, pointer: event.pointerId, x: event.clientX, y: event.clientY,
      bearing: Math.atan2(event.clientY - origin.cy, event.clientX - origin.cx), moved: false };
    suppressRotateClick = false;
    rotateHandle.setPointerCapture(event.pointerId);
    event.stopPropagation();
  });
  function updateRotation(event) {
    const drag = rotationDrag;
    if (!drag || event.pointerId !== drag.pointer || selectedPaintItem() !== drag.item) return;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return;
      pushHistory();
      drag.moved = true;
    }
    const bearing = Math.atan2(event.clientY - drag.cy, event.clientX - drag.cx);
    rotateBy(drag, (bearing - drag.bearing) * 180 / Math.PI);
  }
  rotateHandle.addEventListener("pointermove", updateRotation);
  rotateHandle.addEventListener("pointerup", updateRotation);
  rotateHandle.addEventListener("lostpointercapture", () => {
    suppressRotateClick = !!rotationDrag?.moved;
    rotationDrag = null;
  });
  rotateHandle.addEventListener("click", event => {
    if (event.detail && (suppressRotateClick || rotationDrag?.moved)) return;
    const item = selectedPaintItem();
    if (!item || isTextHighlight(item)) return;
    pushHistory();
    rotateBy(rotationOrigin(item, canvas.getBoundingClientRect()), 90);
  });

  let resize = null;
  const startResize = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    const line = event.currentTarget.pdfLine;
    const item = line ? movablePdfText(canvas, pageIdx, line) : getSelectedItem();
    if (line) item.width = line.width;
    if (!item || resize || !["select", "editText"].includes(state.tool) || state.spacePanning) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = canvas.getBoundingClientRect();
    resize = { item, line, pointer: event.pointerId, x: event.clientX, y: event.clientY,
      width: item.width, height: item.height, pageWidth: rect.width, pageHeight: rect.height,
      start: item.kind === "text" || item.kind === "textReplace" ? { ...item } : null,
      changed: false };
    if (item.kind === "draw") {
      resize.points = item.points;
      resize.bounds = getItemBounds(item);
    }
  };
  const moveResize = (event) => {
    if (resize?.pointer !== event.pointerId) return;
    const { item, width, height, pageWidth, pageHeight } = resize;
    const rad = -(item.angle || 0) * Math.PI / 180;
    const px = event.clientX - resize.x, py = event.clientY - resize.y;
    const dx = (px * Math.cos(rad) - py * Math.sin(rad)) / pageWidth;
    const dy = (px * Math.sin(rad) + py * Math.cos(rad)) / pageHeight;
    if (!resize.changed && !dx && !dy) return;
    const textPatch = resize.start && resizedText(resize.start, dx, dy);
    if (resize.start && !textPatch) {
      if (!resize.warned) showToast("Move the text higher or widen the box to fit.");
      resize.warned = true;
      return;
    }
    if (!resize.changed) {
      pushHistory();
      if (resize.line) {
        state.items.push(item);
        state.selectedId = item.id;
        state.hoveredLineKey = null;
        syncHistoryButtons();
        refreshCleanPageBackground(pageIdx);
      }
      images.markChanged(item);
      resize.changed = true;
    }
    if (resize.points) {
      const { x, y, w, h } = resize.bounds;
      const scaleX = w ? Math.min(1 - x, Math.max(1 / pageWidth, w + dx)) / w : 1;
      const scaleY = h ? Math.min(1 - y, Math.max(1 / pageHeight, h + dy)) / h : 1;
      item.points = resize.points.map(([px, py]) => [x + (px - x) * scaleX, y + (py - y) * scaleY]);
      drawOverlay(canvas, pageIdx);
      return;
    }
    const bounds = getItemBounds(item);
    if (textPatch) {
      Object.assign(item, textPatch);
      drawOverlay(canvas, pageIdx);
      return;
    }
    if (item.kind === "image" && !item.freeResize) {
      const scale = Math.min((1 - bounds.x) / width, (1 - bounds.y) / height,
        Math.max(0.02, 1 + (Math.abs(dx / width) > Math.abs(dy / height) ? dx / width : dy / height)));
      item.width = width * scale;
      item.height = height * scale;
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
  };
  for (const handle of [grip, frame.querySelector('[data-action="resize"]')]) {
    handle.addEventListener("pointerdown", startResize);
    handle.addEventListener("pointermove", moveResize);
    handle.addEventListener("lostpointercapture", event => {
      if (resize?.pointer === event.pointerId) resize = null;
    });
  }

  let textHighlight = null;

  function mergeHighlightRects(rects) {
    if (rects.length <= 1) return rects;
    const sorted = [...rects].sort((a, b) => {
      const sameLine = Math.abs((a.y + a.height / 2) - (b.y + b.height / 2)) <= Math.min(a.height, b.height) * 0.5;
      return sameLine ? a.x - b.x : a.y - b.y;
    });
    const merged = [];
    for (const r of sorted) {
      const prev = merged[merged.length - 1];
      if (prev) {
        const minH = Math.min(prev.height, r.height);
        const vOverlap = Math.min(prev.y + prev.height, r.y + r.height) - Math.max(prev.y, r.y);
        const sameLine = vOverlap >= minH * 0.45 || Math.abs((prev.y + prev.height / 2) - (r.y + r.height / 2)) <= minH * 0.45;
        const gap = r.x - (prev.x + prev.width);
        if (sameLine && gap <= Math.max(minH * 0.65, 0.008)) {
          const x0 = Math.min(prev.x, r.x);
          const y0 = Math.min(prev.y, r.y);
          const x1 = Math.max(prev.x + prev.width, r.x + r.width);
          const y1 = Math.max(prev.y + prev.height, r.y + r.height);
          prev.x = x0;
          prev.y = y0;
          prev.width = x1 - x0;
          prev.height = y1 - y0;
          continue;
        }
      }
      merged.push({ ...r });
    }
    return merged;
  }

  function caretInSpan(span, x, y) {
    const node = span?.firstChild;
    if (node?.nodeType !== Node.TEXT_NODE) return null;
    const caret = document.createRange();
    const position = document.caretPositionFromPoint?.(x, y);
    if (position?.offsetNode === node) {
      caret.setStart(node, position.offset);
      caret.collapse(true);
      return caret;
    }
    const fallback = document.caretRangeFromPoint?.(x, y);
    if (fallback?.startContainer === node) {
      caret.setStart(node, fallback.startOffset);
      caret.collapse(true);
      return caret;
    }
    const rect = span.getBoundingClientRect();
    const ratio = rect.width > 0 ? Math.max(0, Math.min(1, (x - rect.left) / rect.width)) : 0;
    caret.setStart(node, Math.round(ratio * node.length));
    caret.collapse(true);
    return caret;
  }

  function textCaret(point, allowNearest = false) {
    const { clientX: x, clientY: y } = point;
    const hitSpan = document.elementFromPoint(x, y)?.closest(".text-layer span");
    if (hitSpan?.parentElement === textLayerDiv) {
      return caretInSpan(hitSpan, x, y);
    }
    if (!allowNearest) return null;
    let bestSpan = null;
    let bestScore = Infinity;
    for (const span of textLayerDiv.children) {
      if (span.tagName !== "SPAN" || span.firstChild?.nodeType !== Node.TEXT_NODE) continue;
      const r = span.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const score = dy * 8 + dx;
      if (score < bestScore) {
        bestScore = score;
        bestSpan = span;
      }
    }
    if (!bestSpan) return null;
    const r = bestSpan.getBoundingClientRect();
    const node = bestSpan.firstChild;
    if (x <= r.left) {
      const caret = document.createRange();
      caret.setStart(node, 0);
      caret.collapse(true);
      return caret;
    }
    if (x >= r.right) {
      const caret = document.createRange();
      caret.setStart(node, node.length);
      caret.collapse(true);
      return caret;
    }
    return caretInSpan(bestSpan, x, Math.max(r.top + 1, Math.min(r.bottom - 1, y)));
  }

  function updateTextHighlight(point) {
    if (!textHighlight) return;
    const end = textCaret(point, true);
    if (!end) return;
    const anchor = textHighlight.anchor;
    const forward = anchor.compareBoundaryPoints(Range.START_TO_START, end) <= 0;
    const first = forward ? anchor : end, last = forward ? end : anchor;
    const layer = textLayerDiv.getBoundingClientRect();
    const rects = [];
    for (let span = first.startContainer.parentElement; span; span = span.nextElementSibling) {
      const node = span.firstChild;
      if (node?.nodeType !== Node.TEXT_NODE) continue;
      const range = document.createRange();
      range.setStart(node, node === first.startContainer ? first.startOffset : 0);
      range.setEnd(node, node === last.startContainer ? last.startOffset : node.length);
      if (range.toString().trim()) {
        for (const box of range.getClientRects()) {
          const left = Math.max(layer.left, box.left), right = Math.min(layer.right, box.right);
          const top = Math.max(layer.top, box.top), bottom = Math.min(layer.bottom, box.bottom);
          if (right > left && bottom > top) rects.push({
            x: (left - layer.left) / layer.width, y: (top - layer.top) / layer.height,
            width: (right - left) / layer.width, height: (bottom - top) / layer.height,
          });
        }
      }
      if (node === last.startContainer) break;
    }
    textHighlight.mark.rects = mergeHighlightRects(rects);
    drawOverlay(canvas, pageIdx, textHighlight.mark);
  }

  function previewTextHighlight(event) {
    if (textHighlight?.pointer !== event.pointerId) return;
    textHighlight.latestPoint = { clientX: event.clientX, clientY: event.clientY };
    if (textHighlight.rafId) return;
    textHighlight.rafId = requestAnimationFrame(() => {
      if (!textHighlight) return;
      textHighlight.rafId = 0;
      if (textHighlight.latestPoint) updateTextHighlight(textHighlight.latestPoint);
    });
  }

  textLayerDiv.addEventListener("pointerdown", event => {
    if ((state.tool !== "highlight" && !review.marking()) || state.spacePanning || !event.isPrimary || event.button !== 0) return;
    const anchor = textCaret(event, true);
    if (!anchor) return;
    event.preventDefault();
    textLayerDiv.setPointerCapture(event.pointerId);
    textHighlight = {
      pointer: event.pointerId, anchor, rafId: 0, latestPoint: null,
      mark: { id: uid(), kind: "markup", markupKind: "highlight", pageIndex: pageIdx,
        ...(review.marking() ? review.markup() : highlightDefaults), rects: [] },
    };
  });
  textLayerDiv.addEventListener("pointermove", previewTextHighlight);
  textLayerDiv.addEventListener("pointerup", event => {
    if (textHighlight?.pointer !== event.pointerId) return;
    if (textHighlight.rafId) cancelAnimationFrame(textHighlight.rafId);
    updateTextHighlight(event);
    const { mark } = textHighlight;
    textHighlight = null;
    if ((state.tool !== "highlight" && !review.marking()) || !mark.rects.length) {
      drawOverlay(canvas, pageIdx);
      return;
    }
    pushHistory();
    state.items.push(mark);
    if (review.marking()) {
      syncHistoryButtons();
      drawOverlay(canvas, pageIdx);
      return;
    }
    state.selectedId = mark.id;
    setActiveTool("select");
    syncHistoryButtons();
  });
  textLayerDiv.addEventListener("lostpointercapture", event => {
    if (textHighlight?.pointer === event.pointerId) {
      if (textHighlight.rafId) cancelAnimationFrame(textHighlight.rafId);
      textHighlight = null;
      drawOverlay(canvas, pageIdx);
    }
  });

  function beginItemMove(event, nx, ny, existingItem = null) {
    const pad = event.pointerType === "touch" ? 0.02 : state.tool === "editText" ? 0.008 : 0;
    const line = existingItem ? null : findExistingTextLine(pageIdx, nx, ny, pad)?.line;
    if (!line && !existingItem) return false;
    pendingEditLine = {
      pointer: event.pointerId, startNx: nx, startNy: ny,
      startX: event.clientX, startY: event.clientY, line, existingItem,
      previousId: state.selectedId,
    };
    if (state.tool === "select") {
      event.preventDefault();
      textLayerDiv.setPointerCapture(event.pointerId);
      window.getSelection()?.removeAllRanges();
      hideTextSelectionMenu();
    } else if (existingItem?.kind === "text") {
      // A fast drag can reach another page before the first pointermove.
      canvas.setPointerCapture(event.pointerId);
    }
    state.selectedId = existingItem?.id || null;
    syncHistoryButtons();
    redrawAllOverlays();
    return true;
  }

  function positionDraggedItem(move, pointer) {
    const frame = pagesContainer.children[pageIndexAtY(pointer.clientY)];
    if (!frame || pointer.clientY < frame.getBoundingClientRect().top) return;
    const dest = frame.matches(".page-wrapper") ? frame : frame.querySelector(".page-wrapper");
    const index = Number(dest.dataset.page);
    const item = move.target;
    const previous = move.wrapper;
    move.wrapper = dest;
    item.pageIndex = index;
    Object.assign(item, textBoxPosition(move.grab, pointer, dest.getBoundingClientRect(), state.crops[index]));
    if (previous !== dest) {
      const oldCanvas = previous.querySelector(".overlay-canvas");
      if (oldCanvas) drawOverlay(oldCanvas, Number(previous.dataset.page));
    }
    const overlay = dest.querySelector(".overlay-canvas");
    if (overlay) drawOverlay(overlay, index);
  }

  function scrollItemDrag(move) {
    move.frame = null;
    if (signal.aborted || pendingEditLine !== move) return;
    const speed = textDragScroll(move.point, viewportEl.getBoundingClientRect());
    const before = viewportEl.scrollTop;
    if (speed) viewportEl.scrollTop += speed;
    if (before !== viewportEl.scrollTop) {
      move.frame = requestAnimationFrame(() => scrollItemDrag(move));
    }
  }

  function dragPageItem(e, nx, ny) {
    const move = pendingEditLine;
    if (move.pointer !== e.pointerId) return;
    if (!move.target) {
      if (Math.hypot(e.clientX - move.startX, e.clientY - move.startY) < 4) return;
      move.before = historySnapshot();
      move.target = move.existingItem || movablePdfText(canvas, pageIdx, move.line);
      move.originX = move.target.x;
      move.originY = move.target.y;
      if (move.target.kind === "image") images.markChanged(move.target);
      if (move.target.kind === "text" || move.target.kind === "image") {
        move.size = { width: move.target.width, height: move.target.height };
        // Keep the pointer capture alive even several pages away from the source.
        pageObserver.unobserve(wrapper);
        move.wrapper = wrapper;
        const rect = wrapper.getBoundingClientRect();
        move.grab = {
          x: (move.startNx - move.originX) * rect.width, y: (move.startNy - move.originY) * rect.height,
          width: move.target.width * rect.width, height: move.target.height * rect.height,
        };
        move.onScroll = () => positionDraggedItem(move, move.point);
        viewportEl.addEventListener("scroll", move.onScroll, { passive: true, signal });
      }
      if (!move.existingItem) {
        state.items.push(move.target);
        refreshCleanPageBackground(pageIdx);
      }
      state.selectedId = move.target.id;
      state.hoveredLineKey = null;
      if (state.tool === "editText" && !move.grab) canvas.setPointerCapture(e.pointerId);
    }
    const item = move.target;
    wrapper.classList.add("moving-item");
    if (move.grab) {
      move.point = e;
      positionDraggedItem(move, e);
      move.frame ??= requestAnimationFrame(() => scrollItemDrag(move));
      return;
    }
    item.x = Math.max(0, Math.min(1 - item.width, move.originX + nx - move.startNx));
    item.y = Math.max(0, Math.min(1 - item.height, move.originY + ny - move.startNy));
    drawOverlay(canvas, pageIdx);
  }

  // In 'select' mode, clicking an annotation on textLayer selects/drags it cleanly
  textLayerDiv.addEventListener("pointerdown", (e) => {
    if (state.tool !== "select" || state.spacePanning) return;
    if (state.selectedLine) {
      state.selectedLine = null;
      redrawAllOverlays();
    }
    const { nx, ny } = normCoords(e);
    if (!e.isPrimary || e.button !== 0 || e.shiftKey) return;
    const touchId = e.pointerType === "touch" && e.target.closest(".item-touch-target")?.dataset.id;
    const selectedItem = state.items.find(it => it.id === state.selectedId && it.pageIndex === pageIdx);
    const hit = touchId ? state.items.find(it => it.id === touchId) : hitTest(pageIdx, nx, ny, canvas);
    // Select for formatting or deletion without starting either drag path.
    if (isDragLocked(hit)) {
      e.preventDefault();
      state.selectedId = hit.id;
      syncHistoryButtons();
      redrawAllOverlays();
      return;
    }
    if (images.picking() && !images.isEditable(hit)) {
      state.selectedId = null;
      syncHistoryButtons();
      redrawAllOverlays();
      return;
    }
    // The dedicated resize grip handles the corner. Keep even short words draggable.
    if (hit?.kind === "text") {
      beginItemMove(e, nx, ny, hit);
      return;
    }
    if (hit && (touchId || hit.kind === "image" || hit.kind === "note")) {
      if (images.isOriginal(hit) && !images.picking() && hit !== selectedItem &&
          beginItemMove(e, nx, ny)) return;
      if (hit.kind === "image") return beginItemMove(e, nx, ny, hit);
      e.preventDefault();
      textLayerDiv.setPointerCapture(e.pointerId);
      state.selectedId = hit.id;
      dragTarget = hit;
      dragMode = "bounded-move";
      dragStart = { nx, ny, pointer: e.pointerId };
      syncHistoryButtons();
      redrawAllOverlays();
      return;
    }
    const resizing = selectedItem && hitResizeHandle(selectedItem, nx, ny);
    if (!resizing && (!hit || hit.kind === "textReplace") && beginItemMove(e, nx, ny, hit)) return;
    if (resizing || hit) {
      e.preventDefault();
      if (resizing) {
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
          ? { ...dragTarget }
          : null,
      };
      pushHistory();
      redrawAllOverlays();
    } else if (state.selectedId) {
      state.selectedId = null;
      hideAnnotToolbar();
      redrawAllOverlays();
    }
  });

  // Use trusted 'click' event for tap-to-edit so iOS/iPadOS opens the virtual keyboard reliably
  canvas.addEventListener("click", (e) => {
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    if (state.tool === "annotate" && !review.marking() && !state.spacePanning) {
      const { nx, ny } = normCoords(e);
      const hit = hitTest(pageIdx, nx, ny, canvas);
      if (hit?.kind === "note") review.editComment(hit);
      else review.addNote(pageIdx, nx, ny);
      return;
    }
    if (state.tool !== "editText") return;
    const { nx, ny } = normCoords(e);
    const hit = hitTest(pageIdx, nx, ny, canvas);
    if (isPlacedText(hit)) {
      editPlacedText(hit, canvas, e);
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
        height: ln.height,
        needs_review: ln.needs_review, lineHeight: ln.line_height, baselineOffset: ln.source_lines?.[0]?.baseline_offset,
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
          width: fmt.width, widthLocked: fmt.widthLocked,
          height: fmt.height,
          newText: val,
          alignment: fmt.alignment,
          lineHeight: fmt.lineHeight, baselineOffset: fmt.baselineOffset,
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
    if (state.tool === "select" || state.tool === "pan" || state.spacePanning) return;
    const { nx, ny } = normCoords(e);

    if (state.tool === "editText") {
      // Keep taps available to the inline editor until a drag actually starts.
      if (!e.isPrimary || e.button !== 0) return;
      const hit = hitTest(pageIdx, nx, ny, canvas);
      if (isTextHighlight(hit)) return;
      beginItemMove(e, nx, ny, isPlacedText(hit) ? hit : null);
      return;
    }

    try { canvas.setPointerCapture(e.pointerId); } catch {}

    if (state.tool === "text") {
      e.preventDefault();
      const style = { ...studio.defaults, addedText: true };
      spawnInlineTextarea(wrapper, nx, ny, "", style.fontSize, style, (val, fmt) => {
        if (!val.trim()) return;
        addTextBox({ ...fmt, fontPage: fmt.sourceFont ? style.fontPage : undefined, text: val, pageIndex: pageIdx, x: nx, y: ny });
        drawOverlay(canvas, pageIdx);
      });
      return;
    }

    if (state.tool === "draw") {
      activeDraft = {
        id: uid(),
        kind: "draw",
        pageIndex: pageIdx,
        points: [[nx, ny]],
        color: drawDefaults.color,
        fillColor: drawDefaults.fillColor,
        strokeWidth: drawDefaults.strokeWidth,
        isHighlight: false,
        opacity: drawDefaults.opacity,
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
        strokeWidth: shapeDefaults.strokeWidth,
        opacity: shapeDefaults.opacity,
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
        coverTool: state.tool,
        fillColor: state.tool === "whiteout" ? "#ffffff" : "#000000",
      };
      return;
    }

    if (state.tool === "crop") {
      setCropSelection(null);
      redrawAllOverlays();
      activeDraft = { kind: "crop", x: nx, y: ny, width: 0, height: 0, pointer: e.pointerId };
    }
  });

  wrapper.addEventListener("pointerleave", () => {
    wrapper.style.removeProperty("--hover-cursor");
    if (state.hoveredLineKey?.startsWith(pageIdx + ":")) {
      state.hoveredLineKey = null;
      drawOverlay(canvas, pageIdx);
    }
  }, { signal });

  wrapper.addEventListener("pointermove", (e) => {
    if (resize || e.target.closest(".resize-grip")) return;
    if (state.spacePanning || state.tool === "pan") return;
    const { nx, ny } = normCoords(e);

    if (pendingEditLine) {
      dragPageItem(e, nx, ny);
      return;
    }
    if (state.tool === "select" && !dragTarget && e.pointerType !== "touch") {
      const hit = hitTest(pageIdx, nx, ny, canvas);
      let cursor = "";
      if (images.picking()) cursor = hit ? "pointer" : "default";
      else if (e.shiftKey) cursor = "text";
      else if (isDragLocked(hit)) cursor = "pointer";
      else if (hit) cursor = "grab";
      wrapper.style.setProperty("--hover-cursor", cursor);
    }
    if (state.tool === "editText") {
      const hit = hitTest(pageIdx, nx, ny, canvas);
      const touchPad = e.pointerType === "touch" ? 0.02 : 0.008;
      const found = !isPlacedText(hit) && findExistingTextLine(pageIdx, nx, ny, touchPad);
      const nextKey = found ? `${pageIdx}:${found.index}` : null;
      wrapper.style.setProperty("--hover-cursor", isPlacedText(hit) || found ? "text" : "");
      if (nextKey !== state.hoveredLineKey) {
        state.hoveredLineKey = nextKey;
        drawOverlay(canvas, pageIdx);
      }
      return;
    }

    if (dragTarget && dragStart) {
      if (isDragLocked(dragTarget) || (dragStart.pointer != null && dragStart.pointer !== e.pointerId)) return;
      let dx = nx - dragStart.nx;
      let dy = ny - dragStart.ny;
      if (dragMode === "bounded-move") {
        if (!dragStart.moved) {
          const rect = canvas.getBoundingClientRect();
          if (Math.hypot(dx * rect.width, dy * rect.height) < 3) return;
          pushHistory();
          images.markChanged(dragTarget);
          dragStart.moved = true;
        }
        const box = getItemBounds(dragTarget);
        dx = Math.max(-box.x, Math.min(1 - box.x - box.w, dx));
        dy = Math.max(-box.y, Math.min(1 - box.y - box.h, dy));
      }
      Object.assign(dragStart, { nx, ny });
      if (dragMode !== "resize") wrapper.classList.add("moving-item");
      if (dragMode === "resize") {
        if (dragStart.resize) {
          Object.assign(dragTarget, resizedText(dragStart.resize,
            nx - dragStart.originNx, ny - dragStart.originNy));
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
      setCropSelection({ index: pageIdx, rect: normalizeRect(activeDraft) });
      drawOverlay(canvas, pageIdx);
      return;
    } else {
      activeDraft.width = nx - activeDraft.x;
      activeDraft.height = ny - activeDraft.y;
    }
    drawOverlay(canvas, pageIdx, activeDraft);
  }, { signal });

  const finishPointer = (event) => {
    if (dragStart?.pointer != null && dragStart.pointer !== event.pointerId) return;
    if (pendingEditLine) {
      const move = pendingEditLine;
      if (move.pointer !== event.pointerId) return;
      pendingEditLine = null;
      wrapper.classList.remove("moving-item");
      if (!move.target) {
        if (event.type === "pointerup" && state.tool === "select") {
          if (move.line) state.selectedLine = { pageIndex: pageIdx, line: move.line };
          if (!compactLayout.matches) studio.show(move.existingItem?.kind !== "image");
          redrawAllOverlays();
        }
        return;
      }
      if (move.grab) {
        cancelAnimationFrame(move.frame);
        viewportEl.removeEventListener("scroll", move.onScroll);
        pageObserver.observe(wrapper);
        if (event.type === "pointerup") {
          positionDraggedItem(move, event);
          const dest = move.target.pageIndex;
          const box = { ...move.target, ...move.size };
          Object.assign(move.target, relocateTextBox(box, pageViewport(pageIdx, 1), pageViewport(dest, 1), state.crops[dest]));
        }
      }
      if (event.type === "pointercancel" ||
          (move.target.pageIndex === pageIdx && Math.abs(move.target.x - move.originX) < 1e-6 &&
           Math.abs(move.target.y - move.originY) < 1e-6)) {
        restoreHistory(move.before);
        state.selectedId = move.previousId;
        if (!move.existingItem || move.target.imageIndex != null) refreshCleanPageBackground(pageIdx);
      } else {
        pushHistory(move.before);
        if (!compactLayout.matches) studio.show(move.target.kind !== "image");
      }
      if (state.tool === "editText") {
        suppressNextClick = true;
        setTimeout(() => { suppressNextClick = false; }, 120);
      }
      syncHistoryButtons();
      if (move.grab) redrawAllOverlays();
      else drawOverlay(canvas, pageIdx);
      return;
    }

    if (dragTarget) {
      if (dragTarget.kind === "note" && !dragStart.moved && event.type === "pointerup") review.editComment(dragTarget);
      wrapper.classList.remove("moving-item");
      dragTarget = null;
      dragMode = null;
      dragStart = null;
      return;
    }
    if (!activeDraft) return;

    if (activeDraft.kind === "crop") {
      if (activeDraft.pointer !== event.pointerId) return;
      const { nx, ny } = normCoords(event);
      const rect = normalizeRect({ ...activeDraft, width: nx - activeDraft.x, height: ny - activeDraft.y });
      const valid = event.type === "pointerup" && state.tool === "crop" &&
        rect.width * canvas.clientWidth >= 3 && rect.height * canvas.clientHeight >= 3;
      setCropSelection(valid ? { index: pageIdx, rect } : null);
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
    if (hasCornerControls(created)) {
      setActiveTool("select");
      return;
    }
    drawOverlay(canvas, pageIdx);
    if (state.tool !== "draw" && state.tool !== "highlight") {
      showAnnotToolbar(created, canvas);
    }
  };

  window.addEventListener("pointerup", finishPointer, { signal });
  window.addEventListener("pointercancel", finishPointer, { signal });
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
function runSearch(query, navigate = true) {
  const q = query.trim().toLowerCase();
  state.searchMatches = [];
  state.activeSearchIdx = -1;
  if (!q) {
    updateSearchControls();
    redrawAllOverlays();
    return;
  }
  for (const pIdx of visiblePages()) {
    const lines = state.textLinesByPage[sourceIndex(pIdx)] || [];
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
    if (navigate) scrollToSearchMatch(0);
  }
  updateSearchControls();
  redrawAllOverlays();
}

function scrollToSearchMatch(idx) {
  scrollToBox(state.searchMatches[idx]);
}

function scrollToBox(m) {
  if (!m) return;
  const wrapper = document.querySelector(`.page-wrapper[data-page="${m.pageIndex}"]`);
  if (!wrapper) return;
  const box = wrapper.getBoundingClientRect();
  const view = viewportEl.getBoundingClientRect();
  viewportEl.scrollBy({
    top: box.top - view.top + (m.y + m.height / 2) * box.height - viewportEl.clientHeight / 2,
    left: box.left - view.left + (m.x + m.width / 2) * box.width - viewportEl.clientWidth / 2,
  });
}

function setSearchVisible(visible) {
  searchBar.classList.toggle("hidden", !visible);
  searchToggleBtn.setAttribute("aria-expanded", String(visible));
}

function updateSearchControls() {
  const count = state.searchMatches.length;
  const position = state.activeSearchIdx + 1;
  if (compactLayout.matches) {
    searchCount.textContent = `${position} / ${count}`;
  } else {
    searchCount.textContent = count > 1 ? `${position} of ${count} matches` :
      count === 1 ? "1 match" : "0 matches";
  }
  searchPrevBtn.disabled = searchNextBtn.disabled = count < 2;
}

function moveSearchMatch(step) {
  const count = state.searchMatches.length;
  if (!count) return;
  state.activeSearchIdx = (state.activeSearchIdx + step + count) % count;
  scrollToSearchMatch(state.activeSearchIdx);
  updateSearchControls();
  redrawAllOverlays();
}

searchToggleBtn.addEventListener("click", () => {
  const opening = searchBar.classList.contains("hidden");
  setSearchVisible(opening);
  if (opening) searchInput.focus();
  runSearch(opening ? searchInput.value : "");
});
searchCloseBtn.addEventListener("click", () => {
  setSearchVisible(false);
  searchInput.value = "";
  runSearch("");
  searchToggleBtn.focus({ preventScroll: true });
});
searchInput.addEventListener("input", () => runSearch(searchInput.value));
searchInput.addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  moveSearchMatch(event.shiftKey ? -1 : 1);
});
searchNextBtn.addEventListener("click", () => moveSearchMatch(1));
searchPrevBtn.addEventListener("click", () => moveSearchMatch(-1));

// Keyboard shortcuts
window.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]")) return;
  if (!state.pdfDoc) return;
  if (e.key === "Escape") {
    if (searchBar.contains(e.target)) searchCloseBtn.click();
    else if (["crop", "annotate", "watermark"].includes(state.tool)) setActiveTool("select");
    else if (sampleCoverId) stopCoverSampling();
    else if (sidebarEl.classList.contains("open")) closeMobileSidebar();
    else if (!activeEditorSession && !searchBar.classList.contains("hidden")) searchCloseBtn.click();
    else if (appShell.classList.contains("signing")) endSigning();
    else if (!activeEditorSession && (images.picking() || getSelectedItem()?.kind === "image")) images.finish();
    return;
  }
  const active = document.activeElement;
  const isTyping =
    ["INPUT", "TEXTAREA"].includes(active?.tagName) ||
    Boolean(active?.isContentEditable);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
    e.preventDefault();
    prepareOutput(true);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
    e.preventDefault();
    if (searchBar.classList.contains("hidden")) searchToggleBtn.click();
    searchInput.select();
    return;
  }
  if (isTyping) return;
  if (state.tool === "crop" && e.key === "Enter" && !active?.matches("button:focus-visible")) applyCrop.click();

  if (e.code === "Space" && !state.spacePanning && !active?.matches("button:focus-visible")) {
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
    strike: !!r.strike,
    color: r.color || "#111827",
    alpha: r.alpha ?? 255,
    bg_color: r.bgColor ?? r.bg_color ?? null,
  };
}

function syncViewportHeight() {
  if (!appShell) return;
  if (window.visualViewport?.scale === 1) {
    appShell.style.height = `${window.visualViewport.height}px`;
    if (activeEditorSession && window.visualViewport.offsetTop > 0) {
      window.scrollTo(0, 0);
    }
  }
}

window.visualViewport?.addEventListener("resize", syncViewportHeight);
window.visualViewport?.addEventListener("scroll", syncViewportHeight);

function coverTool(item) {
  return item.coverTool || (item.fillColor === "#ffffff" ? "whiteout" : "redact");
}

function syncCoverTools() {
  const item = state.tool === "select" ? getSelectedItem() : null;
  const selected = item?.kind === "redact";
  const tool = selected ? coverTool(item) : state.tool;
  const visible = state.pdfDoc && (tool === "redact" || tool === "whiteout");
  document.querySelector("#cover-tools").classList.toggle("hidden", !visible);
  if (sampleCoverId && (!selected || sampleCoverId !== item.id)) stopCoverSampling();
  if (!visible) return;
  syncToolHeading(document.querySelector("#cover-icon"), document.querySelector("#cover-tool-title"), tool);
  const hint = document.querySelector("#cover-hint");
  hint.hidden = selected;
  hint.textContent = tool === "whiteout"
    ? "Drag over the area to cover. Select the box to match the page color."
    : "Drag over sensitive content or search for text. Review the marked areas before export.";
  const color = document.querySelector("#cover-color");
  color.hidden = !selected;
  if (selected) {
    color.style.setProperty("--fill", item.fillColor);
    color.querySelector("output").textContent = item.fillColor.toUpperCase();
  }
  document.querySelector("#cover-search").hidden = tool !== "redact";
  document.querySelector("#cover-sample").hidden = !selected || tool !== "whiteout";
  document.querySelector("#cover-label-field").hidden = !selected || tool !== "redact";
  document.querySelector("#cover-copy").hidden = !selected || visiblePages().length < 2;
  document.querySelector("#cover-label").value = item?.label || "";
}

function stopCoverSampling() {
  sampleCoverId = null;
  pagesContainer.classList.remove("sampling-color");
  document.querySelector("#cover-sample span").textContent = "Pick page color";
}

document.querySelector("#cover-sample").onclick = () => {
  if (sampleCoverId) return stopCoverSampling();
  sampleCoverId = state.selectedId;
  pagesContainer.classList.add("sampling-color");
  document.querySelector("#cover-sample span").textContent = "Cancel color pick";
  showToast("Tap a color on the PDF page");
};

pagesContainer.addEventListener("pointerdown", event => {
  if (!sampleCoverId) return;
  const canvas = event.target.closest(".page-wrapper")?.querySelector(".pdf-canvas");
  if (!canvas) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor((event.clientX - rect.left) * canvas.width / rect.width);
  const y = Math.floor((event.clientY - rect.top) * canvas.height / rect.height);
  const rgb = canvas.getContext("2d").getImageData(Math.min(canvas.width-1, Math.max(0,x)), Math.min(canvas.height-1, Math.max(0,y)), 1, 1).data;
  stopCoverSampling();
  changePaint("fillColor", colorHex(Array.from(rgb.slice(0, 3))));
}, true);

document.querySelector("#cover-label").onchange = event => changePaint("label", event.target.value.trim());

function rotateCoverRect(item, degrees) {
  let { x, y, width, height } = item;
  for (let angle = (degrees % 360 + 360) % 360; angle > 0; angle -= 90) {
    [x, y, width, height] = [1 - y - height, x, height, width];
  }
  return { x: Math.max(0, x), y: Math.max(0, y), width, height };
}

const coverDialog = document.querySelector("#cover-dialog");
const coverList = document.querySelector("#cover-list");
const coverQuery = document.querySelector("#cover-query");
const coverStatus = document.querySelector("#cover-status");
const coverApply = document.querySelector("#cover-apply");
let coverMode;
let coverChoices = [];
let searchVersion = 0;

function showCoverDialog(mode, title, applyLabel) {
  coverMode = mode;
  coverChoices = [];
  coverList.replaceChildren();
  coverStatus.textContent = "";
  document.querySelector("#cover-title").textContent = title;
  document.querySelector("#cover-query-form").hidden = mode !== "search";
  coverApply.textContent = applyLabel;
  coverApply.disabled = mode !== "review";
  coverDialog.showModal();
}

function coverChoice(value, text, checked, preview) {
  const row = document.createElement("label");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  row.append(input);
  if (preview) row.append(preview);
  row.append(document.createTextNode(text));
  coverList.append(row);
  coverChoices.push({ input, value });
}

coverList.onchange = () => {
  coverApply.disabled = coverMode !== "review" && !coverChoices.some(choice => choice.input.checked);
};
document.querySelector("#cover-cancel").onclick = () => coverDialog.close();
coverDialog.addEventListener("close", () => {
  if (!coverDialog.open) {
    searchVersion++;
    copySource = null;
  }
});

document.querySelector("#cover-copy").onclick = () => openCopyDialog();
let copySource = null;

function openCopyDialog(item = getSelectedItem()) {
  if (!item) return;
  if (visiblePages().length < 2) return showToast("No other pages to copy to");
  copySource = structuredClone(item);
  const label = item.kind === "image" ? "image" : item.kind === "text" ? "text" : "box";
  showCoverDialog("copy", "Copy " + label + " to pages", "Copy");
  visiblePages().forEach((page, index) => {
    if (page !== item.pageIndex) coverChoice(page, "Page " + (index + 1), false);
  });
}

document.querySelector("#cover-search").onclick = () => {
  showCoverDialog("search", "Find and redact", "Redact selected");
  coverQuery.value = "";
  coverQuery.focus();
};
coverQuery.oninput = () => {
  searchVersion++;
  coverChoices = [];
  coverList.replaceChildren();
  coverApply.disabled = true;
  coverStatus.textContent = "";
};
document.querySelector("#cover-query-form").onsubmit = async event => {
  event.preventDefault();
  coverQuery.oninput();
  const version = searchVersion;
  const query = coverQuery.value.trim();
  if (!query) return;
  coverStatus.textContent = "Searching…";
  const data = new FormData();
  data.append("file", state.file);
  data.append("query", query);
  try {
    const res = await fetch("/api/pdf/redaction-matches", { method: "POST", body: data });
    if (!res.ok) throw new Error();
    const { matches } = await res.json();
    if (version !== searchVersion || !coverDialog.open) return;
    const pages = visiblePages();
    pages.forEach((pageIndex, index) => {
      for (const match of matches) {
        if (sourceIndex(pageIndex) !== match.pageIndex) continue;
        const rect = rotateCoverRect(match, state.rotations[pageIndex] || 0);
        coverChoice({ pageIndex, ...rect }, `Page ${index + 1} · ${match.context}`, false,
          coverPreview({ ...rect, pageIndex, fillColor: "#ef444455" }));
      }
    });
    coverStatus.textContent = coverChoices.length ? `${coverChoices.length} matches. Choose which to redact.` : "No matching text found.";
  } catch {
    if (version === searchVersion) coverStatus.textContent = "Search failed. Try again.";
  }
};

function coverPreview(item) {
  const pdf = pagesContainer.querySelector(`.page-wrapper[data-page="${item.pageIndex}"] .pdf-canvas`)
    || thumbnailsList.children[visiblePages().indexOf(item.pageIndex)]?.querySelector("canvas");
  const preview = document.createElement("canvas");
  preview.width = 120;
  preview.height = pdf ? Math.max(1, Math.round(120 * pdf.height / pdf.width)) : 160;
  const ctx = preview.getContext("2d");
  if (pdf) ctx.drawImage(pdf, 0, 0, preview.width, preview.height);
  const x = item.x * preview.width, y = item.y * preview.height;
  const w = item.width * preview.width, h = item.height * preview.height;
  ctx.fillStyle = item.fillColor;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = "#dc2626";
  ctx.strokeRect(x, y, w, Math.max(1, h));
  return preview;
}

let printReview = false;
function reviewCovers(items, printing) {
  printReview = printing;
  showCoverDialog("review", printing ? "Review before printing" : "Review before saving", printing ? "Print PDF" : "Save PDF");
  coverStatus.textContent = "Checked areas will be removed from the output PDF. Uncheck any area to keep its content.";
  const pages = visiblePages();
  for (const item of items) {
    const name = coverTool(item) === "whiteout" ? "Whiteout" : "Redact";
    coverChoice(item.id, `Page ${pages.indexOf(item.pageIndex) + 1} · ${name}${item.label ? " · " + item.label : ""}`, true, coverPreview(item));
  }
}

function copyToPages(source, choices, from = pageViewport(source.pageIndex, 1)) {
  pushHistory();
  const additions = choices.map(pageIndex => {
    const placement = relocateTextBox(source, from, pageViewport(pageIndex, 1), state.crops[pageIndex]);
    const copy = { ...structuredClone(source), ...placement, id: uid(), pageIndex };
    if (copy.kind === "image") {
      copy.imageIndex = null;
      copy.positionLocked = false;
    } else {
      const fontPage = source.fontPage ?? sourceIndex(source.pageIndex);
      if (fontPage < state.pdfDoc.numPages) copy.fontPage = fontPage;
    }
    return copy;
  });
  state.items.push(...additions);
  state.selectedId = additions[0].id;
  setActiveTool("select");
  studio.show(!compactLayout.matches && source.kind === "text");
  syncHistoryButtons();
  scrollToBox(additions[0]);
  showToast((source.kind === "text" ? "Text" : "Image") + " copied to " + choices.length + (choices.length === 1 ? " page" : " pages"));
}

coverApply.onclick = () => {
  const choices = coverChoices.filter(entry => entry.input.checked).map(entry => entry.value);
  coverDialog.close();
  if (coverMode === "review") {
    exportPdf(new Set(choices), printReview);
    return;
  }
  if (!choices.length) return;
  const source = copySource;
  if (coverMode === "copy" && ["text", "image"].includes(source.kind)) {
    return copyToPages(source, choices);
  }
  pushHistory();
  const additions = coverMode === "copy"
    ? choices.map(pageIndex => ({ ...source, id: uid(), pageIndex }))
    : choices.map(rect => ({ ...rect, id: uid(), kind: "redact", coverTool: "redact", fillColor: "#000000" }));
  state.items.push(...additions);
  state.selectedId = additions[0].id;
  setActiveTool("select");
  syncHistoryButtons();
  showToast(`${additions.length} ${additions.length === 1 ? "box" : "boxes"} added`);
};


// Printing and downloading share the same edits and redaction review.
exportBtn.addEventListener("click", () => prepareOutput(false));
printBtn.addEventListener("click", () => prepareOutput(true));

function prepareOutput(printing) {
  if (!state.file || exportBtn.disabled) return;
  if (review.pending()) return showToast("Apply or cancel the watermark preview first.");
  activeEditorSession?.commit();
  closeMobileSidebar();
  const items = state.items.filter(it => it.kind === "redact" && !state.deleted.has(it.pageIndex));
  if (items.length) reviewCovers(items, printing);
  else exportPdf(new Set(), printing);
}

let releasePrintFrame;
function printPdf(blob) {
  releasePrintFrame?.();
  const frame = document.createElement("iframe");
  frame.title = "Print PDF";
  frame.className = "print-frame";
  const url = URL.createObjectURL(blob);
  const cleanup = () => {
    frame.remove();
    URL.revokeObjectURL(url);
    if (releasePrintFrame === cleanup) releasePrintFrame = null;
  };
  releasePrintFrame = cleanup;
  frame.onload = () => {
    try {
      frame.contentWindow.addEventListener("afterprint", cleanup, { once: true });
      frame.contentWindow.print();
    } catch {
      cleanup();
      showToast("Unable to print here. Export the PDF and print it from your PDF viewer.");
    }
  };
  frame.src = url;
  document.body.append(frame);
}

async function exportPdf(coverIds, printing) {
  if (!state.file) return;
  uploadNewPdf.disabled = true;
  printBtn.disabled = true;
  exportBtn.disabled = true;
  exportBtn.querySelector("span").textContent = printing ? "Preparing print…" : "Exporting…";

  try {
    const pages = [];
    for (let i = 0; i < state.pages.length; i++) {
      const rot = state.rotations[i] || 0;
      const del = state.deleted.has(i);
      const crop = state.crops[i] || null;
      if (rot !== 0 || del || crop) {
        pages.push({ page_index: i, rotate_delta: rot, delete: del, crop });
      }
    }

    const items = state.items.filter(it => !state.deleted.has(it.pageIndex));
    const payload = {
      quality: document.querySelector("#quality input:checked").value,
      blank_pages: blankPages(),
      page_order: state.pageOrder,
      pages,
      ...textOperations(items),
      ...review.operations(items),
      text_markups: items
        .filter((it) => it.kind === "markup")
        .map((it) => ({
          page_index: it.pageIndex,
          kind: it.markupKind,
          content: it.content || "",
          author: it.author || "",
          angle: it.angle || 0,
          rects: it.rects.map(rect => rotateCoverRect(rect, -(state.rotations[it.pageIndex] || 0))),
          color: it.color,
          opacity: it.opacity ?? 0.6,
        })),
      draws: items
        .filter((it) => it.kind === "draw")
        .map((it) => ({
          page_index: it.pageIndex,
          points: it.points,
          angle: it.angle || 0,
          fill_color: it.fillColor || null,
          color: it.color,
          stroke_width: it.strokeWidth,
          opacity: it.opacity ?? 1.0,
          is_highlight: it.isHighlight,
        })),
      shapes: items
        .filter((it) => it.kind === "shape")
        .map((it) => ({
          page_index: it.pageIndex,
          shape: it.shape,
          rotation: it.rotation || 0,
          angle: it.angle || 0,
          x: it.x,
          y: it.y,
          width: it.width,
          height: it.height,
          stroke_color: it.color,
          fill_color: it.fillColor || null,
          stroke_width: it.strokeWidth,
          opacity: it.opacity ?? 1.0,
        })),
      ...await images.operations(),
      redactions: items
        .filter(it => it.kind === "redact" && coverIds.has(it.id))
        .map(it => ({
          page_index: it.pageIndex,
          ...rotateCoverRect(it, -(state.rotations[it.pageIndex] || 0)),
          label: it.label || "",
          fill_color: it.fillColor || "#000000",
        })),
    };

    const blob = await requestEditedPdf(state.file, payload);
    if (printing) return printPdf(blob);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const name = downloadName.value.trim() || state.file.name;
    a.download = name.replace(/\.pdf$/i, "") + ".pdf";
    a.click();
    URL.revokeObjectURL(url);
    showToast("Exported edited PDF!");
  } catch (err) {
    showToast(`Export failed: ${err.message}`, 4000);
  } finally {
    uploadNewPdf.disabled = false;
    printBtn.disabled = false;
    exportBtn.disabled = !state.pdfDoc;
    exportBtn.querySelector("span").textContent = "Export PDF";
  }
}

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

window.addEventListener("pagehide", () => {
  if (!state.file || !pagesContainer.children.length) return;
  activeEditorSession?.commit();
  const { zoom, fitWidth, fitPage, initialFit } = state;
  draft.save({
    history: documentSnapshot(), textStyle: studio.defaults,
    undo: state.undoStack.length, redo: state.redoStack.length,
    view: { zoom, fitWidth, fitPage, initialFit },
    name: downloadName.value, quality: document.querySelector("#quality input:checked").value,
  });
});

async function resumeDocument() {
  const requestId = ++openRequest;
  const saved = await draft.read();
  if (requestId !== openRequest) return;
  if (!saved) return openLinkedPdf();
  try {
    await loadPdfFile(saved.file, requestId, saved);
  } catch (error) {
    if (requestId !== openRequest) return;
    console.warn("Could not restore PDF", error);
    showToast("Could not restore the draft. Please reopen the PDF.", 6000);
  }
}

resumeDocument();
