"use strict";

const crypto = require("crypto");
const { Pool } = require("pg");
const qrcode = require("../static/qrcode.js");
const { buildZipBytes } = require("../static/standalone.js");

const DEPARTMENTS = [
  "International Relations",
  "International Economics",
  "Political Science and Public Policy",
];

const FRAME_TEMPLATES = [
  { id: "single_1", name: "1 Photo · Classic", slots: 1, cols: 1, rows: 1, width: 2400, height: 3600 },
  { id: "duo_2", name: "2 Photos · Duo", slots: 2, cols: 1, rows: 2, width: 2400, height: 3600 },
  { id: "strip_4", name: "4 Photos · Strip", slots: 4, cols: 1, rows: 4, width: 1800, height: 4800 },
  { id: "grid_4", name: "4 Photos · 2×2 Grid", slots: 4, cols: 2, rows: 2, width: 2400, height: 3600 },
  { id: "grid_6", name: "6 Photos · 2×3 Grid", slots: 6, cols: 2, rows: 3, width: 2400, height: 3600 },
  { id: "wide_6", name: "6 Photos · 3×2 Wide", slots: 6, cols: 3, rows: 2, width: 3600, height: 2400 },
  { id: "grid_8", name: "8 Photos · 2×4 Strip", slots: 8, cols: 2, rows: 4, width: 2400, height: 3600 },
  { id: "wide_8", name: "8 Photos · 4×2 Wide", slots: 8, cols: 4, rows: 2, width: 3600, height: 2400 },
];

const FRAME_THEMES = [
  { id: "iispp_ivory", name: "IISPP Ivory", swatch: "#F9F7F1", accent: "#7A122E" },
  { id: "iispp_maroon", name: "IISPP Maroon", swatch: "#6A1028", accent: "#CDB378" },
  { id: "midnight_navy", name: "Midnight Gold", swatch: "#141E30", accent: "#D0B272" },
  { id: "minimal_white", name: "Studio White", swatch: "#FFFFFF", accent: "#1C1C20" },
  { id: "classic_black", name: "Booth Black", swatch: "#121214", accent: "#ECE4D4" },
];

const DEFAULT_SETTINGS = {
  ceremony_title: "IISPP Graduation Ceremony 2026",
  ceremony_subtitle: "Institute for International Studies and Public Policy",
  frame_enabled: true,
  frame_template: "grid_6",
  frame_theme: "iispp_ivory",
  auto_print: false,
  default_printer: "",
  paper_size: "4x6",
  copies: 1,
  capture_mode: "webcam",
  countdown_seconds: 3,
  share_include_originals: true,
  cloud_sync_url: "",
};

const VALID_TEMPLATES = new Set(FRAME_TEMPLATES.map((t) => t.id));
const VALID_THEMES = new Set(FRAME_THEMES.map((t) => t.id));
const DEPT_BY_LOWER = new Map(DEPARTMENTS.map((d) => [d.toLowerCase(), d]));

let _pool = null;
let _schemaReady = false;
let _schemaPromise = null;

function getTeamPassword() {
  return process.env.TEAM_PASSWORD || process.env.GRADBOOTH_TEAM_PASSWORD || "123456";
}

function makeAuthToken(password) {
  return crypto.createHmac("sha256", String(password)).update("iispp-gradbooth-team-v1").digest("hex");
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function getConnStr() {
  return process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL || "";
}

function getPool() {
  if (_pool) return _pool;
  const connStr = getConnStr();
  if (!connStr) return null;
  const isLocal = /localhost|127\.0\.0\.1/.test(connStr);
  _pool = new Pool({
    connectionString: connStr,
    max: 5,
    ssl: isLocal ? false : { rejectUnauthorized: false },
  });
  return _pool;
}

function setPoolForTests(pool) {
  _pool = pool;
  _schemaReady = false;
  _schemaPromise = null;
}

// ponytail: BYTEA in Postgres; move to Vercel Blob/S3 if an event exceeds ~1,500 photos
async function ensureSchema(pool) {
  if (_schemaReady) return;
  if (!_schemaPromise) {
    _schemaPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value JSONB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS graduates (
          id SERIAL PRIMARY KEY,
          student_id TEXT UNIQUE NOT NULL,
          full_name TEXT NOT NULL,
          department TEXT DEFAULT '',
          status TEXT DEFAULT 'waiting',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          session_number SERIAL,
          share_token TEXT UNIQUE NOT NULL,
          label TEXT DEFAULT '',
          graduate_id INTEGER REFERENCES graduates(id) ON DELETE SET NULL,
          student_id TEXT DEFAULT '',
          student_name TEXT DEFAULT '',
          department TEXT DEFAULT '',
          status TEXT DEFAULT 'shooting',
          frame_template TEXT DEFAULT 'grid_6',
          frame_theme TEXT DEFAULT 'iispp_ivory',
          selected_photo_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
          has_collage BOOLEAN NOT NULL DEFAULT FALSE,
          collage_mime TEXT DEFAULT 'image/png',
          collage_data BYTEA,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS photos (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          graduate_id INTEGER REFERENCES graduates(id) ON DELETE SET NULL,
          student_id TEXT DEFAULT '',
          student_name TEXT DEFAULT '',
          department TEXT DEFAULT '',
          source TEXT NOT NULL,
          frame_enabled BOOLEAN NOT NULL DEFAULT FALSE,
          notes TEXT DEFAULT '',
          printed_count INTEGER NOT NULL DEFAULT 0,
          original_mime TEXT DEFAULT 'image/png',
          original_data BYTEA NOT NULL,
          thumb_mime TEXT DEFAULT 'image/png',
          thumb_data BYTEA NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_photos_session_id ON photos(session_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_share_token ON sessions(share_token);
      `);
      _schemaReady = true;
    })().catch((err) => {
      _schemaPromise = null;
      throw err;
    });
  }
  await _schemaPromise;
}

function normalizeDepartment(val) {
  const cleaned = String(val || "").trim();
  if (!cleaned) return "";
  const match = DEPT_BY_LOWER.get(cleaned.toLowerCase());
  if (!match) {
    throw new Error(`Invalid department '${cleaned}'. Must be one of: ${DEPARTMENTS.join(", ")}.`);
  }
  return match;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isAuthenticated(req) {
  const pw = getTeamPassword();
  const expectedToken = makeAuthToken(pw);
  const hdrPw = req.headers["x-team-password"];
  if (hdrPw && safeEqual(hdrPw, pw)) return true;
  const hdrTok = req.headers["x-team-token"];
  if (hdrTok && safeEqual(hdrTok, expectedToken)) return true;
  const cookies = parseCookies(req.headers.cookie);
  return Boolean(cookies.gradbooth_team && safeEqual(cookies.gradbooth_team, expectedToken));
}

function isHttps(req) {
  return req.headers["x-forwarded-proto"] === "https" || Boolean(req.socket?.encrypted);
}

function baseUrlFromReq(req) {
  const proto = req.headers["x-forwarded-proto"] || (req.socket?.encrypted ? "https" : "http");
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost:3000";
  return `${proto}://${host}`;
}

function sendBytes(res, status, buf, contentType, extraHeaders = {}, cacheControl = "no-store") {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": buf.length,
    "Cache-Control": cacheControl,
    ...extraHeaders,
  });
  res.end(buf);
}

function sendJson(res, status, data, extraHeaders = {}) {
  sendBytes(res, status, Buffer.from(JSON.stringify(data), "utf8"), "application/json; charset=utf-8", extraHeaders);
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 12 * 1024 * 1024) throw new Error("Request payload too large");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected JSON object");
  }
  return parsed;
}

function extFromMime(mime) {
  return String(mime || "").toLowerCase().includes("jpeg") ? "jpg" : "png";
}

function decodeDataUrl(input, fallbackMime = "image/png") {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("image_data is required");
  let mime = fallbackMime;
  let b64 = raw;
  if (raw.startsWith("data:")) {
    const comma = raw.indexOf(",");
    if (comma < 0) throw new Error("Invalid data URL");
    const m = raw.slice(0, comma).match(/^data:([^;]+)/);
    if (m) mime = m[1];
    b64 = raw.slice(comma + 1);
  }
  return { mime, buffer: Buffer.from(b64, "base64") };
}

function makeId(prefix) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  return `${prefix}-${stamp}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

function safeFilePart(v) {
  return String(v || "").trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
}

function escHtml(v) {
  return String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderQrSvg(text, quietZone = 3) {
  const cleaned = String(text || "").trim();
  if (!cleaned) throw new Error("Missing text parameter");
  const qr = qrcode(0, "M");
  qr.addData(cleaned);
  qr.make();
  const width = qr.getModuleCount();
  const rects = [];
  for (let y = 0; y < width; y += 1) {
    let x = 0;
    while (x < width) {
      if (qr.isDark(y, x)) {
        const start = x;
        while (x < width && qr.isDark(y, x)) x += 1;
        rects.push(`<rect x="${start + quietZone}" y="${y + quietZone}" width="${x - start}" height="1"/>`);
      } else {
        x += 1;
      }
    }
  }
  const total = width + quietZone * 2;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><g fill="#111114">${rects.join("")}</g></svg>`,
    "utf8"
  );
}

async function getSettings(pool) {
  const { rows } = await pool.query("SELECT key, value FROM settings");
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

async function getStats(pool) {
  const [pRes, gRes, sRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total_photos, COALESCE(SUM(CASE WHEN printed_count > 0 THEN 1 ELSE 0 END),0)::int AS printed_photos FROM photos`),
    pool.query(`SELECT COUNT(*)::int AS total_graduates, COALESCE(SUM(CASE WHEN status = 'waiting' THEN 1 ELSE 0 END),0)::int AS waiting_graduates FROM graduates`),
    pool.query(`SELECT COUNT(*)::int AS total_sessions, COALESCE(SUM(CASE WHEN has_collage THEN 1 ELSE 0 END),0)::int AS framed_sessions FROM sessions`),
  ]);
  const pr = pRes.rows[0] || {};
  const gr = gRes.rows[0] || {};
  const sr = sRes.rows[0] || {};
  return {
    total_photos: Number(pr.total_photos || 0),
    printed_photos: Number(pr.printed_photos || 0),
    total_graduates: Number(gr.total_graduates || 0),
    waiting_graduates: Number(gr.waiting_graduates || 0),
    total_sessions: Number(sr.total_sessions || 0),
    framed_sessions: Number(sr.framed_sessions || 0),
    shared_sessions: Number(sr.framed_sessions || 0),
  };
}

function enrichPhoto(row) {
  return {
    id: row.id,
    session_id: row.session_id,
    graduate_id: row.graduate_id,
    student_id: row.student_id || "",
    student_name: row.student_name || "",
    department: row.department || "",
    source: row.source || "upload",
    frame_enabled: Boolean(row.frame_enabled),
    notes: row.notes || "",
    printed_count: Number(row.printed_count || 0),
    original_filename: `${row.id}.${extFromMime(row.original_mime)}`,
    thumb_filename: `${row.id}.${extFromMime(row.thumb_mime)}`,
    print_filename: `${row.id}.${extFromMime(row.original_mime)}`,
    original_url: `/media/originals/${encodeURIComponent(row.id)}`,
    thumb_url: `/media/thumbs/${encodeURIComponent(row.id)}`,
    print_url: `/media/originals/${encodeURIComponent(row.id)}`,
    created_at: row.created_at,
  };
}

function enrichSession(row, photos, baseUrl) {
  const v = row.updated_at ? new Date(row.updated_at).getTime() : Date.now();
  const token = String(row.share_token || "");
  const shareUrl = token ? `${baseUrl}/share/${encodeURIComponent(token)}` : "";
  const selected = Array.isArray(row.selected_photo_ids) ? row.selected_photo_ids : [];
  return {
    id: row.id,
    session_number: Number(row.session_number || 1),
    label: row.label || `Session #${row.session_number || 1}`,
    graduate_id: row.graduate_id ?? null,
    student_id: row.student_id || "",
    student_name: row.student_name || "",
    department: row.department || "",
    status: row.status || "shooting",
    frame_template: row.frame_template || "grid_6",
    frame_theme: row.frame_theme || "iispp_ivory",
    selected_photo_ids: selected,
    collage_filename: row.has_collage ? `${row.id}.${extFromMime(row.collage_mime)}` : "",
    collage_url: row.has_collage ? `/media/collages/${encodeURIComponent(row.id)}?v=${v}` : "",
    share_token: token,
    share_url: shareUrl,
    share_source: shareUrl ? "database" : "pending",
    qr_url: shareUrl ? `/api/qr?text=${encodeURIComponent(shareUrl)}` : "",
    photos: photos.map(enrichPhoto),
    photo_count: photos.length,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function fetchSessionById(pool, id, baseUrl) {
  const { rows } = await pool.query(
    `SELECT id, session_number, share_token, label, graduate_id, student_id, student_name,
            department, status, frame_template, frame_theme, selected_photo_ids,
            has_collage, created_at, updated_at
     FROM sessions WHERE id = $1`,
    [id]
  );
  if (!rows[0]) return null;
  const pRes = await pool.query(
    `SELECT id, session_id, graduate_id, student_id, student_name, department,
            source, frame_enabled, notes, printed_count, created_at
     FROM photos WHERE session_id = $1 ORDER BY created_at ASC`,
    [id]
  );
  return enrichSession(rows[0], pRes.rows, baseUrl);
}

async function resolveGradId(pool, graduateId, studentId) {
  if (graduateId != null && graduateId !== "") {
    const n = Number(graduateId);
    if (Number.isInteger(n)) {
      const { rows } = await pool.query("SELECT id FROM graduates WHERE id = $1", [n]);
      if (rows[0]) return rows[0].id;
    }
  }
  const sid = String(studentId || "").trim();
  if (sid) {
    const { rows } = await pool.query("SELECT id FROM graduates WHERE student_id = $1", [sid]);
    if (rows[0]) return rows[0].id;
  }
  return null;
}

async function handler(req, res) {
  const rawUrl = new URL(req.url || "/", "http://localhost");
  const path = rawUrl.searchParams.get("__path") || rawUrl.pathname;
  const query = rawUrl.searchParams;
  const method = String(req.method || "GET").toUpperCase();

  if (method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": req.headers.origin || "*",
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Team-Password, X-Team-Token",
    });
    res.end();
    return;
  }

  const pool = getPool();
  const dbConfigured = Boolean(pool);

  // Public auth status & login/logout endpoints
  if (path === "/api/auth/me" && method === "GET") {
    const authed = isAuthenticated(req);
    sendJson(res, 200, {
      authenticated: authed,
      backend: "vercel-postgres",
      db_configured: dbConfigured,
      ...(authed ? { token: makeAuthToken(getTeamPassword()) } : {}),
    });
    return;
  }

  if (path === "/api/auth/login" && method === "POST") {
    let body = {};
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { error: err.message });
      return;
    }
    const pw = getTeamPassword();
    if (!safeEqual(body.password || "", pw)) {
      sendJson(res, 401, { error: "Incorrect team password", auth_required: true });
      return;
    }
    const token = makeAuthToken(pw);
    const secureFlag = isHttps(req) ? "; Secure" : "";
    sendJson(
      res,
      200,
      { ok: true, token },
      {
        "Set-Cookie": `gradbooth_team=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secureFlag}`,
      }
    );
    return;
  }

  if (path === "/api/auth/logout" && method === "POST") {
    const secureFlag = isHttps(req) ? "; Secure" : "";
    sendJson(
      res,
      200,
      { ok: true },
      { "Set-Cookie": `gradbooth_team=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}` }
    );
    return;
  }

  if (path === "/api/qr" && method === "GET") {
    try {
      const svg = renderQrSvg(query.get("text") || "");
      sendBytes(res, 200, svg, "image/svg+xml; charset=utf-8");
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  if (!pool) {
    sendJson(res, 503, {
      error: "Database is not configured yet. Add Neon Postgres in Vercel Storage and redeploy.",
      db_configured: false,
    });
    return;
  }

  try {
    await ensureSchema(pool);

    // ----------------------------------------------------------------
    // Passwordless Senior Share Routes (strictly scoped by share_token)
    // ----------------------------------------------------------------
    const shareMatch = path.match(/^\/share\/([^/]+)$/);
    if (shareMatch && method === "GET") {
      const token = decodeURIComponent(shareMatch[1]);
      const { rows } = await pool.query(
        `SELECT id, session_number, label, student_name, has_collage FROM sessions WHERE share_token = $1`,
        [token]
      );
      if (!rows[0]) {
        sendBytes(res, 404, Buffer.from("<h1>Photo link not found</h1>", "utf8"), "text/html; charset=utf-8");
        return;
      }
      const sess = rows[0];
      const settings = await getSettings(pool);
      const pRes = await pool.query(
        `SELECT id FROM photos WHERE session_id = $1 ORDER BY created_at ASC`,
        [sess.id]
      );
      const title = escHtml(settings.ceremony_title || "IISPP Graduation Ceremony");
      const label = escHtml(sess.student_name || sess.label || `Session #${sess.session_number}`);
      const tok = encodeURIComponent(token);

      const collageBlock = sess.has_collage
        ? `<div class="card"><img class="hero" src="/media/share/${tok}/collage" alt="Framed photo" /><a class="btn" href="/media/share/${tok}/collage?download=1" download>Download Framed Photo</a></div>`
        : "";

      const shotsHtml = settings.share_include_originals !== false
        ? pRes.rows.map((p, idx) => {
            const pid = encodeURIComponent(p.id);
            return `<a class="shot" href="/media/share/${tok}/photo/${pid}?download=1" download><img src="/media/share/${tok}/photo/${pid}" alt="Shot ${idx + 1}" loading="lazy" /><span>Save #${idx + 1}</span></a>`;
          })
        : [];
      const shotsSection = shotsHtml.length
        ? `<h2>Individual shots (${shotsHtml.length})</h2><div class="grid">${shotsHtml.join("")}</div>`
        : "";

      const htmlDoc = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/><title>${label} · ${title}</title><style>body{margin:0;font-family:ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f6f6f7;color:#171717;padding:24px 16px 40px;-webkit-font-smoothing:antialiased}.wrap{max-width:520px;margin:0 auto}header{text-align:center;margin-bottom:20px}header h1{margin:0 0 4px;font-size:20px;font-weight:600;color:#171717}header p{margin:0;font-size:13px;color:#525252}.card{background:#ffffff;border:1px solid rgba(23,23,23,0.08);border-radius:16px;padding:12px;box-shadow:0 1px 2px rgba(0,0,0,0.05);text-align:center;margin-bottom:20px}.hero{width:100%;border-radius:8px;display:block;margin-bottom:12px;background:#111113}.btn{display:inline-block;width:100%;box-sizing:border-box;padding:12px 16px;border-radius:8px;background:#7a122e;color:#ffffff;text-decoration:none;font-weight:500;font-size:15px}h2{font-size:14px;font-weight:500;color:#525252;margin:20px 0 12px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.shot{display:block;background:#ffffff;border:1px solid rgba(23,23,23,0.08);border-radius:8px;overflow:hidden;text-decoration:none;color:#171717;font-size:12px;text-align:center}.shot img{width:100%;aspect-ratio:3/4;object-fit:cover;display:block;background:#111113}.shot span{display:block;padding:8px 4px;font-weight:500;color:#525252}</style></head><body><div class="wrap"><header><h1>${label}</h1><p>${title}</p></header>${collageBlock}${shotsSection}</div></body></html>`;
      sendBytes(res, 200, Buffer.from(htmlDoc, "utf8"), "text/html; charset=utf-8");
      return;
    }

    const shareColMatch = path.match(/^\/media\/share\/([^/]+)\/collage$/);
    if (shareColMatch && method === "GET") {
      const token = decodeURIComponent(shareColMatch[1]);
      const { rows } = await pool.query(
        `SELECT id, collage_mime, collage_data FROM sessions WHERE share_token = $1 AND has_collage = TRUE`,
        [token]
      );
      if (!rows[0] || !rows[0].collage_data) {
        sendJson(res, 404, { error: "Photo not found" });
        return;
      }
      const isDl = query.get("download") === "1";
      const mime = rows[0].collage_mime || "image/png";
      const headers = isDl ? { "Content-Disposition": `attachment; filename="${rows[0].id}.${extFromMime(mime)}"` } : {};
      sendBytes(res, 200, Buffer.from(rows[0].collage_data), mime, headers);
      return;
    }

    const sharePhotoMatch = path.match(/^\/media\/share\/([^/]+)\/photo\/([^/]+)$/);
    if (sharePhotoMatch && method === "GET") {
      const token = decodeURIComponent(sharePhotoMatch[1]);
      const photoId = decodeURIComponent(sharePhotoMatch[2]);
      const isDl = query.get("download") === "1";
      const full = isDl || query.get("size") === "full";
      const { rows } = await pool.query(
        `SELECT p.id, ${full ? "p.original_mime AS mime, p.original_data AS data" : "p.thumb_mime AS mime, p.thumb_data AS data"}
         FROM photos p INNER JOIN sessions s ON s.id = p.session_id
         WHERE p.id = $1 AND s.share_token = $2`,
        [photoId, token]
      );
      if (!rows[0] || !rows[0].data) {
        sendJson(res, 404, { error: "Photo not found" });
        return;
      }
      const mime = rows[0].mime || "image/png";
      const headers = isDl ? { "Content-Disposition": `attachment; filename="${rows[0].id}.${extFromMime(mime)}"` } : {};
      sendBytes(
        res,
        200,
        Buffer.from(rows[0].data),
        mime,
        headers,
        isDl ? "no-store" : "public, max-age=86400"
      );
      return;
    }

    // ----------------------------------------------------------------
    // All Team Endpoints Require Valid Auth (123456)
    // ----------------------------------------------------------------
    if (!isAuthenticated(req)) {
      sendJson(res, 401, { error: "Team login required", auth_required: true });
      return;
    }

    // Team Media Routes
    const mediaMatch = path.match(/^\/media\/(originals|thumbs|collages)\/([^/]+)$/);
    if (mediaMatch && method === "GET") {
      const [, kind, rawId] = mediaMatch;
      const id = decodeURIComponent(rawId);
      const isDl = query.get("download") === "1";
      if (kind === "collages") {
        const { rows } = await pool.query(
          `SELECT id, collage_mime AS mime, collage_data AS data FROM sessions WHERE id = $1 AND has_collage = TRUE`,
          [id]
        );
        if (!rows[0] || !rows[0].data) {
          sendJson(res, 404, { error: "File not found" });
          return;
        }
        const mime = rows[0].mime || "image/png";
        const headers = isDl ? { "Content-Disposition": `attachment; filename="${id}.${extFromMime(mime)}"` } : {};
        sendBytes(res, 200, Buffer.from(rows[0].data), mime, headers);
        return;
      }
      const colData = kind === "originals" ? "original_data" : "thumb_data";
      const colMime = kind === "originals" ? "original_mime" : "thumb_mime";
      const { rows } = await pool.query(`SELECT ${colMime} AS mime, ${colData} AS data FROM photos WHERE id = $1`, [id]);
      if (!rows[0] || !rows[0].data) {
        sendJson(res, 404, { error: "File not found" });
        return;
      }
      const mime = rows[0].mime || "image/png";
      const headers = isDl ? { "Content-Disposition": `attachment; filename="${id}.${extFromMime(mime)}"` } : {};
      sendBytes(
        res,
        200,
        Buffer.from(rows[0].data),
        mime,
        headers,
        isDl ? "no-store" : "private, max-age=86400, immutable"
      );
      return;
    }

    if (path === "/api/status" && method === "GET") {
      const [settings, stats] = await Promise.all([getSettings(pool), getStats(pool)]);
      sendJson(res, 200, {
        backend: "vercel-postgres",
        db_configured: true,
        camera: {
          gphoto2_installed: false,
          connected: false,
          cameras: [],
          tether_running: false,
          tether_ports: [],
          live_running: false,
          shutter_watch_active: false,
          hint: "Web booth ready: use Webcam / EOS Webcam Utility, Watch folder, or Drag & drop photos.",
        },
        printers: [],
        settings,
        stats,
        departments: DEPARTMENTS,
        frame_templates: FRAME_TEMPLATES,
        frame_themes: FRAME_THEMES,
      });
      return;
    }

    if (path === "/api/settings" && method === "PATCH") {
      const body = await readJsonBody(req);
      const allowed = new Set(Object.keys(DEFAULT_SETTINGS));
      for (const [key, rawVal] of Object.entries(body)) {
        if (!allowed.has(key)) continue;
        let val = rawVal;
        if (key === "frame_enabled" || key === "auto_print" || key === "share_include_originals") {
          val = Boolean(rawVal);
        } else if (key === "frame_template") {
          val = VALID_TEMPLATES.has(rawVal) ? rawVal : "grid_6";
        } else if (key === "frame_theme") {
          val = VALID_THEMES.has(rawVal) ? rawVal : "iispp_ivory";
        } else if (key === "countdown_seconds") {
          const n = Number(rawVal);
          val = Number.isFinite(n) ? Math.max(0, Math.min(10, Math.round(n))) : 3;
        } else {
          val = String(rawVal ?? "").trim();
        }
        await pool.query(
          `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [key, JSON.stringify(val)]
        );
      }
      sendJson(res, 200, { settings: await getSettings(pool) });
      return;
    }

    if (path === "/api/sessions" && method === "GET") {
      const q = (query.get("q") || "").trim().toLowerCase();
      const dept = (query.get("department") || "").trim();
      const clauses = [];
      const params = [];
      if (q) {
        params.push(`%${q}%`);
        clauses.push(`(lower(label) LIKE $${params.length} OR lower(student_name) LIKE $${params.length} OR lower(student_id) LIKE $${params.length} OR lower(department) LIKE $${params.length} OR lower(id) LIKE $${params.length})`);
      }
      if (dept) {
        params.push(normalizeDepartment(dept));
        clauses.push(`department = $${params.length}`);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const { rows: sessRows } = await pool.query(
        `SELECT id, session_number, share_token, label, graduate_id, student_id, student_name,
                department, status, frame_template, frame_theme, selected_photo_ids,
                has_collage, created_at, updated_at
         FROM sessions ${where} ORDER BY session_number DESC, created_at DESC`,
        params
      );
      let photosBySession = new Map();
      if (sessRows.length > 0) {
        const ids = sessRows.map((r) => r.id);
        const { rows: photoRows } = await pool.query(
          `SELECT id, session_id, graduate_id, student_id, student_name, department,
                  source, frame_enabled, notes, printed_count, created_at
           FROM photos WHERE session_id = ANY($1::text[]) ORDER BY created_at ASC`,
          [ids]
        );
        for (const p of photoRows) {
          if (!photosBySession.has(p.session_id)) photosBySession.set(p.session_id, []);
          photosBySession.get(p.session_id).push(p);
        }
      }
      const base = baseUrlFromReq(req);
      const sessions = sessRows.map((s) => enrichSession(s, photosBySession.get(s.id) || [], base));
      sendJson(res, 200, { sessions, stats: await getStats(pool) });
      return;
    }

    if (path === "/api/sessions" && method === "POST") {
      const body = await readJsonBody(req);
      const settings = await getSettings(pool);
      const sid = String(body.id || "").trim() || makeId("S");
      const existing = await fetchSessionById(pool, sid, baseUrlFromReq(req));
      if (existing) {
        sendJson(res, 200, { session: existing, stats: await getStats(pool) });
        return;
      }
      const shareToken = crypto.randomBytes(12).toString("hex");
      const studentId = String(body.student_id || "").trim();
      const studentName = String(body.student_name || "").trim();
      const dept = normalizeDepartment(body.department || "");
      const tpl = VALID_TEMPLATES.has(body.frame_template) ? body.frame_template : settings.frame_template;
      const theme = VALID_THEMES.has(body.frame_theme) ? body.frame_theme : settings.frame_theme;
      const gradId = await resolveGradId(pool, body.graduate_id, studentId);
      const { rows } = await pool.query(
        `INSERT INTO sessions (id, share_token, label, graduate_id, student_id, student_name, department, frame_template, frame_theme)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, session_number, share_token, label, graduate_id, student_id, student_name, department, status, frame_template, frame_theme, selected_photo_ids, has_collage, created_at, updated_at`,
        [sid, shareToken, String(body.label || "").trim() || studentName || "", gradId, studentId, studentName, dept, tpl, theme]
      );
      if (!rows[0].label) {
        const autoLabel = `Session #${rows[0].session_number}`;
        await pool.query("UPDATE sessions SET label = $1 WHERE id = $2", [autoLabel, sid]);
        rows[0].label = autoLabel;
      }
      sendJson(res, 201, { session: enrichSession(rows[0], [], baseUrlFromReq(req)), stats: await getStats(pool) });
      return;
    }

    const activateMatch = path.match(/^\/api\/sessions\/([^/]+)\/activate$/);
    if (activateMatch && method === "POST") {
      sendJson(res, 200, { active_session_id: decodeURIComponent(activateMatch[1]) });
      return;
    }

    const collageMatch = path.match(/^\/api\/sessions\/([^/]+)\/collage$/);
    if (collageMatch && method === "POST") {
      const sid = decodeURIComponent(collageMatch[1]);
      const body = await readJsonBody(req);
      const existing = await fetchSessionById(pool, sid, baseUrlFromReq(req));
      if (!existing) {
        sendJson(res, 404, { error: "Session not found" });
        return;
      }
      const { mime, buffer } = decodeDataUrl(body.collage_data || body.image_data, "image/png");
      const tpl = VALID_TEMPLATES.has(body.frame_template) ? body.frame_template : existing.frame_template;
      const theme = VALID_THEMES.has(body.frame_theme) ? body.frame_theme : existing.frame_theme;
      const selectedIds = Array.isArray(body.selected_photo_ids) ? body.selected_photo_ids.map(String) : existing.selected_photo_ids;
      const studentName = String(body.student_name ?? existing.student_name).trim();
      const studentId = String(body.student_id ?? existing.student_id).trim();
      const dept = normalizeDepartment(body.department ?? existing.department);
      const gradId = await resolveGradId(pool, body.graduate_id ?? existing.graduate_id, studentId);

      await pool.query(
        `UPDATE sessions SET graduate_id = $1, student_id = $2, student_name = $3, label = $4, department = $5,
                             frame_template = $6, frame_theme = $7, selected_photo_ids = $8::jsonb,
                             has_collage = TRUE, collage_mime = $9, collage_data = $10, status = 'completed', updated_at = NOW()
         WHERE id = $11`,
        [gradId, studentId, studentName, studentName || existing.label, dept, tpl, theme, JSON.stringify(selectedIds), mime, buffer, sid]
      );
      const updated = await fetchSessionById(pool, sid, baseUrlFromReq(req));
      sendJson(res, 200, { session: updated, stats: await getStats(pool) });
      return;
    }

    const sessMatch = path.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessMatch) {
      const sid = decodeURIComponent(sessMatch[1]);
      if (method === "GET") {
        const sess = await fetchSessionById(pool, sid, baseUrlFromReq(req));
        if (!sess) {
          sendJson(res, 404, { error: "Session not found" });
          return;
        }
        sendJson(res, 200, { session: sess });
        return;
      }
      if (method === "PATCH") {
        const body = await readJsonBody(req);
        const cur = await fetchSessionById(pool, sid, baseUrlFromReq(req));
        if (!cur) {
          sendJson(res, 404, { error: "Session not found" });
          return;
        }
        const studentId = "student_id" in body ? String(body.student_id || "").trim() : cur.student_id;
        const studentName = "student_name" in body ? String(body.student_name || "").trim() : cur.student_name;
        const dept = "department" in body ? normalizeDepartment(body.department) : cur.department;
        const label = "label" in body ? String(body.label || "").trim() : (studentName || cur.label);
        const tpl = VALID_TEMPLATES.has(body.frame_template) ? body.frame_template : cur.frame_template;
        const theme = VALID_THEMES.has(body.frame_theme) ? body.frame_theme : cur.frame_theme;
        const selected = Array.isArray(body.selected_photo_ids) ? body.selected_photo_ids.map(String) : cur.selected_photo_ids;
        const gradId = await resolveGradId(pool, "graduate_id" in body ? body.graduate_id : cur.graduate_id, studentId);

        await pool.query(
          `UPDATE sessions SET graduate_id=$1, student_id=$2, student_name=$3, label=$4, department=$5,
                               frame_template=$6, frame_theme=$7, selected_photo_ids=$8::jsonb, updated_at=NOW()
           WHERE id=$9`,
          [gradId, studentId, studentName, label || `Session #${cur.session_number}`, dept, tpl, theme, JSON.stringify(selected), sid]
        );
        if ("student_id" in body || "student_name" in body || "department" in body || "graduate_id" in body) {
          await pool.query(
            `UPDATE photos SET graduate_id=$1, student_id=$2, student_name=$3, department=$4 WHERE session_id=$5`,
            [gradId, studentId, studentName, dept, sid]
          );
        }
        sendJson(res, 200, { session: await fetchSessionById(pool, sid, baseUrlFromReq(req)), stats: await getStats(pool) });
        return;
      }
      if (method === "DELETE") {
        const del = await pool.query("DELETE FROM sessions WHERE id = $1 RETURNING id", [sid]);
        if (!del.rows[0]) {
          sendJson(res, 404, { error: "Session not found" });
          return;
        }
        sendJson(res, 200, { deleted: sid, stats: await getStats(pool) });
        return;
      }
    }

    if (path === "/api/capture/upload" && method === "POST") {
      const body = await readJsonBody(req);
      const { mime: origMime, buffer: origBuf } = decodeDataUrl(body.image_data, "image/png");
      const thumb = body.thumb_data ? decodeDataUrl(body.thumb_data, "image/png") : { mime: origMime, buffer: origBuf };
      const pid = String(body.id || "").trim() || makeId("GB");
      const sid = String(body.session_id || "").trim();
      if (!sid) {
        sendJson(res, 400, { error: "session_id is required" });
        return;
      }
      const studentId = String(body.student_id || "").trim();
      const studentName = String(body.student_name || "").trim();
      const dept = normalizeDepartment(body.department || "");
      const gradId = await resolveGradId(pool, body.graduate_id, studentId);
      const source = String(body.source || "upload").slice(0, 64);

      const { rows } = await pool.query(
        `INSERT INTO photos (id, session_id, graduate_id, student_id, student_name, department, source, frame_enabled, notes, original_mime, original_data, thumb_mime, thumb_data)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (id) DO NOTHING
         RETURNING id, session_id, graduate_id, student_id, student_name, department, source, frame_enabled, notes, printed_count, created_at`,
        [pid, sid, gradId, studentId, studentName, dept, source, Boolean(body.frame_enabled), String(body.notes || "").trim(), origMime, origBuf, thumb.mime, thumb.buffer]
      );
      await pool.query("UPDATE sessions SET updated_at = NOW() WHERE id = $1", [sid]);
      if (gradId != null) {
        await pool.query("UPDATE graduates SET status = CASE WHEN status='printed' THEN 'printed' ELSE 'photographed' END WHERE id = $1", [gradId]);
      }
      const row = rows[0] || (await pool.query(
        `SELECT id, session_id, graduate_id, student_id, student_name, department, source, frame_enabled, notes, printed_count, created_at FROM photos WHERE id = $1`,
        [pid]
      )).rows[0];
      sendJson(res, 201, { photo: enrichPhoto(row), print_job: null, stats: await getStats(pool) });
      return;
    }

    const photoMatch = path.match(/^\/api\/photos\/([^/]+)$/);
    if (photoMatch && method === "DELETE") {
      const pid = decodeURIComponent(photoMatch[1]);
      const del = await pool.query("DELETE FROM photos WHERE id = $1 RETURNING session_id", [pid]);
      if (!del.rows[0]) {
        sendJson(res, 404, { error: "Photo not found" });
        return;
      }
      await pool.query("UPDATE sessions SET updated_at = NOW() WHERE id = $1", [del.rows[0].session_id]);
      sendJson(res, 200, { deleted: pid, stats: await getStats(pool) });
      return;
    }

    if (path === "/api/graduates" && method === "GET") {
      const q = (query.get("q") || "").trim().toLowerCase();
      const clauses = [];
      const params = [];
      if (q) {
        params.push(`%${q}%`);
        clauses.push(`(lower(student_id) LIKE $1 OR lower(full_name) LIKE $1 OR lower(department) LIKE $1)`);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const { rows } = await pool.query(`SELECT id, student_id, full_name, department, status, created_at FROM graduates ${where} ORDER BY id ASC`, params);
      sendJson(res, 200, { graduates: rows });
      return;
    }

    if (path === "/api/graduates" && method === "POST") {
      const body = await readJsonBody(req);
      if ("csv" in body) {
        const lines = String(body.csv || "").trim().split(/\r?\n/);
        let added = 0;
        for (let i = 0; i < lines.length; i += 1) {
          const cols = lines[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
          if (i === 0 && /student_id|name/i.test(cols[0] || "")) continue;
          if (!cols[0] || !cols[1]) continue;
          const dept = cols[2] ? normalizeDepartment(cols[2]) : "";
          await pool.query(
            `INSERT INTO graduates (student_id, full_name, department) VALUES ($1,$2,$3)
             ON CONFLICT (student_id) DO UPDATE SET full_name = EXCLUDED.full_name, department = EXCLUDED.department`,
            [cols[0], cols[1], dept]
          );
          added += 1;
        }
        const { rows } = await pool.query("SELECT id, student_id, full_name, department, status, created_at FROM graduates ORDER BY id ASC");
        sendJson(res, 201, { added, graduates: rows });
        return;
      }
      const sid = String(body.student_id || "").trim();
      const name = String(body.full_name || "").trim();
      const dept = normalizeDepartment(body.department || "");
      if (!sid || !name) {
        sendJson(res, 400, { error: "Both student_id and full_name are required." });
        return;
      }
      const { rows: inserted } = await pool.query(
        `INSERT INTO graduates (student_id, full_name, department) VALUES ($1,$2,$3)
         ON CONFLICT (student_id) DO UPDATE SET full_name = EXCLUDED.full_name, department = EXCLUDED.department
         RETURNING id, student_id, full_name, department, status, created_at`,
        [sid, name, dept]
      );
      const { rows: all } = await pool.query("SELECT id, student_id, full_name, department, status, created_at FROM graduates ORDER BY id ASC");
      sendJson(res, 201, { graduate: inserted[0], graduates: all });
      return;
    }

    const gradMatch = path.match(/^\/api\/graduates\/(\d+)$/);
    if (gradMatch && method === "DELETE") {
      const del = await pool.query("DELETE FROM graduates WHERE id = $1 RETURNING id", [Number(gradMatch[1])]);
      if (!del.rows[0]) {
        sendJson(res, 404, { error: "Graduate not found" });
        return;
      }
      sendJson(res, 200, { deleted: Number(gradMatch[1]) });
      return;
    }

    if (path === "/api/export/csv" && method === "GET") {
      const { rows } = await pool.query(
        `SELECT id, created_at, student_id, student_name, department, source, frame_enabled, printed_count, notes FROM photos ORDER BY created_at ASC`
      );
      const esc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
      const lines = ["photo_id,created_at,student_id,student_name,department,source,frame_enabled,printed_count,notes"];
      for (const p of rows) {
        lines.push([p.id, p.created_at, p.student_id, p.student_name, p.department, p.source, p.frame_enabled ? "yes" : "no", p.printed_count, p.notes].map(esc).join(","));
      }
      sendBytes(res, 200, Buffer.from(lines.join("\n"), "utf8"), "text/csv; charset=utf-8", {
        "Content-Disposition": 'attachment; filename="iispp_graduation_photos.csv"',
      });
      return;
    }

    if (path === "/api/export/zip" && method === "GET") {
      const [pRes, sRes] = await Promise.all([
        pool.query(`SELECT id, created_at, student_id, student_name, department, source, frame_enabled, printed_count, notes, original_mime, original_data FROM photos ORDER BY created_at ASC`),
        pool.query(`SELECT id, session_number, student_id, student_name, collage_mime, collage_data FROM sessions WHERE has_collage = TRUE`),
      ]);
      const esc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
      const lines = ["photo_id,created_at,student_id,student_name,department,source,frame_enabled,printed_count,notes"];
      const entries = [];
      for (const p of pRes.rows) {
        lines.push([p.id, p.created_at, p.student_id, p.student_name, p.department, p.source, p.frame_enabled ? "yes" : "no", p.printed_count, p.notes].map(esc).join(","));
        const base = [safeFilePart(p.student_id), safeFilePart(p.student_name), p.id].filter(Boolean).join("_");
        if (p.original_data) entries.push({ name: `originals/${base}.${extFromMime(p.original_mime)}`, data: new Uint8Array(p.original_data) });
      }
      entries.unshift({ name: "manifest.csv", data: lines.join("\n") });
      for (const s of sRes.rows) {
        if (s.collage_data) {
          const sName = safeFilePart(s.student_name || s.student_id || `Session_${s.session_number}`);
          entries.push({ name: `collages/${sName}_${s.id}.${extFromMime(s.collage_mime)}`, data: new Uint8Array(s.collage_data) });
        }
      }
      const zipBuf = Buffer.from(buildZipBytes(entries));
      sendBytes(res, 200, zipBuf, "application/zip", {
        "Content-Disposition": 'attachment; filename="iispp_graduation_photos.zip"',
      });
      return;
    }

    sendJson(res, 404, { error: "Endpoint not found" });
  } catch (err) {
    sendJson(res, /Invalid department|required|Invalid/i.test(err.message) ? 400 : 500, {
      error: err.message || "Internal server error",
    });
  }
}

module.exports = handler;
module.exports.setPoolForTests = setPoolForTests;
module.exports.makeAuthToken = makeAuthToken;
