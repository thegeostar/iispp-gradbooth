"""Direct Google Drive uploader (rclone OAuth primary + Apps Script fallback)."""

from __future__ import annotations

import base64
import io
import json
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path
from typing import Any

import requests
from PIL import Image, ImageOps

DEFAULT_DRIVE_FOLDER_ID = "1kwv2WlUzd9XuS1pSTGbAPFhB-vaS4QGg"
RCLONE_REMOTE = "gradbooth_drive"

_AUTH_LOCK = threading.Lock()
_AUTH_PROC: subprocess.Popen[str] | None = None
_AUTH_URL: str = ""
_AUTH_ERROR: str = ""

_GS_FILE = Path(__file__).resolve().parent / "google_drive_apps_script.gs"
APPS_SCRIPT_SOURCE = _GS_FILE.read_text(encoding="utf-8") if _GS_FILE.is_file() else ""


@lru_cache(maxsize=1)
def find_rclone() -> str | None:
    """Locate the rclone binary in PATH, ~/.local/bin, or Homebrew paths."""
    found = shutil.which("rclone")
    if found:
        return found
    for candidate in (
        Path.home() / ".local" / "bin" / "rclone",
        Path("/opt/homebrew/bin/rclone"),
        Path("/usr/local/bin/rclone"),
    ):
        if candidate.is_file():
            return str(candidate)
    return None


def is_rclone_drive_connected() -> bool:
    """Return True when rclone has an authorized gradbooth_drive remote."""
    rclone_bin = find_rclone()
    if not rclone_bin:
        return False
    try:
        proc = subprocess.run(
            [rclone_bin, "config", "dump"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if proc.returncode != 0:
            return False
        data = json.loads(proc.stdout or "{}")
        remote = data.get(RCLONE_REMOTE)
        return isinstance(remote, dict) and bool(remote.get("token"))
    except (subprocess.TimeoutExpired, OSError, ValueError):
        return False


def get_drive_status(webapp_url: str = "", folder_id: str = "") -> dict[str, Any]:
    """Return current Google Drive connection state for status bar & Settings."""
    fid = folder_id.strip() or DEFAULT_DRIVE_FOLDER_ID
    rclone_bin = find_rclone()
    rclone_ok = is_rclone_drive_connected()
    script_ok = bool(webapp_url.strip())
    mode = "rclone" if rclone_ok else ("apps_script" if script_ok else "none")
    with _AUTH_LOCK:
        authorizing = _AUTH_PROC is not None and _AUTH_PROC.poll() is None
        auth_url = _AUTH_URL if authorizing else ""
        auth_error = _AUTH_ERROR if not rclone_ok else ""
    return {
        "configured": rclone_ok or script_ok,
        "connected": rclone_ok or script_ok,
        "mode": mode,
        "rclone_installed": bool(rclone_bin),
        "folder_id": fid,
        "folder_url": f"https://drive.google.com/drive/folders/{fid}",
        "authorizing": authorizing,
        "auth_url": auth_url,
        "auth_error": auth_error,
    }


def start_rclone_connect(folder_id: str = "") -> dict[str, Any]:
    """Launch rclone Google Drive OAuth flow so the user signs in with one click."""
    global _AUTH_PROC, _AUTH_URL, _AUTH_ERROR
    rclone_bin = find_rclone()
    if not rclone_bin:
        return {"ok": False, "error": "rclone is not installed."}

    fid = folder_id.strip() or DEFAULT_DRIVE_FOLDER_ID
    with _AUTH_LOCK:
        if _AUTH_PROC is not None and _AUTH_PROC.poll() is None:
            _AUTH_PROC.terminate()
            try:
                _AUTH_PROC.wait(timeout=2)
            except subprocess.TimeoutExpired:
                _AUTH_PROC.kill()
        _AUTH_PROC = None
        _AUTH_URL = ""
        _AUTH_ERROR = ""

    cmd = [
        rclone_bin,
        "config",
        "create",
        RCLONE_REMOTE,
        "drive",
        "scope=drive",
        f"root_folder_id={fid}",
        "config_is_local=true",
    ]
    try:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
    except OSError as exc:
        return {"ok": False, "error": f"Could not launch rclone sign-in: {exc}"}

    url_found = threading.Event()

    def _watch_auth() -> None:
        global _AUTH_URL, _AUTH_ERROR
        lines: list[str] = []
        try:
            assert proc.stdout is not None
            for line in proc.stdout:
                lines.append(line.strip())
                m = re.search(r"(https?://127\.0\.0\.1:\d+/auth\S*)", line)
                if m:
                    with _AUTH_LOCK:
                        _AUTH_URL = m.group(1)
                    url_found.set()
            rc = proc.wait(timeout=10)
            if rc != 0 and not is_rclone_drive_connected():
                with _AUTH_LOCK:
                    _AUTH_ERROR = " ".join(lines[-3:]) or f"Sign-in exited with code {rc}"
        except Exception as exc:
            with _AUTH_LOCK:
                _AUTH_ERROR = str(exc)
        finally:
            url_found.set()

    with _AUTH_LOCK:
        _AUTH_PROC = proc

    threading.Thread(target=_watch_auth, daemon=True).start()
    url_found.wait(timeout=4.0)

    with _AUTH_LOCK:
        auth_url = _AUTH_URL
        err = _AUTH_ERROR
    if err and not auth_url:
        return {"ok": False, "error": err}
    return {
        "ok": True,
        "auth_url": auth_url,
        "connected": is_rclone_drive_connected(),
    }


def get_lan_ip() -> str:
    """Detect the machine's local Wi-Fi/Ethernet IP address."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        if ip and not ip.startswith("127."):
            return ip
    except OSError:
        pass
    finally:
        sock.close()
    return "127.0.0.1"


def test_drive_connection(
    webapp_url: str = "", folder_id: str = "", passcode: str = ""
) -> dict[str, Any]:
    """Verify Google Drive upload access via explicit Apps Script Web App or rclone."""
    fid = folder_id.strip() or DEFAULT_DRIVE_FOLDER_ID
    url = webapp_url.strip()

    if url:
        try:
            resp = requests.post(
                url,
                json={"action": "ping", "folder_id": fid, "passcode": passcode},
                allow_redirects=True,
                timeout=20,
            )
            data = resp.json()
            if resp.ok and data.get("ok"):
                return {
                    "ok": True,
                    "mode": "apps_script",
                    "folder_name": data.get("folder_name", "Google Drive"),
                    "folder_url": data.get("folder_url", ""),
                    "sync_supported": bool(data.get("sync_supported", False)),
                    "passcode_required": bool(data.get("passcode_required", False)),
                }
            return {
                "ok": False,
                "auth_required": bool(data.get("auth_required", False)),
                "error": data.get("error") or f"HTTP {resp.status_code}",
            }
        except requests.RequestException as exc:
            return {"ok": False, "error": f"Network error contacting Google Drive bridge: {exc}"}
        except ValueError:
            return {
                "ok": False,
                "error": "Bridge did not return JSON. Make sure Web App access is set to 'Anyone'.",
            }

    if is_rclone_drive_connected():
        rclone_bin = find_rclone()
        assert rclone_bin is not None
        remote = f"{RCLONE_REMOTE},root_folder_id={fid}:"
        try:
            proc = subprocess.run(
                [rclone_bin, "lsjson", "--max-depth", "1", remote],
                capture_output=True,
                text=True,
                timeout=20,
                check=False,
            )
            if proc.returncode == 0:
                return {
                    "ok": True,
                    "mode": "rclone",
                    "folder_name": "gradbooth",
                    "folder_url": f"https://drive.google.com/drive/folders/{fid}",
                }
            return {
                "ok": False,
                "error": (proc.stderr or proc.stdout or "rclone Drive test failed").strip(),
            }
        except (subprocess.TimeoutExpired, OSError) as exc:
            return {"ok": False, "error": f"Google Drive check failed: {exc}"}

    return {
        "ok": False,
        "error": "Google Drive is not connected yet. Paste an Apps Script Web App URL or click 'Connect Google Drive'.",
    }


def _drive_view_url_from_link(link: str) -> str:
    m = re.search(r"[?&]id=([^&]+)|/d/([^/?#]+)", link)
    fid = (m.group(1) or m.group(2)) if m else ""
    if fid:
        return f"https://drive.google.com/file/d/{fid}/view?usp=sharing"
    return link if link.startswith("http") else ""


def _upload_via_rclone(
    collage_path: Path,
    collage_filename: str,
    folder_id: str,
    session_folder: str = "",
    extra_files: list[tuple[str, Path]] | None = None,
) -> dict[str, Any]:
    rclone_bin = find_rclone()
    if not rclone_bin:
        return {"ok": False, "error": "rclone binary not found."}

    fid = folder_id.strip() or DEFAULT_DRIVE_FOLDER_ID
    remote_root = f"{RCLONE_REMOTE},root_folder_id={fid}:"

    try:
        if extra_files:
            sub = session_folder.strip() or collage_path.stem
            dest_collage = f"{remote_root}{sub}/{collage_filename}"
            proc = subprocess.run(
                [rclone_bin, "copyto", str(collage_path), dest_collage],
                capture_output=True,
                text=True,
                timeout=45,
                check=False,
            )
            if proc.returncode != 0:
                return {"ok": False, "error": (proc.stderr or proc.stdout).strip() or "Upload failed."}
            to_upload = [(fname, path) for fname, path in extra_files if path.is_file()]
            if to_upload:
                with ThreadPoolExecutor(max_workers=4) as pool:
                    list(
                        pool.map(
                            lambda item: subprocess.run(
                                [rclone_bin, "copyto", str(item[1]), f"{remote_root}{sub}/{item[0]}"],
                                capture_output=True,
                                text=True,
                                timeout=45,
                                check=False,
                            ),
                            to_upload,
                        )
                    )
            link_proc = subprocess.run(
                [rclone_bin, "link", f"{remote_root}{sub}"],
                capture_output=True,
                text=True,
                timeout=20,
                check=False,
            )
            folder_url = (link_proc.stdout or "").strip()
            if link_proc.returncode == 0 and folder_url.startswith("http"):
                return {
                    "ok": True,
                    "url": folder_url,
                    "file_url": "",
                    "folder_url": folder_url,
                }
            return {
                "ok": False,
                "error": (link_proc.stderr or "Uploaded files, but failed to generate Drive link.").strip(),
            }

        # Single framed collage uploaded directly into the gradbooth Drive folder
        dest = f"{remote_root}{collage_filename}"
        proc = subprocess.run(
            [rclone_bin, "copyto", str(collage_path), dest],
            capture_output=True,
            text=True,
            timeout=45,
            check=False,
        )
        if proc.returncode != 0:
            return {"ok": False, "error": (proc.stderr or proc.stdout).strip() or "Drive upload failed."}

        link_proc = subprocess.run(
            [rclone_bin, "link", dest],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
        rclone_link = (link_proc.stdout or "").strip()
        final_url = _drive_view_url_from_link(rclone_link)
        if not final_url:
            return {
                "ok": False,
                "error": (link_proc.stderr or "Uploaded to Drive, but could not retrieve share link.").strip(),
            }
        return {
            "ok": True,
            "url": final_url,
            "file_url": final_url,
            "folder_url": "",
        }
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "Google Drive upload timed out. Check internet connection."}
    except OSError as exc:
        return {"ok": False, "error": f"Failed running rclone: {exc}"}


def _mime_for_path(path: Path) -> str:
    return "image/png" if path.suffix.lower() == ".png" else "image/jpeg"


def upload_session_to_drive(
    webapp_url: str,
    collage_path: Path,
    collage_filename: str,
    folder_id: str = "",
    session_folder: str = "",
    extra_files: list[tuple[str, Path]] | None = None,
    passcode: str = "",
) -> dict[str, Any]:
    """Upload finished collage (and optional originals) directly to Google Drive."""
    fid = folder_id.strip() or DEFAULT_DRIVE_FOLDER_ID
    url = webapp_url.strip()

    if not url and is_rclone_drive_connected():
        return _upload_via_rclone(
            collage_path=collage_path,
            collage_filename=collage_filename,
            folder_id=fid,
            session_folder=session_folder,
            extra_files=extra_files,
        )

    if not url:
        return {
            "ok": False,
            "error": "Google Drive is not connected. Open Settings and click 'Connect Google Drive' once.",
        }

    files_payload: list[dict[str, str]] = [
        {
            "filename": collage_filename,
            "mime_type": _mime_for_path(collage_path),
            "data_base64": base64.b64encode(collage_path.read_bytes()).decode("ascii"),
        }
    ]
    for fname, path in extra_files or []:
        if path.is_file():
            files_payload.append(
                {
                    "filename": fname,
                    "mime_type": _mime_for_path(path),
                    "data_base64": base64.b64encode(path.read_bytes()).decode("ascii"),
                }
            )

    payload: dict[str, Any] = {
        "action": "upload",
        "folder_id": fid,
        "passcode": passcode,
        "session_folder": session_folder.strip() if extra_files else "",
        "files": files_payload,
    }

    try:
        resp = requests.post(url, json=payload, allow_redirects=True, timeout=60)
        data = resp.json()
        if resp.ok and data.get("ok"):
            return {
                "ok": True,
                "url": str(data.get("url") or data.get("file_url") or ""),
                "file_url": str(data.get("file_url") or ""),
                "folder_url": str(data.get("folder_url") or ""),
            }
        return {"ok": False, "error": str(data.get("error") or f"HTTP {resp.status_code}")}
    except requests.RequestException as exc:
        return {"ok": False, "error": f"Google Drive upload failed: {exc}"}
    except ValueError:
        return {
            "ok": False,
            "error": "Google Drive bridge returned non-JSON. Verify deployment access is 'Anyone'.",
        }


def _encode_jpeg_for_sync(path: Path, max_dim: int = 1920, quality: int = 86) -> str:
    """Resize and JPEG-encode an image for fast private team sync."""
    with Image.open(path) as im:
        rgb = ImageOps.exif_transpose(im).convert("RGB")
        if max(rgb.width, rgb.height) > max_dim:
            rgb.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        rgb.save(buf, format="JPEG", quality=quality, optimize=True)
        return base64.b64encode(buf.getvalue()).decode("ascii")


def _post_sync_action(webapp_url: str, payload: dict[str, Any]) -> dict[str, Any]:
    url = webapp_url.strip()
    if not url:
        return {"ok": False, "error": "No Drive Web App URL configured."}
    try:
        resp = requests.post(url, json=payload, allow_redirects=True, timeout=45)
        data = resp.json()
        return data if isinstance(data, dict) else {"ok": False, "error": "Invalid JSON response"}
    except Exception as exc:
        print(f"[GradBooth] Team sync failed: {exc}", file=sys.stderr)
        return {"ok": False, "error": str(exc)}


def sync_push_photo_to_drive(
    webapp_url: str,
    folder_id: str,
    passcode: str,
    session: dict[str, Any],
    photo: dict[str, Any],
    original_path: Path,
    thumb_path: Path,
) -> dict[str, Any]:
    """Push a newly captured photo privately to the shared Drive sync index."""
    if not webapp_url.strip() or not original_path.is_file():
        return {"ok": False}
    orig_b64 = _encode_jpeg_for_sync(original_path, max_dim=1920, quality=86)
    thumb_b64 = (
        _encode_jpeg_for_sync(thumb_path, max_dim=480, quality=82)
        if thumb_path.is_file()
        else _encode_jpeg_for_sync(original_path, max_dim=480, quality=82)
    )
    return _post_sync_action(
        webapp_url,
        {
            "action": "sync_push_photo",
            "folder_id": folder_id.strip() or DEFAULT_DRIVE_FOLDER_ID,
            "passcode": passcode,
            "session": {
                "id": session["id"],
                "session_number": session.get("session_number", 1),
                "label": session.get("label", ""),
                "student_id": session.get("student_id", ""),
                "student_name": session.get("student_name", ""),
                "department": session.get("department", ""),
                "status": session.get("status", "shooting"),
                "frame_template": session.get("frame_template", "grid_6"),
                "frame_theme": session.get("frame_theme", "iispp_ivory"),
                "selected_photo_ids": session.get("selected_photo_ids", []),
                "created_at": session.get("created_at", ""),
            },
            "photo": {
                "id": photo["id"],
                "session_id": session["id"],
                "student_id": photo.get("student_id", ""),
                "student_name": photo.get("student_name", ""),
                "department": photo.get("department", ""),
                "source": photo.get("source", "upload"),
                "original_filename": photo.get("original_filename", ""),
                "thumb_filename": photo.get("thumb_filename", ""),
                "print_filename": photo.get("print_filename", ""),
                "created_at": photo.get("created_at", ""),
            },
            "original_mime": "image/jpeg",
            "original_base64": orig_b64,
            "thumb_mime": "image/jpeg",
            "thumb_base64": thumb_b64,
        },
    )


def sync_push_session_to_drive(
    webapp_url: str,
    folder_id: str,
    passcode: str,
    session: dict[str, Any],
    collage_path: Path | None = None,
) -> dict[str, Any]:
    """Push session metadata (and optional private collage copy) to the Drive sync index."""
    if not webapp_url.strip():
        return {"ok": False}
    payload: dict[str, Any] = {
        "action": "sync_push_session",
        "folder_id": folder_id.strip() or DEFAULT_DRIVE_FOLDER_ID,
        "passcode": passcode,
        "session": {
            "id": session["id"],
            "session_number": session.get("session_number", 1),
            "label": session.get("label", ""),
            "student_id": session.get("student_id", ""),
            "student_name": session.get("student_name", ""),
            "department": session.get("department", ""),
            "status": session.get("status", "shooting"),
            "frame_template": session.get("frame_template", "grid_6"),
            "frame_theme": session.get("frame_theme", "iispp_ivory"),
            "selected_photo_ids": session.get("selected_photo_ids", []),
            "collage_filename": session.get("collage_filename", ""),
            "drive_url": session.get("drive_url", ""),
            "drive_folder_url": session.get("drive_folder_url", ""),
            "created_at": session.get("created_at", ""),
        },
    }
    if collage_path is not None and collage_path.is_file():
        payload["collage_base64"] = base64.b64encode(collage_path.read_bytes()).decode("ascii")
    return _post_sync_action(webapp_url, payload)


def sync_delete_photo_from_drive(
    webapp_url: str, folder_id: str, passcode: str, photo_id: str
) -> dict[str, Any]:
    if not webapp_url.strip():
        return {"ok": False}
    return _post_sync_action(
        webapp_url,
        {
            "action": "sync_delete_photo",
            "folder_id": folder_id.strip() or DEFAULT_DRIVE_FOLDER_ID,
            "passcode": passcode,
            "photo_id": photo_id,
        },
    )


def sync_delete_session_from_drive(
    webapp_url: str, folder_id: str, passcode: str, session_id: str
) -> dict[str, Any]:
    if not webapp_url.strip():
        return {"ok": False}
    return _post_sync_action(
        webapp_url,
        {
            "action": "sync_delete_session",
            "folder_id": folder_id.strip() or DEFAULT_DRIVE_FOLDER_ID,
            "passcode": passcode,
            "session_id": session_id,
        },
    )
