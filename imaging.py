"""Pillow-based ceremony framing with IISPP logo and thumbnail processing."""

from __future__ import annotations

import io
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps

from config import (
    FRAME_TEMPLATES,
    FRAME_THEMES,
    LOGO_PATH,
    PAPER_SIZES,
    DataPaths,
    find_font,
)

IISPP_MAROON = (122, 18, 46)
IISPP_GOLD = (181, 158, 107)


@lru_cache(maxsize=64)
def _load_font(
    size: int, bold: bool = False, serif: bool = False
) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    font_path = find_font(bold=bold, serif=serif)
    if font_path:
        try:
            return ImageFont.truetype(font_path, size=size)
        except OSError:
            pass
    return ImageFont.load_default()


@lru_cache(maxsize=2)
def _load_logo(for_dark_bg: bool = False) -> Image.Image | None:
    if not LOGO_PATH.is_file():
        return None
    try:
        with Image.open(LOGO_PATH) as raw_logo:
            logo = raw_logo.convert("RGBA")
        if for_dark_bg:
            # Recolor right-side maroon wordmark to warm ivory; keep crest & gold wave intact.
            w, h = logo.size
            cutoff_x = int(w * 0.45)
            px = logo.load()
            for y in range(h):
                for x in range(cutoff_x, w):
                    r, g, b, a = px[x, y]
                    if a > 0 and g < 95 and r > g + 25:
                        px[x, y] = (248, 242, 228, a)
        return logo
    except OSError:
        return None


def _text_size(
    draw: ImageDraw.ImageDraw, text: str, font: ImageFont.ImageFont
) -> tuple[int, int]:
    bbox = draw.textbbox((0, 0), text, font=font)
    return bbox[2] - bbox[0], bbox[3] - bbox[1]


def _fit_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    max_width: int,
    start_size: int,
    min_size: int = 16,
    bold: bool = False,
    serif: bool = False,
) -> tuple[ImageFont.ImageFont, str]:
    size = start_size
    while size >= min_size:
        font = _load_font(size, bold=bold, serif=serif)
        w, _ = _text_size(draw, text, font)
        if w <= max_width:
            return font, text
        size -= 2

    font = _load_font(min_size, bold=bold, serif=serif)
    trimmed = text
    while len(trimmed) > 3:
        w, _ = _text_size(draw, trimmed + "...", font)
        if w <= max_width:
            return font, trimmed + "..."
        trimmed = trimmed[:-1]
    return font, trimmed


def build_print_image(
    original_img: Image.Image,
    student_name: str = "",
    student_id: str = "",
    department: str = "",
    ceremony_title: str = "IISPP Graduation Ceremony 2026",
    ceremony_subtitle: str = "Institute for International Studies and Public Policy",
    frame_enabled: bool = True,
    paper_size: str = "4x6",
) -> Image.Image:
    """Compose a print-ready PNG image matching the requested paper size."""
    img = ImageOps.exif_transpose(original_img).convert("RGB")
    _, base_dims = PAPER_SIZES.get(paper_size, PAPER_SIZES["4x6"])
    base_w, base_h = base_dims

    if img.width > img.height:
        target_w, target_h = base_h, base_w
    else:
        target_w, target_h = base_w, base_h

    if not frame_enabled:
        return ImageOps.fit(img, (target_w, target_h), method=Image.Resampling.LANCZOS)

    # Ivory archival border
    canvas = Image.new("RGB", (target_w, target_h), (249, 247, 241))
    draw = ImageDraw.Draw(canvas)

    margin_x = max(48, int(target_w * 0.055))
    margin_top = max(48, int(target_h * 0.045))
    footer_h = max(250, int(target_h * 0.22))
    photo_box_w = target_w - margin_x * 2
    photo_box_h = target_h - margin_top - footer_h

    # Outer maroon & inner antique-gold frame lines
    inset = max(22, int(min(target_w, target_h) * 0.02))
    draw.rectangle(
        [inset, inset, target_w - inset, target_h - inset],
        outline=IISPP_MAROON,
        width=4,
    )
    draw.rectangle(
        [inset + 10, inset + 10, target_w - inset - 10, target_h - inset - 10],
        outline=IISPP_GOLD,
        width=2,
    )

    fitted_photo = ImageOps.fit(
        img,
        (photo_box_w, photo_box_h),
        method=Image.Resampling.LANCZOS,
    )
    canvas.paste(fitted_photo, (margin_x, margin_top))

    # Crisp gold matte line around photo
    draw.rectangle(
        [margin_x - 2, margin_top - 2, margin_x + photo_box_w + 1, margin_top + photo_box_h + 1],
        outline=IISPP_GOLD,
        width=2,
    )

    # Footer: IISPP Logo + Ceremony Title + Graduate Info
    cx = target_w // 2
    max_text_w = target_w - margin_x * 2 - 20
    y_cursor = margin_top + photo_box_h + max(18, int(footer_h * 0.07))

    logo = _load_logo()
    if logo is not None:
        target_logo_h = max(48, int(footer_h * 0.26))
        scale = target_logo_h / logo.height
        target_logo_w = int(logo.width * scale)
        max_logo_w = int(photo_box_w * 0.55)
        if target_logo_w > max_logo_w:
            target_logo_w = max_logo_w
            target_logo_h = max(32, int(logo.height * (max_logo_w / logo.width)))
        resized_logo = logo.resize(
            (target_logo_w, target_logo_h), Image.Resampling.LANCZOS
        )
        logo_x = cx - target_logo_w // 2
        canvas.paste(resized_logo, (logo_x, y_cursor), resized_logo)
        y_cursor += target_logo_h + max(12, int(footer_h * 0.05))

    title_text = ceremony_title.strip() or "IISPP Graduation Ceremony"
    title_font, fitted_title = _fit_text(
        draw,
        title_text.upper(),
        max_text_w,
        start_size=max(22, int(target_h * 0.019)),
        min_size=14,
        bold=True,
        serif=True,
    )
    tw, th = _text_size(draw, fitted_title, title_font)
    draw.text((cx - tw // 2, y_cursor), fitted_title, fill=IISPP_MAROON, font=title_font)
    y_cursor += th + max(8, int(footer_h * 0.035))

    has_student = bool(student_name.strip() or student_id.strip())
    if has_student:
        primary_line = student_name.strip() or student_id.strip()
        name_font, fitted_name = _fit_text(
            draw,
            primary_line,
            max_text_w,
            start_size=max(28, int(target_h * 0.028)),
            min_size=18,
            bold=True,
            serif=True,
        )
        nw, nh = _text_size(draw, fitted_name, name_font)
        draw.text((cx - nw // 2, y_cursor), fitted_name, fill=(24, 24, 30), font=name_font)
        y_cursor += nh + max(6, int(footer_h * 0.03))

        meta_parts = []
        if student_name.strip() and student_id.strip():
            meta_parts.append(student_id.strip())
        if department.strip():
            meta_parts.append(department.strip())
        meta_line = "  |  ".join(meta_parts) or ceremony_subtitle.strip()
    else:
        meta_line = ceremony_subtitle.strip() or "Institute for International Studies and Public Policy"

    if meta_line:
        meta_font, fitted_meta = _fit_text(
            draw,
            meta_line,
            max_text_w,
            start_size=max(18, int(target_h * 0.015)),
            min_size=13,
            bold=False,
            serif=False,
        )
        mw, _ = _text_size(draw, fitted_meta, meta_font)
        draw.text((cx - mw // 2, y_cursor), fitted_meta, fill=(92, 86, 82), font=meta_font)

    return canvas


def process_and_save_photo(
    raw_bytes: bytes,
    photo_id: str,
    paths: DataPaths,
    student_name: str = "",
    student_id: str = "",
    department: str = "",
    ceremony_title: str = "IISPP Graduation Ceremony 2026",
    ceremony_subtitle: str = "Institute for International Studies and Public Policy",
    frame_enabled: bool = True,
    paper_size: str = "4x6",
    build_print: bool = False,
) -> dict[str, str]:
    """Decode raw image bytes and write original, thumbnail, and optional print-ready PNGs."""
    with Image.open(io.BytesIO(raw_bytes)) as opened:
        rgb = ImageOps.exif_transpose(opened).convert("RGB")

    original_filename = f"{photo_id}.png"
    thumb_filename = f"{photo_id}.png"
    print_filename = f"{photo_id}.png"

    rgb.save(paths.originals_dir / original_filename, format="PNG", compress_level=1)

    thumb = rgb.copy()
    thumb.thumbnail((480, 480), Image.Resampling.LANCZOS)
    thumb.save(paths.thumbs_dir / thumb_filename, format="PNG", compress_level=1)

    if build_print:
        print_img = build_print_image(
            rgb,
            student_name=student_name,
            student_id=student_id,
            department=department,
            ceremony_title=ceremony_title,
            ceremony_subtitle=ceremony_subtitle,
            frame_enabled=frame_enabled,
            paper_size=paper_size,
        )
        print_img.save(paths.print_dir / print_filename, format="PNG", compress_level=1)

    return {
        "original_filename": original_filename,
        "thumb_filename": thumb_filename,
        "print_filename": print_filename,
    }


def regenerate_print_file(
    photo_id: str,
    paths: DataPaths,
    student_name: str = "",
    student_id: str = "",
    department: str = "",
    ceremony_title: str = "IISPP Graduation Ceremony 2026",
    ceremony_subtitle: str = "Institute for International Studies and Public Policy",
    frame_enabled: bool = True,
    paper_size: str = "4x6",
    original_filename: str = "",
    print_filename: str = "",
) -> None:
    """Rebuild print-ready image from the saved original photo."""
    if original_filename:
        original_path = paths.originals_dir / original_filename
    else:
        png_path = paths.originals_dir / f"{photo_id}.png"
        original_path = png_path if png_path.is_file() else paths.originals_dir / f"{photo_id}.jpg"
    with Image.open(original_path) as opened:
        print_img = build_print_image(
            opened,
            student_name=student_name,
            student_id=student_id,
            department=department,
            ceremony_title=ceremony_title,
            ceremony_subtitle=ceremony_subtitle,
            frame_enabled=frame_enabled,
            paper_size=paper_size,
        )
    out_path = paths.print_dir / (print_filename or f"{photo_id}.png")
    if out_path.suffix.lower() == ".png":
        print_img.save(out_path, format="PNG", compress_level=1)
    else:
        print_img.save(out_path, format="JPEG", quality=94)


def build_collage_image(
    photos: list[Image.Image],
    template_id: str = "grid_6",
    theme_id: str = "iispp_ivory",
    student_name: str = "",
    student_id: str = "",
    department: str = "",
    ceremony_title: str = "IISPP Graduation Ceremony 2026",
    ceremony_subtitle: str = "Institute for International Studies and Public Policy",
    scale: float = 1.0,
) -> Image.Image:
    """Compose a multi-photo photobooth frame (1, 2, 4, 6, or 8 photos) with IISPP branding."""
    tpl = FRAME_TEMPLATES.get(template_id, FRAME_TEMPLATES["grid_6"])
    theme = FRAME_THEMES.get(theme_id, FRAME_THEMES["iispp_ivory"])

    base_w, base_h = tpl["size"]  # type: ignore[misc]
    target_w = max(360, int(base_w * scale))
    target_h = max(360, int(base_h * scale))
    cols = int(tpl["cols"])  # type: ignore[arg-type]
    rows = int(tpl["rows"])  # type: ignore[arg-type]
    slots = int(tpl["slots"])  # type: ignore[arg-type]

    bg = theme["bg"]  # type: ignore[assignment]
    outer_col = theme["outer"]  # type: ignore[assignment]
    inner_col = theme["inner"]  # type: ignore[assignment]
    title_col = theme["title"]  # type: ignore[assignment]
    name_col = theme["name_color"]  # type: ignore[assignment]
    meta_col = theme["meta"]  # type: ignore[assignment]
    slot_bg = theme["slot_bg"]  # type: ignore[assignment]

    canvas = Image.new("RGB", (target_w, target_h), bg)
    draw = ImageDraw.Draw(canvas)

    min_side = min(target_w, target_h)
    px_scale = min_side / 1200.0
    margin_x = max(24, int(target_w * (0.065 if cols == 1 else 0.048)))
    margin_top = max(24, int(target_h * 0.042))
    is_landscape = target_w > target_h
    footer_ratio = 0.16 if is_landscape else (0.125 if template_id == "strip_4" else 0.175)
    footer_h = max(110, int(target_h * footer_ratio))
    gap = max(10, int(min_side * (0.018 if slots >= 6 else 0.022)))

    inset = max(12, int(min_side * 0.018))
    outer_w = max(2, int(4 * px_scale))
    inner_w = max(1, int(2 * px_scale))
    draw.rectangle(
        [inset, inset, target_w - inset, target_h - inset],
        outline=outer_col,
        width=outer_w,
    )
    inner_gap = max(5, int(10 * px_scale))
    draw.rectangle(
        [inset + inner_gap, inset + inner_gap, target_w - inset - inner_gap, target_h - inset - inner_gap],
        outline=inner_col,
        width=inner_w,
    )

    grid_w = target_w - margin_x * 2
    grid_h = target_h - margin_top - footer_h
    cell_w = max(40, (grid_w - gap * (cols - 1)) // cols)
    cell_h = max(40, (grid_h - gap * (rows - 1)) // rows)
    used_w = cell_w * cols + gap * (cols - 1)
    used_h = cell_h * rows + gap * (rows - 1)
    start_x = (target_w - used_w) // 2
    start_y = margin_top + (grid_h - used_h) // 2

    normalized_photos = [
        ImageOps.exif_transpose(im).convert("RGB") for im in photos[:slots]
    ]

    for idx in range(slots):
        r = idx // cols
        c = idx % cols
        x = start_x + c * (cell_w + gap)
        y = start_y + r * (cell_h + gap)
        if idx < len(normalized_photos):
            fitted = ImageOps.fit(
                normalized_photos[idx],
                (cell_w, cell_h),
                method=Image.Resampling.LANCZOS,
            )
            canvas.paste(fitted, (x, y))
        else:
            draw.rectangle([x, y, x + cell_w, y + cell_h], fill=slot_bg)
            num_font = _load_font(max(18, int(min(cell_w, cell_h) * 0.16)), bold=True)
            label = str(idx + 1)
            lw, lh = _text_size(draw, label, num_font)
            draw.text(
                (x + (cell_w - lw) // 2, y + (cell_h - lh) // 2),
                label,
                fill=meta_col,
                font=num_font,
            )
        border_pad = max(1, int(2 * px_scale))
        draw.rectangle(
            [x - border_pad, y - border_pad, x + cell_w + border_pad - 1, y + cell_h + border_pad - 1],
            outline=inner_col,
            width=inner_w,
        )

    # Footer branding: IISPP crest + ceremony title + senior name/department
    footer_top = start_y + used_h + max(10, int(footer_h * 0.08))
    footer_avail_h = max(40, target_h - inset - inner_gap - footer_top - max(8, int(12 * px_scale)))
    cx = target_w // 2
    max_text_w = target_w - margin_x * 2 - 16

    logo_img = _load_logo(for_dark_bg=(sum(bg) < 380))

    title_text = (ceremony_title.strip() or "IISPP Graduation Ceremony").upper()
    has_student = bool(student_name.strip() or student_id.strip())
    if has_student:
        primary_line = student_name.strip() or student_id.strip()
        meta_parts = []
        if student_name.strip() and student_id.strip():
            meta_parts.append(student_id.strip())
        if department.strip():
            meta_parts.append(department.strip())
        meta_line = "  |  ".join(meta_parts) or ceremony_subtitle.strip()
    else:
        primary_line = ""
        meta_line = ceremony_subtitle.strip() or "Institute for International Studies and Public Policy"

    if is_landscape:
        # Compact horizontal footer for 3x2 and 4x2 landscape frames
        left_x = start_x
        if logo_img is not None:
            lh = max(36, int(footer_avail_h * 0.72))
            lw = int(logo_img.width * (lh / logo_img.height))
            resized_logo = logo_img.resize((lw, lh), Image.Resampling.LANCZOS)
            ly = footer_top + max(0, (footer_avail_h - lh) // 2)
            canvas.paste(resized_logo, (left_x, ly), resized_logo)
            left_x += lw + max(14, int(24 * px_scale))

        text_max_w = max(120, (start_x + used_w) - left_x)
        title_font, fitted_title = _fit_text(
            draw,
            title_text,
            text_max_w,
            start_size=max(16, int(footer_avail_h * 0.25)),
            min_size=12,
            bold=True,
            serif=True,
        )
        _, th = _text_size(draw, fitted_title, title_font)
        if primary_line:
            name_font, fitted_name = _fit_text(
                draw,
                primary_line,
                text_max_w,
                start_size=max(18, int(footer_avail_h * 0.30)),
                min_size=13,
                bold=True,
                serif=True,
            )
            _, nh = _text_size(draw, fitted_name, name_font)
        else:
            name_font, fitted_name, nh = None, "", 0

        meta_font, fitted_meta = _fit_text(
            draw,
            meta_line,
            text_max_w,
            start_size=max(13, int(footer_avail_h * 0.18)),
            min_size=11,
            bold=False,
            serif=False,
        )
        _, mh = _text_size(draw, fitted_meta, meta_font)
        line_gap = max(4, int(footer_avail_h * 0.06))
        total_text_h = th + (nh + line_gap if fitted_name else 0) + (mh + line_gap if fitted_meta else 0)
        ty = footer_top + max(0, (footer_avail_h - total_text_h) // 2)
        draw.text((left_x, ty), fitted_title, fill=title_col, font=title_font)
        ty += th + line_gap
        if fitted_name and name_font is not None:
            draw.text((left_x, ty), fitted_name, fill=name_col, font=name_font)
            ty += nh + line_gap
        if fitted_meta:
            draw.text((left_x, ty), fitted_meta, fill=meta_col, font=meta_font)
    else:
        # Centered archival footer for portrait frames & vertical booth strips
        y_cursor = footer_top
        if logo_img is not None:
            lh = max(32, int(footer_avail_h * 0.30))
            lw = int(logo_img.width * (lh / logo_img.height))
            max_lw = int(used_w * 0.45)
            if lw > max_lw:
                lw = max_lw
                lh = max(24, int(logo_img.height * (lw / logo_img.width)))
            resized_logo = logo_img.resize((lw, lh), Image.Resampling.LANCZOS)
            canvas.paste(resized_logo, (cx - lw // 2, y_cursor), resized_logo)
            y_cursor += lh + max(8, int(footer_avail_h * 0.06))

        title_font, fitted_title = _fit_text(
            draw,
            title_text,
            max_text_w,
            start_size=max(15, int(footer_avail_h * 0.145)),
            min_size=11,
            bold=True,
            serif=True,
        )
        tw, th = _text_size(draw, fitted_title, title_font)
        draw.text((cx - tw // 2, y_cursor), fitted_title, fill=title_col, font=title_font)
        y_cursor += th + max(6, int(footer_avail_h * 0.045))

        if primary_line:
            name_font, fitted_name = _fit_text(
                draw,
                primary_line,
                max_text_w,
                start_size=max(18, int(footer_avail_h * 0.19)),
                min_size=13,
                bold=True,
                serif=True,
            )
            nw, nh = _text_size(draw, fitted_name, name_font)
            draw.text((cx - nw // 2, y_cursor), fitted_name, fill=name_col, font=name_font)
            y_cursor += nh + max(5, int(footer_avail_h * 0.035))

        if meta_line:
            meta_font, fitted_meta = _fit_text(
                draw,
                meta_line,
                max_text_w,
                start_size=max(12, int(footer_avail_h * 0.115)),
                min_size=10,
                bold=False,
                serif=False,
            )
            mw, _ = _text_size(draw, fitted_meta, meta_font)
            draw.text((cx - mw // 2, y_cursor), fitted_meta, fill=meta_col, font=meta_font)

    return canvas


def save_session_collage(
    session_id: str,
    photo_paths: list[Path],
    paths: DataPaths,
    template_id: str = "grid_6",
    theme_id: str = "iispp_ivory",
    student_name: str = "",
    student_id: str = "",
    department: str = "",
    ceremony_title: str = "IISPP Graduation Ceremony 2026",
    ceremony_subtitle: str = "Institute for International Studies and Public Policy",
) -> str:
    """Render and persist the high-resolution PNG collage for a session."""
    opened_images: list[Image.Image] = []
    try:
        for p in photo_paths:
            if p.is_file():
                with Image.open(p) as im:
                    opened_images.append(im.copy())
        collage = build_collage_image(
            photos=opened_images,
            template_id=template_id,
            theme_id=theme_id,
            student_name=student_name,
            student_id=student_id,
            department=department,
            ceremony_title=ceremony_title,
            ceremony_subtitle=ceremony_subtitle,
            scale=1.0,
        )
        filename = f"{session_id}.png"
        collage.save(paths.collages_dir / filename, format="PNG", compress_level=1)
        return filename
    finally:
        for im in opened_images:
            im.close()
