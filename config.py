"""Configuration defaults, paths, IISPP departments, paper dimensions, and font lookup."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
LOGO_PATH = STATIC_DIR / "iispp-logo.png"

DEPARTMENTS: tuple[str, ...] = (
    "International Relations",
    "International Economics",
    "Political Science and Public Policy",
)

DEFAULT_TEAM_PASSWORD: str = (
    os.environ.get("GRADBOOTH_TEAM_PASSWORD")
    or os.environ.get("TEAM_PASSWORD")
    or "123456"
)

DEFAULT_SETTINGS: dict[str, object] = {
    "ceremony_title": "IISPP Graduation Ceremony 2026",
    "ceremony_subtitle": "Institute for International Studies and Public Policy",
    "frame_enabled": True,
    "frame_template": "grid_6",
    "frame_theme": "iispp_ivory",
    "auto_print": False,
    "default_printer": "",
    "paper_size": "4x6",
    "copies": 1,
    "capture_mode": "canon",
    "countdown_seconds": 3,
    "share_include_originals": True,
    "cloud_sync_url": "",
}

FRAME_TEMPLATES: dict[str, dict[str, object]] = {
    "single_1": {
        "id": "single_1",
        "name": "1 Photo · Classic",
        "slots": 1,
        "cols": 1,
        "rows": 1,
        "size": (2400, 3600),
    },
    "duo_2": {
        "id": "duo_2",
        "name": "2 Photos · Duo",
        "slots": 2,
        "cols": 1,
        "rows": 2,
        "size": (2400, 3600),
    },
    "strip_4": {
        "id": "strip_4",
        "name": "4 Photos · Strip",
        "slots": 4,
        "cols": 1,
        "rows": 4,
        "size": (1800, 4800),
    },
    "grid_4": {
        "id": "grid_4",
        "name": "4 Photos · 2×2 Grid",
        "slots": 4,
        "cols": 2,
        "rows": 2,
        "size": (2400, 3600),
    },
    "grid_6": {
        "id": "grid_6",
        "name": "6 Photos · 2×3 Grid",
        "slots": 6,
        "cols": 2,
        "rows": 3,
        "size": (2400, 3600),
    },
    "wide_6": {
        "id": "wide_6",
        "name": "6 Photos · 3×2 Wide",
        "slots": 6,
        "cols": 3,
        "rows": 2,
        "size": (3600, 2400),
    },
    "grid_8": {
        "id": "grid_8",
        "name": "8 Photos · 2×4 Strip",
        "slots": 8,
        "cols": 2,
        "rows": 4,
        "size": (2400, 3600),
    },
    "wide_8": {
        "id": "wide_8",
        "name": "8 Photos · 4×2 Wide",
        "slots": 8,
        "cols": 4,
        "rows": 2,
        "size": (3600, 2400),
    },
}

FRAME_THEMES: dict[str, dict[str, object]] = {
    "iispp_ivory": {
        "id": "iispp_ivory",
        "name": "IISPP Ivory",
        "bg": (249, 247, 241),
        "outer": (122, 18, 46),
        "inner": (181, 158, 107),
        "title": (122, 18, 46),
        "name_color": (24, 24, 30),
        "meta": (92, 86, 82),
        "slot_bg": (235, 230, 220),
        "swatch": "#F9F7F1",
        "accent": "#7A122E",
    },
    "iispp_maroon": {
        "id": "iispp_maroon",
        "name": "IISPP Maroon",
        "bg": (106, 16, 40),
        "outer": (205, 179, 120),
        "inner": (166, 137, 82),
        "title": (236, 214, 162),
        "name_color": (255, 252, 246),
        "meta": (229, 207, 198),
        "slot_bg": (84, 12, 31),
        "swatch": "#6A1028",
        "accent": "#CDB378",
    },
    "midnight_navy": {
        "id": "midnight_navy",
        "name": "Midnight Gold",
        "bg": (20, 30, 48),
        "outer": (208, 178, 114),
        "inner": (110, 128, 158),
        "title": (228, 202, 144),
        "name_color": (250, 251, 255),
        "meta": (184, 194, 212),
        "slot_bg": (31, 43, 66),
        "swatch": "#141E30",
        "accent": "#D0B272",
    },
    "minimal_white": {
        "id": "minimal_white",
        "name": "Studio White",
        "bg": (255, 255, 255),
        "outer": (225, 224, 220),
        "inner": (238, 237, 233),
        "title": (28, 28, 32),
        "name_color": (20, 20, 24),
        "meta": (110, 110, 118),
        "slot_bg": (242, 242, 242),
        "swatch": "#FFFFFF",
        "accent": "#1C1C20",
    },
    "classic_black": {
        "id": "classic_black",
        "name": "Booth Black",
        "bg": (18, 18, 20),
        "outer": (80, 76, 70),
        "inner": (52, 50, 48),
        "title": (236, 228, 212),
        "name_color": (255, 255, 255),
        "meta": (168, 165, 160),
        "slot_bg": (34, 34, 38),
        "swatch": "#121214",
        "accent": "#ECE4D4",
    },
}

PAPER_SIZES: dict[str, tuple[str, tuple[int, int]]] = {
    "4x6": ("4x6", (1200, 1800)),
    "5x7": ("5x7", (1500, 2100)),
    "A4": ("A4", (1654, 2339)),
}

FONT_CANDIDATES = {
    (True, True): [
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
        "/System/Library/Fonts/Supplemental/Georgia Bold.ttf",
        "/System/Library/Fonts/Supplemental/Times New Roman Bold.ttf",
        "C:/Windows/Fonts/georgiab.ttf",
        "C:/Windows/Fonts/timesbd.ttf",
    ],
    (False, True): [
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
        "/System/Library/Fonts/Supplemental/Georgia.ttf",
        "/System/Library/Fonts/Supplemental/Times New Roman.ttf",
        "C:/Windows/Fonts/georgia.ttf",
        "C:/Windows/Fonts/times.ttf",
    ],
    (True, False): [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        "/System/Library/Fonts/HelveticaNeue.ttc",
        "C:/Windows/Fonts/arialbd.ttf",
        "C:/Windows/Fonts/segoeuib.ttf",
    ],
    (False, False): [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        "/System/Library/Fonts/Supplemental/Arial.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
        "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/segoeui.ttf",
    ],
}


@dataclass(frozen=True)
class DataPaths:
    """Resolved filesystem paths for runtime storage."""

    data_dir: Path
    db_path: Path
    originals_dir: Path
    thumbs_dir: Path
    print_dir: Path
    collages_dir: Path
    tether_dir: Path


def get_data_paths(data_dir: Path | None = None) -> DataPaths:
    """Resolve and create runtime storage directories."""
    root = Path(data_dir) if data_dir is not None else Path(
        os.environ.get("GRADBOOTH_DATA_DIR", BASE_DIR / "data")
    )
    paths = DataPaths(
        data_dir=root,
        db_path=root / "gradbooth.db",
        originals_dir=root / "originals",
        thumbs_dir=root / "thumbs",
        print_dir=root / "print",
        collages_dir=root / "collages",
        tether_dir=root / "tether",
    )
    for directory in (
        paths.data_dir,
        paths.originals_dir,
        paths.thumbs_dir,
        paths.print_dir,
        paths.collages_dir,
        paths.tether_dir,
    ):
        directory.mkdir(parents=True, exist_ok=True)
    return paths


def find_font(bold: bool = False, serif: bool = False) -> str | None:
    """Return the path to an installed TrueType font, or None if unavailable."""
    for candidate in FONT_CANDIDATES.get((bold, serif), []):
        if Path(candidate).is_file():
            return candidate
    for group in FONT_CANDIDATES.values():
        for candidate in group:
            if Path(candidate).is_file():
                return candidate
    return None
