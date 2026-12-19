import { families, familyOptions, weightOptions } from "/fonts.js?v=2";

export const listStyles = {
  disc: { label: "•  Bullet", bullet: "•" },
  circle: { label: "◦  Circle", bullet: "◦" },
  square: { label: "▪  Square", bullet: "▪" },
  check: { label: "✓  Check", bullet: "✓" },
  decimal: { label: "1.  2.  3." },
  "lower-alpha": { label: "a.  b.  c." },
  "upper-alpha": { label: "A.  B.  C." },
  "lower-roman": { label: "i.  ii.  iii." },
};

export function listChoices(group) {
  return Object.entries(listStyles).filter(([, style]) => !!style.bullet === (group === "bullets"));
}

export const backgrounds = ["#fef08a", "#bbf7d0", "#bfdbfe", "#fbcfe8", "#fed7aa",
  "#ddd6fe", "#a5f3fc", "#e5e7eb", "#111827", "#ffffff"];

// The inspector edits the current inline selection or sets defaults for Add Text.
export function setupStudio({ compact, alignSelected, addText, apply, remove, copy, duplicate, paste, hasCopy }) {
  const el = id => document.getElementById(id);
  const panel = el("studio");
  const toggle = el("styles-toggle");
  const header = panel.querySelector(".inspector-header");
  const footer = panel.querySelector(".studio-footer");
  const duplicateButton = el("type-duplicate");
  function showSelection(selected, fontSize, alignment) {
    if (!session) {
      for (const button of panel.querySelectorAll("[data-align]")) {
        button.setAttribute("aria-pressed", String(button.dataset.align === (alignment || defaults.alignment)));
      }
    }
    if (!session && document.activeElement !== size) {
      size.value = Number((fontSize ?? defaults.fontSize).toFixed(2));
    }
    if (!session && selected) {
      if (duplicateButton.parentElement !== footer) footer.append(duplicateButton);
    } else if (duplicateButton.parentElement === footer) {
      el("type-remove").before(duplicateButton);
    }
  }
  const family = el("type-family");
  const weight = el("type-weight");
  const size = el("type-size");
  const color = el("type-color");
  const background = el("type-bg-color");
  const list = el("type-list-style");
  const listButtons = panel.querySelectorAll("[data-list]");
  let listGroup = "bullets";
  let appliedStyle;

  function syncList(style, group = listGroup) {
    // Browsing another group must not replace the current markers.
    if (style === appliedStyle && group === listGroup) return;
    appliedStyle = style;
    listGroup = group;
    const choices = listChoices(group);
    const options = [new Option("None", "none")];
    for (const [value, choice] of choices) options.push(new Option(choice.label, value));
    if (style !== "none" && !choices.some(([value]) => value === style)) {
      const current = new Option(listStyles[style].label, style);
      current.hidden = current.disabled = true;
      options.unshift(current);
    }
    list.replaceChildren(...options);
    list.value = style;
    for (const button of listButtons) {
      button.setAttribute("aria-pressed", String(button.dataset.list === group));
    }
  }
  const initialStyle = {
    fontFamily: "sans", fontWeight: 400, fontSize: 16, color: "#20242d",
    bold: false, italic: false, underline: false, strike: false, alignment: "left",
    bgColor: null, listStyle: "none", sourceFont: "", fontPage: undefined,
  };
  const defaults = { ...initialStyle };

  // Only carry typography into the next empty box, never text or PDF geometry.
  function rememberStyle(format, page) {
    const run = format.runs.length === 1 ? format.runs[0] : format;
    const { fontFamily, fontSize, fontWeight, italic, underline, strike, color, sourceFont } = run;
    Object.assign(defaults, {
      fontFamily, fontSize, fontWeight, bold: fontWeight >= 600, italic, underline, strike, color,
      alignment: format.alignment, bgColor: run.bgColor ?? format.selectionBg ?? format.bgColor,
      sourceFont, fontPage: sourceFont ? page : undefined,
    });
  }
  function resetStyle(saved) {
    Object.assign(defaults, initialStyle, saved);
    sync();
  }
  let session;
  const show = visible => {
    panel.hidden = !visible;
    toggle.setAttribute("aria-expanded", String(visible));
  };
  toggle.onclick = () => show(panel.hidden);
  el("styles-close").onclick = () => show(false);
  compact.addEventListener("change", () => show(!compact.matches));
  show(!compact.matches);

  function buildPalette(palette, input, key, colors) {
    for (const hex of colors) {
      const button = document.createElement("button");
      button.dataset[key] = hex || "";
      button.title = hex || "No background";
      if (hex) {
        button.style.background = hex;
        button.style.color = ["#20242d","#ed3449","#269973","#2563eb","#795cdd","#cd5bbb","#86553b","#111827"].includes(hex) ? "white" : "#20242d";
      }
      else button.className = "no-color";
      palette.append(button);
    }
    const picker = document.createElement("button");
    picker.title = input.getAttribute("aria-label");
    picker.className = "spectrum";
    picker.onclick = () => input.click();
    palette.append(picker);
    input.oninput = () => change(key, input.value);
  }
  buildPalette(el("type-palette"), color, "color", ["#20242d","#ffffff","#ed3449","#ff9d36","#ffd54e","#7ecea2",
    "#269973","#2563eb","#795cdd","#cd5bbb","#86553b"]);
  buildPalette(el("type-bg-palette"), background, "bgColor", [null, ...backgrounds]);

  function sync() {
    const fmt = session?.fmt || defaults;
    const original = fmt.sourceFont?.split("+").pop();
    const familyKey = JSON.stringify([session?.original, original, fmt.fontFamily]);
    if (family.dataset.key !== familyKey) {
      family.dataset.key = familyKey;
      family.replaceChildren(...familyOptions(session?.original).map(({key, label}) =>
        new Option(original && key === fmt.fontFamily ? original : label, key)));
      family.value = fmt.fontFamily;
    }
    const weightKey = fmt.fontFamily + ":" + fmt.fontWeight;
    if (weight.dataset.key !== weightKey) {
      weight.dataset.key = weightKey;
      weight.replaceChildren(...weightOptions(fmt).map(w => new Option(w.label, w.weight)));
      weight.value = fmt.fontWeight;
    }
    if (document.activeElement !== size) size.value = Number(fmt.fontSize.toFixed(2));
    const style = fmt.listStyle || "none";
    if (style !== appliedStyle && style !== "none") {
      syncList(style, listStyles[style].bullet ? "bullets" : "numbers");
    } else {
      syncList(style);
    }
    const bg = fmt.selectionBg !== undefined ? fmt.selectionBg : fmt.bgColor;
    background.value = bg || backgrounds[0];
    background.parentElement.classList.toggle("empty", !bg);
    background.nextElementSibling.textContent = bg ? bg.toUpperCase() : "None";
    for (const button of panel.querySelectorAll("[data-bg-color]")) {
      button.setAttribute("aria-pressed", String(button.dataset.bgColor === (bg || "")));
    }
    color.value = fmt.color;
    color.nextElementSibling.textContent = color.value.toUpperCase();
    for (const btn of panel.querySelectorAll("[data-format],[data-align],[data-color]")) {
      const { format, align, color: hex } = btn.dataset;
      const on = align ? fmt.alignment === align : hex ? color.value === hex :
        format === "bold" ? fmt.fontWeight >= 600 : fmt[format];
      btn.setAttribute("aria-pressed", String(!!on));
    }
    el("type-actions").hidden = !session;
    el("type-paste").hidden = !hasCopy();
    el("type-apply").querySelector("span").textContent = session ? "Done" : "Add text";
  }

  function change(key, value) {
    const fmt = session?.fmt || defaults;
    if (key === "strike" && value) fmt.underline = false;
    if (key === "underline" && value) fmt.strike = false;
    if (key !== "bgColor" || !session) fmt[key] = value;
    if (key === "fontWeight") fmt.bold = value >= 600;
    if (key === "fontFamily") {
      fmt.sourceFont = "";
      fmt.fontPage = undefined;
    }
    session?.change(key, value);
    sync();
  }
  function chooseFamily(key) {
    const { min, max } = families[key];
    const fmt = session?.fmt || defaults;
    const adjusted = Math.min(max, Math.max(min, fmt.fontWeight));
    change("fontFamily", key);
    if (fmt.fontWeight !== adjusted) change("fontWeight", adjusted);
  }
  family.onchange = () => chooseFamily(family.value);
  weight.onchange = () => change("fontWeight", Number(weight.value));
  function setSize(n) {
    size.value = Math.max(2, Math.min(200, n));
    change("fontSize", Number(size.value));
  }
  size.onchange = () => setSize(Number(size.value));
  size.onkeydown = e => { if (e.key === "Enter") size.blur(); };
  el("type-smaller").onclick = () => setSize(Number(size.value) - 1);
  el("type-bigger").onclick = () => setSize(Number(size.value) + 1);
  list.onchange = () => change("listStyle", list.value);
  panel.addEventListener("pointerdown", e => {
    if (e.target.closest("button") && !e.target.closest("input")) e.preventDefault();
  });
  panel.addEventListener("click", e => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const { format, align, color } = btn.dataset;
    const fmt = session?.fmt || defaults;
    if (btn.dataset.list) {
      syncList(fmt.listStyle, btn.dataset.list);
      list.focus({ preventScroll: true });
      // In embedded editors the browser may only allow opening the select directly.
      try {
        list.showPicker?.();
      } catch (error) {
        if (!["NotAllowedError", "SecurityError"].includes(error.name)) throw error;
      }
      return;
    }
    if ("bgColor" in btn.dataset) change("bgColor", btn.dataset.bgColor || null);
    if (align && (session || !alignSelected(align))) change("alignment", align);
    if (color) change("color", color);
    if (format === "bold") change("fontWeight", fmt.fontWeight >= 600 ? 400 : 700);
    else if (format) change(format, !fmt[format]);
  });
  el("type-copy").onclick = copy;
  duplicateButton.onclick = duplicate;
  el("type-paste").onclick = paste;
  el("type-remove").onclick = () => remove();
  el("type-apply").onclick = () => {
    if (compact.matches) show(false);
    if (session) apply();
    else addText();
  };
  sync();
  return {
    defaults, rememberStyle, resetStyle, sync, show, chooseFamily, showSelection,
    contains: target => panel.contains(target) || toggle.contains(target),
    bind(fmt, change, original = false) {
      session = fmt ? { fmt, change, original } : null;
      if (session) showSelection(false);
      el("styles-close").hidden = !!session;
      if (session) header.append(el("type-apply"));
      else footer.prepend(el("type-apply"));
      if (!fmt && compact.matches) show(false);
      sync();
    },
  };
}
