// The browser and PDF exporter use the same local weight-variable files.
export const families = {
  sans: { name: "Roboto Flex", css: "EditorSans", min: 100, max: 1000 },
  montserrat: { name: "Montserrat", file: "Montserrat", min: 100, max: 900 },
  nunito: { name: "Nunito", file: "Nunito", min: 200, max: 1000 },
  raleway: { name: "Raleway", file: "Raleway", min: 100, max: 900 },
  serif: { name: "Roboto Serif", css: "EditorSerif", type: "serif", min: 100, max: 900 },
  playfair: { name: "Playfair Display", file: "PlayfairDisplay", type: "serif", min: 400, max: 900 },
  lora: { name: "Lora", file: "Lora", type: "serif", min: 400, max: 700 },
  mono: { name: "Source Code Pro", css: "EditorMono", type: "mono", min: 200, max: 900 },
  jetbrains: { name: "JetBrains Mono", file: "JetBrainsMono", type: "mono", min: 100, max: 800 },
  bengalisans: { name: "Noto Sans Bengali", css: "EditorBengaliSans", min: 100, max: 900 },
  bengaliserif: { name: "Noto Serif Bengali", css: "EditorBengaliSerif", type: "serif", min: 100, max: 900 },
};

for (const font of Object.values(families)) {
  if (!font.file) continue;
  for (const style of ["normal", "italic"]) {
    const path = "/fonts/editor/" + font.file + (style === "italic" ? "-Italic" : "") + ".ttf";
    document.fonts.add(new FontFace(font.file, "url(" + path + ")", {
      style, weight: font.min + " " + font.max, display: "swap",
    }));
  }
}

const weights = [
  [100, "Thin"], [200, "Extra Light"], [300, "Light"], [400, "Regular"],
  [500, "Medium"], [600, "Semi Bold"], [700, "Bold"], [800, "Extra Bold"],
  [900, "Black"], [1000, "Extra Black"],
];

function weightLabel(value) {
  const i = weights.findIndex(([n]) => n >= value);
  const name = weights[i][0] === value ? weights[i][1] : weights[i-1][1] + " – " + weights[i][1];
  return value + " · " + name;
}

export function weightOptions(fmt) {
  const { min, max } = families[fmt.fontFamily];
  const values = weights.map(([n]) => n).concat([350,450,550,650,750,850,950]);
  const choices = new Set(values.filter(n => n >= min && n <= max));
  // Keep an unusual weight embedded in a PDF visible until the user changes it.
  choices.add(fmt.fontWeight);
  return [...choices].sort((a,b) => a-b).map(weight => ({ weight, label: weightLabel(weight) }));
}

export function familyOptions(original) {
  return Object.entries(families).map(([key, font]) => ({
    key, label: (original && { sans: "Sans", serif: "Serif", mono: "Mono" }[key]) || font.name,
  }));
}

// One composite fallback family. The browser loads only the scripts in use.
async function registerScriptFonts() {
  const response = await fetch("/fonts/scripts/ranges.json");
  const ranges = await response.json();
  for (const [name, unicodeRange] of Object.values(ranges)) {
    for (const [style, weight] of [["Regular", "400"], ["Bold", "700"]]) {
      const path = "/fonts/scripts/NotoSans" + name + "-" + style + ".ttf";
      document.fonts.add(new FontFace("EditorScripts", "url(" + path + ")", {
        unicodeRange, weight, display: "swap",
      }));
    }
  }
}
registerScriptFonts().catch(error => console.warn("Script fonts unavailable", error));
