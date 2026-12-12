"""Localhost HTTP server and JSON API for IISPP GradBooth."""

from __future__ import annotations

import argparse
import atexit
import base64
import binascii
import csv
import hashlib
import hmac
import html
import io
import json
import mimetypes
import os
import re
import socket
import sys
import threading
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, quote, unquote, urlparse
from uuid import uuid4

from PIL import Image, ImageOps

from camera import CameraController
from config import (
    DEFAULT_TEAM_PASSWORD,
    DEPARTMENTS,
    FRAME_TEMPLATES,
    FRAME_THEMES,
    STATIC_DIR,
    DataPaths,
    get_data_paths,
)
from db import Database, normalize_department
from imaging import (
    build_collage_image,
    process_and_save_photo,
    regenerate_print_file,
    save_session_collage,
)
from printer import list_printers, print_file
from qr import render_qr_svg

MAX_REQUEST_BYTES = 50 * 1024 * 1024


@dataclass
class AppState:
    """Shared application state passed into request handlers."""

    paths: DataPaths
    db: Database
    camera: CameraController
    tether_context: dict[str, Any] = field(default_factory=dict)
    active_session_id: str = ""
    event_cond: threading.Condition = field(default_factory=threading.Condition)
    event_seq: int = 0
    event_history: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    shutting_down: bool = False
    sync_pool: ThreadPoolExecutor = field(default_factory=lambda: ThreadPoolExecutor(max_workers=2))


def emit_event(state: AppState, payload: dict[str, Any]) -> None:
    """Broadcast a real-time event to connected browser SSE clients."""
    with state.event_cond:
        state.event_seq += 1
        state.event_history.append((state.event_seq, payload))
        if len(state.event_history) > 40:
            del state.event_history[:-40]
        state.event_cond.notify_all()


def _ensure_active_session_for_shutter(state: AppState) -> dict[str, Any]:
    if state.active_session_id:
        existing = state.db.get_session(state.active_session_id)
        if existing:
            return existing
    settings = state.db.get_settings()
    session_id = f"S-{time.strftime('%Y%m%d-%H%M%S')}-{uuid4().hex[:4].upper()}"
    created = state.db.create_session(
        {
            "id": session_id,
            "frame_template": settings.get("frame_template", "grid_6"),
            "frame_theme": settings.get("frame_theme", "iispp_ivory"),
        }
    )
    state.active_session_id = created["id"]
    return created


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


def _team_password() -> str:
    return (
        os.environ.get("GRADBOOTH_TEAM_PASSWORD")
        or os.environ.get("TEAM_PASSWORD")
        or DEFAULT_TEAM_PASSWORD
    )


def _make_auth_token(password: str) -> str:
    return hmac.new(
        password.encode("utf-8"),
        b"iispp-gradbooth-team-v1",
        hashlib.sha256,
    ).hexdigest()


def _push_photo_to_cloud(state: AppState, session: dict[str, Any], photo: dict[str, Any]) -> None:
    """Optional background sync from local Canon USB laptop to hosted Vercel Postgres."""
    settings = state.db.get_settings()
    cloud_url = str(settings.get("cloud_sync_url", "")).strip().rstrip("/")
    if not cloud_url:
        return
    orig_path = state.paths.originals_dir / photo["original_filename"]
    if not orig_path.is_file():
        return

    def _job() -> None:
        try:
            import requests

            with Image.open(orig_path) as im:
                rgb_full = ImageOps.exif_transpose(im).convert("RGB")
                b64 = ""
                for max_dim in (1600, 1280, 1024):
                    scaled = rgb_full.copy()
                    scaled.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
                    buf = io.BytesIO()
                    scaled.save(buf, format="PNG", optimize=True)
                    raw_png = buf.getvalue()
                    if len(raw_png) <= 2_800_000 or max_dim == 1024:
                        b64 = base64.b64encode(raw_png).decode("ascii")
                        break

            headers = {
                "Content-Type": "application/json",
                "X-Team-Password": _team_password(),
            }
            requests.post(
                f"{cloud_url}/api/sessions",
                json={
                    "id": session["id"],
                    "student_id": session.get("student_id", ""),
                    "student_name": session.get("student_name", ""),
                    "department": session.get("department", ""),
                    "frame_template": session.get("frame_template", "grid_6"),
                    "frame_theme": session.get("frame_theme", "iispp_ivory"),
                },
                headers=headers,
                timeout=15,
            )
            requests.post(
                f"{cloud_url}/api/capture/upload",
                json={
                    "id": photo["id"],
                    "session_id": session["id"],
                    "student_id": photo.get("student_id", ""),
                    "student_name": photo.get("student_name", ""),
                    "department": photo.get("department", ""),
                    "source": photo.get("source", "canon"),
                    "image_data": f"data:image/png;base64,{b64}",
                },
                headers=headers,
                timeout=30,
            )
        except Exception as exc:
            print(f"[GradBooth] Cloud sync failed: {exc}", file=sys.stderr)

    state.sync_pool.submit(_job)


def create_app_state(data_dir: Path | None = None) -> AppState:
    """Initialize database, storage directories, and hardware controllers."""
    paths = get_data_paths(data_dir)
    db = Database(paths.db_path)
    camera = CameraController()
    state = AppState(paths=paths, db=db, camera=camera)

    def _on_camera_shutter(raw_bytes: bytes, source_label: str) -> None:
        try:
            session = _ensure_active_session_for_shutter(state)
            photo, _ = _ingest_photo_bytes(
                state=state,
                raw_bytes=raw_bytes,
                source=source_label,
                payload={
                    "session_id": session["id"],
                    "graduate_id": session.get("graduate_id"),
                    "student_id": session.get("student_id", ""),
                    "student_name": session.get("student_name", ""),
                    "department": session.get("department", ""),
                    "frame_enabled": False,
                    "auto_print": False,
                },
            )
            _push_photo_to_cloud(state, session, photo)
            emit_event(
                state,
                {
                    "type": "photo_added",
                    "session_id": session["id"],
                    "photo": photo,
                    "stats": state.db.get_stats(),
                },
            )
        except Exception as exc:
            print(f"[GradBooth] Failed to ingest camera shutter photo: {exc}", file=sys.stderr)

    state.tether_context["on_shutter_fn"] = _on_camera_shutter
    camera.set_shutter_callback(_on_camera_shutter)
    return state


def _enrich_photo(photo: dict[str, Any]) -> dict[str, Any]:
    """Attach media URLs to a photo dict."""
    ts = int(time.time() * 1000)
    enriched = dict(photo)
    enriched["original_url"] = f"/media/originals/{photo['original_filename']}"
    enriched["thumb_url"] = f"/media/thumbs/{photo['thumb_filename']}"
    enriched["print_url"] = f"/media/print/{photo['print_filename']}?v={ts}"
    return enriched


def _enrich_session(session: dict[str, Any], lan_base: str) -> dict[str, Any]:
    """Attach collage, passwordless share URL, and QR URL plus enriched photos to a session."""
    ts = int(time.time() * 1000)
    enriched = dict(session)
    enriched["photos"] = [_enrich_photo(p) for p in session.get("photos", [])]
    enriched["photo_count"] = len(enriched["photos"])
    collage_file = str(session.get("collage_filename") or "")
    enriched["collage_url"] = f"/media/collages/{collage_file}?v={ts}" if collage_file else ""
    share_token = str(session.get("share_token") or "").strip()
    share_url = f"{lan_base}/share/{quote(share_token)}" if share_token else ""
    enriched["share_token"] = share_token
    enriched["share_url"] = share_url
    enriched["share_source"] = "database" if share_url else "pending"
    enriched["qr_url"] = f"/api/qr?text={quote(share_url, safe='')}" if share_url else ""
    return enriched


def _public_frame_templates() -> list[dict[str, Any]]:
    return [
        {
            "id": tpl["id"],
            "name": tpl["name"],
            "slots": tpl["slots"],
            "cols": tpl["cols"],
            "rows": tpl["rows"],
            "width": tpl["size"][0],  # type: ignore[index]
            "height": tpl["size"][1],  # type: ignore[index]
        }
        for tpl in FRAME_TEMPLATES.values()
    ]


def _public_frame_themes() -> list[dict[str, Any]]:
    return [
        {
            "id": th["id"],
            "name": th["name"],
            "swatch": th["swatch"],
            "accent": th["accent"],
        }
        for th in FRAME_THEMES.values()
    ]


def _safe_filename_part(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", value.strip())
    return cleaned.strip("_")


def _ingest_photo_bytes(
    state: AppState,
    raw_bytes: bytes,
    source: str,
    payload: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """Save a captured/uploaded image, insert DB row, and optionally auto-print."""
    settings = state.db.get_settings()
    frame_enabled = (
        bool(payload["frame_enabled"])
        if "frame_enabled" in payload
        else bool(settings["frame_enabled"])
    )
    auto_print = (
        bool(payload["auto_print"])
        if "auto_print" in payload
        else bool(settings["auto_print"])
    )
    paper_size = str(payload.get("paper_size") or settings["paper_size"] or "4x6")

    student_id = str(payload.get("student_id", "")).strip()
    student_name = str(payload.get("student_name", "")).strip()
    department = normalize_department(str(payload.get("department", "")))
    graduate_id = payload.get("graduate_id")

    if student_id and not student_name:
        matched = state.db.get_graduate_by_student_id(student_id)
        if matched:
            student_name = matched["full_name"]
            department = department or matched["department"]
            graduate_id = graduate_id or matched["id"]

    photo_id = f"GB-{time.strftime('%Y%m%d-%H%M%S')}-{uuid4().hex[:6].upper()}"
    filenames = process_and_save_photo(
        raw_bytes=raw_bytes,
        photo_id=photo_id,
        paths=state.paths,
        student_name=student_name,
        student_id=student_id,
        department=department,
        ceremony_title=str(settings["ceremony_title"]),
        ceremony_subtitle=str(settings["ceremony_subtitle"]),
        frame_enabled=frame_enabled,
        paper_size=paper_size,
        build_print=auto_print,
    )

    photo = state.db.create_photo(
        {
            "id": photo_id,
            "session_id": str(payload.get("session_id", "")).strip(),
            "graduate_id": graduate_id,
            "student_id": student_id,
            "student_name": student_name,
            "department": department,
            "source": source,
            "original_filename": filenames["original_filename"],
            "thumb_filename": filenames["thumb_filename"],
            "print_filename": filenames["print_filename"],
            "frame_enabled": frame_enabled,
            "notes": str(payload.get("notes", "")).strip(),
        }
    )

    print_job = None
    if auto_print:
        printer_name = str(payload.get("printer_name") or settings["default_printer"])
        copies = int(payload.get("copies") or settings["copies"] or 1)
        print_job, photo = _execute_print(
            state=state,
            photo=photo,
            printer_name=printer_name,
            copies=copies,
            paper_size=paper_size,
        )

    return _enrich_photo(photo), print_job


def _execute_print(
    state: AppState,
    photo: dict[str, Any],
    printer_name: str,
    copies: int,
    paper_size: str,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Run print_file against the photo's print-ready image and log the job."""
    print_path = state.paths.print_dir / photo["print_filename"]
    result = print_file(
        file_path=print_path,
        printer_name=printer_name,
        copies=copies,
        paper_size=paper_size,
    )
    job = state.db.create_print_job(
        {
            "photo_id": photo["id"],
            "printer_name": printer_name or "(none)",
            "copies": copies,
            "paper_size": paper_size,
            "status": result["status"],
            "cups_job_id": result["cups_job_id"],
            "error_message": result["error"],
        }
    )
    updated_photo = state.db.get_photo(photo["id"]) or photo
    return job, updated_photo


def make_handler(state: AppState) -> type[BaseHTTPRequestHandler]:
    """Create a request handler bound to AppState."""

    class GradBoothHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            pass

        def _send_cors_headers(self) -> None:
            origin = self.headers.get("Origin")
            self.send_header("Access-Control-Allow-Origin", origin if origin else "*")
            if origin:
                self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Credentials", "true")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Team-Password, X-Team-Token")
            self.send_header("Access-Control-Allow-Private-Network", "true")

        def _is_authenticated(self) -> bool:
            pw = _team_password()
            expected_token = _make_auth_token(pw)
            hdr_pw = self.headers.get("X-Team-Password", "")
            if hdr_pw and hmac.compare_digest(hdr_pw, pw):
                return True
            hdr_tok = self.headers.get("X-Team-Token", "")
            if hdr_tok and hmac.compare_digest(hdr_tok, expected_token):
                return True
            query_tok = parse_qs(urlparse(self.path).query).get("token", [""])[0]
            if query_tok and hmac.compare_digest(query_tok, expected_token):
                return True
            raw_cookie = self.headers.get("Cookie", "")
            if raw_cookie:
                cookie = SimpleCookie()
                try:
                    cookie.load(raw_cookie)
                except Exception:
                    return False
                morsel = cookie.get("gradbooth_team")
                if morsel and hmac.compare_digest(morsel.value, expected_token):
                    return True
            return False

        def _require_auth(self) -> bool:
            if self._is_authenticated():
                return True
            self._send_json(
                HTTPStatus.UNAUTHORIZED,
                {"error": "Team login required", "auth_required": True},
            )
            return False

        def do_OPTIONS(self) -> None:
            self.send_response(HTTPStatus.NO_CONTENT)
            self._send_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def _send_bytes(
            self,
            status: int,
            body: bytes,
            content_type: str,
            extra_headers: dict[str, str] | None = None,
            cache_control: str = "no-store",
        ) -> None:
            self.send_response(status)
            self._send_cors_headers()
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache_control)
            if extra_headers:
                for k, v in extra_headers.items():
                    self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _send_json(self, status: int, data: Any) -> None:
            payload = json.dumps(data).encode("utf-8")
            self._send_bytes(status, payload, "application/json; charset=utf-8")

        def _read_json(self) -> dict[str, Any]:
            raw_len = self.headers.get("Content-Length", "0")
            try:
                length = int(raw_len)
            except ValueError as exc:
                raise ValueError("Invalid Content-Length") from exc
            if length < 0 or length > MAX_REQUEST_BYTES:
                raise ValueError("Request payload too large")
            if length == 0:
                return {}
            body = self.rfile.read(length)
            try:
                parsed = json.loads(body.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ValueError("Invalid JSON body") from exc
            if not isinstance(parsed, dict):
                raise ValueError("Expected JSON object")
            return parsed

        def _serve_static(self, rel_path: str) -> None:
            target = (STATIC_DIR / rel_path).resolve()
            if not target.is_file() or target.parent != STATIC_DIR.resolve():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return
            mime, _ = mimetypes.guess_type(str(target))
            content_type = mime or "application/octet-stream"
            if content_type.startswith("text/") or content_type == "application/javascript":
                content_type = f"{content_type}; charset=utf-8"
            cache = "public, max-age=3600" if rel_path == "iispp-logo.png" else "no-store"
            self._send_bytes(HTTPStatus.OK, target.read_bytes(), content_type, cache_control=cache)

        def _serve_file_bytes(
            self, target: Path, download_name: str = "", cache_control: str = "no-store"
        ) -> None:
            headers = {}
            if download_name:
                headers["Content-Disposition"] = f'attachment; filename="{download_name}"'
            if target.suffix.lower() == ".png":
                content_type = "image/png"
            else:
                guessed, _ = mimetypes.guess_type(str(target))
                content_type = guessed or "image/jpeg"
            self._send_bytes(
                HTTPStatus.OK, target.read_bytes(), content_type, headers, cache_control=cache_control
            )

        def _serve_share_media(self, raw_path: str, query: dict[str, list[str]]) -> None:
            is_download = query.get("download", ["0"])[0] == "1"
            m_col = re.fullmatch(r"/media/share/([^/]+)/collage", raw_path)
            if m_col:
                token = unquote(m_col.group(1))
                session = state.db.get_session_by_share_token(token)
                collage_file = str(session.get("collage_filename") or "") if session else ""
                if not session or not collage_file:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Photo not found"})
                    return
                target = (state.paths.collages_dir / collage_file).resolve()
                if target.parent != state.paths.collages_dir.resolve() or not target.is_file():
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "File not found"})
                    return
                self._serve_file_bytes(
                    target, download_name=collage_file if is_download else ""
                )
                return

            m_photo = re.fullmatch(r"/media/share/([^/]+)/photo/([^/]+)", raw_path)
            if m_photo:
                token = unquote(m_photo.group(1))
                photo_id = unquote(m_photo.group(2))
                session = state.db.get_session_by_share_token(token)
                if not session:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Photo not found"})
                    return
                matched = next(
                    (p for p in session.get("photos", []) if p["id"] == photo_id),
                    None,
                )
                if not matched:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Photo not found"})
                    return
                fname = (
                    matched["original_filename"]
                    if is_download or query.get("size", [""])[0] == "full"
                    else matched["thumb_filename"]
                )
                base_dir = (
                    state.paths.originals_dir
                    if fname == matched["original_filename"]
                    else state.paths.thumbs_dir
                )
                target = (base_dir / fname).resolve()
                if target.parent != base_dir.resolve() or not target.is_file():
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "File not found"})
                    return
                self._serve_file_bytes(
                    target,
                    download_name=fname if is_download else "",
                    cache_control="public, max-age=86400" if not is_download else "no-store",
                )
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

        def _serve_media(self, raw_path: str, query: dict[str, list[str]]) -> None:
            if raw_path.startswith("/media/share/"):
                self._serve_share_media(raw_path, query)
                return
            if not self._require_auth():
                return
            parts = raw_path.split("/")
            if len(parts) != 4 or ".." in raw_path or "\\" in raw_path:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Invalid media path"})
                return
            _, _, kind, raw_name = parts
            filename = unquote(raw_name)
            if not filename or Path(filename).name != filename or ".." in filename:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Invalid filename"})
                return

            folder_map = {
                "originals": state.paths.originals_dir,
                "thumbs": state.paths.thumbs_dir,
                "print": state.paths.print_dir,
                "collages": state.paths.collages_dir,
            }
            base_dir = folder_map.get(kind)
            if base_dir is None:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Unknown media bucket"})
                return

            target = (base_dir / filename).resolve()
            if target.parent != base_dir.resolve() or not target.is_file():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "File not found"})
                return

            is_download = query.get("download", ["0"])[0] == "1"
            cache = (
                "private, max-age=86400, immutable"
                if kind in {"originals", "thumbs"} and not is_download
                else "no-store"
            )
            self._serve_file_bytes(
                target,
                download_name=filename if is_download else "",
                cache_control=cache,
            )

        def _lan_base_url(self) -> str:
            port = self.server.server_address[1]
            return f"http://{get_lan_ip()}:{port}"

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            query = parse_qs(parsed.query)

            if path == "/" or path == "/index.html":
                self._serve_static("index.html")
                return
            if path in {"/styles.css", "/app.js", "/standalone.js", "/webusb-canon.js", "/GradBooth_Windows_Camera.bat", "/qrcode.js", "/iispp-logo.png"}:
                self._serve_static(path.lstrip("/"))
                return
            if path == "/favicon.ico":
                self.send_response(HTTPStatus.NO_CONTENT)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if path.startswith("/media/"):
                self._serve_media(path, query)
                return

            share_match = re.fullmatch(r"/share/([^/]+)", path)
            if share_match:
                self._handle_share_page(unquote(share_match.group(1)))
                return

            if path == "/api/qr":
                text = query.get("text", [""])[0]
                self._handle_qr(text)
                return

            if path == "/api/auth/me":
                authed = self._is_authenticated()
                payload: dict[str, Any] = {
                    "authenticated": authed,
                    "backend": "local-sqlite",
                    "db_configured": True,
                }
                if authed:
                    payload["token"] = _make_auth_token(_team_password())
                self._send_json(HTTPStatus.OK, payload)
                return

            if not self._require_auth():
                return

            if path == "/api/events":
                self._handle_events()
                return

            if path == "/api/camera/live":
                camera_port = query.get("port", [""])[0].strip()
                self._handle_camera_live(camera_port)
                return

            if path == "/api/status":
                settings = state.db.get_settings()
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "backend": "local-sqlite",
                        "db_configured": True,
                        "camera": state.camera.get_status(),
                        "printers": list_printers(),
                        "settings": settings,
                        "stats": state.db.get_stats(),
                        "departments": list(DEPARTMENTS),
                        "frame_templates": _public_frame_templates(),
                        "frame_themes": _public_frame_themes(),
                    },
                )
                return

            if path == "/api/sessions":
                q = query.get("q", [""])[0]
                department = query.get("department", [""])[0]
                try:
                    lan_base = self._lan_base_url()
                    sessions = [
                        _enrich_session(s, lan_base)
                        for s in state.db.list_sessions(q=q, department=department)
                    ]
                except ValueError as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return
                self._send_json(
                    HTTPStatus.OK,
                    {"sessions": sessions, "stats": state.db.get_stats()},
                )
                return

            sess_preview_match = re.fullmatch(r"/api/sessions/([^/]+)/preview", path)
            if sess_preview_match:
                session_id = unquote(sess_preview_match.group(1))
                self._handle_session_preview(session_id, query)
                return

            sess_match = re.fullmatch(r"/api/sessions/([^/]+)", path)
            if sess_match:
                session_id = unquote(sess_match.group(1))
                session = state.db.get_session(session_id)
                if not session:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Session not found"})
                    return
                self._send_json(
                    HTTPStatus.OK,
                    {"session": _enrich_session(session, self._lan_base_url())},
                )
                return

            if path == "/api/photos":
                q = query.get("q", [""])[0]
                filter_mode = query.get("filter", ["all"])[0]
                department = query.get("department", [""])[0]
                session_id = query.get("session_id", [""])[0]
                try:
                    photos = [
                        _enrich_photo(p)
                        for p in state.db.list_photos(q, filter_mode, department, session_id)
                    ]
                except ValueError as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return
                self._send_json(
                    HTTPStatus.OK,
                    {"photos": photos, "stats": state.db.get_stats()},
                )
                return

            if path == "/api/prints":
                self._send_json(
                    HTTPStatus.OK, {"print_jobs": state.db.list_print_jobs()}
                )
                return

            if path == "/api/graduates":
                q = query.get("q", [""])[0]
                department = query.get("department", [""])[0]
                try:
                    graduates = state.db.list_graduates(q, department)
                except ValueError as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return
                self._send_json(HTTPStatus.OK, {"graduates": graduates})
                return

            if path == "/api/export/csv":
                self._handle_export_csv()
                return

            if path == "/api/export/zip":
                self._handle_export_zip()
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found"})

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            try:
                body = self._read_json()
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return

            if path == "/api/auth/login":
                entered = str(body.get("password", ""))
                pw = _team_password()
                if not hmac.compare_digest(entered, pw):
                    self._send_json(
                        HTTPStatus.UNAUTHORIZED,
                        {"error": "Incorrect team password", "auth_required": True},
                    )
                    return
                token = _make_auth_token(pw)
                payload = json.dumps({"ok": True, "token": token}).encode("utf-8")
                self._send_bytes(
                    HTTPStatus.OK,
                    payload,
                    "application/json; charset=utf-8",
                    {
                        "Set-Cookie": f"gradbooth_team={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000"
                    },
                )
                return

            if path == "/api/auth/logout":
                payload = json.dumps({"ok": True}).encode("utf-8")
                self._send_bytes(
                    HTTPStatus.OK,
                    payload,
                    "application/json; charset=utf-8",
                    {"Set-Cookie": "gradbooth_team=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"},
                )
                return

            if not self._require_auth():
                return

            if path == "/api/sessions":
                self._handle_create_session(body)
                return

            activate_match = re.fullmatch(r"/api/sessions/([^/]+)/activate", path)
            if activate_match:
                session_id = unquote(activate_match.group(1))
                session = state.db.get_session(session_id)
                if not session:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Session not found"})
                    return
                state.active_session_id = session["id"]
                self._send_json(HTTPStatus.OK, {"active_session_id": session["id"]})
                return

            collage_match = re.fullmatch(r"/api/sessions/([^/]+)/collage", path)
            if collage_match:
                session_id = unquote(collage_match.group(1))
                self._handle_build_session_collage(session_id, body)
                return

            if path == "/api/capture":
                self._handle_capture(body)
                return

            if path == "/api/capture/upload":
                self._handle_upload_capture(body)
                return

            if path == "/api/camera/tether":
                self._handle_tether(body)
                return

            if path == "/api/camera/folder-watch":
                self._handle_folder_watch(body)
                return

            if path == "/api/graduates":
                self._handle_graduates_post(body)
                return

            print_match = re.fullmatch(r"/api/photos/([^/]+)/print", path)
            if print_match:
                photo_id = unquote(print_match.group(1))
                self._handle_print_photo(photo_id, body)
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found"})

        def do_PATCH(self) -> None:
            if not self._require_auth():
                return
            parsed = urlparse(self.path)
            path = parsed.path
            try:
                body = self._read_json()
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return

            if path == "/api/settings":
                updated = state.db.update_settings(body)
                self._send_json(HTTPStatus.OK, {"settings": updated})
                return

            sess_match = re.fullmatch(r"/api/sessions/([^/]+)", path)
            if sess_match:
                session_id = unquote(sess_match.group(1))
                try:
                    updated = state.db.update_session(session_id, body)
                except ValueError as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return
                if not updated:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Session not found"})
                    return
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "session": _enrich_session(updated, self._lan_base_url()),
                        "stats": state.db.get_stats(),
                    },
                )
                return

            photo_match = re.fullmatch(r"/api/photos/([^/]+)", path)
            if photo_match:
                photo_id = unquote(photo_match.group(1))
                self._handle_update_photo(photo_id, body)
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found"})

        def do_DELETE(self) -> None:
            if not self._require_auth():
                return
            parsed = urlparse(self.path)
            path = parsed.path

            sess_match = re.fullmatch(r"/api/sessions/([^/]+)", path)
            if sess_match:
                session_id = unquote(sess_match.group(1))
                deleted = state.db.delete_session(session_id)
                if not deleted:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Session not found"})
                    return
                for p in deleted.get("photos", []):
                    (state.paths.originals_dir / p["original_filename"]).unlink(missing_ok=True)
                    (state.paths.thumbs_dir / p["thumb_filename"]).unlink(missing_ok=True)
                    (state.paths.print_dir / p["print_filename"]).unlink(missing_ok=True)
                if deleted.get("collage_filename"):
                    (state.paths.collages_dir / deleted["collage_filename"]).unlink(missing_ok=True)
                self._send_json(
                    HTTPStatus.OK,
                    {"deleted": session_id, "stats": state.db.get_stats()},
                )
                return

            photo_match = re.fullmatch(r"/api/photos/([^/]+)", path)
            if photo_match:
                photo_id = unquote(photo_match.group(1))
                deleted = state.db.delete_photo(photo_id)
                if not deleted:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Photo not found"})
                    return
                (state.paths.originals_dir / deleted["original_filename"]).unlink(missing_ok=True)
                (state.paths.thumbs_dir / deleted["thumb_filename"]).unlink(missing_ok=True)
                (state.paths.print_dir / deleted["print_filename"]).unlink(missing_ok=True)
                self._send_json(
                    HTTPStatus.OK,
                    {"deleted": photo_id, "stats": state.db.get_stats()},
                )
                return

            grad_match = re.fullmatch(r"/api/graduates/(\d+)", path)
            if grad_match:
                grad_id = int(grad_match.group(1))
                ok = state.db.delete_graduate(grad_id)
                if not ok:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Graduate not found"})
                    return
                self._send_json(HTTPStatus.OK, {"deleted": grad_id})
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found"})

        # ------------------------------------------------------------------
        # Endpoint Helpers
        # ------------------------------------------------------------------
        def _handle_camera_live(self, camera_port: str) -> None:
            gen = state.camera.iter_live_frames(port=camera_port)
            try:
                try:
                    first_frame = next(gen, None)
                except RuntimeError as exc:
                    self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": str(exc)})
                    return
                if not first_frame:
                    self._send_json(
                        HTTPStatus.SERVICE_UNAVAILABLE,
                        {"error": "Canon live view produced no frames."},
                    )
                    return

                boundary = b"frame"
                self.send_response(HTTPStatus.OK)
                self._send_cors_headers()
                self.send_header(
                    "Content-Type",
                    f"multipart/x-mixed-replace; boundary={boundary.decode()}",
                )
                self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
                self.send_header("Pragma", "no-cache")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True

                def _write_frame(frame_bytes: bytes) -> None:
                    header = (
                        b"--" + boundary + b"\r\n"
                        b"Content-Type: image/jpeg\r\n"
                        b"Content-Length: " + str(len(frame_bytes)).encode("ascii") + b"\r\n\r\n"
                    )
                    self.wfile.write(header)
                    self.wfile.write(frame_bytes)
                    self.wfile.write(b"\r\n")
                    self.wfile.flush()

                _write_frame(first_frame)
                for frame in gen:
                    _write_frame(frame)
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                gen.close()

        # ------------------------------------------------------------------
        # Sessions, Collages, QR & Mobile Share Helpers
        # ------------------------------------------------------------------
        def _handle_events(self) -> None:
            """Stream real-time Server-Sent Events (e.g. physical camera shutter captures)."""
            self.send_response(HTTPStatus.OK)
            self._send_cors_headers()
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store, no-cache")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True

            with state.event_cond:
                last_seq = state.event_seq
            try:
                self.wfile.write(b": connected\n\n")
                self.wfile.flush()
                while not state.shutting_down:
                    pending: list[tuple[int, dict[str, Any]]] = []
                    with state.event_cond:
                        pending = [item for item in state.event_history if item[0] > last_seq]
                        if not pending and not state.shutting_down:
                            state.event_cond.wait(timeout=12.0)
                            pending = [item for item in state.event_history if item[0] > last_seq]
                    if state.shutting_down:
                        break
                    if not pending:
                        self.wfile.write(b": ping\n\n")
                        self.wfile.flush()
                        continue
                    for seq, ev in pending:
                        last_seq = seq
                        line = f"data: {json.dumps(ev)}\n\n".encode("utf-8")
                        self.wfile.write(line)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass

        def _handle_qr(self, text: str) -> None:
            if not text.strip():
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing text parameter"})
                return
            try:
                svg = render_qr_svg(text)
            except (ValueError, RuntimeError) as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
                return
            self._send_bytes(HTTPStatus.OK, svg, "image/svg+xml; charset=utf-8")

        def _handle_create_session(self, body: dict[str, Any]) -> None:
            settings = state.db.get_settings()
            session_id = f"S-{time.strftime('%Y%m%d-%H%M%S')}-{uuid4().hex[:4].upper()}"
            try:
                session = state.db.create_session(
                    {
                        "id": session_id,
                        "label": body.get("label", ""),
                        "graduate_id": body.get("graduate_id"),
                        "student_id": body.get("student_id", ""),
                        "student_name": body.get("student_name", ""),
                        "department": body.get("department", ""),
                        "frame_template": body.get("frame_template") or settings.get("frame_template", "grid_6"),
                        "frame_theme": body.get("frame_theme") or settings.get("frame_theme", "iispp_ivory"),
                    }
                )
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            session["photos"] = []
            state.active_session_id = session["id"]
            self._send_json(
                HTTPStatus.CREATED,
                {
                    "session": _enrich_session(session, self._lan_base_url()),
                    "stats": state.db.get_stats(),
                },
            )

        def _resolve_session_photos(
            self,
            session: dict[str, Any],
            photo_ids: list[str] | None,
            slots: int,
            prefer_thumbs: bool = False,
        ) -> tuple[list[str], list[Path]]:
            by_id = {p["id"]: p for p in session.get("photos", [])}
            chosen_ids = [pid for pid in (photo_ids or []) if pid in by_id]
            if not chosen_ids:
                chosen_ids = [p["id"] for p in session.get("photos", [])[:slots]]
            chosen_ids = chosen_ids[:slots]
            paths: list[Path] = []
            for pid in chosen_ids:
                item = by_id[pid]
                if prefer_thumbs:
                    # ponytail: preview uses 480px thumbs; full collage uses originals
                    tp = state.paths.thumbs_dir / item["thumb_filename"]
                    paths.append(tp if tp.is_file() else state.paths.originals_dir / item["original_filename"])
                else:
                    paths.append(state.paths.originals_dir / item["original_filename"])
            return chosen_ids, paths

        def _handle_session_preview(
            self, session_id: str, query: dict[str, list[str]]
        ) -> None:
            session = state.db.get_session(session_id)
            if not session:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Session not found"})
                return

            settings = state.db.get_settings()
            template_id = query.get("template", [session["frame_template"]])[0]
            if template_id not in FRAME_TEMPLATES:
                template_id = session["frame_template"]
            theme_id = query.get("theme", [session["frame_theme"]])[0]
            if theme_id not in FRAME_THEMES:
                theme_id = session["frame_theme"]

            raw_photos = query.get("photos", [""])[0].strip()
            req_ids = [pid for pid in raw_photos.split(",") if pid] if raw_photos else session["selected_photo_ids"]
            slots = int(FRAME_TEMPLATES[template_id]["slots"])  # type: ignore[arg-type]
            _, photo_paths = self._resolve_session_photos(
                session, req_ids, slots, prefer_thumbs=(slots >= 4)
            )

            opened: list[Image.Image] = []
            try:
                for p in photo_paths:
                    if p.is_file():
                        with Image.open(p) as im:
                            opened.append(im.copy())
                img = build_collage_image(
                    photos=opened,
                    template_id=template_id,
                    theme_id=theme_id,
                    student_name=session["student_name"],
                    student_id=session["student_id"],
                    department=session["department"],
                    ceremony_title=str(settings["ceremony_title"]),
                    ceremony_subtitle=str(settings["ceremony_subtitle"]),
                    scale=0.45,
                )
                buf = io.BytesIO()
                img.save(buf, format="PNG", compress_level=1)
                self._send_bytes(HTTPStatus.OK, buf.getvalue(), "image/png")
            finally:
                for im in opened:
                    im.close()

        def _handle_build_session_collage(
            self, session_id: str, body: dict[str, Any]
        ) -> None:
            session = state.db.get_session(session_id)
            if not session:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Session not found"})
                return
            if not session.get("photos"):
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"error": "Take at least one photo in this session first."},
                )
                return

            settings = state.db.get_settings()
            template_id = str(body.get("frame_template") or session["frame_template"])
            if template_id not in FRAME_TEMPLATES:
                template_id = "grid_6"
            theme_id = str(body.get("frame_theme") or session["frame_theme"])
            if theme_id not in FRAME_THEMES:
                theme_id = "iispp_ivory"

            slots = int(FRAME_TEMPLATES[template_id]["slots"])  # type: ignore[arg-type]
            raw_ids = body.get("selected_photo_ids")
            if isinstance(raw_ids, list):
                req_ids = [str(pid) for pid in raw_ids]
            else:
                req_ids = list(session["selected_photo_ids"])

            chosen_ids, photo_paths = self._resolve_session_photos(session, req_ids, slots)
            if not photo_paths:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"error": "Select at least one photo for the frame."},
                )
                return

            student_name = str(body.get("student_name", session["student_name"])).strip()
            student_id = str(body.get("student_id", session["student_id"])).strip()
            try:
                department = normalize_department(
                    str(body.get("department", session["department"]))
                )
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return

            collage_filename = save_session_collage(
                session_id=session_id,
                photo_paths=photo_paths,
                paths=state.paths,
                template_id=template_id,
                theme_id=theme_id,
                student_name=student_name,
                student_id=student_id,
                department=department,
                ceremony_title=str(settings["ceremony_title"]),
                ceremony_subtitle=str(settings["ceremony_subtitle"]),
            )

            updated = state.db.update_session(
                session_id,
                {
                    "student_name": student_name,
                    "student_id": student_id,
                    "department": department,
                    "frame_template": template_id,
                    "frame_theme": theme_id,
                    "selected_photo_ids": chosen_ids,
                    "collage_filename": collage_filename,
                    "status": "completed",
                },
            )
            assert updated is not None
            enriched = _enrich_session(updated, self._lan_base_url())
            self._send_json(
                HTTPStatus.OK,
                {
                    "session": enriched,
                    "stats": state.db.get_stats(),
                },
            )

        def _handle_share_page(self, share_token: str) -> None:
            """Passwordless mobile-friendly download page for a session's framed photo & shots."""
            session = state.db.get_session_by_share_token(share_token)
            if not session:
                self._send_bytes(
                    HTTPStatus.NOT_FOUND,
                    b"<h1>Photo link not found</h1>",
                    "text/html; charset=utf-8",
                )
                return

            settings = state.db.get_settings()
            title = html.escape(str(settings.get("ceremony_title", "IISPP Graduation Ceremony")))
            label = html.escape(session["student_name"] or session["label"] or f"Session #{session['session_number']}")
            tok = quote(share_token, safe="")
            collage_file = session.get("collage_filename") or ""
            collage_block = ""
            if collage_file:
                dl_url = f"/media/share/{tok}/collage?download=1"
                img_url = f"/media/share/{tok}/collage"
                collage_block = (
                    f'<div class="card">'
                    f'<img class="hero" src="{img_url}" alt="Framed photo" />'
                    f'<a class="btn" href="{dl_url}" download>Download Framed Photo</a>'
                    f"</div>"
                )

            shots_html = []
            if bool(settings.get("share_include_originals", True)):
                for idx, p in enumerate(session.get("photos", []), start=1):
                    pid = quote(p["id"], safe="")
                    orig = f"/media/share/{tok}/photo/{pid}"
                    shots_html.append(
                        f'<a class="shot" href="{orig}?download=1" download>'
                        f'<img src="{orig}" alt="Shot {idx}" loading="lazy" />'
                        f'<span>Save #{idx}</span></a>'
                    )
            shots_section = (
                f'<h2>Individual shots ({len(shots_html)})</h2><div class="grid">{"".join(shots_html)}</div>'
                if shots_html
                else ""
            )

            page = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>{label} · {title}</title>
<style>
  body {{ margin:0; font-family:ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; background:#f6f6f7; color:#171717; padding:24px 16px 40px; -webkit-font-smoothing:antialiased; }}
  .wrap {{ max-width:520px; margin:0 auto; }}
  header {{ text-align:center; margin-bottom:20px; }}
  header h1 {{ margin:0 0 4px; font-size:20px; font-weight:600; color:#171717; }}
  header p {{ margin:0; font-size:13px; color:#525252; }}
  .card {{ background:#ffffff; border:1px solid rgba(23,23,23,0.08); border-radius:16px; padding:12px; box-shadow:0 1px 2px rgba(0,0,0,0.05); text-align:center; margin-bottom:20px; }}
  .hero {{ width:100%; border-radius:8px; display:block; margin-bottom:12px; background:#111113; }}
  .btn {{ display:inline-block; width:100%; box-sizing:border-box; padding:12px 16px; border-radius:8px; background:#7a122e; color:#ffffff; text-decoration:none; font-weight:500; font-size:15px; }}
  h2 {{ font-size:14px; font-weight:500; color:#525252; margin:20px 0 12px; }}
  .grid {{ display:grid; grid-template-columns:repeat(3,1fr); gap:8px; }}
  .shot {{ display:block; background:#ffffff; border:1px solid rgba(23,23,23,0.08); border-radius:8px; overflow:hidden; text-decoration:none; color:#171717; font-size:12px; text-align:center; }}
  .shot img {{ width:100%; aspect-ratio:3/4; object-fit:cover; display:block; background:#111113; }}
  .shot span {{ display:block; padding:8px 4px; font-weight:500; color:#525252; }}
</style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>{label}</h1>
      <p>{title}</p>
    </header>
    {collage_block}
    {shots_section}
  </div>
</body>
</html>"""
            self._send_bytes(HTTPStatus.OK, page.encode("utf-8"), "text/html; charset=utf-8")

        def _handle_capture(self, body: dict[str, Any]) -> None:
            mode = str(body.get("mode", "canon")).lower()
            if mode != "canon":
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"error": f"Unsupported capture mode '{mode}'. Use 'canon', or upload via /api/capture/upload."},
                )
                return

            try:
                normalize_department(str(body.get("department", "")))
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return

            camera_port = str(body.get("camera_port", "")).strip()
            if str(body.get("session_id", "")).strip():
                state.active_session_id = str(body["session_id"]).strip()
            tmp_path = state.paths.tether_dir / f"shot_{uuid4().hex[:8]}.jpg"
            ok, err, camera_label = state.camera.capture_canon(tmp_path, port=camera_port)
            if not ok:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": err})
                return
            try:
                raw_bytes = tmp_path.read_bytes()
            finally:
                tmp_path.unlink(missing_ok=True)

            try:
                photo, print_job = _ingest_photo_bytes(
                    state, raw_bytes, camera_label or "canon", body
                )
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            except Exception as exc:
                self._send_json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"error": f"Failed to process captured image: {exc}"},
                )
                return

            sess = state.db.get_session(str(body.get("session_id") or state.active_session_id))
            if sess:
                _push_photo_to_cloud(state, sess, photo)
            self._send_json(
                HTTPStatus.CREATED,
                {
                    "photo": photo,
                    "print_job": print_job,
                    "stats": state.db.get_stats(),
                },
            )

        def _handle_upload_capture(self, body: dict[str, Any]) -> None:
            image_data = str(body.get("image_data", "")).strip()
            if not image_data:
                self._send_json(
                    HTTPStatus.BAD_REQUEST, {"error": "image_data is required"}
                )
                return
            if "," in image_data and image_data.startswith("data:"):
                image_data = image_data.split(",", 1)[1]
            try:
                raw_bytes = base64.b64decode(image_data, validate=True)
            except (binascii.Error, ValueError):
                self._send_json(
                    HTTPStatus.BAD_REQUEST, {"error": "Invalid base64 image data"}
                )
                return

            source = str(body.get("source", "upload")).lower()
            if source not in {"webcam", "upload"}:
                source = "upload"

            try:
                photo, print_job = _ingest_photo_bytes(state, raw_bytes, source, body)
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            except Exception as exc:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"error": f"Could not decode image: {exc}"},
                )
                return

            sess = state.db.get_session(str(body.get("session_id") or state.active_session_id))
            if sess:
                _push_photo_to_cloud(state, sess, photo)
            self._send_json(
                HTTPStatus.CREATED,
                {
                    "photo": photo,
                    "print_job": print_job,
                    "stats": state.db.get_stats(),
                },
            )

        def _handle_tether(self, body: dict[str, Any]) -> None:
            enabled = bool(body.get("enabled", False))
            if not enabled:
                state.camera.stop_tether()
                self._send_json(
                    HTTPStatus.OK, {"camera": state.camera.get_status()}
                )
                return

            try:
                dept = normalize_department(str(body.get("department", "")))
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return

            state.tether_context = {
                "session_id": str(body.get("session_id", "")).strip(),
                "graduate_id": body.get("graduate_id"),
                "student_id": body.get("student_id", ""),
                "student_name": body.get("student_name", ""),
                "department": dept,
            }
            if "frame_enabled" in body:
                state.tether_context["frame_enabled"] = bool(body["frame_enabled"])
            if "auto_print" in body:
                state.tether_context["auto_print"] = bool(body["auto_print"])

            if str(body.get("session_id", "")).strip():
                state.active_session_id = str(body["session_id"]).strip()

            def _on_tether_file(file_path: Path, camera_label: str) -> None:
                try:
                    raw = file_path.read_bytes()
                    session = _ensure_active_session_for_shutter(state)
                    photo, _ = _ingest_photo_bytes(
                        state,
                        raw,
                        f"{camera_label} (Tether)" if camera_label else "canon_tether",
                        {
                            "session_id": session["id"],
                            "graduate_id": session.get("graduate_id"),
                            "student_id": session.get("student_id", ""),
                            "student_name": session.get("student_name", ""),
                            "department": session.get("department", ""),
                            "frame_enabled": False,
                            "auto_print": False,
                        },
                    )
                    _push_photo_to_cloud(state, session, photo)
                    emit_event(
                        state,
                        {
                            "type": "photo_added",
                            "session_id": session["id"],
                            "photo": photo,
                            "stats": state.db.get_stats(),
                        },
                    )
                except Exception as exc:
                    print(f"[GradBooth] Tether ingest failed: {exc}", file=sys.stderr)

            camera_port = str(body.get("camera_port", "")).strip()
            ok, err = state.camera.start_tether(
                state.paths.tether_dir, _on_tether_file, port=camera_port
            )
            if not ok:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": err})
                return
            self._send_json(HTTPStatus.OK, {"camera": state.camera.get_status()})

        def _handle_folder_watch(self, body: dict[str, Any]) -> None:
            enabled = bool(body.get("enabled", False))
            if not enabled:
                state.camera.stop_folder_watch()
                self._send_json(HTTPStatus.OK, {"camera": state.camera.get_status()})
                return
            raw_path = str(body.get("path", "")).strip()
            if not raw_path:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Folder path is required."})
                return
            if str(body.get("session_id", "")).strip():
                state.active_session_id = str(body["session_id"]).strip()
            cb = state.tether_context.get("on_shutter_fn")
            if not callable(cb):
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Shutter handler unavailable."})
                return
            ok, err = state.camera.start_folder_watch(Path(raw_path), cb)
            if not ok:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": err})
                return
            self._send_json(HTTPStatus.OK, {"camera": state.camera.get_status()})

        def _handle_update_photo(self, photo_id: str, body: dict[str, Any]) -> None:
            try:
                updated = state.db.update_photo(photo_id, body)
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            if not updated:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Photo not found"})
                return

            settings = state.db.get_settings()
            regenerate_print_file(
                photo_id=photo_id,
                paths=state.paths,
                student_name=updated["student_name"],
                student_id=updated["student_id"],
                department=updated["department"],
                ceremony_title=str(settings["ceremony_title"]),
                ceremony_subtitle=str(settings["ceremony_subtitle"]),
                frame_enabled=updated["frame_enabled"],
                paper_size=str(settings["paper_size"]),
                original_filename=updated["original_filename"],
                print_filename=updated["print_filename"],
            )
            self._send_json(
                HTTPStatus.OK,
                {"photo": _enrich_photo(updated), "stats": state.db.get_stats()},
            )

        def _handle_print_photo(self, photo_id: str, body: dict[str, Any]) -> None:
            photo = state.db.get_photo(photo_id)
            if not photo:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Photo not found"})
                return

            settings = state.db.get_settings()
            printer_name = str(body.get("printer_name") or settings["default_printer"]).strip()
            try:
                copies = max(1, min(10, int(body.get("copies") or settings["copies"] or 1)))
            except (TypeError, ValueError):
                copies = 1
            paper_size = str(body.get("paper_size") or settings["paper_size"] or "4x6")

            regenerate_print_file(
                photo_id=photo_id,
                paths=state.paths,
                student_name=photo["student_name"],
                student_id=photo["student_id"],
                department=photo["department"],
                ceremony_title=str(settings["ceremony_title"]),
                ceremony_subtitle=str(settings["ceremony_subtitle"]),
                frame_enabled=photo["frame_enabled"],
                paper_size=paper_size,
                original_filename=photo["original_filename"],
                print_filename=photo["print_filename"],
            )

            job, updated_photo = _execute_print(
                state=state,
                photo=photo,
                printer_name=printer_name,
                copies=copies,
                paper_size=paper_size,
            )
            status_code = HTTPStatus.OK if job["status"] == "sent" else HTTPStatus.BAD_REQUEST
            self._send_json(
                status_code,
                {
                    "error": job["error_message"] if job["status"] == "failed" else "",
                    "print_job": job,
                    "photo": _enrich_photo(updated_photo),
                    "stats": state.db.get_stats(),
                },
            )

        def _handle_graduates_post(self, body: dict[str, Any]) -> None:
            if "csv" in body:
                try:
                    added = state.db.import_graduates_csv(str(body.get("csv", "")))
                except ValueError as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return
                self._send_json(
                    HTTPStatus.CREATED,
                    {"added": added, "graduates": state.db.list_graduates()},
                )
                return

            try:
                grad = state.db.add_graduate(
                    student_id=str(body.get("student_id", "")),
                    full_name=str(body.get("full_name", "")),
                    department=str(body.get("department", "")),
                )
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            self._send_json(
                HTTPStatus.CREATED,
                {"graduate": grad, "graduates": state.db.list_graduates()},
            )

        def _build_csv_bytes(self, photos: list[dict[str, Any]]) -> bytes:
            buf = io.StringIO()
            writer = csv.writer(buf)
            writer.writerow(
                [
                    "photo_id",
                    "created_at",
                    "student_id",
                    "student_name",
                    "department",
                    "source",
                    "frame_enabled",
                    "printed_count",
                    "notes",
                    "original_filename",
                    "print_filename",
                ]
            )
            for p in photos:
                writer.writerow(
                    [
                        p["id"],
                        p["created_at"],
                        p["student_id"],
                        p["student_name"],
                        p["department"],
                        p["source"],
                        "yes" if p["frame_enabled"] else "no",
                        p["printed_count"],
                        p["notes"],
                        p["original_filename"],
                        p["print_filename"],
                    ]
                )
            return buf.getvalue().encode("utf-8")

        def _handle_export_csv(self) -> None:
            photos = state.db.list_photos()
            data = self._build_csv_bytes(photos)
            self._send_bytes(
                HTTPStatus.OK,
                data,
                "text/csv; charset=utf-8",
                {"Content-Disposition": 'attachment; filename="iispp_graduation_photos.csv"'},
            )

        def _handle_export_zip(self) -> None:
            photos = state.db.list_photos()
            settings = state.db.get_settings()
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("manifest.csv", self._build_csv_bytes(photos))
                for p in photos:
                    parts = [
                        _safe_filename_part(p["student_id"]),
                        _safe_filename_part(p["student_name"]),
                        p["id"],
                    ]
                    export_base = "_".join(part for part in parts if part)
                    orig = state.paths.originals_dir / p["original_filename"]
                    prn = state.paths.print_dir / p["print_filename"]
                    if not prn.is_file() and orig.is_file():
                        regenerate_print_file(
                            photo_id=p["id"],
                            paths=state.paths,
                            student_name=p["student_name"],
                            student_id=p["student_id"],
                            department=p["department"],
                            ceremony_title=str(settings["ceremony_title"]),
                            ceremony_subtitle=str(settings["ceremony_subtitle"]),
                            frame_enabled=p["frame_enabled"],
                            paper_size=str(settings["paper_size"]),
                            original_filename=p["original_filename"],
                            print_filename=p["print_filename"],
                        )
                    if orig.is_file():
                        zf.write(orig, arcname=f"originals/{export_base}{orig.suffix or '.png'}")
                    if prn.is_file():
                        zf.write(prn, arcname=f"print_ready/{export_base}{prn.suffix or '.png'}")
            self._send_bytes(
                HTTPStatus.OK,
                buf.getvalue(),
                "application/zip",
                {
                    "Content-Disposition": 'attachment; filename="iispp_graduation_photos.zip"'
                },
            )

    return GradBoothHandler


def create_server(
    host: str = "127.0.0.1",
    port: int = 8000,
    data_dir: Path | None = None,
) -> tuple[ThreadingHTTPServer, AppState]:
    """Build a configured ThreadingHTTPServer without starting its loop."""
    state = create_app_state(data_dir=data_dir)
    handler = make_handler(state)
    server = ThreadingHTTPServer((host, port), handler)
    return server, state


def run_server(
    host: str = "0.0.0.0",
    port: int = 8000,
    data_dir: Path | None = None,
) -> None:
    """Start the IISPP GradBooth web server (accessible on localhost and local Wi-Fi)."""
    server, state = create_server(host=host, port=port, data_dir=data_dir)
    atexit.register(state.camera.stop_live_view)
    atexit.register(state.camera.stop_tether)
    atexit.register(state.camera.stop_folder_watch)
    actual_port = server.server_address[1]
    lan_ip = get_lan_ip()
    print(f"IISPP GradBooth running at http://localhost:{actual_port}")
    if lan_ip != "127.0.0.1":
        print(f"Local Wi-Fi QR address: http://{lan_ip}:{actual_port}")
    print(f"Storage directory: {state.paths.data_dir}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down IISPP GradBooth...")
    finally:
        state.shutting_down = True
        with state.event_cond:
            state.event_cond.notify_all()
        state.camera.stop_live_view()
        state.camera.stop_tether()
        state.camera.stop_folder_watch()
        state.sync_pool.shutdown(wait=False)
        server.server_close()


def main() -> None:
    parser = argparse.ArgumentParser(description="IISPP GradBooth graduation photobooth")
    parser.add_argument("--host", default="0.0.0.0", help="Bind host (default: 0.0.0.0)")
    parser.add_argument("--port", type=int, default=8000, help="Bind port (default: 8000)")
    args = parser.parse_args()
    run_server(host=args.host, port=args.port)


if __name__ == "__main__":
    main()
