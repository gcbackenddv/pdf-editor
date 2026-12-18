"""Create static PDF faces from the variable fonts used by Add Text."""

from functools import lru_cache
from io import BytesIO
from math import radians, tan
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.ttLib.tables.otTables import Anchor
from fontTools.ttLib.ttVisitor import TTVisitor
from fontTools.varLib.instancer import instantiateVariableFont


_FONT_DIR = Path(__file__).resolve().parents[1] / "frontend" / "fonts" / "editor"
_FILES = {
    "Sans": "RobotoFlex",
    "Serif": "RobotoSerif",
    "Mono": "SourceCodePro",
    "Montserrat": "Montserrat",
    "Nunito": "Nunito",
    "Raleway": "Raleway",
    "Playfair": "PlayfairDisplay",
    "Lora": "Lora",
    "Jetbrains": "JetBrainsMono",
    "BengaliSans": "NotoSansBengali",
    "BengaliSerif": "NotoSerifBengali",
}


EDITOR_FAMILIES = {key.lower(): key for key in _FILES}
CUSTOM_FAMILIES = EDITOR_FAMILIES.keys() - {"sans", "serif", "mono"}


def _slant_bengali(font: TTFont) -> None:
    """Match the browser's synthetic italic for the upright-only Noto faces."""
    shear = tan(radians(14))
    glyphs = font["glyf"]
    for name in glyphs.keys():
        glyph = glyphs[name]
        if glyph.isComposite():
            for part in glyph.components:
                part.x += round(shear * part.y)
        elif glyph.numberOfContours:
            glyph.coordinates.transform(((1, 0), (shear, 1)))
            glyph.coordinates.toInt()
    for name in glyphs.keys():
        glyph = glyphs[name]
        glyph.recalcBounds(glyphs)
        font["hmtx"][name] = (font["hmtx"][name][0], glyph.xMin)

    # Move mark anchors with the outlines so vowel signs remain attached.
    class SlantAnchors(TTVisitor):
        def visit(self, obj):
            if isinstance(obj, Anchor):
                obj.XCoordinate += round(shear * obj.YCoordinate)
            else:
                super().visit(obj)

    SlantAnchors().visit(font["GPOS"])
    font["post"].italicAngle = -14


@lru_cache(maxsize=48)
def editor_face(family: str, weight: int, italic: bool) -> bytes:
    """Pin the weight before embedding. PDF viewers cannot select a variable axis."""
    synthetic = italic and family.startswith("Bengali")
    filename = _FILES[family] + ("-Italic" if italic and not synthetic else "") + ".ttf"
    with TTFont(_FONT_DIR / filename, recalcTimestamp=False) as font:
        axis = font["fvar"].axes[0]
        weight = int(max(axis.minValue, min(weight, axis.maxValue)))
        instantiateVariableFont(font, {"wght": weight}, inplace=True)
        if synthetic:
            _slant_bengali(font)

        # Give each instance its own name so a viewer can distinguish multiple
        # weights of the same family, including the intermediate toolbar weights.
        bold = weight >= 600
        family_name = "Editor" + family
        style = ("Bold" if bold else "") + str(weight) + ("Italic" if italic else "")
        names = font["name"]
        for name_id in (16, 17):
            names.removeNames(nameID=name_id)
        for name_id, value in {
            1: family_name, 2: style, 4: family_name + " " + style, 6: family_name + "-" + style,
        }.items():
            names.setName(value, name_id, 3, 1, 0x409)
        font["head"].macStyle = int(bold) | (int(italic) << 1)
        os2 = font["OS/2"]
        os2.fsSelection &= ~0x61  # Clear italic, bold and regular.
        os2.fsSelection |= int(italic) | (int(bold) << 5) | (int(not italic and not bold) << 6)
        output = BytesIO()
        font.save(output)
        return output.getvalue()
