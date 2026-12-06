"""Zero-dependency SVG QR code generator backed by system libqrencode."""

from __future__ import annotations

import ctypes
import ctypes.util


class _QRcode(ctypes.Structure):
    _fields_ = [
        ("version", ctypes.c_int),
        ("width", ctypes.c_int),
        ("data", ctypes.POINTER(ctypes.c_ubyte)),
    ]


_LIB: ctypes.CDLL | None = None


def _get_lib() -> ctypes.CDLL:
    global _LIB
    if _LIB is not None:
        return _LIB
    candidates = [
        "libqrencode.so.4",
        "libqrencode.so.3",
        "libqrencode.so",
        ctypes.util.find_library("qrencode"),
        "/opt/homebrew/lib/libqrencode.dylib",
        "/usr/local/lib/libqrencode.dylib",
        "/opt/homebrew/opt/qrencode/lib/libqrencode.dylib",
        "/usr/local/opt/qrencode/lib/libqrencode.dylib",
        "libqrencode.4.dylib",
        "libqrencode.dylib",
    ]
    for name in candidates:
        if not name:
            continue
        try:
            lib = ctypes.CDLL(name)
            lib.QRcode_encodeString.argtypes = [
                ctypes.c_char_p,
                ctypes.c_int,
                ctypes.c_int,
                ctypes.c_int,
                ctypes.c_int,
            ]
            lib.QRcode_encodeString.restype = ctypes.POINTER(_QRcode)
            lib.QRcode_free.argtypes = [ctypes.POINTER(_QRcode)]
            _LIB = lib
            return lib
        except OSError:
            continue
    raise RuntimeError("libqrencode is not installed on this system.")


def _render_matrix_svg(rows: list[list[bool]], quiet_zone: int = 3) -> bytes:
    width = len(rows)
    rects: list[str] = []
    for y, row in enumerate(rows):
        x = 0
        while x < width:
            if row[x]:
                run_start = x
                while x < width and row[x]:
                    x += 1
                rects.append(
                    f'<rect x="{run_start + quiet_zone}" y="{y + quiet_zone}" '
                    f'width="{x - run_start}" height="1"/>'
                )
            else:
                x += 1
    total = width + quiet_zone * 2
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {total} {total}" '
        f'shape-rendering="crispEdges">'
        f'<rect width="{total}" height="{total}" fill="#ffffff"/>'
        f'<g fill="#111114">{"".join(rects)}</g>'
        f"</svg>"
    )
    return svg.encode("utf-8")


def render_qr_svg(text: str, quiet_zone: int = 3) -> bytes:
    """Encode text into a crisp monochrome SVG QR code."""
    cleaned = text.strip()
    if not cleaned:
        raise ValueError("QR text cannot be empty.")

    try:
        lib = _get_lib()
    except RuntimeError:
        lib = None

    if lib is not None:
        # version=0 (auto), level=1 (QR_ECLEVEL_M), hint=2 (QR_MODE_8), casesensitive=1
        qr_ptr = lib.QRcode_encodeString(cleaned.encode("utf-8"), 0, 1, 2, 1)
        if not qr_ptr:
            raise RuntimeError("Failed to encode QR code.")
        try:
            width = qr_ptr.contents.width
            data = qr_ptr.contents.data
            matrix = [
                [bool(data[y * width + x] & 1) for x in range(width)]
                for y in range(width)
            ]
            return _render_matrix_svg(matrix, quiet_zone=quiet_zone)
        finally:
            lib.QRcode_free(qr_ptr)

    try:
        import qrcode  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError(
            "QR generator unavailable. Install libqrencode or pip install qrcode."
        ) from exc

    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=1,
        border=0,
    )
    qr.add_data(cleaned)
    qr.make(fit=True)
    return _render_matrix_svg(qr.get_matrix(), quiet_zone=quiet_zone)
