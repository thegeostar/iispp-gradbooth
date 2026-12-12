import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const apiHandler = require("./api/index.js");
const webusb = require("./static/webusb-canon.js");

class MockPool {
  constructor() {
    this.settings = new Map();
    this.graduates = [];
    this.gradSeq = 1;
    this.sessions = [];
    this.sessSeq = 1;
    this.photos = [];
  }

  async query(sql, params = []) {
    const q = sql.replace(/\s+/g, " ").trim();
    if (q.startsWith("CREATE TABLE") || q.startsWith("CREATE INDEX") || q.startsWith("CREATE UNIQUE")) {
      return { rows: [] };
    }
    if (q === "SELECT key, value FROM settings") {
      return { rows: Array.from(this.settings.entries()).map(([key, value]) => ({ key, value })) };
    }
    if (q.startsWith("INSERT INTO settings")) {
      this.settings.set(params[0], JSON.parse(params[1]));
      return { rows: [] };
    }
    if (q.startsWith("SELECT COUNT(*)::int AS total_photos")) {
      return {
        rows: [{
          total_photos: this.photos.length,
          printed_photos: this.photos.filter((p) => p.printed_count > 0).length,
        }],
      };
    }
    if (q.startsWith("SELECT COUNT(*)::int AS total_graduates")) {
      return {
        rows: [{
          total_graduates: this.graduates.length,
          waiting_graduates: this.graduates.filter((g) => g.status === "waiting").length,
        }],
      };
    }
    if (q.startsWith("SELECT COUNT(*)::int AS total_sessions")) {
      return {
        rows: [{
          total_sessions: this.sessions.length,
          framed_sessions: this.sessions.filter((s) => s.has_collage).length,
        }],
      };
    }
    if (q.startsWith("SELECT id FROM graduates WHERE id = $1")) {
      const g = this.graduates.find((x) => x.id === params[0]);
      return { rows: g ? [{ id: g.id }] : [] };
    }
    if (q.startsWith("SELECT id FROM graduates WHERE student_id = $1")) {
      const g = this.graduates.find((x) => x.student_id === params[0]);
      return { rows: g ? [{ id: g.id }] : [] };
    }
    if (q.startsWith("INSERT INTO graduates")) {
      const [student_id, full_name, department] = params;
      let g = this.graduates.find((x) => x.student_id === student_id);
      if (g) {
        g.full_name = full_name;
        g.department = department;
      } else {
        g = { id: this.gradSeq++, student_id, full_name, department, status: "waiting", created_at: new Date().toISOString() };
        this.graduates.push(g);
      }
      return { rows: [g] };
    }
    if (q.startsWith("SELECT id, student_id, full_name, department, status, created_at FROM graduates")) {
      return { rows: this.graduates };
    }
    if (q.startsWith("UPDATE graduates SET status")) {
      const g = this.graduates.find((x) => x.id === params[0]);
      if (g && g.status !== "printed") g.status = "photographed";
      return { rows: [] };
    }
    if (q.startsWith("DELETE FROM graduates")) {
      const idx = this.graduates.findIndex((x) => x.id === params[0]);
      if (idx < 0) return { rows: [] };
      const [removed] = this.graduates.splice(idx, 1);
      return { rows: [{ id: removed.id }] };
    }
    if (q.startsWith("INSERT INTO sessions")) {
      const [id, share_token, label, graduate_id, student_id, student_name, department, frame_template, frame_theme] = params;
      const row = {
        id,
        session_number: this.sessSeq++,
        share_token,
        label,
        graduate_id,
        student_id,
        student_name,
        department,
        status: "shooting",
        frame_template,
        frame_theme,
        selected_photo_ids: [],
        has_collage: false,
        collage_mime: "image/png",
        collage_data: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      this.sessions.push(row);
      return { rows: [row] };
    }
    if (q.startsWith("UPDATE sessions SET label = $1 WHERE id = $2")) {
      const s = this.sessions.find((x) => x.id === params[1]);
      if (s) s.label = params[0];
      return { rows: [] };
    }
    if (q.startsWith("UPDATE sessions SET updated_at = NOW() WHERE id = $1")) {
      const s = this.sessions.find((x) => x.id === params[0]);
      if (s) s.updated_at = new Date().toISOString();
      return { rows: [] };
    }
    if (q.startsWith("UPDATE sessions SET graduate_id = $1, student_id = $2, student_name = $3, label = $4, department = $5, frame_template = $6, frame_theme = $7, selected_photo_ids = $8::jsonb, has_collage = TRUE")) {
      const s = this.sessions.find((x) => x.id === params[10]);
      if (s) {
        Object.assign(s, {
          graduate_id: params[0],
          student_id: params[1],
          student_name: params[2],
          label: params[3],
          department: params[4],
          frame_template: params[5],
          frame_theme: params[6],
          selected_photo_ids: JSON.parse(params[7]),
          has_collage: true,
          collage_mime: params[8],
          collage_data: params[9],
          status: "completed",
          updated_at: new Date().toISOString(),
        });
      }
      return { rows: [] };
    }
    if (q.startsWith("SELECT id, session_number, share_token, label, graduate_id, student_id, student_name, department, status, frame_template, frame_theme, selected_photo_ids, has_collage, created_at, updated_at FROM sessions WHERE id = $1")) {
      const s = this.sessions.find((x) => x.id === params[0]);
      return { rows: s ? [s] : [] };
    }
    if (q.startsWith("SELECT id, session_number, share_token, label, graduate_id, student_id, student_name, department, status, frame_template, frame_theme, selected_photo_ids, has_collage, created_at, updated_at FROM sessions")) {
      return { rows: [...this.sessions].sort((a, b) => b.session_number - a.session_number) };
    }
    if (q.startsWith("SELECT id, session_number, label, student_name, has_collage FROM sessions WHERE share_token = $1")) {
      const s = this.sessions.find((x) => x.share_token === params[0]);
      return { rows: s ? [s] : [] };
    }
    if (q.startsWith("SELECT id, collage_mime, collage_data FROM sessions WHERE share_token = $1")) {
      const s = this.sessions.find((x) => x.share_token === params[0] && x.has_collage);
      return { rows: s ? [s] : [] };
    }
    if (q.startsWith("SELECT id, collage_mime AS mime, collage_data AS data FROM sessions WHERE id = $1")) {
      const s = this.sessions.find((x) => x.id === params[0] && x.has_collage);
      return { rows: s ? [{ id: s.id, mime: s.collage_mime, data: s.collage_data }] : [] };
    }
    if (q.startsWith("SELECT id, session_number, student_id, student_name, collage_mime, collage_data FROM sessions WHERE has_collage = TRUE")) {
      return { rows: this.sessions.filter((s) => s.has_collage) };
    }
    if (q.startsWith("DELETE FROM sessions WHERE id = $1")) {
      const idx = this.sessions.findIndex((x) => x.id === params[0]);
      if (idx < 0) return { rows: [] };
      const [removed] = this.sessions.splice(idx, 1);
      this.photos = this.photos.filter((p) => p.session_id !== removed.id);
      return { rows: [{ id: removed.id }] };
    }
    if (q.startsWith("INSERT INTO photos")) {
      const [id, session_id, graduate_id, student_id, student_name, department, source, frame_enabled, notes, original_mime, original_data, thumb_mime, thumb_data] = params;
      if (!this.photos.some((x) => x.id === id)) {
        this.photos.push({
          id, session_id, graduate_id, student_id, student_name, department, source,
          frame_enabled, notes, printed_count: 0, original_mime, original_data, thumb_mime, thumb_data,
          created_at: new Date().toISOString(),
        });
      }
      return { rows: [this.photos.find((x) => x.id === id)] };
    }
    if (q.startsWith("SELECT id, session_id, graduate_id, student_id, student_name, department, source, frame_enabled, notes, printed_count, created_at FROM photos WHERE session_id = $1")) {
      return { rows: this.photos.filter((p) => p.session_id === params[0]) };
    }
    if (q.startsWith("SELECT id, session_id, graduate_id, student_id, student_name, department, source, frame_enabled, notes, printed_count, created_at FROM photos WHERE session_id = ANY($1::text[])")) {
      const set = new Set(params[0]);
      return { rows: this.photos.filter((p) => set.has(p.session_id)) };
    }
    if (q.startsWith("SELECT id FROM photos WHERE session_id = $1")) {
      return { rows: this.photos.filter((p) => p.session_id === params[0]).map((p) => ({ id: p.id })) };
    }
    if (q.startsWith("SELECT p.id,")) {
      const p = this.photos.find((x) => x.id === params[0]);
      const s = p && this.sessions.find((x) => x.id === p.session_id && x.share_token === params[1]);
      if (!p || !s) return { rows: [] };
      const full = q.includes("original_data");
      return { rows: [{ id: p.id, mime: full ? p.original_mime : p.thumb_mime, data: full ? p.original_data : p.thumb_data }] };
    }
    if (q.startsWith("SELECT original_mime AS mime, original_data AS data FROM photos WHERE id = $1")) {
      const p = this.photos.find((x) => x.id === params[0]);
      return { rows: p ? [{ mime: p.original_mime, data: p.original_data }] : [] };
    }
    if (q.startsWith("SELECT id, created_at, student_id, student_name, department, source, frame_enabled, printed_count, notes, original_mime, original_data FROM photos")) {
      return { rows: this.photos };
    }
    if (q.startsWith("SELECT id, created_at, student_id, student_name, department, source, frame_enabled, printed_count, notes FROM photos")) {
      return { rows: this.photos };
    }
    throw new Error(`Unhandled SQL in MockPool: ${q}`);
  }
}

async function run() {
  apiHandler.setPoolForTests(new MockPool());
  const server = http.createServer((req, res) => apiHandler(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Unauthenticated /api/auth/me -> authenticated=false (no token); /api/sessions -> 401
    let r = await fetch(`${base}/api/auth/me`);
    assert.equal(r.status, 200);
    const me = await r.json();
    assert.equal(me.authenticated, false);
    assert.equal(me.backend, "vercel-postgres");
    assert.equal(me.token, undefined);

    r = await fetch(`${base}/api/sessions`);
    assert.equal(r.status, 401);

    // 2. Wrong password -> 401; 123456 -> 200 + Set-Cookie
    r = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "wrong" }),
    });
    assert.equal(r.status, 401);

    r = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "123456" }),
    });
    assert.equal(r.status, 200);
    const cookie = (r.headers.get("set-cookie") || "").split(";")[0];
    assert.ok(cookie.startsWith("gradbooth_team="), cookie);

    r = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    const meAuthed = await r.json();
    assert.equal(meAuthed.authenticated, true);
    assert.ok(typeof meAuthed.token === "string" && meAuthed.token.length > 0);

    // 3. Create session, upload photo, save collage
    r = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ student_name: "Sokha Chan", department: "International Relations" }),
    });
    assert.equal(r.status, 201);
    const { session } = await r.json();
    assert.equal(session.share_token.length, 24);

    const fakePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64").toString("base64");
    r = await fetch(`${base}/api/capture/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        session_id: session.id,
        source: "webcam",
        image_data: `data:image/png;base64,${fakePng}`,
      }),
    });
    assert.equal(r.status, 201);
    const { photo } = await r.json();
    assert.ok(photo.original_filename.endsWith(".png"), photo.original_filename);

    r = await fetch(`${base}/api/sessions/${session.id}/collage`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        frame_template: "grid_6",
        frame_theme: "iispp_ivory",
        selected_photo_ids: [photo.id],
        collage_data: `data:image/png;base64,${fakePng}`,
      }),
    });
    assert.equal(r.status, 200);
    const { session: framed } = await r.json();
    assert.ok(framed.share_url.endsWith(`/share/${session.share_token}`));
    assert.ok(framed.collage_filename.endsWith(".png"), framed.collage_filename);

    // 4. Protected media requires team cookie & serves PNG
    r = await fetch(`${base}/media/originals/${photo.id}`);
    assert.equal(r.status, 401);
    r = await fetch(`${base}/media/originals/${photo.id}`, { headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/png");

    // 5. Public senior QR routes work WITHOUT cookie and serve PNG!
    r = await fetch(`${base}/share/${session.share_token}`);
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.ok(html.includes("Sokha Chan") && html.includes("Download Framed Photo"));

    r = await fetch(`${base}/media/share/${session.share_token}/collage?download=1`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.ok((r.headers.get("content-disposition") || "").includes(".png"));
    r = await fetch(`${base}/media/share/${session.share_token}/photo/${photo.id}?download=1`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.ok((r.headers.get("content-disposition") || "").includes(".png"));

    // Invalid token -> 404
    r = await fetch(`${base}/share/badtoken123`);
    assert.equal(r.status, 404);

    // 6. QR SVG & ZIP export (verified by Python zipfile)
    r = await fetch(`${base}${framed.qr_url}`);
    assert.equal(r.status, 200);
    assert.ok((await r.text()).includes("<svg"));

    r = await fetch(`${base}/api/export/zip`, { headers: { Cookie: cookie } });
    assert.equal(r.status, 200);
    const zipBuf = Buffer.from(await r.arrayBuffer());
    fs.writeFileSync("/tmp/vercel_export_check.zip", zipBuf);
    execFileSync("python3", [
      "-c",
      "import zipfile; z=zipfile.ZipFile('/tmp/vercel_export_check.zip'); assert z.testzip() is None; names=z.namelist(); assert 'manifest.csv' in names and any(n.startswith('originals/') and n.endswith('.png') for n in names) and any(n.startswith('collages/') and n.endswith('.png') for n in names)",
    ]);
    fs.unlinkSync("/tmp/vercel_export_check.zip");

    // 7. WebUSB PTP protocol helpers unit tests
    const cmdBytes = webusb.buildContainer(webusb.PTP_TYPE.CMD, webusb.PTP_OP.OPEN_SESSION, 7, [1]);
    const parsedCmd = webusb.parseContainer(cmdBytes);
    assert.equal(parsedCmd.type, webusb.PTP_TYPE.CMD);
    assert.equal(parsedCmd.code, webusb.PTP_OP.OPEN_SESSION);
    assert.equal(parsedCmd.txId, 7);
    assert.deepEqual(parsedCmd.params, [1]);

    const encodePtpString = (str) => {
      const len = str.length + 1;
      const out = new Uint8Array(1 + len * 2);
      out[0] = len;
      const dv = new DataView(out.buffer);
      for (let i = 0; i < str.length; i += 1) dv.setUint16(1 + i * 2, str.charCodeAt(i), true);
      return out;
    };
    const encodeU16Arr = (vals) => {
      const out = new Uint8Array(4 + vals.length * 2);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, vals.length, true);
      vals.forEach((v, idx) => dv.setUint16(4 + idx * 2, v, true));
      return out;
    };
    const devChunks = [
      new Uint8Array([100, 0, 6, 0, 0, 0, 100, 0]),
      encodePtpString(""),
      new Uint8Array([0, 0]),
      encodeU16Arr([0x1002, 0x9114, 0x9128]),
      encodeU16Arr([]),
      encodeU16Arr([]),
      encodeU16Arr([]),
      encodeU16Arr([]),
      encodePtpString("Canon Inc."),
      encodePtpString("Canon EOS M50"),
      encodePtpString("1.0"),
      encodePtpString("123456"),
    ];
    const devPayload = Buffer.concat(devChunks);
    const devInfo = webusb.parseDeviceInfo(devPayload);
    assert.equal(devInfo.model, "Canon EOS M50");
    assert.equal(devInfo.label, "Canon M50");
    assert.ok(devInfo.opsSupported.has(0x9114));

    const makeRec = (size, code, fields) => {
      const buf = Buffer.alloc(size);
      buf.writeUInt32LE(size, 0);
      buf.writeUInt32LE(code >>> 0, 4);
      for (const [off, kind, val] of fields) {
        if (kind === "u32") buf.writeUInt32LE(val >>> 0, off);
        else if (kind === "u16") buf.writeUInt16LE(val & 0xffff, off);
      }
      return buf;
    };
    const evBuf = Buffer.concat([
      makeRec(36, 0xc181, [[8, "u32", 0x1111], [12, "u32", 0x2222], [16, "u16", 0x3801], [28, "u32", 4096]]),
      makeRec(28, 0xc186, [[8, "u32", 0x3333], [12, "u16", 0x3801], [20, "u32", 8192]]),
      makeRec(36, 0xc1a7, [[8, "u32", 0x4444], [12, "u32", 0x5555], [16, "u16", 0x3801], [28, "u32", 1234]]),
      makeRec(28, 0xc1a9, [[8, "u32", 0x6666], [12, "u16", 0x3801], [20, "u32", 9999]]),
    ]);
    const evs = webusb.parseEosEvents(evBuf);
    assert.equal(evs.length, 4);
    assert.deepEqual(evs.map((e) => [e.code, e.kind, e.handle, e.format, e.size]), [
      [0xc181, "card", 0x1111, 0x3801, 4096],
      [0xc186, "host", 0x3333, 0x3801, 8192],
      [0xc1a7, "card", 0x4444, 0x3801, 1234],
      [0xc1a9, "host", 0x6666, 0x3801, 9999],
    ]);

    const oiBuf = Buffer.alloc(16);
    oiBuf.writeUInt16LE(0x3801, 4);
    oiBuf.writeUInt32LE(54321, 8);
    assert.deepEqual(webusb.parseObjectInfo(oiBuf), { format: 0x3801, size: 54321 });

    const claimMsg = webusb.formatClaimError({ name: "SecurityError", message: "Access denied." });
    assert.notEqual(claimMsg, "Access denied.");
    assert.ok(claimMsg.length > 40, claimMsg);

    const batText = fs.readFileSync("./static/GradBooth_Windows_Camera.bat", "utf8");
    assert.ok(batText.includes("\r\n"), "GradBooth_Windows_Camera.bat must use CRLF line endings");
    assert.ok(!batText.replaceAll("\r\n", "").includes("\n"), "GradBooth_Windows_Camera.bat must not contain bare LF");
    for (const expected of [
      "4d545058-1a2e-4106-a357-771e0819fc56",
      "a1567595-4c2f-4574-a6fa-ecef917b9a40",
      "625e2df8-6392-4cf0-9ad1-3cfa5f17775c",
      "6848f6f2-3155-4f86-b6f5-263eeeab3143",
      "89b2e422-4f1b-4316-bcef-a44afea83eb3",
      "TcpListener",
    ]) {
      assert.ok(batText.includes(expected), `Missing ${expected} in GradBooth_Windows_Camera.bat`);
    }

    console.log("OK: all Vercel Postgres API, 123456 auth, passwordless share, QR, and ZIP tests passed");
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
