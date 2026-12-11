(() => {
  "use strict";

  const FRAME_TEMPLATES = [
    { id: "single_1", slots: 1, cols: 1, rows: 1, width: 2400, height: 3600 },
    { id: "duo_2", slots: 2, cols: 1, rows: 2, width: 2400, height: 3600 },
    { id: "strip_4", slots: 4, cols: 1, rows: 4, width: 1800, height: 4800 },
    { id: "grid_4", slots: 4, cols: 2, rows: 2, width: 2400, height: 3600 },
    { id: "grid_6", slots: 6, cols: 2, rows: 3, width: 2400, height: 3600 },
    { id: "wide_6", slots: 6, cols: 3, rows: 2, width: 3600, height: 2400 },
    { id: "grid_8", slots: 8, cols: 2, rows: 4, width: 2400, height: 3600 },
    { id: "wide_8", slots: 8, cols: 4, rows: 2, width: 3600, height: 2400 },
  ];

  const FRAME_THEMES = [
    { id: "iispp_ivory", bg: "rgb(249,247,241)", outer: "rgb(122,18,46)", inner: "rgb(181,158,107)", title: "rgb(122,18,46)", name_color: "rgb(24,24,30)", meta: "rgb(92,86,82)", slot_bg: "rgb(235,230,220)" },
    { id: "iispp_maroon", bg: "rgb(106,16,40)", outer: "rgb(205,179,120)", inner: "rgb(166,137,82)", title: "rgb(236,214,162)", name_color: "rgb(255,252,246)", meta: "rgb(229,207,198)", slot_bg: "rgb(84,12,31)" },
    { id: "midnight_navy", bg: "rgb(20,30,48)", outer: "rgb(208,178,114)", inner: "rgb(110,128,158)", title: "rgb(228,202,144)", name_color: "rgb(250,251,255)", meta: "rgb(184,194,212)", slot_bg: "rgb(31,43,66)" },
    { id: "minimal_white", bg: "rgb(255,255,255)", outer: "rgb(225,224,220)", inner: "rgb(238,237,233)", title: "rgb(28,28,32)", name_color: "rgb(20,20,24)", meta: "rgb(110,110,118)", slot_bg: "rgb(242,242,242)" },
    { id: "classic_black", bg: "rgb(18,18,20)", outer: "rgb(80,76,70)", inner: "rgb(52,50,48)", title: "rgb(236,228,212)", name_color: "rgb(255,255,255)", meta: "rgb(168,165,160)", slot_bg: "rgb(34,34,38)" },
  ];

  // ------------------------------------------------------------------
  // Pure-JS STORE ZIP Builder (shared with api/index.js)
  // ------------------------------------------------------------------
  const CRC_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      tbl[i] = c >>> 0;
    }
    return tbl;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildZipBytes(entries) {
    const enc = new TextEncoder();
    const now = new Date();
    const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0xf) << 5) | (now.getDate() & 0x1f);
    const locals = [];
    const centrals = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = enc.encode(String(entry.name));
      const data = entry.data instanceof Uint8Array ? entry.data : enc.encode(String(entry.data || ""));
      const crc = crc32(data);

      const lh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lh.set(nameBytes, 30);
      locals.push(lh, data);

      const ch = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centrals.push(ch);
      offset += lh.length + data.length;
    }

    const centralSize = centrals.reduce((sum, c) => sum + c.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    const out = new Uint8Array(offset + centralSize + eocd.length);
    let pos = 0;
    for (const chunk of locals) { out.set(chunk, pos); pos += chunk.length; }
    for (const chunk of centrals) { out.set(chunk, pos); pos += chunk.length; }
    out.set(eocd, pos);
    return out;
  }

  if (typeof window === "undefined") {
    if (typeof module !== "undefined" && module.exports) module.exports = { buildZipBytes };
    return;
  }

  // ------------------------------------------------------------------
  // Browser Helpers: Image Compression, Canvas Framing, Folder Watch
  // ------------------------------------------------------------------
  let _logoRawPromise = null;
  let _logoDarkPromise = null;
  function loadLogoImage(forDarkBg = false) {
    if (!_logoRawPromise) {
      _logoRawPromise = new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = "./iispp-logo.png";
      });
    }
    if (!forDarkBg) return _logoRawPromise;
    if (!_logoDarkPromise) {
      _logoDarkPromise = _logoRawPromise.then((img) => {
        if (!img) return null;
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, w, h);
        const d = imgData.data;
        const cutoffX = Math.floor(w * 0.45);
        for (let y = 0; y < h; y += 1) {
          for (let x = cutoffX; x < w; x += 1) {
            const idx = (y * w + x) * 4;
            const r = d[idx];
            const g = d[idx + 1];
            const a = d[idx + 3];
            if (a > 0 && g < 95 && r > g + 25) {
              d[idx] = 248;
              d[idx + 1] = 242;
              d[idx + 2] = 228;
            }
          }
        }
        ctx.putImageData(imgData, 0, 0);
        return c;
      });
    }
    return _logoDarkPromise;
  }

  function loadImageUrl(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Failed to load ${url}`));
      img.src = url;
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ""));
      r.onerror = () => reject(new Error("Failed to read image"));
      r.readAsDataURL(blob);
    });
  }

  // ponytail: Vercel 4.5MB serverless body ceiling; use direct Blob/S3 upload if >4MB raw DSLR PNGs needed
  function encodeScaledPng(img, maxDim, maxBase64Chars = 0, minDim = 320) {
    const w0 = img.naturalWidth || img.width || 1200;
    const h0 = img.naturalHeight || img.height || 900;
    let dim = maxDim;
    while (true) {
      const scale = Math.min(1, dim / Math.max(w0, h0));
      const w = Math.max(1, Math.round(w0 * scale));
      const h = Math.max(1, Math.round(h0 * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL("image/png");
      if (!maxBase64Chars || dataUrl.length <= maxBase64Chars || dim <= minDim) {
        return dataUrl;
      }
      dim = Math.max(minDim, Math.floor(dim * 0.85));
    }
  }

  async function compressForUpload(input) {
    let url = "";
    let revoke = false;
    if (input instanceof Blob) {
      url = URL.createObjectURL(input);
      revoke = true;
    } else {
      url = String(input || "");
    }
    try {
      const img = await loadImageUrl(url);
      return {
        image_data: encodeScaledPng(img, 2048, 3_400_000, 960),
        thumb_data: encodeScaledPng(img, 480, 400_000, 320),
      };
    } finally {
      if (revoke) URL.revokeObjectURL(url);
    }
  }

  function fontSpec(size, bold, serif) {
    const family = serif
      ? 'Georgia, "Times New Roman", serif'
      : '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    return `${bold ? "bold " : ""}${size}px ${family}`;
  }

  function fitCanvasText(ctx, text, maxWidth, startSize, minSize, bold, serif) {
    let size = startSize;
    while (size >= minSize) {
      ctx.font = fontSpec(size, bold, serif);
      if (ctx.measureText(text).width <= maxWidth) return { font: ctx.font, size, text };
      size -= 2;
    }
    ctx.font = fontSpec(minSize, bold, serif);
    let trimmed = text;
    while (trimmed.length > 3) {
      if (ctx.measureText(`${trimmed}...`).width <= maxWidth) return { font: ctx.font, size: minSize, text: `${trimmed}...` };
      trimmed = trimmed.slice(0, -1);
    }
    return { font: ctx.font, size: minSize, text: trimmed };
  }

  function drawImageCover(ctx, img, dx, dy, dw, dh) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    if (!iw || !ih) return;
    const s = Math.max(dw / iw, dh / ih);
    const sw = dw / s;
    const sh = dh / s;
    ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, dx, dy, dw, dh);
  }

  async function renderCollageDataUrl({
    photoUrls,
    templateId = "grid_6",
    themeId = "iispp_ivory",
    studentName = "",
    studentId = "",
    department = "",
    ceremonyTitle = "IISPP Graduation Ceremony 2026",
    ceremonySubtitle = "Institute for International Studies and Public Policy",
    scale = 1.0,
    mimeType = "image/png",
    quality = 0.92,
  }) {
    const tpl = FRAME_TEMPLATES.find((t) => t.id === templateId) || FRAME_TEMPLATES[4];
    const theme = FRAME_THEMES.find((t) => t.id === themeId) || FRAME_THEMES[0];
    const loaded = await Promise.all(
      (photoUrls || []).slice(0, tpl.slots).map((u) => loadImageUrl(u).catch(() => null))
    );

    const targetW = Math.max(360, Math.floor(tpl.width * scale));
    const targetH = Math.max(360, Math.floor(tpl.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, targetW, targetH);

    const minSide = Math.min(targetW, targetH);
    const pxScale = minSide / 1200;
    const marginX = Math.max(24, Math.floor(targetW * (tpl.cols === 1 ? 0.065 : 0.048)));
    const marginTop = Math.max(24, Math.floor(targetH * 0.042));
    const isLandscape = targetW > targetH;
    const footerRatio = isLandscape ? 0.16 : tpl.id === "strip_4" ? 0.125 : 0.175;
    const footerH = Math.max(110, Math.floor(targetH * footerRatio));
    const gap = Math.max(10, Math.floor(minSide * (tpl.slots >= 6 ? 0.018 : 0.022)));
    const inset = Math.max(12, Math.floor(minSide * 0.018));
    const outerW = Math.max(2, Math.floor(4 * pxScale));
    const innerW = Math.max(1, Math.floor(2 * pxScale));
    const innerGap = Math.max(5, Math.floor(10 * pxScale));

    ctx.strokeStyle = theme.outer;
    ctx.lineWidth = outerW;
    ctx.strokeRect(inset, inset, targetW - inset * 2, targetH - inset * 2);
    ctx.strokeStyle = theme.inner;
    ctx.lineWidth = innerW;
    ctx.strokeRect(inset + innerGap, inset + innerGap, targetW - (inset + innerGap) * 2, targetH - (inset + innerGap) * 2);

    const gridW = targetW - marginX * 2;
    const gridH = targetH - marginTop - footerH;
    const cellW = Math.max(40, Math.floor((gridW - gap * (tpl.cols - 1)) / tpl.cols));
    const cellH = Math.max(40, Math.floor((gridH - gap * (tpl.rows - 1)) / tpl.rows));
    const usedW = cellW * tpl.cols + gap * (tpl.cols - 1);
    const usedH = cellH * tpl.rows + gap * (tpl.rows - 1);
    const startX = Math.floor((targetW - usedW) / 2);
    const startY = marginTop + Math.floor((gridH - usedH) / 2);
    const borderPad = Math.max(1, Math.floor(2 * pxScale));

    for (let idx = 0; idx < tpl.slots; idx += 1) {
      const r = Math.floor(idx / tpl.cols);
      const c = idx % tpl.cols;
      const x = startX + c * (cellW + gap);
      const y = startY + r * (cellH + gap);
      if (loaded[idx]) {
        drawImageCover(ctx, loaded[idx], x, y, cellW, cellH);
      } else {
        ctx.fillStyle = theme.slot_bg;
        ctx.fillRect(x, y, cellW, cellH);
        ctx.font = fontSpec(Math.max(18, Math.floor(Math.min(cellW, cellH) * 0.16)), true, false);
        ctx.fillStyle = theme.meta;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(idx + 1), x + cellW / 2, y + cellH / 2);
      }
      ctx.strokeStyle = theme.inner;
      ctx.lineWidth = innerW;
      ctx.strokeRect(x - borderPad, y - borderPad, cellW + borderPad * 2, cellH + borderPad * 2);
    }

    const footerTop = startY + usedH + Math.max(10, Math.floor(footerH * 0.08));
    const footerAvailH = Math.max(40, targetH - inset - innerGap - footerTop - Math.max(8, Math.floor(12 * pxScale)));
    const cx = targetW / 2;
    const maxTextW = targetW - marginX * 2 - 16;
    const isDarkTheme = themeId === "iispp_maroon" || themeId === "midnight_navy" || themeId === "classic_black";
    const logoImg = await loadLogoImage(isDarkTheme);

    const titleText = (String(ceremonyTitle || "").trim() || "IISPP Graduation Ceremony").toUpperCase();
    const sName = String(studentName || "").trim();
    const sId = String(studentId || "").trim();
    const dept = String(department || "").trim();
    const primaryLine = (sName || sId) ? (sName || sId) : "";
    const metaLine = (sName || sId)
      ? ([sName && sId ? sId : "", dept].filter(Boolean).join("  |  ") || String(ceremonySubtitle || "").trim())
      : (String(ceremonySubtitle || "").trim() || "Institute for International Studies and Public Policy");

    ctx.textBaseline = "top";
    if (isLandscape) {
      let leftX = startX;
      if (logoImg) {
        const logoW0 = logoImg.naturalWidth || logoImg.width;
        const logoH0 = logoImg.naturalHeight || logoImg.height;
        const lh = Math.max(36, Math.floor(footerAvailH * 0.72));
        const lw = Math.floor(logoW0 * (lh / logoH0));
        ctx.drawImage(logoImg, leftX, footerTop + Math.max(0, Math.floor((footerAvailH - lh) / 2)), lw, lh);
        leftX += lw + Math.max(14, Math.floor(24 * pxScale));
      }
      const textMaxW = Math.max(120, startX + usedW - leftX);
      const tf = fitCanvasText(ctx, titleText, textMaxW, Math.max(16, Math.floor(footerAvailH * 0.25)), 12, true, true);
      const nf = primaryLine ? fitCanvasText(ctx, primaryLine, textMaxW, Math.max(18, Math.floor(footerAvailH * 0.30)), 13, true, true) : null;
      const mf = fitCanvasText(ctx, metaLine, textMaxW, Math.max(13, Math.floor(footerAvailH * 0.18)), 11, false, false);
      const lineGap = Math.max(4, Math.floor(footerAvailH * 0.06));
      let ty = footerTop + Math.max(0, Math.floor((footerAvailH - (tf.size + (nf ? nf.size + lineGap : 0) + (mf.text ? mf.size + lineGap : 0))) / 2));

      ctx.textAlign = "left";
      ctx.font = tf.font; ctx.fillStyle = theme.title; ctx.fillText(tf.text, leftX, ty);
      ty += tf.size + lineGap;
      if (nf) { ctx.font = nf.font; ctx.fillStyle = theme.name_color; ctx.fillText(nf.text, leftX, ty); ty += nf.size + lineGap; }
      if (mf.text) { ctx.font = mf.font; ctx.fillStyle = theme.meta; ctx.fillText(mf.text, leftX, ty); }
    } else {
      let yCursor = footerTop;
      if (logoImg) {
        const logoW0 = logoImg.naturalWidth || logoImg.width;
        const logoH0 = logoImg.naturalHeight || logoImg.height;
        let lh = Math.max(32, Math.floor(footerAvailH * 0.30));
        let lw = Math.floor(logoW0 * (lh / logoH0));
        const maxLw = Math.floor(usedW * 0.45);
        if (lw > maxLw) { lw = maxLw; lh = Math.max(24, Math.floor(logoH0 * (lw / logoW0))); }
        ctx.drawImage(logoImg, Math.floor(cx - lw / 2), yCursor, lw, lh);
        yCursor += lh + Math.max(8, Math.floor(footerAvailH * 0.06));
      }
      ctx.textAlign = "center";
      const tf = fitCanvasText(ctx, titleText, maxTextW, Math.max(15, Math.floor(footerAvailH * 0.145)), 11, true, true);
      ctx.font = tf.font; ctx.fillStyle = theme.title; ctx.fillText(tf.text, cx, yCursor);
      yCursor += tf.size + Math.max(6, Math.floor(footerAvailH * 0.045));
      if (primaryLine) {
        const nf = fitCanvasText(ctx, primaryLine, maxTextW, Math.max(18, Math.floor(footerAvailH * 0.19)), 13, true, true);
        ctx.font = nf.font; ctx.fillStyle = theme.name_color; ctx.fillText(nf.text, cx, yCursor);
        yCursor += nf.size + Math.max(5, Math.floor(footerAvailH * 0.035));
      }
      if (metaLine) {
        const mf = fitCanvasText(ctx, metaLine, maxTextW, Math.max(12, Math.floor(footerAvailH * 0.115)), 10, false, false);
        ctx.font = mf.font; ctx.fillStyle = theme.meta; ctx.fillText(mf.text, cx, yCursor);
      }
    }
    const out = canvas.toDataURL(mimeType, quality);
    if (mimeType === "image/png" && scale > 0.45 && out.length > 3_800_000) {
      return renderCollageDataUrl({
        photoUrls,
        templateId,
        themeId,
        studentName,
        studentId,
        department,
        ceremonyTitle,
        ceremonySubtitle,
        scale: scale * 0.85,
        mimeType,
        quality,
      });
    }
    return out;
  }

  const runtime = {
    backend: "local-sqlite",
    authenticated: false,
    dbConfigured: true,
    bridgeConnected: false,
    bridgeUrl: localStorage.getItem("gradbooth_bridge_url") || "http://127.0.0.1:8000",
    _folderWatch: null,

    async init() {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 3000);
        const res = await fetch("./api/auth/me", { credentials: "same-origin", signal: ctrl.signal });
        clearTimeout(t);
        if (res.ok) {
          const data = await res.json();
          this.backend = data.backend || "vercel-postgres";
          this.authenticated = Boolean(data.authenticated);
          this.dbConfigured = data.db_configured !== false;
        }
      } catch {
        this.backend = "offline";
      }
      if (this.backend === "vercel-postgres") {
        await this.checkBridge();
      }
      return { backend: this.backend, authenticated: this.authenticated, dbConfigured: this.dbConfigured };
    },

    async checkBridge(customUrl) {
      const target = String(customUrl || this.bridgeUrl || "http://127.0.0.1:8000").replace(/\/+$/, "");
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 1000);
        const res = await fetch(`${target}/api/auth/me`, { credentials: "include", signal: ctrl.signal });
        clearTimeout(t);
        if (res.ok) {
          const data = await res.json();
          if (data.backend === "local-sqlite") {
            this.bridgeConnected = true;
            this.bridgeUrl = target;
            localStorage.setItem("gradbooth_bridge_url", target);
            return { connected: true, url: target };
          }
        }
      } catch {
        // local bridge not running
      }
      this.bridgeConnected = false;
      return { connected: false, url: target };
    },

    async request(url, options = {}) {
      const cleanUrl = url.startsWith("/") ? `.${url}` : url;
      let targetUrl = cleanUrl;
      let creds = "same-origin";

      if (this.backend === "vercel-postgres" && this.bridgeConnected && (cleanUrl.startsWith("./api/capture") && !cleanUrl.includes("/upload") || cleanUrl.startsWith("./api/camera/"))) {
        targetUrl = `${this.bridgeUrl}${url.startsWith("/") ? url : `/${url}`}`;
        creds = "include";
      }

      const res = await fetch(targetUrl, {
        credentials: creds,
        headers: { "Content-Type": "application/json", ...(options.headers || {}) },
        ...options,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(data.error || `Request failed (${res.status})`);
        err.status = res.status;
        err.authRequired = Boolean(data.auth_required || res.status === 401);
        throw err;
      }
      return data;
    },

    getLiveStreamUrl(port = "") {
      const qs = port ? `port=${encodeURIComponent(port)}&` : "";
      if (this.backend === "local-sqlite") return `./api/camera/live?${qs}t=${Date.now()}`;
      if (this.bridgeConnected) return `${this.bridgeUrl}/api/camera/live?${qs}t=${Date.now()}`;
      return "";
    },

    getEventStreamUrl() {
      if (this.backend === "local-sqlite") return "./api/events";
      if (this.bridgeConnected) return `${this.bridgeUrl}/api/events`;
      return "";
    },

    isFolderWatchRunning() {
      return Boolean(this._folderWatch?.running);
    },

    async startBrowserFolderWatch(onNewImageBlob) {
      if (this._folderWatch?.running) {
        this.stopBrowserFolderWatch();
        return { running: false, folderName: "" };
      }
      if (typeof window.showDirectoryPicker !== "function") {
        throw new Error("Watch folder requires Chrome or Edge. Or drag & drop photos onto the stage.");
      }
      const dirHandle = await window.showDirectoryPicker({ mode: "read" });
      const seen = new Set();
      const exts = /\.(jpe?g|png)$/i;
      for await (const [name, handle] of dirHandle.entries()) {
        if (handle.kind === "file" && exts.test(name)) seen.add(name);
      }
      const watcher = { running: true, timer: null, busy: false };
      this._folderWatch = watcher;
      watcher.timer = setInterval(async () => {
        if (!watcher.running || watcher.busy) return;
        watcher.busy = true;
        try {
          const candidates = [];
          for await (const [name, handle] of dirHandle.entries()) {
            if (handle.kind === "file" && exts.test(name) && !seen.has(name)) candidates.push([name, handle]);
          }
          candidates.sort((a, b) => a[0].localeCompare(b[0]));
          for (const [name, handle] of candidates) {
            if (!watcher.running) break;
            const f1 = await handle.getFile();
            if (!f1 || f1.size <= 0) continue;
            await new Promise((r) => setTimeout(r, 180));
            const f2 = await handle.getFile();
            if (!f2 || f2.size <= 0 || f1.size !== f2.size) continue;
            seen.add(name);
            await onNewImageBlob(f2, name, dirHandle.name);
          }
        } catch {
          // ignore transient lock while Canon EOS Utility finishes writing
        } finally {
          watcher.busy = false;
        }
      }, 600);
      return { running: true, folderName: dirHandle.name };
    },

    stopBrowserFolderWatch() {
      if (this._folderWatch) {
        this._folderWatch.running = false;
        if (this._folderWatch.timer) clearInterval(this._folderWatch.timer);
        this._folderWatch = null;
      }
    },

    compressForUpload,
    renderCollageDataUrl,
    blobToDataUrl,
    buildZipBytes,
  };

  window.GradBoothRuntime = runtime;
})();
