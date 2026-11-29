"""The client's 9 built-in themes (Client/src/editor/core/theme/builtins.ts + freshwater.ts), as
values, so an imported map's embedded theme copy can be matched to the closest one and the
differences written as `themeOverrides` (theme/types.ts LookSettings keys).

KEEP IN STEP with builtins.ts: this is a copy of its numbers, not a second source of truth.
`test_wd_import.py` checks the ids still match the client file.
"""
from __future__ import annotations

from typing import Any

# id, waterTexture, groundTexture, waterHue, waterSaturation, waterValue, vignette,
# coastalFxDistance, coastlineStyle, coastlineColour, outlineColour, outlineBlend, groundColour[0]
BUILTIN_THEMES: list[dict[str, Any]] = [
    dict(id="adventure", waterTexture="Paper", groundTexture="Feudal", waterHue=0.02, waterSaturation=-0.08, waterValue=0.01,
         vignette=0.54, coastFxDistance=22.96, coastlineStyle=5, coastlineColour=[0.6131, 0.7656, 0.7192, 0.7337],
         outlineColour=[0.2422, 0.2172, 0.158, 1], outlineBlend=1.3, groundColour=[0.9023, 0.8182, 0.6732, 1]),
    dict(id="black-white", waterTexture="Black & White", groundTexture="Black & White", waterHue=0.01, waterSaturation=0, waterValue=-0.1,
         vignette=0, coastFxDistance=6.96, coastlineStyle=3, coastlineColour=[0, 0, 0, 0.3044],
         outlineColour=[0, 0, 0, 0.6522], outlineBlend=0.35, groundColour=[0.7344, 0.7344, 0.7344, 1]),
    dict(id="eastward", waterTexture="Worn", groundTexture="Worn", waterHue=-0.25, waterSaturation=-0.15, waterValue=0.04,
         vignette=0.78, coastFxDistance=24.3, coastlineStyle=0, coastlineColour=[0.1875, 0.2617, 0.0051, 0.4807],
         outlineColour=[0.2617, 0.1651, 0.0409, 1], outlineBlend=1, groundColour=[0.7461, 0.7431, 0.5567, 1]),
    dict(id="feudal", waterTexture="Feudal", groundTexture="Paper", waterHue=-0.03, waterSaturation=-0.06, waterValue=-0.03,
         vignette=0, coastFxDistance=19.26, coastlineStyle=3, coastlineColour=[0.0095, 0.1055, 0.0897, 0.6304],
         outlineColour=[0.3203, 0.1706, 0.0613, 0.5163], outlineBlend=0.22, groundColour=[0.5664, 0.4972, 0.3651, 1]),
    dict(id="imagination", waterTexture="Imagination", groundTexture="Feudal", waterHue=0.18, waterSaturation=-0.02, waterValue=0,
         vignette=0.49, coastFxDistance=32, coastlineStyle=6, coastlineColour=[0.006, 0.2539, 0.2248, 0.3696],
         outlineColour=[0.0274, 0.1289, 0.1523, 1], outlineBlend=2, groundColour=[0.5933, 0.6367, 0.4576, 1]),
    dict(id="paper", waterTexture="Paper", groundTexture="Paper", waterHue=0.01, waterSaturation=0, waterValue=-0.1,
         vignette=0.43, coastFxDistance=15.7, coastlineStyle=1, coastlineColour=[0.8711, 0.805, 0.6295, 0.73],
         outlineColour=[0.3555, 0.2696, 0.0875, 1], outlineBlend=1, groundColour=[0.875, 0.8124, 0.646, 1]),
    dict(id="pastel", waterTexture="Worn", groundTexture="Worn", waterHue=0.06, waterSaturation=0.11, waterValue=-0.04,
         vignette=0.43, coastFxDistance=32, coastlineStyle=2, coastlineColour=[0.3967, 0.7578, 0.7493, 0.8369],
         outlineColour=[0.1172, 0.0964, 0.0522, 0.6848], outlineBlend=2, groundColour=[0.75, 0.6736, 0.542, 1]),
    dict(id="terra", waterTexture="Equirectangular", groundTexture="Equirectangular", waterHue=0, waterSaturation=0, waterValue=0,
         vignette=0, coastFxDistance=32, coastlineStyle=2, coastlineColour=[0, 1, 0.6484, 0.6087],
         outlineColour=[0.0793, 0.3125, 0.2196, 0.7445], outlineBlend=2, groundColour=[0.1277, 0.293, 0.0526, 1]),
    dict(id="worn", waterTexture="Worn", groundTexture="Worn", waterHue=0, waterSaturation=0, waterValue=0,
         vignette=0.12, coastFxDistance=20.98, coastlineStyle=3, coastlineColour=[0.6086, 0.9219, 0.8191, 0.6],
         outlineColour=[0.2461, 0.1407, 0.0385, 1], outlineBlend=1, groundColour=[0.83, 0.75, 0.55, 1]),
]

FRESHWATER_THEME_COLOURS: dict[str, tuple[list[float], list[float]]] = {
    "adventure": ([0.5529, 0.7528, 0.7734, 0.3967], [0.0391, 0.0279, 0.0046, 1]),
    "black-white": ([1, 1, 1, 0], [0, 0, 0, 1]),
    "eastward": ([0.1597, 0.3555, 0.1995, 0.5481], [0.1758, 0.1154, 0, 1]),
    "feudal": ([0.0623, 0.2656, 0.2561, 0.4837], [0.3945, 0.2497, 0.0447, 1]),
    "imagination": ([0.6103, 0.7543, 0.7734, 0.5109], [0.1143, 0.1875, 0.16, 1]),
    "paper": ([0.1016, 0.072, 0.0103, 0.615], [0.2109, 0.1531, 0.0321, 1]),
    "pastel": ([0.2528, 0.8952, 0.9805, 0.3696], [0, 0, 0, 1]),
    "terra": ([0.0916, 0.5586, 0.2631, 0.7011], [0.1017, 0.1836, 0.0645, 1]),
    "worn": ([0.3109, 0.4766, 0.3445, 0.59], [0.9703, 0.9883, 0.4131, 1]),
}

WATER_TEXTURES = ["none", "Black & White", "Equirectangular", "Feudal", "Imagination", "Paper", "Vintage", "Worn"]
GROUND_TEXTURES = ["none", "Black & White", "Equirectangular", "Feudal", "Paper", "Vintage", "Worn"]

#: Wonderdraft `coastline_style` int -> our CoastStyle (resolve.ts coastStyleFromWd; CLAUDE.md).
COAST_STYLE_FROM_WD = {0: "solid", 1: "solid", 2: "glow", 3: "ring", 4: "ripple", 5: "hatch", 6: "dashes"}

#: Value ranges of the numeric LookSettings keys (theme/types.ts LOOK_FIELDS), for clamping.
LOOK_RANGES = {
    "waterHue": (-0.5, 0.5), "waterSaturation": (-1, 1), "waterValue": (-1, 1), "waterStain": (0, 1),
    "coastFxDistance": (0, 64), "outlineBlend": (0, 4), "vignette": (0, 1), "gradeAmount": (0, 1),
}


def coast_style_from_wd(n: Any) -> str:
    try:
        i = int(round(float(n)))
    except (TypeError, ValueError):
        return "none"
    return COAST_STYLE_FROM_WD.get(i, "hatch" if i >= 5 else "none")
