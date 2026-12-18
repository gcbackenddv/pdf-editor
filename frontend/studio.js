// The inspector edits the current inline selection or sets defaults for Add Text.
export function setupStudio({ compact, addText, apply, remove }) {
  const el = id => document.getElementById(id);
  const panel = el("studio");
  const toggle = el("styles-toggle");
  const family = el("type-family");
  const weight = el("type-weight");
  const size = el("type-size");
  const color = el("type-color");
  const palette = el("type-palette");
  const defaults = {
    fontFamily: "sans", fontWeight: 400, fontSize: 16, color: "#2563eb",
    italic: false, underline: false, alignment: "left",
  };
  let session;
  const show = visible => {
    panel.hidden = !visible;
    toggle.setAttribute("aria-expanded", String(visible));
  };
  toggle.onclick = () => show(panel.hidden);
  el("styles-close").onclick = () => show(false);
  compact.addEventListener("change", () => show(!compact.matches));
  show(!compact.matches);

  for (const hex of ["#20242d","#ffffff","#ed3449","#ff9d36","#ffd54e","#7ecea2",
                     "#269973","#2563eb","#795cdd","#cd5bbb","#86553b"]) {
    const button = document.createElement("button");
    button.dataset.color = hex;
    button.title = hex;
    button.style.background = hex;
    palette.append(button);
  }
  const picker = document.createElement("button");
  picker.title = "Custom color";
  picker.className = "spectrum";
  picker.onclick = () => color.click();
  palette.append(picker);

  function sync() {
    const fmt = session?.fmt || defaults;
    const original = fmt.sourceFont?.split("+").pop();
    const names = session?.original ? ["Sans", "Serif", "Mono"] : ["Roboto Flex", "Roboto Serif", "Source Code Pro"];
    names.forEach((name, i) => family.options[i].textContent = name);
    family.value = fmt.fontFamily;
    if (original && family.selectedIndex >= 0) family.selectedOptions[0].textContent = original;
    weight.value = fmt.fontWeight;
    if (!weight.value) {
      weight.add(new Option(String(fmt.fontWeight), fmt.fontWeight));
      weight.value = fmt.fontWeight;
    }
    if (document.activeElement !== size) size.value = Number(fmt.fontSize.toFixed(2));
    color.value = fmt.color;
    color.nextElementSibling.textContent = color.value.toUpperCase();
    for (const btn of panel.querySelectorAll("[data-format],[data-align],[data-color]")) {
      const { format, align, color: hex } = btn.dataset;
      const on = align ? fmt.alignment === align : hex ? color.value === hex :
        format === "bold" ? fmt.fontWeight >= 600 : fmt[format];
      btn.setAttribute("aria-pressed", String(!!on));
    }
    el("type-remove").hidden = !session;
    el("type-apply").querySelector("span").textContent = session ? "Done" : "Add text";
  }

  function change(key, value) {
    const fmt = session?.fmt || defaults;
    if (key === "strike" && value) fmt.underline = false;
    if (key === "underline" && value) fmt.strike = false;
    fmt[key] = value;
    if (key === "fontWeight") fmt.bold = value >= 600;
    if (key === "fontFamily") fmt.sourceFont = "";
    session?.change(key, value);
    sync();
  }
  family.onchange = () => change("fontFamily", family.value);
  weight.onchange = () => change("fontWeight", Number(weight.value));
  function setSize(n) {
    size.value = Math.max(2, Math.min(200, n));
    change("fontSize", Number(size.value));
  }
  size.onchange = () => setSize(Number(size.value));
  size.onkeydown = e => { if (e.key === "Enter") size.blur(); };
  el("type-smaller").onclick = () => setSize(Number(size.value) - 1);
  el("type-bigger").onclick = () => setSize(Number(size.value) + 1);
  color.oninput = () => change("color", color.value);
  panel.addEventListener("pointerdown", e => {
    if (e.target.closest("button") && !e.target.closest("input")) e.preventDefault();
  });
  panel.addEventListener("click", e => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const { format, align, color } = btn.dataset;
    const fmt = session?.fmt || defaults;
    if (align) change("alignment", align);
    if (color) change("color", color);
    if (format === "bold") change("fontWeight", fmt.fontWeight >= 600 ? 400 : 700);
    else if (format) change(format, !fmt[format]);
  });
  el("type-remove").onclick = () => remove();
  el("type-apply").onclick = () => {
    if (compact.matches) show(false);
    if (session) apply();
    else addText();
  };
  sync();
  return {
    defaults, sync, show,
    contains: target => panel.contains(target) || toggle.contains(target),
    bind(fmt, change, original = false) {
      session = fmt ? { fmt, change, original } : null;
      if (!fmt && compact.matches) show(false);
      sync();
    },
  };
}
