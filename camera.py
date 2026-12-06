"""Canon USB camera control via direct libgphoto2 (simultaneous Live View + physical & PC shutter)."""

from __future__ import annotations

import ctypes
import ctypes.util
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable, Iterator

JPEG_EXTS = {".jpg", ".jpeg"}
RAW_EXTS = {".cr2", ".cr3", ".crw", ".raw", ".dng"}

# libgphoto2 enum constants (stable across libgphoto2 2.5.x)
GP_OK = 0
GP_CAPTURE_IMAGE = 0
GP_FILE_TYPE_NORMAL = 1
GP_EVENT_UNKNOWN = 0
GP_EVENT_TIMEOUT = 1
GP_EVENT_FILE_ADDED = 2
GP_EVENT_FOLDER_ADDED = 3
GP_EVENT_CAPTURE_COMPLETE = 4
GP_EVENT_FILE_CHANGED = 5
GP_WIDGET_TEXT = 2
GP_WIDGET_RANGE = 3
GP_WIDGET_TOGGLE = 4
GP_WIDGET_RADIO = 5
GP_WIDGET_MENU = 6


class _CameraFilePath(ctypes.Structure):
    _fields_ = [
        ("name", ctypes.c_char * 128),
        ("folder", ctypes.c_char * 1024),
    ]


class _LibGPhoto2:
    """Minimal ctypes binding to system libgphoto2.so.6 for persistent camera control."""

    def __init__(self) -> None:
        gp_candidates = [ctypes.util.find_library("gphoto2")]
        if sys.platform == "darwin":
            gp_candidates.extend(
                [
                    "/opt/homebrew/lib/libgphoto2.dylib",
                    "/usr/local/lib/libgphoto2.dylib",
                    "/opt/homebrew/opt/libgphoto2/lib/libgphoto2.dylib",
                    "/usr/local/opt/libgphoto2/lib/libgphoto2.dylib",
                    "libgphoto2.6.dylib",
                    "libgphoto2.dylib",
                ]
            )
        else:
            gp_candidates.extend(["libgphoto2.so.6", "libgphoto2.so"])

        self.gp = None
        for candidate in gp_candidates:
            if not candidate:
                continue
            try:
                self.gp = ctypes.CDLL(candidate)
                break
            except OSError:
                continue
        if self.gp is None:
            raise OSError("libgphoto2 not found")

        libc_name = ctypes.util.find_library("c") or (
            "libSystem.B.dylib" if sys.platform == "darwin" else "libc.so.6"
        )
        self.libc = ctypes.CDLL(libc_name)
        self.libc.free.argtypes = [ctypes.c_void_p]
        self.libc.free.restype = None

        gp = self.gp
        gp.gp_context_new.argtypes = []
        gp.gp_context_new.restype = ctypes.c_void_p
        gp.gp_context_unref.argtypes = [ctypes.c_void_p]
        gp.gp_context_unref.restype = None

        gp.gp_camera_new.argtypes = [ctypes.POINTER(ctypes.c_void_p)]
        gp.gp_camera_new.restype = ctypes.c_int
        gp.gp_camera_init.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        gp.gp_camera_init.restype = ctypes.c_int
        gp.gp_camera_exit.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        gp.gp_camera_exit.restype = ctypes.c_int
        gp.gp_camera_free.argtypes = [ctypes.c_void_p]
        gp.gp_camera_free.restype = ctypes.c_int

        gp.gp_port_info_list_new.argtypes = [ctypes.POINTER(ctypes.c_void_p)]
        gp.gp_port_info_list_new.restype = ctypes.c_int
        gp.gp_port_info_list_load.argtypes = [ctypes.c_void_p]
        gp.gp_port_info_list_load.restype = ctypes.c_int
        gp.gp_port_info_list_lookup_path.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
        gp.gp_port_info_list_lookup_path.restype = ctypes.c_int
        gp.gp_port_info_list_get_info.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.POINTER(ctypes.c_void_p),
        ]
        gp.gp_port_info_list_get_info.restype = ctypes.c_int
        gp.gp_port_info_list_free.argtypes = [ctypes.c_void_p]
        gp.gp_port_info_list_free.restype = ctypes.c_int
        gp.gp_camera_set_port_info.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        gp.gp_camera_set_port_info.restype = ctypes.c_int

        gp.gp_camera_get_single_config.argtypes = [
            ctypes.c_void_p,
            ctypes.c_char_p,
            ctypes.POINTER(ctypes.c_void_p),
            ctypes.c_void_p,
        ]
        gp.gp_camera_get_single_config.restype = ctypes.c_int
        gp.gp_camera_set_single_config.argtypes = [
            ctypes.c_void_p,
            ctypes.c_char_p,
            ctypes.c_void_p,
            ctypes.c_void_p,
        ]
        gp.gp_camera_set_single_config.restype = ctypes.c_int
        gp.gp_widget_get_type.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int)]
        gp.gp_widget_get_type.restype = ctypes.c_int
        gp.gp_widget_set_value.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        gp.gp_widget_set_value.restype = ctypes.c_int
        gp.gp_widget_free.argtypes = [ctypes.c_void_p]
        gp.gp_widget_free.restype = ctypes.c_int

        gp.gp_file_new.argtypes = [ctypes.POINTER(ctypes.c_void_p)]
        gp.gp_file_new.restype = ctypes.c_int
        gp.gp_file_free.argtypes = [ctypes.c_void_p]
        gp.gp_file_free.restype = ctypes.c_int
        gp.gp_file_get_data_and_size.argtypes = [
            ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_void_p),
            ctypes.POINTER(ctypes.c_ulong),
        ]
        gp.gp_file_get_data_and_size.restype = ctypes.c_int

        gp.gp_camera_capture_preview.argtypes = [
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_void_p,
        ]
        gp.gp_camera_capture_preview.restype = ctypes.c_int
        gp.gp_camera_capture.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.POINTER(_CameraFilePath),
            ctypes.c_void_p,
        ]
        gp.gp_camera_capture.restype = ctypes.c_int
        gp.gp_camera_wait_for_event.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.POINTER(ctypes.c_int),
            ctypes.POINTER(ctypes.c_void_p),
            ctypes.c_void_p,
        ]
        gp.gp_camera_wait_for_event.restype = ctypes.c_int
        gp.gp_camera_file_get.argtypes = [
            ctypes.c_void_p,
            ctypes.c_char_p,
            ctypes.c_char_p,
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_void_p,
        ]
        gp.gp_camera_file_get.restype = ctypes.c_int
        gp.gp_list_new.argtypes = [ctypes.POINTER(ctypes.c_void_p)]
        gp.gp_list_new.restype = ctypes.c_int
        gp.gp_list_free.argtypes = [ctypes.c_void_p]
        gp.gp_list_free.restype = ctypes.c_int
        gp.gp_list_count.argtypes = [ctypes.c_void_p]
        gp.gp_list_count.restype = ctypes.c_int
        gp.gp_list_get_name.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.POINTER(ctypes.c_char_p),
        ]
        gp.gp_list_get_name.restype = ctypes.c_int
        gp.gp_camera_folder_list_folders.argtypes = [
            ctypes.c_void_p,
            ctypes.c_char_p,
            ctypes.c_void_p,
            ctypes.c_void_p,
        ]
        gp.gp_camera_folder_list_folders.restype = ctypes.c_int
        gp.gp_camera_folder_list_files.argtypes = [
            ctypes.c_void_p,
            ctypes.c_char_p,
            ctypes.c_void_p,
            ctypes.c_void_p,
        ]
        gp.gp_camera_folder_list_files.restype = ctypes.c_int
        gp.gp_result_as_string.argtypes = [ctypes.c_int]
        gp.gp_result_as_string.restype = ctypes.c_char_p

    def err_str(self, rc: int) -> str:
        raw = self.gp.gp_result_as_string(rc)
        return raw.decode("utf-8", errors="replace") if raw else f"libgphoto2 error {rc}"

    def read_file_bytes(self, gp_file: ctypes.c_void_p) -> bytes:
        data_ptr = ctypes.c_void_p()
        size = ctypes.c_ulong(0)
        rc = self.gp.gp_file_get_data_and_size(gp_file, ctypes.byref(data_ptr), ctypes.byref(size))
        if rc < GP_OK or not data_ptr.value or size.value == 0:
            return b""
        return ctypes.string_at(data_ptr.value, size.value)

    def set_config(self, cam: ctypes.c_void_p, ctx: ctypes.c_void_p, name: str, value: str | int) -> bool:
        widget = ctypes.c_void_p()
        rc = self.gp.gp_camera_get_single_config(cam, name.encode("utf-8"), ctypes.byref(widget), ctx)
        if rc < GP_OK or not widget.value:
            return False
        try:
            wtype = ctypes.c_int(0)
            self.gp.gp_widget_get_type(widget, ctypes.byref(wtype))
            if wtype.value == GP_WIDGET_TOGGLE:
                c_val = ctypes.c_int(int(value))
                rc = self.gp.gp_widget_set_value(widget, ctypes.byref(c_val))
            elif wtype.value in (GP_WIDGET_RADIO, GP_WIDGET_MENU, GP_WIDGET_TEXT):
                c_str = ctypes.c_char_p(str(value).encode("utf-8"))
                rc = self.gp.gp_widget_set_value(widget, c_str)
            else:
                return False
            if rc < GP_OK:
                return False
            rc = self.gp.gp_camera_set_single_config(cam, name.encode("utf-8"), widget, ctx)
            return rc >= GP_OK
        finally:
            self.gp.gp_widget_free(widget)


_GP_LIB: _LibGPhoto2 | None = None


def _get_gphoto_lib() -> _LibGPhoto2 | None:
    global _GP_LIB
    if _GP_LIB is not None:
        return _GP_LIB
    try:
        _GP_LIB = _LibGPhoto2()
        return _GP_LIB
    except OSError:
        return None


def parse_auto_detect(stdout: str) -> list[dict[str, str]]:
    """Parse `gphoto2 --auto-detect` table into [{model, port}] entries."""
    cameras: list[dict[str, str]] = []
    past_sep = False
    for line in stdout.splitlines():
        stripped = line.strip()
        if stripped.startswith("---"):
            past_sep = True
            continue
        if not past_sep or not stripped:
            continue
        parts = line.rsplit(None, 1)
        if len(parts) == 2 and ":" in parts[1]:
            cameras.append({"model": parts[0].strip(), "port": parts[1].strip()})
        else:
            cameras.append({"model": stripped, "port": "usb"})
    return cameras


def short_camera_label(model: str) -> str:
    """Shorten gphoto2 model strings (e.g. 'Canon EOS M50' -> 'Canon M50')."""
    cleaned = re.sub(r"\s+", " ", model.strip())
    cleaned = re.sub(r"^Canon\s+EOS\s+", "Canon ", cleaned, flags=re.IGNORECASE)
    return cleaned or "Canon USB"


def _find_gphoto2() -> str | None:
    """Locate the gphoto2 CLI binary on Linux or macOS Homebrew paths."""
    found = shutil.which("gphoto2")
    if found:
        return found
    for candidate in ("/opt/homebrew/bin/gphoto2", "/usr/local/bin/gphoto2"):
        path = Path(candidate)
        if path.is_file() and os.access(path, os.X_OK):
            return str(path)
    return None


def _release_usb_lock() -> bool:
    """Release OS USB camera auto-mounts so libgphoto2 can claim the camera."""
    if sys.platform == "darwin":
        killall_bin = shutil.which("killall")
        if not killall_bin:
            return False
        released = False
        for proc_name in ("PTPCamera", "ptpcamerad"):
            try:
                proc = subprocess.run(
                    [killall_bin, proc_name],
                    capture_output=True,
                    text=True,
                    timeout=2,
                    check=False,
                )
                if proc.returncode == 0:
                    released = True
            except (subprocess.TimeoutExpired, OSError):
                continue
        return released

    gio_bin = shutil.which("gio")
    if not gio_bin:
        return False
    try:
        proc = subprocess.run(
            [gio_bin, "mount", "-s", "gphoto2"],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
        return proc.returncode == 0
    except (subprocess.TimeoutExpired, OSError):
        return False


def _port_slug(port: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", port).strip("_") or "usb"


class CameraController:
    """Manages Canon USB detection, simultaneous Live View + physical/PC shutter capture, and tether."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._tethers: dict[str, dict[str, object]] = {}
        self._tether_error = ""

        # Persistent libgphoto2 live + shutter-event session state
        self._gp_lock = threading.Lock()
        self._live_cond = threading.Condition()
        self._cam_ptr: ctypes.c_void_p | None = None
        self._ctx_ptr: ctypes.c_void_p | None = None
        self._session_port = ""
        self._session_model = ""
        self._session_thread: threading.Thread | None = None
        self._session_stop = threading.Event()
        self._live_frame = b""
        self._live_seq = 0
        self._live_clients = 0
        self._live_error = ""
        self._evf_active = False
        self._seen_camera_files: set[tuple[str, str]] = set()
        self._on_shutter_photo: Callable[[bytes, str], None] | None = None
        # ponytail: single worker keeps shutter shots ordered while unblocking live view
        self._shutter_pool = ThreadPoolExecutor(max_workers=1)

        # Cross-platform folder watcher (e.g. Canon EOS Utility / Image Capture drop folder)
        self._folder_watch_lock = threading.Lock()
        self._folder_watch_dir: Path | None = None
        self._folder_watch_stop = threading.Event()
        self._folder_watch_thread: threading.Thread | None = None
        self._folder_watch_seen: set[str] = set()
        self._folder_watch_error = ""

    def set_shutter_callback(self, callback: Callable[[bytes, str], None] | None) -> None:
        """Register callback invoked whenever the camera's physical shutter saves a JPEG."""
        self._on_shutter_photo = callback

    def _detect_unlocked(self, gphoto2_bin: str) -> tuple[list[dict[str, str]], str]:
        try:
            proc = subprocess.run(
                [gphoto2_bin, "--auto-detect"],
                capture_output=True,
                text=True,
                timeout=4,
                check=False,
            )
            return parse_auto_detect(proc.stdout or ""), ""
        except subprocess.TimeoutExpired:
            return [], "Camera detection timed out. Reconnect USB or close competing apps."
        except OSError as exc:
            return [], f"Failed to run gphoto2: {exc}"

    def get_status(self) -> dict[str, object]:
        """Return gphoto2 availability, detected cameras (M50, 77D, etc.), and live/tether state."""
        with self._folder_watch_lock:
            fw_running = (
                self._folder_watch_thread is not None
                and self._folder_watch_thread.is_alive()
            )
            fw_dir = str(self._folder_watch_dir) if fw_running and self._folder_watch_dir else ""
            fw_err = self._folder_watch_error

        gphoto2_bin = _find_gphoto2()
        if not gphoto2_bin:
            if sys.platform == "darwin":
                install_cmd = "brew install gphoto2"
                hint = f"Install gphoto2 ({install_cmd}) for Canon USB, or use Webcam / Watch folder / Upload."
            elif sys.platform.startswith("win"):
                hint = "Use Webcam (Canon EOS Webcam Utility), Watch folder (Canon EOS Utility), or Upload."
            else:
                hint = "Install gphoto2 (sudo apt install gphoto2) for Canon USB, or use Webcam / Watch folder / Upload."
            if fw_running:
                hint = f"Watching folder {fw_dir} for new camera photos."
            return {
                "gphoto2_installed": False,
                "connected": False,
                "cameras": [],
                "tether_running": False,
                "tether_ports": [],
                "tether_error": self._tether_error,
                "live_running": False,
                "live_port": "",
                "shutter_watch_active": fw_running,
                "folder_watch_running": fw_running,
                "folder_watch_dir": fw_dir,
                "folder_watch_error": fw_err,
                "hint": hint,
            }

        with self._lock:
            cameras, hint = self._detect_unlocked(gphoto2_bin)
            active_tethers = {
                port: info
                for port, info in self._tethers.items()
                if info.get("running")
            }

        known_ports = {c["port"] for c in cameras}
        for port, info in active_tethers.items():
            if port not in known_ports:
                cameras.append({"model": str(info.get("model", "Canon USB")), "port": port})

        for cam in cameras:
            cam["label"] = short_camera_label(cam["model"])
            cam["tethered"] = cam["port"] in active_tethers

        tether_running = len(active_tethers) > 0
        session_alive = bool(
            self._session_thread is not None
            and self._session_thread.is_alive()
            and self._cam_ptr is not None
        )

        # Auto-start persistent camera session when a Canon camera is plugged in
        # so pressing the physical shutter works immediately even before live view opens.
        if (
            cameras
            and not tether_running
            and not session_alive
            and self._on_shutter_photo is not None
            and _get_gphoto_lib() is not None
        ):
            self._ensure_persistent_session(cameras[0]["port"], cameras[0]["model"])
            session_alive = bool(
                self._session_thread is not None
                and self._session_thread.is_alive()
                and self._cam_ptr is not None
            )

        if tether_running:
            names = ", ".join(
                short_camera_label(str(info.get("model", port)))
                for port, info in active_tethers.items()
            )
            hint = f"Tether active on {names}. Press the camera shutter to capture."
        elif fw_running:
            hint = f"Watching folder {fw_dir} for new camera photos."
        elif not cameras and not hint:
            hint = "Connect Canon M50 or 77D over USB and power it on."

        return {
            "gphoto2_installed": True,
            "connected": len(cameras) > 0,
            "cameras": cameras,
            "tether_running": tether_running,
            "tether_ports": sorted(active_tethers.keys()),
            "tether_error": self._tether_error,
            "live_running": session_alive and self._live_clients > 0,
            "live_port": self._session_port if session_alive else "",
            "shutter_watch_active": session_alive or tether_running or fw_running,
            "folder_watch_running": fw_running,
            "folder_watch_dir": fw_dir,
            "folder_watch_error": fw_err,
            "hint": hint,
        }

    # ------------------------------------------------------------------
    # Persistent libgphoto2 Session (Simultaneous Live View + Shutter + PC Capture)
    # ------------------------------------------------------------------
    def _open_camera_handle(self, lib: _LibGPhoto2, port: str) -> tuple[ctypes.c_void_p | None, ctypes.c_void_p | None, str]:
        for attempt in range(2):
            ctx = lib.gp.gp_context_new()
            cam = ctypes.c_void_p()
            rc = lib.gp.gp_camera_new(ctypes.byref(cam))
            if rc < GP_OK:
                lib.gp.gp_context_unref(ctx)
                return None, None, lib.err_str(rc)

            if port and port != "usb":
                plist = ctypes.c_void_p()
                if lib.gp.gp_port_info_list_new(ctypes.byref(plist)) >= GP_OK:
                    try:
                        lib.gp.gp_port_info_list_load(plist)
                        idx = lib.gp.gp_port_info_list_lookup_path(plist, port.encode("utf-8"))
                        if idx >= 0:
                            pinfo = ctypes.c_void_p()
                            if lib.gp.gp_port_info_list_get_info(plist, idx, ctypes.byref(pinfo)) >= GP_OK:
                                lib.gp.gp_camera_set_port_info(cam, pinfo)
                    finally:
                        lib.gp.gp_port_info_list_free(plist)

            rc = lib.gp.gp_camera_init(cam, ctx)
            if rc >= GP_OK:
                # Save photos on SD card too, so physical shutter stays enabled and backed up.
                lib.set_config(cam, ctx, "capturetarget", "Memory card")
                return cam, ctx, ""

            err = lib.err_str(rc)
            lib.gp.gp_camera_free(cam)
            lib.gp.gp_context_unref(ctx)
            if attempt == 0 and _release_usb_lock():
                time.sleep(0.35)
                continue
            return None, None, err
        return None, None, "Could not open Canon USB camera."

    def _close_camera_handle(self) -> None:
        lib = _get_gphoto_lib()
        with self._gp_lock:
            cam = self._cam_ptr
            ctx = self._ctx_ptr
            self._cam_ptr = None
            self._ctx_ptr = None
            self._evf_active = False
            if lib is not None and cam is not None and ctx is not None:
                try:
                    lib.gp.gp_camera_exit(cam, ctx)
                except Exception:
                    pass
                try:
                    lib.gp.gp_camera_free(cam)
                except Exception:
                    pass
                try:
                    lib.gp.gp_context_unref(ctx)
                except Exception:
                    pass

    def _enable_dual_evf_unlocked(self, lib: _LibGPhoto2, cam: ctypes.c_void_p, ctx: ctypes.c_void_p) -> None:
        """Keep both the camera's rear LCD and the booth screen showing Live View simultaneously."""
        lib.set_config(cam, ctx, "viewfinder", 1)
        lib.set_config(cam, ctx, "output", "TFT + PC")
        self._evf_active = True

    def _list_camera_dir_unlocked(
        self,
        lib: _LibGPhoto2,
        cam: ctypes.c_void_p,
        ctx: ctypes.c_void_p,
        folder: str,
        files: bool = True,
    ) -> list[str]:
        """List subfolder or file names inside a camera directory."""
        gp_list = ctypes.c_void_p()
        if lib.gp.gp_list_new(ctypes.byref(gp_list)) < GP_OK or not gp_list.value:
            return []
        try:
            fn = (
                lib.gp.gp_camera_folder_list_files
                if files
                else lib.gp.gp_camera_folder_list_folders
            )
            rc = fn(cam, folder.encode("utf-8"), gp_list, ctx)
            if rc < GP_OK:
                return []
            count = lib.gp.gp_list_count(gp_list)
            names: list[str] = []
            for idx in range(max(0, count)):
                name_ptr = ctypes.c_char_p()
                if lib.gp.gp_list_get_name(gp_list, idx, ctypes.byref(name_ptr)) >= GP_OK and name_ptr.value:
                    names.append(name_ptr.value.decode("utf-8", errors="replace"))
            return names
        finally:
            lib.gp.gp_list_free(gp_list)

    def _list_dcim_jpegs_unlocked(
        self, lib: _LibGPhoto2, cam: ctypes.c_void_p, ctx: ctypes.c_void_p
    ) -> list[tuple[str, str]]:
        """Enumerate JPEG files inside camera storage DCIM subfolders."""
        results: list[tuple[str, str]] = []
        dcim_roots: list[str] = []
        root_folders = self._list_camera_dir_unlocked(lib, cam, ctx, "/", files=False)
        for rf in root_folders:
            if rf.upper() == "DCIM":
                dcim_roots.append("/DCIM")
            else:
                store_path = f"/{rf}".replace("//", "/")
                subfolders = self._list_camera_dir_unlocked(lib, cam, ctx, store_path, files=False)
                for sf in subfolders:
                    if sf.upper() == "DCIM":
                        dcim_roots.append(f"{store_path.rstrip('/')}/{sf}")

        for dcim_path in dcim_roots:
            cam_folders = self._list_camera_dir_unlocked(lib, cam, ctx, dcim_path, files=False)
            for cf in sorted(cam_folders):
                full_folder = f"{dcim_path.rstrip('/')}/{cf}"
                for fname in sorted(
                    self._list_camera_dir_unlocked(lib, cam, ctx, full_folder, files=True)
                ):
                    if Path(fname).suffix.lower() in JPEG_EXTS:
                        results.append((full_folder, fname))
        return results

    def _scan_new_dcim_jpegs_unlocked(
        self, lib: _LibGPhoto2, cam: ctypes.c_void_p, ctx: ctypes.c_void_p
    ) -> list[tuple[str, str, bytes]]:
        """Download any unseen JPEGs in DCIM (fallback if FILE_ADDED event was missed)."""
        captured: list[tuple[str, str, bytes]] = []
        for folder, name in self._list_dcim_jpegs_unlocked(lib, cam, ctx):
            key = (folder, name)
            if key in self._seen_camera_files:
                continue
            raw = self._download_camera_file_unlocked(lib, cam, ctx, folder, name)
            if raw:
                self._seen_camera_files.add(key)
                if len(self._seen_camera_files) > 1000:
                    self._seen_camera_files.clear()
                captured.append((folder, name, raw))
        return captured

    @staticmethod
    def _is_virtual_ram_path(folder: str, name: str) -> bool:
        """Return True for Canon Internal RAM virtual paths reused across shots (e.g. /capt0000.jpg)."""
        return folder.strip() == "/" or name.lower().startswith("capt")

    def _download_camera_file_unlocked(
        self, lib: _LibGPhoto2, cam: ctypes.c_void_p, ctx: ctypes.c_void_p, folder: str, name: str
    ) -> bytes:
        last_err = ""
        for attempt in range(5):
            gp_file = ctypes.c_void_p()
            rc = lib.gp.gp_file_new(ctypes.byref(gp_file))
            if rc < GP_OK:
                last_err = lib.err_str(rc)
                break
            try:
                rc = lib.gp.gp_camera_file_get(
                    cam,
                    folder.encode("utf-8"),
                    name.encode("utf-8"),
                    GP_FILE_TYPE_NORMAL,
                    gp_file,
                    ctx,
                )
                if rc >= GP_OK:
                    data = lib.read_file_bytes(gp_file)
                    if data:
                        return data
                    last_err = "empty file payload"
                else:
                    last_err = lib.err_str(rc)
            finally:
                lib.gp.gp_file_free(gp_file)
            if attempt < 4:
                time.sleep(0.15)
        if last_err:
            print(
                f"[GradBooth] Failed to download {folder}/{name} from camera: {last_err}",
                file=sys.stderr,
            )
        return b""

    def _drain_camera_events_unlocked(
        self,
        lib: _LibGPhoto2,
        cam: ctypes.c_void_p,
        ctx: ctypes.c_void_p,
        timeout_ms: int = 15,
        max_events: int = 256,
        fallback_scan: bool = False,
    ) -> list[tuple[str, str, bytes]]:
        """Poll camera events and download any newly captured JPEGs from physical shutter presses."""
        captured: list[tuple[str, str, bytes]] = []
        saw_capture_complete = False
        for _ in range(max_events):
            ev_type = ctypes.c_int(GP_EVENT_UNKNOWN)
            ev_data = ctypes.c_void_p()
            rc = lib.gp.gp_camera_wait_for_event(
                cam, timeout_ms, ctypes.byref(ev_type), ctypes.byref(ev_data), ctx
            )
            if rc < GP_OK:
                break
            try:
                if ev_type.value == GP_EVENT_TIMEOUT:
                    break
                if ev_type.value == GP_EVENT_CAPTURE_COMPLETE:
                    saw_capture_complete = True
                elif ev_type.value in (GP_EVENT_FILE_ADDED, GP_EVENT_FILE_CHANGED) and ev_data.value:
                    fp = ctypes.cast(ev_data, ctypes.POINTER(_CameraFilePath)).contents
                    folder = fp.folder.decode("utf-8", errors="replace")
                    name = fp.name.decode("utf-8", errors="replace")
                    is_ram = self._is_virtual_ram_path(folder, name)
                    key = (folder, name)
                    if not is_ram and key in self._seen_camera_files:
                        continue
                    ext = Path(name).suffix.lower()
                    if ext in JPEG_EXTS:
                        raw = self._download_camera_file_unlocked(lib, cam, ctx, folder, name)
                        if raw:
                            if not is_ram:
                                self._seen_camera_files.add(key)
                                if len(self._seen_camera_files) > 1000:
                                    self._seen_camera_files.clear()
                            captured.append((folder, name, raw))
            finally:
                if ev_data.value:
                    lib.libc.free(ev_data)
            timeout_ms = 2

        if (saw_capture_complete or fallback_scan) and not captured:
            captured.extend(self._scan_new_dcim_jpegs_unlocked(lib, cam, ctx))
        return captured

    def _emit_shutter_photos(self, items: list[tuple[str, str, bytes]], model: str) -> None:
        cb = self._on_shutter_photo
        if not cb or not items:
            return
        label = short_camera_label(model) if model else "Canon USB"

        def _deliver(raw: bytes) -> None:
            try:
                cb(raw, f"{label} (Shutter)")
            except Exception as exc:
                print(f"[GradBooth] Shutter callback failed: {exc}", file=sys.stderr)

        for _, _, raw_bytes in items:
            self._shutter_pool.submit(_deliver, raw_bytes)

    def _ensure_persistent_session(self, port: str, model: str) -> tuple[bool, str]:
        lib = _get_gphoto_lib()
        if lib is None:
            return False, "libgphoto2 shared library is not available."

        with self._live_cond:
            if (
                self._session_thread is not None
                and self._session_thread.is_alive()
                and self._cam_ptr is not None
                and self._session_port == port
            ):
                return True, ""

        # Switching ports or recovering from stale session
        self.stop_live_view()

        cam, ctx, err = self._open_camera_handle(lib, port)
        if cam is None or ctx is None:
            return False, err or "Could not open Canon USB camera."

        stop_ev = threading.Event()
        with self._gp_lock:
            self._cam_ptr = cam
            self._ctx_ptr = ctx
            self._evf_active = False
            # Snapshot existing DCIM JPEGs so pre-existing SD card photos are never imported
            try:
                self._seen_camera_files.update(self._list_dcim_jpegs_unlocked(lib, cam, ctx))
            except Exception:
                pass

        with self._live_cond:
            self._session_stop = stop_ev
            self._session_port = port
            self._session_model = model
            self._live_frame = b""
            self._live_seq = 0
            self._live_error = ""
            thread = threading.Thread(
                target=self._camera_session_loop,
                args=(lib, stop_ev, model),
                daemon=True,
            )
            self._session_thread = thread
            thread.start()
        return True, ""

    def _camera_session_loop(
        self,
        lib: _LibGPhoto2,
        stop_ev: threading.Event,
        model: str,
    ) -> None:
        consecutive_errors = 0
        preview_busy_streak = 0
        last_dcim_scan = time.monotonic()
        try:
            while not stop_ev.is_set():
                want_live = self._live_clients > 0
                shutter_photos: list[tuple[str, str, bytes]] = []
                frame_bytes = b""

                with self._gp_lock:
                    cam = self._cam_ptr
                    ctx = self._ctx_ptr
                    if cam is None or ctx is None:
                        break

                    if want_live:
                        if not self._evf_active:
                            self._enable_dual_evf_unlocked(lib, cam, ctx)
                        gp_file = ctypes.c_void_p()
                        preview_ok = False
                        if lib.gp.gp_file_new(ctypes.byref(gp_file)) >= GP_OK:
                            try:
                                rc = lib.gp.gp_camera_capture_preview(cam, gp_file, ctx)
                                if rc >= GP_OK:
                                    frame_bytes = lib.read_file_bytes(gp_file)
                                    consecutive_errors = 0
                                    preview_ok = True
                                else:
                                    consecutive_errors += 1
                            finally:
                                lib.gp.gp_file_free(gp_file)

                        if preview_ok:
                            need_scan = preview_busy_streak >= 2
                            preview_busy_streak = 0
                            shutter_photos = self._drain_camera_events_unlocked(
                                lib, cam, ctx, timeout_ms=15, max_events=256, fallback_scan=need_scan
                            )
                        else:
                            preview_busy_streak += 1
                            # Physical shutter / AF busy: give camera time to finish exposing & writing
                            shutter_photos = self._drain_camera_events_unlocked(
                                lib, cam, ctx, timeout_ms=250, max_events=256, fallback_scan=False
                            )

                        if shutter_photos:
                            consecutive_errors = 0
                            preview_busy_streak = 0
                            # Re-assert TFT + PC after physical shutter finishes exposing
                            self._evf_active = False
                    else:
                        now = time.monotonic()
                        need_scan = (now - last_dcim_scan) >= 1.5
                        # No live view clients open: keep listening for physical shutter presses!
                        shutter_photos = self._drain_camera_events_unlocked(
                            lib, cam, ctx, timeout_ms=150, max_events=256, fallback_scan=need_scan
                        )
                        if need_scan:
                            last_dcim_scan = time.monotonic()
                        if shutter_photos:
                            consecutive_errors = 0

                if frame_bytes:
                    with self._live_cond:
                        self._live_frame = frame_bytes
                        self._live_seq += 1
                        self._live_cond.notify_all()

                if shutter_photos:
                    self._emit_shutter_photos(shutter_photos, model)

                if want_live:
                    if consecutive_errors >= 40:
                        with self._live_cond:
                            self._live_error = "Camera disconnected or stopped responding."
                            self._live_cond.notify_all()
                        break
                    time.sleep(0.08 if consecutive_errors > 0 else 0.015)
                else:
                    time.sleep(0.02)
        finally:
            self._close_camera_handle()
            with self._live_cond:
                if not stop_ev.is_set() and not self._live_error:
                    self._live_error = "Canon camera session ended."
                self._session_port = ""
                self._live_cond.notify_all()

    def start_live_view(self, port: str = "") -> tuple[bool, str]:
        """Ensure persistent Canon session is running and streaming TFT + PC Live View."""
        gphoto2_bin = _find_gphoto2()
        if not gphoto2_bin:
            return False, "gphoto2 is not installed."

        port = port.strip()
        with self._lock:
            if port and port in self._tethers and self._tethers[port].get("running"):
                return False, "Live view is unavailable while Tether Watch is active."
            if not port and any(info.get("running") for info in self._tethers.values()):
                return False, "Live view is unavailable while Tether Watch is active."

            cameras, detect_err = self._detect_unlocked(gphoto2_bin)
            if not cameras:
                _release_usb_lock()
                cameras, detect_err = self._detect_unlocked(gphoto2_bin)
            if not cameras:
                return False, detect_err or "No Canon camera detected over USB."

            chosen_model = ""
            if port and port != "usb":
                matched = [c for c in cameras if c["port"] == port]
                if not matched:
                    return False, f"Camera port {port} not found."
                chosen_model = matched[0]["model"]
            else:
                port = cameras[0]["port"]
                chosen_model = cameras[0]["model"]

        ok, err = self._ensure_persistent_session(port, chosen_model)
        if not ok:
            return False, err

        with self._live_cond:
            self._live_clients += 1
            start_seq = self._live_seq
            deadline = time.monotonic() + 5.0
            while (
                self._live_seq == start_seq
                and not self._live_error
                and not self._session_stop.is_set()
                and self._cam_ptr is not None
            ):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                self._live_cond.wait(timeout=remaining)

            if self._live_seq > start_seq or self._live_frame:
                return True, ""
            self._live_clients = max(0, self._live_clients - 1)
            return False, self._live_error or "Canon live view timed out."

    def stop_live_view(self) -> bool:
        """Stop the persistent Canon camera session and release USB cleanly."""
        with self._live_cond:
            thread = self._session_thread
            stop_ev = self._session_stop
            was_running = thread is not None and thread.is_alive()
            stop_ev.set()
            self._session_thread = None
            self._session_port = ""
            self._live_cond.notify_all()

        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=3.0)
        self._close_camera_handle()
        return was_running

    def iter_live_frames(self, port: str = "") -> Iterator[bytes]:
        """Yield JPEG frames from the persistent Canon live view stream."""
        ok, err = self.start_live_view(port=port)
        if not ok:
            raise RuntimeError(err)

        last_seq = 0
        try:
            while True:
                with self._live_cond:
                    if self._live_seq == last_seq:
                        if self._cam_ptr is None or self._session_stop.is_set():
                            break
                        self._live_cond.wait(timeout=5.0)
                    if self._live_seq == last_seq:
                        break
                    last_seq = self._live_seq
                    frame = self._live_frame
                if frame:
                    yield frame
        finally:
            with self._live_cond:
                self._live_clients = max(0, self._live_clients - 1)

    def capture_canon(self, dest_path: Path, port: str = "") -> tuple[bool, str, str]:
        """Trigger Canon shutter from PC via the active libgphoto2 handle (keeping SD backup & live view)."""
        port = port.strip()
        with self._lock:
            if port and port in self._tethers and self._tethers[port].get("running"):
                return (
                    False,
                    "This camera is in Tether Watch. Press its shutter or stop Tether first.",
                    "",
                )
            if not port and any(info.get("running") for info in self._tethers.values()):
                return (
                    False,
                    "Tether Watch is active. Press the camera shutter or stop Tether first.",
                    "",
                )

        # Fast path: capture directly on the already-open persistent libgphoto2 handle!
        lib = _get_gphoto_lib()
        if lib is not None:
            with self._gp_lock:
                use_persistent = (
                    self._cam_ptr is not None
                    and self._ctx_ptr is not None
                    and (not port or port == "usb" or port == self._session_port)
                )
                if use_persistent:
                    cam = self._cam_ptr
                    ctx = self._ctx_ptr
                    assert cam is not None and ctx is not None
                    cpath = _CameraFilePath()
                    rc = lib.gp.gp_camera_capture(cam, GP_CAPTURE_IMAGE, ctypes.byref(cpath), ctx)
                    if rc >= GP_OK:
                        folder = cpath.folder.decode("utf-8", errors="replace")
                        name = cpath.name.decode("utf-8", errors="replace")
                        self._seen_camera_files.add((folder, name))
                        ext = Path(name).suffix.lower()
                        raw = b""
                        saw_raw = ext in RAW_EXTS
                        if ext in JPEG_EXTS:
                            raw = self._download_camera_file_unlocked(lib, cam, ctx, folder, name)
                        else:
                            # RAW+JPEG mode: wait briefly for companion JPEG event
                            deadline = time.monotonic() + 3.0
                            while time.monotonic() < deadline and not raw:
                                ev_items = self._drain_camera_events_unlocked(
                                    lib, cam, ctx, timeout_ms=250
                                )
                                for _, _, ev_raw in ev_items:
                                    raw = ev_raw
                                    break
                        # Drain residual events so the same shot isn't re-emitted as shutter event
                        self._drain_camera_events_unlocked(lib, cam, ctx, timeout_ms=30)
                        self._evf_active = False
                        if raw:
                            dest_path.parent.mkdir(parents=True, exist_ok=True)
                            dest_path.write_bytes(raw)
                            label = short_camera_label(self._session_model) if self._session_model else "Canon USB"
                            return True, "", label
                        if saw_raw:
                            return (
                                False,
                                "Camera saved RAW only (CR2/CR3). Set Canon image quality to JPEG or RAW+JPEG.",
                                "",
                            )

        # Fallback path: gphoto2 CLI subprocess
        gphoto2_bin = _find_gphoto2()
        if not gphoto2_bin:
            install_cmd = (
                "brew install gphoto2"
                if sys.platform == "darwin"
                else "sudo apt install gphoto2"
            )
            return False, f"gphoto2 is not installed. Run: {install_cmd}", ""

        if self.stop_live_view():
            time.sleep(0.15)

        with self._lock:
            cameras, _ = self._detect_unlocked(gphoto2_bin)
            chosen_model = ""
            if port:
                for cam in cameras:
                    if cam["port"] == port:
                        chosen_model = cam["model"]
                        break
            elif cameras:
                port = cameras[0]["port"]
                chosen_model = cameras[0]["model"]

            stem = dest_path.with_suffix("")
            pattern = f"{stem}.%C"
            cmd = [
                gphoto2_bin,
                "--capture-image-and-download",
                "--keep",
                "--force-overwrite",
                "--filename",
                pattern,
            ]
            if port and port != "usb":
                cmd[1:1] = ["--port", port]

            proc = self._run_capture_cmd(cmd)
            if proc is None:
                return False, "Canon capture timed out. Check camera battery, lens AF, and USB cable.", ""

            err_text = (proc.stderr or proc.stdout or "").strip()
            if proc.returncode != 0 and "Could not claim the USB device" in err_text:
                if _release_usb_lock():
                    time.sleep(0.3)
                    proc = self._run_capture_cmd(cmd)
                    if proc is None:
                        return False, "Canon capture timed out after releasing USB lock.", ""
                    err_text = (proc.stderr or proc.stdout or "").strip()

        downloaded = sorted(dest_path.parent.glob(f"{stem.name}.*"))
        jpg_file: Path | None = None
        saw_raw = False
        for item in downloaded:
            ext = item.suffix.lower()
            if ext in JPEG_EXTS and jpg_file is None:
                jpg_file = item
            elif ext in RAW_EXTS:
                saw_raw = True

        if jpg_file is not None:
            if jpg_file != dest_path:
                jpg_file.replace(dest_path)
            for item in downloaded:
                if item != dest_path:
                    item.unlink(missing_ok=True)
            label = short_camera_label(chosen_model) if chosen_model else "Canon USB"
            return True, "", label

        for item in downloaded:
            item.unlink(missing_ok=True)

        if saw_raw:
            return (
                False,
                "Camera saved RAW only (CR2/CR3). Set Canon image quality to JPEG or RAW+JPEG.",
                "",
            )

        err = err_text or "Unknown gphoto2 error"
        if "Could not claim the USB device" in err:
            unlock_hint = (
                "killall PTPCamera ptpcamerad"
                if sys.platform == "darwin"
                else "gio mount -s gphoto2 or pkill -f gvfs-gphoto2"
            )
            err += f" (Run: {unlock_hint})"
        return False, err, ""

    @staticmethod
    def _run_capture_cmd(cmd: list[str]) -> subprocess.CompletedProcess[str] | None:
        try:
            return subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=20,
                check=False,
            )
        except (subprocess.TimeoutExpired, OSError):
            return None

    def start_tether(
        self,
        tether_dir: Path,
        on_new_file: Callable[[Path, str], None],
        port: str = "",
    ) -> tuple[bool, str]:
        """Start tethered capture on one camera port or all connected Canon cameras."""
        gphoto2_bin = _find_gphoto2()
        if not gphoto2_bin:
            return False, "gphoto2 is not installed."

        port = port.strip()
        if self.stop_live_view():
            time.sleep(0.15)

        with self._lock:
            cameras, detect_err = self._detect_unlocked(gphoto2_bin)
            if not cameras:
                _release_usb_lock()
                cameras, detect_err = self._detect_unlocked(gphoto2_bin)
            if not cameras:
                return False, detect_err or "No Canon camera detected over USB."

            if port and port != "all":
                targets = [c for c in cameras if c["port"] == port]
                if not targets:
                    return False, f"Camera port {port} not found. Refresh devices and try again."
            else:
                targets = cameras

            tether_dir.mkdir(parents=True, exist_ok=True)
            self._tether_error = ""
            started_any = False

            for cam in targets:
                cam_port = cam["port"]
                cam_model = cam["model"]
                if cam_port in self._tethers and self._tethers[cam_port].get("running"):
                    started_any = True
                    continue

                cam_dir = tether_dir / _port_slug(cam_port)
                cam_dir.mkdir(parents=True, exist_ok=True)
                pattern = str(cam_dir / "tether_%Y%m%d_%H%M%S_%n.%C")
                cmd = [
                    gphoto2_bin,
                    "--wait-event-and-download",
                    "--keep",
                    "--force-overwrite",
                    "--filename",
                    pattern,
                ]
                if cam_port != "usb":
                    cmd[1:1] = ["--port", cam_port]

                _release_usb_lock()
                try:
                    proc = subprocess.Popen(
                        cmd,
                        stdout=subprocess.PIPE,
                        stderr=subprocess.PIPE,
                        text=True,
                    )
                except OSError as exc:
                    self._tether_error = str(exc)
                    continue

                stop_ev = threading.Event()
                entry: dict[str, object] = {
                    "proc": proc,
                    "stop": stop_ev,
                    "model": cam_model,
                    "running": True,
                }
                self._tethers[cam_port] = entry
                started_any = True

                thread = threading.Thread(
                    target=self._watch_camera_dir,
                    args=(cam_port, cam_dir, cam_model, proc, stop_ev, entry, on_new_file),
                    daemon=True,
                )
                entry["thread"] = thread
                thread.start()

            if not started_any:
                return False, self._tether_error or "Could not start tether."
            return True, ""

    def _watch_camera_dir(
        self,
        cam_port: str,
        cam_dir: Path,
        cam_model: str,
        proc: subprocess.Popen[str],
        stop_ev: threading.Event,
        entry: dict[str, object],
        on_new_file: Callable[[Path, str], None],
    ) -> None:
        seen: set[Path] = set()
        label = short_camera_label(cam_model)
        try:
            while not stop_ev.is_set():
                if proc.poll() is not None:
                    stderr_out = proc.stderr.read().strip() if proc.stderr else ""
                    if not stop_ev.is_set():
                        self._tether_error = stderr_out or f"Tether exited on {label}."
                    break

                for candidate in sorted(cam_dir.iterdir()):
                    if candidate in seen or not candidate.is_file():
                        continue
                    ext = candidate.suffix.lower()
                    if ext not in JPEG_EXTS and ext not in RAW_EXTS:
                        continue
                    size1 = candidate.stat().st_size
                    time.sleep(0.15)
                    if not candidate.exists():
                        continue
                    size2 = candidate.stat().st_size
                    if size2 > 0 and size1 == size2:
                        seen.add(candidate)
                        if ext in RAW_EXTS:
                            candidate.unlink(missing_ok=True)
                            continue
                        try:
                            on_new_file(candidate, label)
                        finally:
                            candidate.unlink(missing_ok=True)
                time.sleep(0.25)
        finally:
            entry["running"] = False

    def stop_tether(self) -> None:
        """Stop all active tethered capture processes cleanly."""
        with self._lock:
            entries = list(self._tethers.values())
            self._tethers.clear()

        for entry in entries:
            stop_ev = entry.get("stop")
            if isinstance(stop_ev, threading.Event):
                stop_ev.set()
            proc = entry.get("proc")
            if isinstance(proc, subprocess.Popen) and proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
            thread = entry.get("thread")
            if isinstance(thread, threading.Thread) and thread.is_alive():
                thread.join(timeout=2)
            entry["running"] = False

    # ------------------------------------------------------------------
    # Cross-Platform Folder Watcher (Canon EOS Utility / Image Capture)
    # ------------------------------------------------------------------
    def start_folder_watch(
        self,
        watch_dir: Path,
        on_new_photo: Callable[[bytes, str], None],
    ) -> tuple[bool, str]:
        """Watch a local directory for new camera JPEGs/PNGs without deleting them."""
        resolved = Path(watch_dir).expanduser()
        if not resolved.is_dir():
            return False, f"Folder does not exist: {resolved}"

        self.stop_folder_watch()
        existing: set[str] = set()
        watch_exts = JPEG_EXTS | {".png"}
        try:
            for item in resolved.iterdir():
                if item.is_file() and item.suffix.lower() in watch_exts:
                    existing.add(item.name)
        except OSError as exc:
            return False, f"Cannot read folder {resolved}: {exc}"

        stop_ev = threading.Event()
        with self._folder_watch_lock:
            self._folder_watch_dir = resolved
            self._folder_watch_seen = existing
            self._folder_watch_stop = stop_ev
            self._folder_watch_error = ""
            thread = threading.Thread(
                target=self._folder_watch_loop,
                args=(resolved, stop_ev, on_new_photo),
                daemon=True,
            )
            self._folder_watch_thread = thread
            thread.start()
        return True, ""

    def _folder_watch_loop(
        self,
        watch_dir: Path,
        stop_ev: threading.Event,
        on_new_photo: Callable[[bytes, str], None],
    ) -> None:
        watch_exts = JPEG_EXTS | {".png"}
        while not stop_ev.is_set():
            try:
                candidates = sorted(watch_dir.iterdir(), key=lambda p: p.name)
            except OSError as exc:
                with self._folder_watch_lock:
                    self._folder_watch_error = str(exc)
                break

            for candidate in candidates:
                if stop_ev.is_set():
                    break
                if not candidate.is_file() or candidate.suffix.lower() not in watch_exts:
                    continue
                with self._folder_watch_lock:
                    if candidate.name in self._folder_watch_seen:
                        continue
                try:
                    size1 = candidate.stat().st_size
                    if size1 <= 0:
                        continue
                    time.sleep(0.15)
                    if not candidate.exists():
                        continue
                    size2 = candidate.stat().st_size
                    if size2 <= 0 or size1 != size2:
                        continue
                    raw = candidate.read_bytes()
                except OSError:
                    continue
                if not raw:
                    continue
                with self._folder_watch_lock:
                    self._folder_watch_seen.add(candidate.name)
                try:
                    on_new_photo(raw, "Camera Folder")
                except Exception as exc:
                    print(f"[GradBooth] Folder watch callback failed: {exc}", file=sys.stderr)
            stop_ev.wait(0.35)

    def stop_folder_watch(self) -> None:
        """Stop the local folder watcher cleanly."""
        with self._folder_watch_lock:
            stop_ev = self._folder_watch_stop
            thread = self._folder_watch_thread
            stop_ev.set()
            self._folder_watch_thread = None
            self._folder_watch_dir = None

        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=2.0)
