"""SQLite persistence layer for IISPP GradBooth."""

from __future__ import annotations

import csv
import io
import json
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from config import DEFAULT_SETTINGS, DEPARTMENTS, FRAME_TEMPLATES, FRAME_THEMES, PAPER_SIZES

_DEPT_BY_LOWER = {dept.lower(): dept for dept in DEPARTMENTS}


def normalize_department(value: str) -> str:
    """Validate and canonicalize an IISPP department name (empty string allowed)."""
    cleaned = str(value or "").strip()
    if not cleaned:
        return ""
    matched = _DEPT_BY_LOWER.get(cleaned.lower())
    if matched is None:
        valid = ", ".join(DEPARTMENTS)
        raise ValueError(f"Invalid department '{cleaned}'. Must be one of: {valid}.")
    return matched


def utc_now_iso() -> str:
    """Return an ISO-8601 UTC timestamp without fractional seconds."""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


class Database:
    """Thread-safe SQLite wrapper using short-lived connections in WAL mode."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.init_db()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path, timeout=10.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def init_db(self) -> None:
        """Create schema tables and seed default settings."""
        with self._connect() as conn:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS graduates (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    student_id TEXT UNIQUE NOT NULL,
                    full_name TEXT NOT NULL,
                    department TEXT DEFAULT '',
                    status TEXT DEFAULT 'waiting',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    id TEXT PRIMARY KEY,
                    session_number INTEGER NOT NULL,
                    label TEXT DEFAULT '',
                    graduate_id INTEGER,
                    student_id TEXT DEFAULT '',
                    student_name TEXT DEFAULT '',
                    department TEXT DEFAULT '',
                    status TEXT DEFAULT 'shooting',
                    frame_template TEXT DEFAULT 'grid_6',
                    frame_theme TEXT DEFAULT 'iispp_ivory',
                    selected_photo_ids TEXT DEFAULT '[]',
                    collage_filename TEXT DEFAULT '',
                    drive_url TEXT DEFAULT '',
                    drive_folder_url TEXT DEFAULT '',
                    share_token TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(graduate_id) REFERENCES graduates(id) ON DELETE SET NULL
                );

                CREATE TABLE IF NOT EXISTS photos (
                    id TEXT PRIMARY KEY,
                    session_id TEXT DEFAULT '',
                    graduate_id INTEGER,
                    student_id TEXT DEFAULT '',
                    student_name TEXT DEFAULT '',
                    department TEXT DEFAULT '',
                    source TEXT NOT NULL,
                    original_filename TEXT NOT NULL,
                    thumb_filename TEXT NOT NULL,
                    print_filename TEXT NOT NULL,
                    frame_enabled INTEGER DEFAULT 1,
                    notes TEXT DEFAULT '',
                    printed_count INTEGER DEFAULT 0,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(graduate_id) REFERENCES graduates(id) ON DELETE SET NULL
                );

                CREATE TABLE IF NOT EXISTS print_jobs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    photo_id TEXT NOT NULL,
                    printer_name TEXT NOT NULL,
                    copies INTEGER DEFAULT 1,
                    paper_size TEXT DEFAULT '4x6',
                    status TEXT NOT NULL,
                    cups_job_id TEXT DEFAULT '',
                    error_message TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(photo_id) REFERENCES photos(id) ON DELETE CASCADE
                );
                """
            )
            cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(photos)").fetchall()
            }
            if "session_id" not in cols:
                conn.execute("ALTER TABLE photos ADD COLUMN session_id TEXT DEFAULT ''")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_photos_session_id ON photos(session_id)")

            sess_cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(sessions)").fetchall()
            }
            if "share_token" not in sess_cols:
                conn.execute("ALTER TABLE sessions ADD COLUMN share_token TEXT DEFAULT ''")
            missing_tokens = conn.execute(
                "SELECT id FROM sessions WHERE trim(COALESCE(share_token, '')) = ''"
            ).fetchall()
            for r in missing_tokens:
                conn.execute(
                    "UPDATE sessions SET share_token = ? WHERE id = ?",
                    (secrets.token_hex(12), r["id"]),
                )
            conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_share_token ON sessions(share_token)"
            )

            for key, value in DEFAULT_SETTINGS.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
                    (key, json.dumps(value)),
                )

    # ------------------------------------------------------------------
    # Settings
    # ------------------------------------------------------------------
    def get_settings(self) -> dict[str, Any]:
        """Return all settings merged with defaults."""
        result = dict(DEFAULT_SETTINGS)
        with self._connect() as conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
        for row in rows:
            try:
                result[row["key"]] = json.loads(row["value"])
            except json.JSONDecodeError:
                result[row["key"]] = row["value"]
        return result

    def update_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        """Validate and persist allowed setting keys."""
        allowed = set(DEFAULT_SETTINGS.keys())
        updates: dict[str, Any] = {}
        for key, value in patch.items():
            if key not in allowed:
                continue
            if key in {"frame_enabled", "auto_print", "share_include_originals"}:
                updates[key] = bool(value)
            elif key == "frame_template":
                updates[key] = value if value in FRAME_TEMPLATES else "grid_6"
            elif key == "frame_theme":
                updates[key] = value if value in FRAME_THEMES else "iispp_ivory"
            elif key == "copies":
                try:
                    updates[key] = max(1, min(10, int(value)))
                except (TypeError, ValueError):
                    updates[key] = 1
            elif key == "countdown_seconds":
                try:
                    sec = int(value)
                    updates[key] = sec if sec in {0, 3, 5} else max(0, min(10, sec))
                except (TypeError, ValueError):
                    updates[key] = 3
            elif key == "paper_size":
                updates[key] = value if value in PAPER_SIZES else "4x6"
            elif key == "capture_mode":
                updates[key] = (
                    value if value in {"canon", "webcam", "upload"} else "canon"
                )
            else:
                updates[key] = str(value).strip()

        if updates:
            with self._connect() as conn:
                for key, value in updates.items():
                    conn.execute(
                        """
                        INSERT INTO settings (key, value) VALUES (?, ?)
                        ON CONFLICT(key) DO UPDATE SET value = excluded.value
                        """,
                        (key, json.dumps(value)),
                    )
        return self.get_settings()

    # ------------------------------------------------------------------
    # Graduates
    # ------------------------------------------------------------------
    def list_graduates(self, q: str = "", department: str = "") -> list[dict[str, Any]]:
        """List graduates, optionally filtered by search query or department."""
        clauses: list[str] = []
        params: list[Any] = []

        query = q.strip().lower()
        if query:
            like = f"%{query}%"
            clauses.append(
                "(lower(student_id) LIKE ? OR lower(full_name) LIKE ? OR lower(department) LIKE ?)"
            )
            params.extend([like, like, like])

        dept = normalize_department(department) if department.strip() else ""
        if dept:
            clauses.append("department = ?")
            params.append(dept)

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"SELECT * FROM graduates {where_sql} ORDER BY id ASC"
        with self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [dict(row) for row in rows]

    def get_graduate_by_student_id(self, student_id: str) -> dict[str, Any] | None:
        """Find a graduate by exact student_id."""
        sid = student_id.strip()
        if not sid:
            return None
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM graduates WHERE student_id = ?", (sid,)
            ).fetchone()
        return dict(row) if row else None

    def add_graduate(
        self, student_id: str, full_name: str, department: str = ""
    ) -> dict[str, Any]:
        """Insert or update a single graduate record."""
        sid = student_id.strip()
        name = full_name.strip()
        dept = normalize_department(department)
        if not sid or not name:
            raise ValueError("Both student_id and full_name are required.")
        now = utc_now_iso()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO graduates (student_id, full_name, department, status, created_at)
                VALUES (?, ?, ?, 'waiting', ?)
                ON CONFLICT(student_id) DO UPDATE SET
                    full_name = excluded.full_name,
                    department = excluded.department
                """,
                (sid, name, dept, now),
            )
            row = conn.execute(
                "SELECT * FROM graduates WHERE student_id = ?", (sid,)
            ).fetchone()
        return dict(row)

    def import_graduates_csv(self, csv_text: str) -> int:
        """Bulk-import graduates from CSV text. Returns count of upserted rows."""
        cleaned = csv_text.strip()
        if not cleaned:
            return 0
        reader = csv.reader(io.StringIO(cleaned))
        rows = list(reader)
        if not rows:
            return 0

        header_tokens = {col.strip().lower() for col in rows[0]}
        has_header = bool(
            header_tokens
            & {"student_id", "id", "full_name", "name", "department", "faculty", "major"}
        )
        start_idx = 1 if has_header else 0

        col_map = {"student_id": 0, "full_name": 1, "department": 2}
        if has_header:
            for idx, col in enumerate(rows[0]):
                norm = col.strip().lower()
                if norm in {"student_id", "id", "student id"}:
                    col_map["student_id"] = idx
                elif norm in {"full_name", "name", "student_name", "full name"}:
                    col_map["full_name"] = idx
                elif norm in {"department", "faculty", "major"}:
                    col_map["department"] = idx

        parsed_rows: list[tuple[str, str, str]] = []
        for line_no, raw in enumerate(rows[start_idx:], start=start_idx + 1):
            if not raw or all(not cell.strip() for cell in raw):
                continue
            sid_idx = col_map["student_id"]
            name_idx = col_map["full_name"]
            dept_idx = col_map["department"]
            sid = raw[sid_idx].strip() if sid_idx < len(raw) else ""
            name = raw[name_idx].strip() if name_idx < len(raw) else ""
            raw_dept = raw[dept_idx].strip() if dept_idx < len(raw) else ""
            if not sid or not name:
                continue
            try:
                dept = normalize_department(raw_dept)
            except ValueError as exc:
                raise ValueError(f"Row {line_no}: {exc}") from exc
            parsed_rows.append((sid, name, dept))

        now = utc_now_iso()
        with self._connect() as conn:
            for sid, name, dept in parsed_rows:
                conn.execute(
                    """
                    INSERT INTO graduates (student_id, full_name, department, status, created_at)
                    VALUES (?, ?, ?, 'waiting', ?)
                    ON CONFLICT(student_id) DO UPDATE SET
                        full_name = excluded.full_name,
                        department = excluded.department
                    """,
                    (sid, name, dept, now),
                )
        return len(parsed_rows)

    def delete_graduate(self, grad_id: int) -> bool:
        """Delete a graduate by primary key."""
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM graduates WHERE id = ?", (grad_id,))
            return cur.rowcount > 0

    # ------------------------------------------------------------------
    # Photobooth Sessions (Clusters)
    # ------------------------------------------------------------------
    def create_session(self, record: dict[str, Any]) -> dict[str, Any]:
        """Create a new photobooth session (cluster) for a senior or group."""
        now = record.get("created_at") or utc_now_iso()
        student_id = str(record.get("student_id", "")).strip()
        student_name = str(record.get("student_name", "")).strip()
        department = normalize_department(str(record.get("department", "")))
        frame_template = str(record.get("frame_template") or "grid_6")
        if frame_template not in FRAME_TEMPLATES:
            frame_template = "grid_6"
        frame_theme = str(record.get("frame_theme") or "iispp_ivory")
        if frame_theme not in FRAME_THEMES:
            frame_theme = "iispp_ivory"

        raw_grad_id = record.get("graduate_id")
        try:
            grad_id_val = int(raw_grad_id) if raw_grad_id not in (None, "") else None
        except (TypeError, ValueError):
            grad_id_val = None

        with self._connect() as conn:
            resolved_grad_id = self._resolve_graduate_id(conn, grad_id_val, student_id)
            max_row = conn.execute(
                "SELECT COALESCE(MAX(session_number), 0) AS max_num FROM sessions"
            ).fetchone()
            next_num = int(max_row["max_num"]) + 1
            label = str(record.get("label", "")).strip() or student_name or f"Session #{next_num}"
            share_token = str(record.get("share_token") or "").strip() or secrets.token_hex(12)
            conn.execute(
                """
                INSERT INTO sessions (
                    id, session_number, label, graduate_id, student_id, student_name,
                    department, status, frame_template, frame_theme, selected_photo_ids,
                    collage_filename, drive_url, drive_folder_url, share_token, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    record["id"],
                    next_num,
                    label,
                    resolved_grad_id,
                    student_id,
                    student_name,
                    department,
                    str(record.get("status") or "shooting"),
                    frame_template,
                    frame_theme,
                    json.dumps(list(record.get("selected_photo_ids") or [])),
                    str(record.get("collage_filename") or ""),
                    str(record.get("drive_url") or ""),
                    str(record.get("drive_folder_url") or ""),
                    share_token,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM sessions WHERE id = ?", (record["id"],)
            ).fetchone()
        return self._row_to_session(row)

    def get_session_by_share_token(self, share_token: str) -> dict[str, Any] | None:
        """Fetch a single session with its photos strictly by public share_token."""
        token = share_token.strip()
        if not token:
            return None
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM sessions WHERE share_token = ?", (token,)
            ).fetchone()
            if not row:
                return None
            photo_rows = conn.execute(
                "SELECT * FROM photos WHERE session_id = ? ORDER BY created_at ASC, rowid ASC",
                (row["id"],),
            ).fetchall()
        session = self._row_to_session(row)
        session["photos"] = [self._row_to_photo(r) for r in photo_rows]
        session["photo_count"] = len(session["photos"])
        return session

    def get_session(self, session_id: str) -> dict[str, Any] | None:
        """Fetch a single session with its photos."""
        sid = session_id.strip()
        if not sid:
            return None
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM sessions WHERE id = ?", (sid,)
            ).fetchone()
            if not row:
                return None
            photo_rows = conn.execute(
                "SELECT * FROM photos WHERE session_id = ? ORDER BY created_at ASC, rowid ASC",
                (sid,),
            ).fetchall()
        session = self._row_to_session(row)
        session["photos"] = [self._row_to_photo(r) for r in photo_rows]
        session["photo_count"] = len(session["photos"])
        return session

    def list_sessions(
        self, q: str = "", department: str = ""
    ) -> list[dict[str, Any]]:
        """List photobooth sessions newest-first with their grouped photos."""
        clauses: list[str] = []
        params: list[Any] = []

        query = q.strip().lower()
        if query:
            like = f"%{query}%"
            clauses.append(
                "(lower(label) LIKE ? OR lower(student_name) LIKE ? "
                "OR lower(student_id) LIKE ? OR lower(department) LIKE ? OR lower(id) LIKE ?)"
            )
            params.extend([like, like, like, like, like])

        dept = normalize_department(department) if department.strip() else ""
        if dept:
            clauses.append("department = ?")
            params.append(dept)

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"SELECT * FROM sessions {where_sql} ORDER BY session_number DESC, rowid DESC"
        with self._connect() as conn:
            session_rows = conn.execute(sql, params).fetchall()
            if not session_rows:
                return []
            ids = [row["id"] for row in session_rows]
            placeholders = ",".join("?" for _ in ids)
            photo_rows = conn.execute(
                f"SELECT * FROM photos WHERE session_id IN ({placeholders}) ORDER BY created_at ASC, rowid ASC",
                ids,
            ).fetchall()

        photos_by_session: dict[str, list[dict[str, Any]]] = {sid: [] for sid in ids}
        for pr in photo_rows:
            sid = pr["session_id"]
            if sid in photos_by_session:
                photos_by_session[sid].append(self._row_to_photo(pr))

        sessions: list[dict[str, Any]] = []
        for row in session_rows:
            item = self._row_to_session(row)
            s_photos = photos_by_session.get(item["id"], [])
            item["photos"] = s_photos
            item["photo_count"] = len(s_photos)
            sessions.append(item)
        return sessions

    def update_session(self, session_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
        """Update session metadata, frame template/theme, selected photos, or Drive links."""
        existing = self.get_session(session_id)
        if not existing:
            return None

        student_id = (
            str(patch["student_id"]).strip()
            if "student_id" in patch
            else existing["student_id"]
        )
        student_name = (
            str(patch["student_name"]).strip()
            if "student_name" in patch
            else existing["student_name"]
        )
        department = (
            normalize_department(str(patch["department"]))
            if "department" in patch
            else existing["department"]
        )
        label = (
            str(patch["label"]).strip()
            if "label" in patch
            else (student_name or existing["label"])
        )
        status = str(patch.get("status") or existing["status"])
        if status not in {"shooting", "selecting", "completed"}:
            status = existing["status"]

        frame_template = str(patch.get("frame_template") or existing["frame_template"])
        if frame_template not in FRAME_TEMPLATES:
            frame_template = existing["frame_template"]
        frame_theme = str(patch.get("frame_theme") or existing["frame_theme"])
        if frame_theme not in FRAME_THEMES:
            frame_theme = existing["frame_theme"]

        selected_photo_ids = (
            [str(pid) for pid in patch["selected_photo_ids"]]
            if "selected_photo_ids" in patch and isinstance(patch["selected_photo_ids"], list)
            else existing["selected_photo_ids"]
        )
        collage_filename = (
            str(patch["collage_filename"]).strip()
            if "collage_filename" in patch
            else existing["collage_filename"]
        )
        drive_url = (
            str(patch["drive_url"]).strip()
            if "drive_url" in patch
            else existing["drive_url"]
        )
        drive_folder_url = (
            str(patch["drive_folder_url"]).strip()
            if "drive_folder_url" in patch
            else existing["drive_folder_url"]
        )

        raw_grad_id = patch.get("graduate_id", existing["graduate_id"])
        try:
            grad_id_val = int(raw_grad_id) if raw_grad_id not in (None, "") else None
        except (TypeError, ValueError):
            grad_id_val = None

        with self._connect() as conn:
            resolved_grad_id = self._resolve_graduate_id(conn, grad_id_val, student_id)
            conn.execute(
                """
                UPDATE sessions
                SET label = ?,
                    graduate_id = ?,
                    student_id = ?,
                    student_name = ?,
                    department = ?,
                    status = ?,
                    frame_template = ?,
                    frame_theme = ?,
                    selected_photo_ids = ?,
                    collage_filename = ?,
                    drive_url = ?,
                    drive_folder_url = ?
                WHERE id = ?
                """,
                (
                    label or f"Session #{existing['session_number']}",
                    resolved_grad_id,
                    student_id,
                    student_name,
                    department,
                    status,
                    frame_template,
                    frame_theme,
                    json.dumps(selected_photo_ids),
                    collage_filename,
                    drive_url,
                    drive_folder_url,
                    session_id,
                ),
            )
            if any(k in patch for k in ("student_id", "student_name", "department", "graduate_id")):
                conn.execute(
                    """
                    UPDATE photos
                    SET graduate_id = ?, student_id = ?, student_name = ?, department = ?
                    WHERE session_id = ?
                    """,
                    (resolved_grad_id, student_id, student_name, department, session_id),
                )
        return self.get_session(session_id)

    def delete_session(self, session_id: str) -> dict[str, Any] | None:
        """Delete a session and all of its photos, returning the deleted bundle for file cleanup."""
        existing = self.get_session(session_id)
        if not existing:
            return None
        with self._connect() as conn:
            conn.execute("DELETE FROM photos WHERE session_id = ?", (session_id,))
            conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        return existing

    # ------------------------------------------------------------------
    # Photos
    # ------------------------------------------------------------------
    def _resolve_graduate_id(
        self,
        conn: sqlite3.Connection,
        graduate_id: int | None,
        student_id: str,
    ) -> int | None:
        if graduate_id is not None:
            row = conn.execute(
                "SELECT id FROM graduates WHERE id = ?", (graduate_id,)
            ).fetchone()
            if row:
                return int(row["id"])
        if student_id.strip():
            row = conn.execute(
                "SELECT id FROM graduates WHERE student_id = ?",
                (student_id.strip(),),
            ).fetchone()
            if row:
                return int(row["id"])
        return None

    def create_photo(self, record: dict[str, Any]) -> dict[str, Any]:
        """Insert a new photo record and update matching graduate status."""
        now = record.get("created_at") or utc_now_iso()
        student_id = str(record.get("student_id", "")).strip()
        student_name = str(record.get("student_name", "")).strip()
        department = normalize_department(str(record.get("department", "")))
        raw_grad_id = record.get("graduate_id")
        try:
            grad_id_val = int(raw_grad_id) if raw_grad_id not in (None, "") else None
        except (TypeError, ValueError):
            grad_id_val = None

        with self._connect() as conn:
            resolved_grad_id = self._resolve_graduate_id(conn, grad_id_val, student_id)
            conn.execute(
                """
                INSERT INTO photos (
                    id, session_id, graduate_id, student_id, student_name, department, source,
                    original_filename, thumb_filename, print_filename,
                    frame_enabled, notes, printed_count, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    record["id"],
                    str(record.get("session_id", "")).strip(),
                    resolved_grad_id,
                    student_id,
                    student_name,
                    department,
                    record["source"],
                    record["original_filename"],
                    record["thumb_filename"],
                    record["print_filename"],
                    1 if record.get("frame_enabled", True) else 0,
                    str(record.get("notes", "")).strip(),
                    int(record.get("printed_count", 0)),
                    now,
                ),
            )
            if resolved_grad_id is not None:
                conn.execute(
                    """
                    UPDATE graduates
                    SET status = CASE WHEN status = 'printed' THEN 'printed' ELSE 'photographed' END
                    WHERE id = ?
                    """,
                    (resolved_grad_id,),
                )
            row = conn.execute(
                "SELECT * FROM photos WHERE id = ?", (record["id"],)
            ).fetchone()
        return self._row_to_photo(row)

    def get_photo(self, photo_id: str) -> dict[str, Any] | None:
        """Fetch a single photo record by ID."""
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM photos WHERE id = ?", (photo_id,)
            ).fetchone()
        return self._row_to_photo(row) if row else None

    def list_photos(
        self,
        q: str = "",
        filter_mode: str = "all",
        department: str = "",
        session_id: str = "",
    ) -> list[dict[str, Any]]:
        """List photos newest-first with optional search, department, session, and status filter."""
        clauses: list[str] = []
        params: list[Any] = []

        if session_id.strip():
            clauses.append("session_id = ?")
            params.append(session_id.strip())

        query = q.strip().lower()
        if query:
            like = f"%{query}%"
            clauses.append(
                "(lower(student_id) LIKE ? OR lower(student_name) LIKE ? "
                "OR lower(department) LIKE ? OR lower(notes) LIKE ? OR lower(id) LIKE ?)"
            )
            params.extend([like, like, like, like, like])

        dept = normalize_department(department) if department.strip() else ""
        if dept:
            clauses.append("department = ?")
            params.append(dept)

        if filter_mode == "printed":
            clauses.append("printed_count > 0")
        elif filter_mode == "unprinted":
            clauses.append("printed_count = 0")
        elif filter_mode == "untagged":
            clauses.append("trim(student_name) = '' AND trim(student_id) = ''")

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"SELECT * FROM photos {where_sql} ORDER BY created_at DESC, rowid DESC"
        with self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [self._row_to_photo(row) for row in rows]

    def update_photo(self, photo_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
        """Update editable metadata fields on a photo."""
        existing = self.get_photo(photo_id)
        if not existing:
            return None

        student_id = (
            str(patch["student_id"]).strip()
            if "student_id" in patch
            else existing["student_id"]
        )
        student_name = (
            str(patch["student_name"]).strip()
            if "student_name" in patch
            else existing["student_name"]
        )
        department = (
            normalize_department(str(patch["department"]))
            if "department" in patch
            else existing["department"]
        )
        notes = (
            str(patch["notes"]).strip()
            if "notes" in patch
            else existing["notes"]
        )
        frame_enabled = (
            bool(patch["frame_enabled"])
            if "frame_enabled" in patch
            else existing["frame_enabled"]
        )
        raw_grad_id = patch.get("graduate_id", existing["graduate_id"])
        try:
            grad_id_val = int(raw_grad_id) if raw_grad_id not in (None, "") else None
        except (TypeError, ValueError):
            grad_id_val = None

        with self._connect() as conn:
            resolved_grad_id = self._resolve_graduate_id(conn, grad_id_val, student_id)
            conn.execute(
                """
                UPDATE photos
                SET graduate_id = ?,
                    student_id = ?,
                    student_name = ?,
                    department = ?,
                    notes = ?,
                    frame_enabled = ?
                WHERE id = ?
                """,
                (
                    resolved_grad_id,
                    student_id,
                    student_name,
                    department,
                    notes,
                    1 if frame_enabled else 0,
                    photo_id,
                ),
            )
            if resolved_grad_id is not None:
                new_status = "printed" if existing["printed_count"] > 0 else "photographed"
                conn.execute(
                    """
                    UPDATE graduates
                    SET status = CASE WHEN status = 'printed' THEN 'printed' ELSE ? END
                    WHERE id = ?
                    """,
                    (new_status, resolved_grad_id),
                )
            row = conn.execute(
                "SELECT * FROM photos WHERE id = ?", (photo_id,)
            ).fetchone()
        return self._row_to_photo(row)

    def delete_photo(self, photo_id: str) -> dict[str, Any] | None:
        """Delete a photo record and return the deleted record for file cleanup."""
        existing = self.get_photo(photo_id)
        if not existing:
            return None
        with self._connect() as conn:
            conn.execute("DELETE FROM photos WHERE id = ?", (photo_id,))
        return existing

    # ------------------------------------------------------------------
    # Print Jobs & Stats
    # ------------------------------------------------------------------
    def create_print_job(self, job: dict[str, Any]) -> dict[str, Any]:
        """Log a print attempt and increment counters when sent."""
        now = job.get("created_at") or utc_now_iso()
        photo_id = job["photo_id"]
        status = job["status"]
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO print_jobs (
                    photo_id, printer_name, copies, paper_size,
                    status, cups_job_id, error_message, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    photo_id,
                    job["printer_name"],
                    int(job.get("copies", 1)),
                    job.get("paper_size", "4x6"),
                    status,
                    job.get("cups_job_id", ""),
                    job.get("error_message", ""),
                    now,
                ),
            )
            job_id = cur.lastrowid
            if status == "sent":
                conn.execute(
                    "UPDATE photos SET printed_count = printed_count + 1 WHERE id = ?",
                    (photo_id,),
                )
                photo_row = conn.execute(
                    "SELECT graduate_id, student_id FROM photos WHERE id = ?",
                    (photo_id,),
                ).fetchone()
                if photo_row:
                    if photo_row["graduate_id"] is not None:
                        conn.execute(
                            "UPDATE graduates SET status = 'printed' WHERE id = ?",
                            (photo_row["graduate_id"],),
                        )
                    elif photo_row["student_id"]:
                        conn.execute(
                            "UPDATE graduates SET status = 'printed' WHERE student_id = ?",
                            (photo_row["student_id"],),
                        )
            row = conn.execute(
                "SELECT * FROM print_jobs WHERE id = ?", (job_id,)
            ).fetchone()
        return dict(row)

    def list_print_jobs(self, limit: int = 50) -> list[dict[str, Any]]:
        """List recent print jobs joined with photo student info."""
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT pj.*, p.student_id, p.student_name, p.department
                FROM print_jobs pj
                LEFT JOIN photos p ON p.id = pj.photo_id
                ORDER BY pj.id DESC
                LIMIT ?
                """,
                (max(1, min(500, int(limit))),),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_stats(self) -> dict[str, int]:
        """Return summary counters for header and gallery overview."""
        with self._connect() as conn:
            photo_row = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_photos,
                    COALESCE(SUM(CASE WHEN printed_count > 0 THEN 1 ELSE 0 END), 0) AS printed_photos,
                    COALESCE(SUM(CASE WHEN printed_count = 0 THEN 1 ELSE 0 END), 0) AS unprinted_photos,
                    COALESCE(SUM(CASE WHEN trim(student_name) = '' AND trim(student_id) = '' THEN 1 ELSE 0 END), 0) AS untagged_photos
                FROM photos
                """
            ).fetchone()
            grad_row = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_graduates,
                    COALESCE(SUM(CASE WHEN status = 'waiting' THEN 1 ELSE 0 END), 0) AS waiting_graduates
                FROM graduates
                """
            ).fetchone()
            sess_row = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_sessions,
                    COALESCE(SUM(CASE WHEN trim(collage_filename) != '' THEN 1 ELSE 0 END), 0) AS shared_sessions,
                    COALESCE(SUM(CASE WHEN trim(collage_filename) != '' THEN 1 ELSE 0 END), 0) AS framed_sessions
                FROM sessions
                """
            ).fetchone()
        return {
            "total_photos": int(photo_row["total_photos"]),
            "printed_photos": int(photo_row["printed_photos"]),
            "unprinted_photos": int(photo_row["unprinted_photos"]),
            "untagged_photos": int(photo_row["untagged_photos"]),
            "total_graduates": int(grad_row["total_graduates"]),
            "waiting_graduates": int(grad_row["waiting_graduates"]),
            "total_sessions": int(sess_row["total_sessions"]),
            "shared_sessions": int(sess_row["shared_sessions"]),
            "framed_sessions": int(sess_row["framed_sessions"]),
        }

    @staticmethod
    def _row_to_session(row: sqlite3.Row) -> dict[str, Any]:
        item = dict(row)
        try:
            parsed = json.loads(item.get("selected_photo_ids") or "[]")
            item["selected_photo_ids"] = parsed if isinstance(parsed, list) else []
        except json.JSONDecodeError:
            item["selected_photo_ids"] = []
        return item

    @staticmethod
    def _row_to_photo(row: sqlite3.Row) -> dict[str, Any]:
        item = dict(row)
        item["frame_enabled"] = bool(item["frame_enabled"])
        return item
