"""Minimal self-check for Canon M50/77D detection, settings, and HTTP API."""

from __future__ import annotations

import base64
import ctypes
import io
import json
import tempfile
import threading
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

from PIL import Image

from app import create_server
from camera import (
    GP_EVENT_CAPTURE_COMPLETE,
    GP_EVENT_FILE_ADDED,
    GP_EVENT_TIMEOUT,
    GP_EVENT_UNKNOWN,
    GP_OK,
    CameraController,
    _CameraFilePath,
    parse_auto_detect,
    short_camera_label,
)
from config import FRAME_TEMPLATES, FRAME_THEMES
from imaging import build_collage_image
from qr import render_qr_svg

AUTH_HDR = {"X-Team-Password": "123456"}


def _req(url: str, body: dict | None = None, method: str | None = None, auth: bool = True) -> urllib.request.Request:
    headers: dict[str, str] = {}
    if auth:
        headers.update(AUTH_HDR)
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode("utf-8")
    return urllib.request.Request(url, data=data, headers=headers, method=method)


def _expect_401(req: urllib.request.Request) -> None:
    try:
        urllib.request.urlopen(req)
        raise AssertionError(f"Expected 401 for {req.full_url}")
    except urllib.error.HTTPError as err:
        assert err.code == 401, (req.full_url, err.code)


def check_dual_camera_parsing() -> None:
    sample = (
        "Model                          Port\n"
        "----------------------------------------------------------\n"
        "Canon EOS M50                  usb:001,004\n"
        "Canon EOS 77D                  usb:001,007\n"
    )
    cams = parse_auto_detect(sample)
    assert len(cams) == 2, cams
    assert cams[0] == {"model": "Canon EOS M50", "port": "usb:001,004"}
    assert cams[1] == {"model": "Canon EOS 77D", "port": "usb:001,007"}
    assert short_camera_label(cams[0]["model"]) == "Canon M50"
    assert short_camera_label(cams[1]["model"]) == "Canon 77D"


def check_http_flow() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        server, _ = create_server(host="127.0.0.1", port=0, data_dir=Path(tmp))
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://127.0.0.1:{port}"
            # Verify protected endpoints reject unauthenticated requests
            _expect_401(_req(f"{base}/api/status", auth=False))
            _expect_401(_req(f"{base}/api/sessions", auth=False))

            # Verify /api/auth/me and login flow (wrong password -> 401, 123456 -> cookie)
            with urllib.request.urlopen(f"{base}/api/auth/me") as r:
                me = json.loads(r.read())
            assert me["authenticated"] is False and me["backend"] == "local-sqlite"
            _expect_401(_req(f"{base}/api/auth/login", {"password": "wrong"}, method="POST", auth=False))
            with urllib.request.urlopen(_req(f"{base}/api/auth/login", {"password": "123456"}, method="POST", auth=False)) as r:
                login_data = json.loads(r.read())
                assert login_data["ok"] is True
                assert "gradbooth_team=" in (r.headers.get("Set-Cookie") or "")

            with urllib.request.urlopen(_req(f"{base}/api/status")) as r:
                status = json.loads(r.read())
            assert status["settings"]["countdown_seconds"] == 3

            # Update countdown_seconds setting
            with urllib.request.urlopen(_req(f"{base}/api/settings", {"countdown_seconds": 5}, method="PATCH")) as r:
                updated = json.loads(r.read())
            assert updated["settings"]["countdown_seconds"] == 5

            # Upload a portrait and verify print-ready output
            buf = io.BytesIO()
            Image.new("RGB", (600, 900), (120, 40, 60)).save(buf, format="JPEG")
            b64 = base64.b64encode(buf.getvalue()).decode()
            with urllib.request.urlopen(_req(f"{base}/api/capture/upload", {"image_data": b64, "source": "upload"}, method="POST")) as r:
                created = json.loads(r.read())
            assert created["photo"]["id"].startswith("GB-")
            assert created["stats"]["total_photos"] == 1
            photo = created["photo"]
            assert photo["original_filename"].endswith(".png"), photo
            assert photo["thumb_filename"].endswith(".png"), photo
            assert photo["print_filename"].endswith(".png"), photo
            assert not (Path(tmp) / "print" / photo["print_filename"]).exists()

            _expect_401(_req(f"{base}{photo['original_url']}", auth=False))
            with urllib.request.urlopen(_req(f"{base}{photo['original_url']}")) as r:
                assert r.headers.get("Content-Type") == "image/png"
                assert "immutable" in (r.headers.get("Cache-Control") or "")
                assert Image.open(io.BytesIO(r.read())).format == "PNG"

            # Patch photo metadata to trigger regenerate_print_file and verify PNG print output
            with urllib.request.urlopen(_req(f"{base}/api/photos/{photo['id']}", {"student_name": "Test Graduate"}, method="PATCH")) as r:
                patched = json.loads(r.read())["photo"]
            assert (Path(tmp) / "print" / patched["print_filename"]).is_file()
            with urllib.request.urlopen(_req(f"{base}{patched['print_url']}")) as r:
                assert r.headers.get("Content-Type") == "image/png"
                assert Image.open(io.BytesIO(r.read())).format == "PNG"

            # Verify legacy .jpg files still serve with image/jpeg
            legacy_name = "legacy_test.jpg"
            Image.new("RGB", (64, 64), (20, 30, 40)).save(
                Path(tmp) / "originals" / legacy_name,
                format="JPEG",
            )
            with urllib.request.urlopen(_req(f"{base}/media/originals/{legacy_name}")) as r:
                assert r.headers.get("Content-Type") == "image/jpeg"
                assert Image.open(io.BytesIO(r.read())).format == "JPEG"
        finally:
            server.shutdown()
            server.server_close()


def check_live_stream_endpoint() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        server, state = create_server(host="127.0.0.1", port=0, data_dir=Path(tmp))
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            buf = io.BytesIO()
            Image.new("RGB", (64, 48), (10, 80, 140)).save(buf, format="JPEG")
            sample_jpg = buf.getvalue()

            def fake_iter_live_frames(port: str = ""):
                yield sample_jpg
                yield sample_jpg

            state.camera.iter_live_frames = fake_iter_live_frames  # type: ignore[method-assign]
            with urllib.request.urlopen(_req(f"http://127.0.0.1:{port}/api/camera/live")) as r:
                ct = r.headers.get("Content-Type", "")
                assert "multipart/x-mixed-replace" in ct, ct
                body = r.read()
                assert body.count(b"Content-Type: image/jpeg") == 2
                assert sample_jpg in body
        finally:
            server.shutdown()
            server.server_close()


def check_collages_and_qr() -> None:
    sample_imgs = [Image.new("RGB", (600, 400), (40 + i * 20, 60, 120)) for i in range(8)]
    for tpl_id, tpl in FRAME_TEMPLATES.items():
        img = build_collage_image(
            sample_imgs,
            template_id=tpl_id,
            theme_id="iispp_ivory",
            student_name="Sokha Chan",
            department="International Relations",
        )
        assert img.size == tpl["size"], (tpl_id, img.size, tpl["size"])
    for theme_id in FRAME_THEMES:
        img = build_collage_image(sample_imgs[:6], template_id="grid_6", theme_id=theme_id, scale=0.5)
        assert img.width == 1200 and img.height == 1800, (theme_id, img.size)
    maroon_hd = build_collage_image(sample_imgs[:6], template_id="grid_6", theme_id="iispp_maroon", scale=1.0)
    assert maroon_hd.size == (2400, 3600), maroon_hd.size
    # Verify right-side IISPP wordmark in dark-theme footer was recolored to bright ivory
    footer_crop = maroon_hd.crop((1200, 2900, 1750, 3250))
    raw = footer_crop.tobytes()
    assert any(raw[i] > 230 and raw[i + 1] > 225 and raw[i + 2] > 200 for i in range(0, len(raw), 3)), "Dark-theme logo wordmark should be ivory"

    svg = render_qr_svg("https://iispp.vercel.app/share/abc123def456")
    assert svg.startswith(b"<svg") and b"<rect" in svg


def check_sessions_and_passwordless_share_flow() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        server, _ = create_server(host="127.0.0.1", port=0, data_dir=Path(tmp))
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://127.0.0.1:{port}"
            # Create a session cluster
            with urllib.request.urlopen(_req(f"{base}/api/sessions", {"student_name": "Dara Sok", "frame_template": "grid_8"}, method="POST")) as r:
                session = json.loads(r.read())["session"]
            sid = session["id"]
            token = session["share_token"]
            assert len(token) == 24, token

            # Upload 6 shots into the session
            photo_ids = []
            for i in range(6):
                buf = io.BytesIO()
                Image.new("RGB", (400, 300), (30 * i, 90, 150)).save(buf, format="JPEG")
                b64 = base64.b64encode(buf.getvalue()).decode()
                with urllib.request.urlopen(_req(f"{base}/api/capture/upload", {"session_id": sid, "image_data": b64, "source": "upload"}, method="POST")) as r:
                    photo_ids.append(json.loads(r.read())["photo"]["id"])

            # Live preview endpoint
            with urllib.request.urlopen(_req(f"{base}/api/sessions/{sid}/preview?template=grid_6&theme=iispp_maroon")) as r:
                assert r.headers.get("Content-Type") == "image/png"
                im = Image.open(io.BytesIO(r.read()))
                assert im.format == "PNG"
                assert im.width > 0 and im.height > 0

            # Build final 6-photo collage -> produces passwordless /share/<token>
            with urllib.request.urlopen(_req(
                f"{base}/api/sessions/{sid}/collage",
                {
                    "frame_template": "grid_6",
                    "frame_theme": "midnight_navy",
                    "selected_photo_ids": photo_ids,
                },
                method="POST",
            )) as r:
                res = json.loads(r.read())
            assert res["session"]["share_source"] == "database"
            assert f"/share/{token}" in res["session"]["share_url"]
            assert res["session"]["collage_url"].startswith("/media/collages/")

            with urllib.request.urlopen(_req(f"{base}{res['session']['collage_url']}")) as r:
                assert r.headers.get("Content-Type") == "image/png"
                assert Image.open(io.BytesIO(r.read())).format == "PNG"

            # Verify ZIP export
            with urllib.request.urlopen(_req(f"{base}/api/export/zip")) as r:
                assert r.headers.get("Content-Type") == "application/zip"
                with zipfile.ZipFile(io.BytesIO(r.read())) as zf:
                    names = zf.namelist()
                    orig_names = [n for n in names if n.startswith("originals/")]
                    print_names = [n for n in names if n.startswith("print_ready/")]
                    assert len(orig_names) == 6 and all(n.endswith(".png") for n in orig_names), orig_names
                    assert len(print_names) == 6 and all(n.endswith(".png") for n in print_names), print_names

            # Public passwordless QR + share page + share media (NO auth header!)
            with urllib.request.urlopen(f"{base}{res['session']['qr_url']}") as r:
                assert "image/svg+xml" in r.headers.get("Content-Type", "")
                assert b"<svg" in r.read()
            with urllib.request.urlopen(f"{base}/share/{token}") as r:
                page = r.read().decode()
                assert "Dara Sok" in page and "Download Framed Photo" in page
            with urllib.request.urlopen(f"{base}/media/share/{token}/collage") as r:
                assert r.headers.get("Content-Type") == "image/png"
            with urllib.request.urlopen(f"{base}/media/share/{token}/photo/{photo_ids[0]}") as r:
                assert r.headers.get("Content-Type") == "image/png"
        finally:
            server.shutdown()
            server.server_close()


def check_physical_shutter_and_sse() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        server, state = create_server(host="127.0.0.1", port=0, data_dir=Path(tmp))
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://127.0.0.1:{port}"
            # Create and activate a session
            with urllib.request.urlopen(_req(f"{base}/api/sessions", {"student_name": "Shutter Test"}, method="POST")) as r:
                sid = json.loads(r.read())["session"]["id"]

            # Connect SSE client in background
            received: list[dict] = []

            def read_sse() -> None:
                with urllib.request.urlopen(_req(f"{base}/api/events"), timeout=5) as r:
                    for raw_line in r:
                        line = raw_line.decode("utf-8", errors="replace").strip()
                        if line.startswith("data: "):
                            received.append(json.loads(line[6:]))
                            break

            sse_thread = threading.Thread(target=read_sse, daemon=True)
            sse_thread.start()
            time.sleep(0.15)

            # Simulate camera physical shutter event callback
            buf = io.BytesIO()
            Image.new("RGB", (500, 333), (120, 30, 50)).save(buf, format="JPEG")
            assert state.camera._on_shutter_photo is not None
            state.camera._on_shutter_photo(buf.getvalue(), "Canon M50 (Shutter)")

            sse_thread.join(timeout=3.0)
            assert len(received) == 1, received
            assert received[0]["type"] == "photo_added"
            assert received[0]["session_id"] == sid
            assert received[0]["photo"]["source"] == "Canon M50 (Shutter)"

            # Verify session now contains the camera-shutter photo
            with urllib.request.urlopen(_req(f"{base}/api/sessions/{sid}")) as r:
                sess = json.loads(r.read())["session"]
            assert sess["photo_count"] == 1
        finally:
            state.shutting_down = True
            with state.event_cond:
                state.event_cond.notify_all()
            server.shutdown()
            server.server_close()


def check_physical_shutter_event_drain() -> None:
    """Verify >16 UNKNOWN events, RAM capt0000.jpg reuse, busy retry, and DCIM fallback scan."""

    class FakeGP:
        def __init__(self) -> None:
            self.events: list[tuple[int, tuple[str, str] | None]] = []
            self.folders: dict[str, list[str]] = {}
            self.files: dict[str, list[str]] = {}
            self.file_bytes: dict[tuple[str, str], bytes] = {}
            self.fail_get_attempts = 0
            self._next_file_id = 1
            self._file_buffers: dict[int, bytes] = {}
            self._lists: dict[int, list[str]] = {}
            self._keepalive: list[ctypes.c_char_p] = []

        def gp_file_new(self, ptr_out) -> int:
            fid = self._next_file_id
            self._next_file_id += 1
            self._file_buffers[fid] = b""
            ptr_out._obj.value = fid
            return GP_OK

        def gp_file_free(self, gp_file) -> int:
            val = gp_file.value if hasattr(gp_file, "value") else gp_file
            self._file_buffers.pop(val, None)
            return GP_OK

        def gp_camera_file_get(self, cam, folder_b, name_b, ftype, gp_file, ctx) -> int:
            if self.fail_get_attempts > 0:
                self.fail_get_attempts -= 1
                return -110  # GP_ERROR_CAMERA_BUSY
            key = (folder_b.decode("utf-8"), name_b.decode("utf-8"))
            data = self.file_bytes.get(key, b"")
            if not data:
                return -108
            val = gp_file.value if hasattr(gp_file, "value") else gp_file
            self._file_buffers[val] = data
            return GP_OK

        def gp_camera_wait_for_event(self, cam, timeout_ms, ev_type_ref, ev_data_ref, ctx) -> int:
            if not self.events:
                ev_type_ref._obj.value = GP_EVENT_TIMEOUT
                ev_data_ref._obj.value = None
                return GP_OK
            ev_t, ev_payload = self.events.pop(0)
            ev_type_ref._obj.value = ev_t
            if ev_payload is not None:
                cpath = _CameraFilePath()
                cpath.folder = ev_payload[0].encode("utf-8")
                cpath.name = ev_payload[1].encode("utf-8")
                self._keepalive.append(cpath)  # type: ignore[arg-type]
                ev_data_ref._obj.value = ctypes.addressof(cpath)
            else:
                ev_data_ref._obj.value = None
            return GP_OK

        def gp_list_new(self, list_ptr_out) -> int:
            lid = self._next_file_id
            self._next_file_id += 1
            self._lists[lid] = []
            list_ptr_out._obj.value = lid
            return GP_OK

        def gp_list_free(self, gp_list) -> int:
            val = gp_list.value if hasattr(gp_list, "value") else gp_list
            self._lists.pop(val, None)
            return GP_OK

        def gp_camera_folder_list_folders(self, cam, folder_b, gp_list, ctx) -> int:
            val = gp_list.value if hasattr(gp_list, "value") else gp_list
            self._lists[val] = list(self.folders.get(folder_b.decode("utf-8"), []))
            return GP_OK

        def gp_camera_folder_list_files(self, cam, folder_b, gp_list, ctx) -> int:
            val = gp_list.value if hasattr(gp_list, "value") else gp_list
            self._lists[val] = list(self.files.get(folder_b.decode("utf-8"), []))
            return GP_OK

        def gp_list_count(self, gp_list) -> int:
            val = gp_list.value if hasattr(gp_list, "value") else gp_list
            return len(self._lists.get(val, []))

        def gp_list_get_name(self, gp_list, idx, name_ptr_out) -> int:
            val = gp_list.value if hasattr(gp_list, "value") else gp_list
            items = self._lists.get(val, [])
            buf = ctypes.c_char_p(items[idx].encode("utf-8"))
            self._keepalive.append(buf)
            name_ptr_out._obj.value = buf.value
            return GP_OK

    class FakeLib:
        def __init__(self) -> None:
            self.gp = FakeGP()
            self.libc = type("FakeLibc", (), {"free": staticmethod(lambda ptr: None)})()

        def err_str(self, rc: int) -> str:
            return f"err {rc}"

        def read_file_bytes(self, gp_file) -> bytes:
            val = gp_file.value if hasattr(gp_file, "value") else gp_file
            return self.gp._file_buffers.get(val, b"")

    ctrl = CameraController()
    lib = FakeLib()
    cam = ctypes.c_void_p(1)
    ctx = ctypes.c_void_p(1)

    # Case A: 25 UNKNOWN events before FILE_ADDED + busy retry on first download
    lib.gp.file_bytes[("/store_00010001/DCIM/100CANON", "IMG_0001.JPG")] = b"JPEGDATA1"
    lib.gp.fail_get_attempts = 1
    lib.gp.events = [(GP_EVENT_UNKNOWN, None)] * 25 + [
        (GP_EVENT_FILE_ADDED, ("/store_00010001/DCIM/100CANON", "IMG_0001.JPG")),
        (GP_EVENT_CAPTURE_COMPLETE, None),
    ]
    got_a = ctrl._drain_camera_events_unlocked(lib, cam, ctx)  # type: ignore[arg-type]
    assert len(got_a) == 1 and got_a[0][2] == b"JPEGDATA1", got_a

    # Case B: Canon Internal RAM reuses ("/", "capt0000.jpg") across consecutive shots
    lib.gp.file_bytes[("/", "capt0000.jpg")] = b"RAMSHOT1"
    lib.gp.events = [(GP_EVENT_FILE_ADDED, ("/", "capt0000.jpg"))]
    got_b1 = ctrl._drain_camera_events_unlocked(lib, cam, ctx)  # type: ignore[arg-type]
    assert len(got_b1) == 1 and got_b1[0][2] == b"RAMSHOT1", got_b1

    lib.gp.file_bytes[("/", "capt0000.jpg")] = b"RAMSHOT2"
    lib.gp.events = [(GP_EVENT_FILE_ADDED, ("/", "capt0000.jpg"))]
    got_b2 = ctrl._drain_camera_events_unlocked(lib, cam, ctx)  # type: ignore[arg-type]
    assert len(got_b2) == 1 and got_b2[0][2] == b"RAMSHOT2", got_b2

    # Case C: CAPTURE_COMPLETE with missing FILE_ADDED triggers DCIM scan fallback
    lib.gp.folders = {
        "/": ["store_00010001"],
        "/store_00010001": ["DCIM"],
        "/store_00010001/DCIM": ["100CANON"],
    }
    lib.gp.files = {"/store_00010001/DCIM/100CANON": ["IMG_0001.JPG", "IMG_0002.JPG"]}
    lib.gp.file_bytes[("/store_00010001/DCIM/100CANON", "IMG_0002.JPG")] = b"JPEGDATA2"
    lib.gp.events = [(GP_EVENT_CAPTURE_COMPLETE, None)]
    got_c = ctrl._drain_camera_events_unlocked(lib, cam, ctx)  # type: ignore[arg-type]
    assert len(got_c) == 1 and got_c[0][1] == "IMG_0002.JPG" and got_c[0][2] == b"JPEGDATA2", got_c


def check_folder_watch_and_cors() -> None:
    with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as watch_tmp:
        watch_dir = Path(watch_tmp)
        # Pre-existing image must be ignored
        Image.new("RGB", (100, 100), (10, 10, 10)).save(watch_dir / "old.jpg", format="JPEG")

        server, state = create_server(host="127.0.0.1", port=0, data_dir=Path(tmp))
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://127.0.0.1:{port}"
            # Verify CORS + Private Network Access headers on OPTIONS and GET
            opt_req = urllib.request.Request(f"{base}/api/status", method="OPTIONS")
            with urllib.request.urlopen(opt_req) as r:
                assert r.status == 204
                assert r.headers.get("Access-Control-Allow-Origin") == "*"
                assert r.headers.get("Access-Control-Allow-Private-Network") == "true"

            with urllib.request.urlopen(_req(f"{base}/api/status")) as r:
                assert r.headers.get("Access-Control-Allow-Origin") == "*"

            # Verify /webusb-canon.js and /GradBooth_Windows_Camera.bat static serving and token auth flow
            with urllib.request.urlopen(f"{base}/webusb-canon.js") as r:
                assert r.status == 200
                ct = r.headers.get("Content-Type", "")
                assert "javascript" in ct, ct
                assert b"CanonWebUsbController" in r.read()

            with urllib.request.urlopen(f"{base}/GradBooth_Windows_Camera.bat") as r:
                assert r.status == 200
                assert b"#__PS_START__" in r.read()

            with urllib.request.urlopen(_req(f"{base}/api/auth/me", auth=False)) as r:
                me_anon = json.loads(r.read())
                assert me_anon["authenticated"] is False and "token" not in me_anon

            with urllib.request.urlopen(_req(f"{base}/api/auth/me", auth=True)) as r:
                me_authed = json.loads(r.read())
                assert me_authed["authenticated"] is True and me_authed.get("token")
                tok = me_authed["token"]

            with urllib.request.urlopen(f"{base}/api/status?token={tok}") as r:
                assert r.status == 200

            with urllib.request.urlopen(_req(f"{base}/api/sessions", {"student_name": "Folder Watch"}, method="POST")) as r:
                sid = json.loads(r.read())["session"]["id"]

            buf = io.BytesIO()
            Image.new("RGB", (120, 90), (40, 80, 120)).save(buf, format="PNG")
            b64 = base64.b64encode(buf.getvalue()).decode("ascii")
            with urllib.request.urlopen(_req(f"{base}/api/capture/upload", {"session_id": sid, "source": "upload", "image_data": f"data:image/png;base64,{b64}"}, method="POST")) as r:
                up_res = json.loads(r.read())
            orig_url = up_res["photo"]["original_url"]
            _expect_401(_req(f"{base}{orig_url}", auth=False))
            with urllib.request.urlopen(f"{base}{orig_url}?token={tok}") as r:
                assert r.status == 200 and r.headers.get("Content-Type") == "image/png"

            received: list[dict] = []

            def read_sse() -> None:
                with urllib.request.urlopen(_req(f"{base}/api/events"), timeout=5) as r:
                    for raw_line in r:
                        line = raw_line.decode("utf-8", errors="replace").strip()
                        if line.startswith("data: "):
                            received.append(json.loads(line[6:]))
                            break

            sse_thread = threading.Thread(target=read_sse, daemon=True)
            sse_thread.start()
            time.sleep(0.15)

            with urllib.request.urlopen(_req(f"{base}/api/camera/folder-watch", {"enabled": True, "path": str(watch_dir), "session_id": sid}, method="POST")) as r:
                fw_res = json.loads(r.read())
            assert fw_res["camera"]["folder_watch_running"] is True

            time.sleep(0.4)
            assert len(received) == 0, "Pre-existing file should not be imported"

            Image.new("RGB", (320, 240), (20, 120, 180)).save(
                watch_dir / "new_shot.jpg", format="JPEG"
            )
            sse_thread.join(timeout=4.0)
            assert len(received) == 1, received
            assert received[0]["photo"]["source"] == "Camera Folder"

            with urllib.request.urlopen(_req(f"{base}/api/camera/folder-watch", {"enabled": False}, method="POST")) as r:
                assert json.loads(r.read())["camera"]["folder_watch_running"] is False
        finally:
            state.shutting_down = True
            with state.event_cond:
                state.event_cond.notify_all()
            state.camera.stop_folder_watch()
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    check_dual_camera_parsing()
    check_http_flow()
    check_live_stream_endpoint()
    check_collages_and_qr()
    check_sessions_and_passwordless_share_flow()
    check_physical_shutter_and_sse()
    check_physical_shutter_event_drain()
    check_folder_watch_and_cors()
    print("OK: all booth, auth, passwordless share, physical shutter, folder watch, CORS, collage, and QR tests passed")
