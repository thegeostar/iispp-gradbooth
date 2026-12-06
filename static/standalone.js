(() => {
  "use strict";

  const DEFAULT_DRIVE_FOLDER_ID = "1kwv2WlUzd9XuS1pSTGbAPFhB-vaS4QGg";
  const DEPARTMENTS = [
    "International Relations",
    "International Economics",
    "Political Science and Public Policy",
  ];

  const FRAME_TEMPLATES = [
    { id: "single_1", name: "1 Photo · Classic", slots: 1, cols: 1, rows: 1, width: 1200, height: 1800 },
    { id: "duo_2", name: "2 Photos · Duo", slots: 2, cols: 1, rows: 2, width: 1200, height: 1800 },
    { id: "strip_4", name: "4 Photos · Strip", slots: 4, cols: 1, rows: 4, width: 900, height: 2400 },
    { id: "grid_4", name: "4 Photos · 2×2 Grid", slots: 4, cols: 2, rows: 2, width: 1200, height: 1800 },
    { id: "grid_6", name: "6 Photos · 2×3 Grid", slots: 6, cols: 2, rows: 3, width: 1200, height: 1800 },
    { id: "wide_6", name: "6 Photos · 3×2 Wide", slots: 6, cols: 3, rows: 2, width: 1800, height: 1200 },
    { id: "grid_8", name: "8 Photos · 2×4 Strip", slots: 8, cols: 2, rows: 4, width: 1200, height: 1800 },
    { id: "wide_8", name: "8 Photos · 4×2 Wide", slots: 8, cols: 4, rows: 2, width: 1800, height: 1200 },
  ];

  const FRAME_THEMES = [
    {
      id: "iispp_ivory",
      name: "IISPP Ivory",
      bg: "rgb(249,247,241)",
      outer: "rgb(122,18,46)",
      inner: "rgb(181,158,107)",
      title: "rgb(122,18,46)",
      name_color: "rgb(24,24,30)",
      meta: "rgb(92,86,82)",
      slot_bg: "rgb(235,230,220)",
      swatch: "#F9F7F1",
      accent: "#7A122E",
    },
    {
      id: "iispp_maroon",
      name: "IISPP Maroon",
      bg: "rgb(106,16,40)",
      outer: "rgb(205,179,120)",
      inner: "rgb(166,137,82)",
      title: "rgb(236,214,162)",
      name_color: "rgb(255,252,246)",
      meta: "rgb(229,207,198)",
      slot_bg: "rgb(84,12,31)",
      swatch: "#6A1028",
      accent: "#CDB378",
    },
    {
      id: "midnight_navy",
      name: "Midnight Gold",
      bg: "rgb(20,30,48)",
      outer: "rgb(208,178,114)",
      inner: "rgb(110,128,158)",
      title: "rgb(228,202,144)",
      name_color: "rgb(250,251,255)",
      meta: "rgb(184,194,212)",
      slot_bg: "rgb(31,43,66)",
      swatch: "#141E30",
      accent: "#D0B272",
    },
    {
      id: "minimal_white",
      name: "Studio White",
      bg: "rgb(255,255,255)",
      outer: "rgb(225,224,220)",
      inner: "rgb(238,237,233)",
      title: "rgb(28,28,32)",
      name_color: "rgb(20,20,24)",
      meta: "rgb(110,110,118)",
      slot_bg: "rgb(242,242,242)",
      swatch: "#FFFFFF",
      accent: "#1C1C20",
    },
    {
      id: "classic_black",
      name: "Booth Black",
      bg: "rgb(18,18,20)",
      outer: "rgb(80,76,70)",
      inner: "rgb(52,50,48)",
      title: "rgb(236,228,212)",
      name_color: "rgb(255,255,255)",
      meta: "rgb(168,165,160)",
      slot_bg: "rgb(34,34,38)",
      swatch: "#121214",
      accent: "#ECE4D4",
    },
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
    drive_webapp_url: "",
    drive_folder_id: DEFAULT_DRIVE_FOLDER_ID,
    drive_upload_originals: false,
    team_passcode: "",
    team_sync_enabled: true,
  };

  const APPS_SCRIPT_SOURCE = `// IISPP GradBooth -> Google Drive Uploader & Private Team Sync (Google Apps Script)
// Pre-configured for your Google Drive folder: gradbooth (1kwv2WlUzd9XuS1pSTGbAPFhB-vaS4QGg)
// 1. Go to https://script.google.com -> New project
// 2. Replace the code with this script and click Save
// 3. Optional: set TEAM_PASSCODE below (e.g. 'IISPP2026') so only your team can sync/upload
// 4. Click Deploy -> New deployment -> Web app
//    - Execute as: Me
//    - Who has access: Anyone
// 5. Authorize Drive access, copy the Web App URL, and paste it in GradBooth Settings.

var DEFAULT_FOLDER_ID = '1kwv2WlUzd9XuS1pSTGbAPFhB-vaS4QGg';
// Optional team passcode. Leave empty ('') for no passcode prompt.
var TEAM_PASSCODE = '';

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function checkAuth_(payload) {
  if (TEAM_PASSCODE && String(payload.passcode || '') !== String(TEAM_PASSCODE)) {
    return { ok: false, auth_required: true, error: 'Team passcode required or incorrect.' };
  }
  return null;
}

function getRootFolder_(folderId) {
  var id = (folderId && folderId.trim()) ? folderId.trim() : DEFAULT_FOLDER_ID;
  if (id) return DriveApp.getFolderById(id);
  var defaultName = 'IISPP GradBooth 2026';
  var existing = DriveApp.getFoldersByName(defaultName);
  if (existing.hasNext()) return existing.next();
  return DriveApp.createFolder(defaultName);
}

function getOrCreateSubfolder_(parent, name, makePublic) {
  var existing = parent.getFoldersByName(name);
  if (existing.hasNext()) return existing.next();
  var folder = parent.createFolder(name);
  if (makePublic) folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return folder;
}

function getSyncFolders_(rootFolder) {
  var syncFolder = getOrCreateSubfolder_(rootFolder, '_GradBooth_Sync', false);
  var mediaFolder = getOrCreateSubfolder_(syncFolder, 'media', false);
  return { syncFolder: syncFolder, mediaFolder: mediaFolder };
}

function readSyncIndex_(syncFolder) {
  var files = syncFolder.getFilesByName('sync_index.json');
  if (!files.hasNext()) return { revision: 0, updated_at: '', sessions: {}, graduates: [] };
  try {
    var parsed = JSON.parse(files.next().getBlob().getDataAsString('UTF-8'));
    if (!parsed || typeof parsed !== 'object') return { revision: 0, updated_at: '', sessions: {}, graduates: [] };
    if (!parsed.sessions || typeof parsed.sessions !== 'object') parsed.sessions = {};
    if (!Array.isArray(parsed.graduates)) parsed.graduates = [];
    if (typeof parsed.revision !== 'number') parsed.revision = 0;
    return parsed;
  } catch (e) {
    return { revision: 0, updated_at: '', sessions: {}, graduates: [] };
  }
}

function writeSyncIndex_(syncFolder, indexObj) {
  var text = JSON.stringify(indexObj);
  var files = syncFolder.getFilesByName('sync_index.json');
  if (files.hasNext()) files.next().setContent(text);
  else syncFolder.createFile('sync_index.json', text, MimeType.PLAIN_TEXT);
}

function savePrivateMedia_(mediaFolder, filename, mimeType, dataBase64) {
  var bytes = Utilities.base64Decode(dataBase64);
  var blob = Utilities.newBlob(bytes, mimeType || 'image/jpeg', filename);
  return mediaFolder.createFile(blob).getId();
}

function safeTrashFileById_(fileId) {
  if (!fileId) return;
  try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) {}
}

function isFileInsideFolder_(file, folderId) {
  var parents = file.getParents();
  while (parents.hasNext()) {
    if (parents.next().getId() === folderId) return true;
  }
  return false;
}

function sessionsArray_(sessionsMap) {
  var list = [];
  var keys = Object.keys(sessionsMap || {});
  for (var i = 0; i < keys.length; i++) list.push(sessionsMap[keys[i]]);
  list.sort(function (a, b) {
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  });
  return list;
}

function doGet(e) {
  return jsonOut_({
    ok: true,
    service: 'IISPP GradBooth Drive Bridge',
    sync_supported: true,
    passcode_required: Boolean(TEAM_PASSCODE)
  });
}

function doPost(e) {
  try {
    var payload = JSON.parse(e.postData.contents || '{}');
    var authErr = checkAuth_(payload);
    if (authErr) return jsonOut_(authErr);

    var action = String(payload.action || 'upload');
    var rootFolder = getRootFolder_(payload.folder_id || '');

    if (action === 'ping') {
      return jsonOut_({
        ok: true,
        folder_name: rootFolder.getName(),
        folder_url: rootFolder.getUrl(),
        sync_supported: true,
        passcode_required: Boolean(TEAM_PASSCODE)
      });
    }

    if (action === 'sync_list') {
      var folders = getSyncFolders_(rootFolder);
      var idx = readSyncIndex_(folders.syncFolder);
      return jsonOut_({
        ok: true,
        revision: idx.revision || 0,
        updated_at: idx.updated_at || '',
        sessions: sessionsArray_(idx.sessions),
        graduates: idx.graduates || [],
        passcode_required: Boolean(TEAM_PASSCODE)
      });
    }

    if (action === 'sync_get_file') {
      var fileId = String(payload.file_id || '').trim();
      if (!fileId) return jsonOut_({ ok: false, error: 'Missing file_id' });
      var foldersGet = getSyncFolders_(rootFolder);
      var file = DriveApp.getFileById(fileId);
      if (!isFileInsideFolder_(file, foldersGet.mediaFolder.getId())) {
        return jsonOut_({ ok: false, error: 'Access denied' });
      }
      var blob = file.getBlob();
      return jsonOut_({
        ok: true,
        mime_type: blob.getContentType() || 'image/jpeg',
        data_base64: Utilities.base64Encode(blob.getBytes())
      });
    }

    if (
      action === 'sync_push_session' ||
      action === 'sync_push_photo' ||
      action === 'sync_delete_photo' ||
      action === 'sync_delete_session' ||
      action === 'sync_push_graduates'
    ) {
      var lock = LockService.getScriptLock();
      lock.waitLock(15000);
      try {
        var sf = getSyncFolders_(rootFolder);
        var idxMut = readSyncIndex_(sf.syncFolder);

        if (action === 'sync_push_session') {
          var s = payload.session || {};
          if (!s.id) return jsonOut_({ ok: false, error: 'session.id is required' });
          var existingS = idxMut.sessions[s.id] || {};
          var mergedS = {
            id: s.id,
            session_number: s.session_number || existingS.session_number || 1,
            label: s.label !== undefined ? s.label : (existingS.label || ''),
            student_id: s.student_id !== undefined ? s.student_id : (existingS.student_id || ''),
            student_name: s.student_name !== undefined ? s.student_name : (existingS.student_name || ''),
            department: s.department !== undefined ? s.department : (existingS.department || ''),
            status: s.status || existingS.status || 'shooting',
            frame_template: s.frame_template || existingS.frame_template || 'grid_6',
            frame_theme: s.frame_theme || existingS.frame_theme || 'iispp_ivory',
            selected_photo_ids: Array.isArray(s.selected_photo_ids) ? s.selected_photo_ids : (existingS.selected_photo_ids || []),
            collage_filename: s.collage_filename || existingS.collage_filename || '',
            collage_file_id: existingS.collage_file_id || '',
            drive_url: s.drive_url !== undefined ? s.drive_url : (existingS.drive_url || ''),
            drive_folder_url: s.drive_folder_url !== undefined ? s.drive_folder_url : (existingS.drive_folder_url || ''),
            created_at: s.created_at || existingS.created_at || new Date().toISOString(),
            updated_at: new Date().toISOString(),
            photos: Array.isArray(existingS.photos) ? existingS.photos : []
          };
          if (payload.collage_base64) {
            if (mergedS.collage_file_id) safeTrashFileById_(mergedS.collage_file_id);
            mergedS.collage_file_id = savePrivateMedia_(sf.mediaFolder, 'collage_' + s.id + '.png', 'image/png', payload.collage_base64);
          }
          idxMut.sessions[s.id] = mergedS;
          idxMut.revision = (idxMut.revision || 0) + 1;
          idxMut.updated_at = new Date().toISOString();
          writeSyncIndex_(sf.syncFolder, idxMut);
          return jsonOut_({ ok: true, revision: idxMut.revision, session: mergedS });
        }

        if (action === 'sync_push_photo') {
          var ps = payload.session || {};
          var ph = payload.photo || {};
          if (!ph.id || !ps.id) return jsonOut_({ ok: false, error: 'session.id and photo.id required' });
          var sess = idxMut.sessions[ps.id] || {
            id: ps.id, session_number: ps.session_number || 1, label: ps.label || '',
            student_id: ps.student_id || '', student_name: ps.student_name || '', department: ps.department || '',
            status: ps.status || 'shooting', frame_template: ps.frame_template || 'grid_6',
            frame_theme: ps.frame_theme || 'iispp_ivory',
            selected_photo_ids: Array.isArray(ps.selected_photo_ids) ? ps.selected_photo_ids : [],
            collage_filename: ps.collage_filename || '', collage_file_id: '',
            drive_url: ps.drive_url || '', drive_folder_url: ps.drive_folder_url || '',
            created_at: ps.created_at || new Date().toISOString(), updated_at: new Date().toISOString(), photos: []
          };
          var photosArr = Array.isArray(sess.photos) ? sess.photos : [];
          var foundIdx = -1;
          for (var pi = 0; pi < photosArr.length; pi++) {
            if (photosArr[pi].id === ph.id) { foundIdx = pi; break; }
          }
          var existingPh = foundIdx >= 0 ? photosArr[foundIdx] : {};
          var origFileId = existingPh.original_file_id || '';
          var thumbFileId = existingPh.thumb_file_id || '';
          if (!origFileId && payload.original_base64) {
            origFileId = savePrivateMedia_(sf.mediaFolder, 'orig_' + ph.id + '.jpg', payload.original_mime || 'image/jpeg', payload.original_base64);
          }
          if (!thumbFileId && payload.thumb_base64) {
            thumbFileId = savePrivateMedia_(sf.mediaFolder, 'thumb_' + ph.id + '.jpg', payload.thumb_mime || 'image/jpeg', payload.thumb_base64);
          }
          var mergedPh = {
            id: ph.id, session_id: ps.id,
            student_id: ph.student_id || sess.student_id || '',
            student_name: ph.student_name || sess.student_name || '',
            department: ph.department || sess.department || '',
            source: ph.source || 'upload',
            original_filename: ph.original_filename || (ph.id + '.png'),
            thumb_filename: ph.thumb_filename || (ph.id + '.png'),
            print_filename: ph.print_filename || (ph.id + '.png'),
            original_file_id: origFileId, thumb_file_id: thumbFileId,
            created_at: ph.created_at || existingPh.created_at || new Date().toISOString()
          };
          if (foundIdx >= 0) photosArr[foundIdx] = mergedPh; else photosArr.push(mergedPh);
          sess.photos = photosArr;
          sess.updated_at = new Date().toISOString();
          idxMut.sessions[ps.id] = sess;
          idxMut.revision = (idxMut.revision || 0) + 1;
          idxMut.updated_at = sess.updated_at;
          writeSyncIndex_(sf.syncFolder, idxMut);
          return jsonOut_({ ok: true, revision: idxMut.revision, original_file_id: origFileId, thumb_file_id: thumbFileId });
        }

        if (action === 'sync_delete_photo') {
          var delPid = String(payload.photo_id || '').trim();
          var sKeys = Object.keys(idxMut.sessions || {});
          for (var si = 0; si < sKeys.length; si++) {
            var curS = idxMut.sessions[sKeys[si]];
            if (!Array.isArray(curS.photos)) continue;
            var kept = [];
            for (var k = 0; k < curS.photos.length; k++) {
              if (curS.photos[k].id === delPid) {
                safeTrashFileById_(curS.photos[k].original_file_id);
                safeTrashFileById_(curS.photos[k].thumb_file_id);
              } else kept.push(curS.photos[k]);
            }
            if (kept.length !== curS.photos.length) {
              curS.photos = kept;
              if (Array.isArray(curS.selected_photo_ids)) {
                curS.selected_photo_ids = curS.selected_photo_ids.filter(function (id) { return id !== delPid; });
              }
              curS.updated_at = new Date().toISOString();
            }
          }
          idxMut.revision = (idxMut.revision || 0) + 1;
          idxMut.updated_at = new Date().toISOString();
          writeSyncIndex_(sf.syncFolder, idxMut);
          return jsonOut_({ ok: true, revision: idxMut.revision });
        }

        if (action === 'sync_delete_session') {
          var delSid = String(payload.session_id || '').trim();
          var targetS = idxMut.sessions[delSid];
          if (targetS) {
            safeTrashFileById_(targetS.collage_file_id);
            var tPhotos = targetS.photos || [];
            for (var tp = 0; tp < tPhotos.length; tp++) {
              safeTrashFileById_(tPhotos[tp].original_file_id);
              safeTrashFileById_(tPhotos[tp].thumb_file_id);
            }
            delete idxMut.sessions[delSid];
          }
          idxMut.revision = (idxMut.revision || 0) + 1;
          idxMut.updated_at = new Date().toISOString();
          writeSyncIndex_(sf.syncFolder, idxMut);
          return jsonOut_({ ok: true, revision: idxMut.revision });
        }

        if (action === 'sync_push_graduates') {
          var incoming = Array.isArray(payload.graduates) ? payload.graduates : [];
          var bySid = {};
          var existingG = idxMut.graduates || [];
          for (var gi = 0; gi < existingG.length; gi++) {
            if (existingG[gi].student_id) bySid[existingG[gi].student_id] = existingG[gi];
          }
          for (var ni = 0; ni < incoming.length; ni++) {
            var g = incoming[ni];
            if (g && g.student_id) bySid[g.student_id] = g;
          }
          var mergedG = [];
          var gKeys = Object.keys(bySid);
          for (var gk = 0; gk < gKeys.length; gk++) mergedG.push(bySid[gKeys[gk]]);
          idxMut.graduates = mergedG;
          idxMut.revision = (idxMut.revision || 0) + 1;
          idxMut.updated_at = new Date().toISOString();
          writeSyncIndex_(sf.syncFolder, idxMut);
          return jsonOut_({ ok: true, revision: idxMut.revision, graduates: mergedG });
        }
      } finally {
        lock.releaseLock();
      }
    }

    var targetFolder = rootFolder;
    var folderUrl = '';
    if (payload.session_folder && payload.session_folder.trim()) {
      targetFolder = getOrCreateSubfolder_(rootFolder, payload.session_folder.trim(), true);
      folderUrl = targetFolder.getUrl();
    }
    var files = payload.files || [];
    var uploaded = [];
    for (var i = 0; i < files.length; i++) {
      var item = files[i];
      var bytes = Utilities.base64Decode(item.data_base64);
      var blob = Utilities.newBlob(bytes, item.mime_type || 'image/png', item.filename);
      var file = targetFolder.createFile(blob);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      uploaded.push({
        filename: item.filename,
        file_id: file.getId(),
        file_url: 'https://drive.google.com/file/d/' + file.getId() + '/view?usp=sharing'
      });
    }
    var primaryUrl = folderUrl || (uploaded.length > 0 ? uploaded[0].file_url : rootFolder.getUrl());
    return jsonOut_({
      ok: true, url: primaryUrl,
      file_url: uploaded.length > 0 ? uploaded[0].file_url : '',
      folder_url: folderUrl, uploaded: uploaded
    });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}`;

  // ------------------------------------------------------------------
  // Pure-JS STORE ZIP Builder (works in Browser & Node for verification)
  // ------------------------------------------------------------------
  const CRC_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      tbl[i] = c >>> 0;
    }
    return tbl;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildZipBytes(entries) {
    const enc = new TextEncoder();
    const now = new Date();
    const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0xf) << 5) | (now.getDate() & 0x1f);

    const localChunks = [];
    const centralChunks = [];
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
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      localChunks.push(lh, data);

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
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);

      centralChunks.push(ch);
      offset += lh.length + data.length;
    }

    let centralSize = 0;
    for (const c of centralChunks) centralSize += c.length;

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    const out = new Uint8Array(offset + centralSize + eocd.length);
    let pos = 0;
    for (const chunk of localChunks) {
      out.set(chunk, pos);
      pos += chunk.length;
    }
    for (const chunk of centralChunks) {
      out.set(chunk, pos);
      pos += chunk.length;
    }
    out.set(eocd, pos);
    return out;
  }

  // Export for Node.js verification if running outside browser
  if (typeof window === "undefined") {
    if (typeof module !== "undefined" && module.exports) {
      module.exports = { buildZipBytes, FRAME_TEMPLATES, FRAME_THEMES, DEPARTMENTS };
    }
    return;
  }

  // ------------------------------------------------------------------
  // Browser Helpers: QR, Image Decoding, Collage Canvas, IndexedDB
  // ------------------------------------------------------------------
  function renderQrDataUrl(text, quietZone = 3) {
    const cleaned = String(text || "").trim();
    if (!cleaned || typeof window.qrcode !== "function") return "";
    const qr = window.qrcode(0, "M");
    qr.addData(cleaned);
    qr.make();
    const width = qr.getModuleCount();
    const rects = [];
    for (let y = 0; y < width; y += 1) {
      let x = 0;
      while (x < width) {
        if (qr.isDark(y, x)) {
          const runStart = x;
          while (x < width && qr.isDark(y, x)) x += 1;
          rects.push(
            `<rect x="${runStart + quietZone}" y="${y + quietZone}" width="${x - runStart}" height="1"/>`
          );
        } else {
          x += 1;
        }
      }
    }
    const total = width + quietZone * 2;
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges">` +
      `<rect width="${total}" height="${total}" fill="#ffffff"/>` +
      `<g fill="#111114">${rects.join("")}</g></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  let _logoPromise = null;
  function loadLogoImage() {
    if (_logoPromise) return _logoPromise;
    _logoPromise = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = "./iispp-logo.png";
    });
    return _logoPromise;
  }

  function blobToImage(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("Could not decode image"));
      };
      img.src = url;
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Failed to read image"));
      reader.readAsDataURL(blob);
    });
  }

  function dataUrlToBlob(dataUrl) {
    const parts = String(dataUrl).split(",");
    const header = parts[0] || "";
    const mimeMatch = header.match(/data:([^;]+)/);
    const mime = mimeMatch ? mimeMatch[1] : "image/png";
    const bin = atob(parts[1] || "");
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }

  async function blobToJpegBase64(blob, maxDim = 1920, quality = 0.86) {
    const img = await blobToImage(blob);
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    return dataUrl.split(",")[1] || "";
  }

  function blobToBase64(blob) {
    return blobToDataUrl(blob).then((du) => du.split(",")[1] || "");
  }

  async function processUploadedBlob(rawBlob) {
    const img = await blobToImage(rawBlob);
    const origW = img.naturalWidth || 1200;
    const origH = img.naturalHeight || 900;

    // Keep full resolution original (or cap huge 24MP+ uploads at 3600px for browser RAM safety)
    const maxOrig = 3600;
    const origScale = Math.min(1, maxOrig / Math.max(origW, origH));
    const cw = Math.max(1, Math.round(origW * origScale));
    const ch = Math.max(1, Math.round(origH * origScale));
    const cOrig = document.createElement("canvas");
    cOrig.width = cw;
    cOrig.height = ch;
    cOrig.getContext("2d").drawImage(img, 0, 0, cw, ch);
    const originalBlob = await new Promise((res) =>
      cOrig.toBlob((b) => res(b || rawBlob), "image/jpeg", 0.94)
    );

    const thumbScale = Math.min(1, 480 / Math.max(origW, origH));
    const tw = Math.max(1, Math.round(origW * thumbScale));
    const th = Math.max(1, Math.round(origH * thumbScale));
    const cThumb = document.createElement("canvas");
    cThumb.width = tw;
    cThumb.height = th;
    cThumb.getContext("2d").drawImage(img, 0, 0, tw, th);
    const thumbBlob = await new Promise((res) =>
      cThumb.toBlob((b) => res(b || originalBlob), "image/jpeg", 0.85)
    );
    return { originalBlob, thumbBlob };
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
      if (ctx.measureText(text).width <= maxWidth) {
        return { font: ctx.font, size, text };
      }
      size -= 2;
    }
    ctx.font = fontSpec(minSize, bold, serif);
    let trimmed = text;
    while (trimmed.length > 3) {
      if (ctx.measureText(`${trimmed}...`).width <= maxWidth) {
        return { font: ctx.font, size: minSize, text: `${trimmed}...` };
      }
      trimmed = trimmed.slice(0, -1);
    }
    return { font: ctx.font, size: minSize, text: trimmed };
  }

  function drawImageCover(ctx, img, dx, dy, dw, dh) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    if (!iw || !ih) return;
    const scale = Math.max(dw / iw, dh / ih);
    const sw = dw / scale;
    const sh = dh / scale;
    const sx = (iw - sw) / 2;
    const sy = (ih - sh) / 2;
    ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
  }

  async function renderCollageCanvasBlob({
    photoImages,
    templateId = "grid_6",
    themeId = "iispp_ivory",
    studentName = "",
    studentId = "",
    department = "",
    ceremonyTitle = DEFAULT_SETTINGS.ceremony_title,
    ceremonySubtitle = DEFAULT_SETTINGS.ceremony_subtitle,
    scale = 1.0,
  }) {
    const tpl = FRAME_TEMPLATES.find((t) => t.id === templateId) || FRAME_TEMPLATES[4];
    const theme = FRAME_THEMES.find((t) => t.id === themeId) || FRAME_THEMES[0];

    const targetW = Math.max(360, Math.floor(tpl.width * scale));
    const targetH = Math.max(360, Math.floor(tpl.height * scale));
    const cols = tpl.cols;
    const rows = tpl.rows;
    const slots = tpl.slots;

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, targetW, targetH);

    const minSide = Math.min(targetW, targetH);
    const marginX = Math.max(24, Math.floor(targetW * (cols === 1 ? 0.065 : 0.048)));
    const marginTop = Math.max(24, Math.floor(targetH * 0.042));
    const isLandscape = targetW > targetH;
    const footerRatio = isLandscape ? 0.16 : templateId === "strip_4" ? 0.125 : 0.175;
    const footerH = Math.max(110, Math.floor(targetH * footerRatio));
    const gap = Math.max(10, Math.floor(minSide * (slots >= 6 ? 0.018 : 0.022)));

    const inset = Math.max(12, Math.floor(minSide * 0.018));
    const outerW = Math.max(2, Math.floor(4 * scale));
    const innerW = Math.max(1, Math.floor(2 * scale));
    const innerGap = Math.max(5, Math.floor(10 * scale));

    ctx.strokeStyle = theme.outer;
    ctx.lineWidth = outerW;
    ctx.strokeRect(inset, inset, targetW - inset * 2, targetH - inset * 2);

    ctx.strokeStyle = theme.inner;
    ctx.lineWidth = innerW;
    ctx.strokeRect(
      inset + innerGap,
      inset + innerGap,
      targetW - (inset + innerGap) * 2,
      targetH - (inset + innerGap) * 2
    );

    const gridW = targetW - marginX * 2;
    const gridH = targetH - marginTop - footerH;
    const cellW = Math.max(40, Math.floor((gridW - gap * (cols - 1)) / cols));
    const cellH = Math.max(40, Math.floor((gridH - gap * (rows - 1)) / rows));
    const usedW = cellW * cols + gap * (cols - 1);
    const usedH = cellH * rows + gap * (rows - 1);
    const startX = Math.floor((targetW - usedW) / 2);
    const startY = marginTop + Math.floor((gridH - usedH) / 2);

    const borderPad = Math.max(1, Math.floor(2 * scale));
    for (let idx = 0; idx < slots; idx += 1) {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const x = startX + c * (cellW + gap);
      const y = startY + r * (cellH + gap);
      if (idx < photoImages.length && photoImages[idx]) {
        drawImageCover(ctx, photoImages[idx], x, y, cellW, cellH);
      } else {
        ctx.fillStyle = theme.slot_bg;
        ctx.fillRect(x, y, cellW, cellH);
        const numSize = Math.max(18, Math.floor(Math.min(cellW, cellH) * 0.16));
        ctx.font = fontSpec(numSize, true, false);
        ctx.fillStyle = theme.meta;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(idx + 1), x + cellW / 2, y + cellH / 2);
      }
      ctx.strokeStyle = theme.inner;
      ctx.lineWidth = innerW;
      ctx.strokeRect(
        x - borderPad,
        y - borderPad,
        cellW + borderPad * 2,
        cellH + borderPad * 2
      );
    }

    const footerTop = startY + usedH + Math.max(10, Math.floor(footerH * 0.08));
    const footerAvailH = Math.max(
      40,
      targetH - inset - innerGap - footerTop - Math.max(8, Math.floor(12 * scale))
    );
    const cx = targetW / 2;
    const maxTextW = targetW - marginX * 2 - 16;
    const logoImg = await loadLogoImage();

    const titleText = (String(ceremonyTitle || "").trim() || "IISPP Graduation Ceremony").toUpperCase();
    const sName = String(studentName || "").trim();
    const sId = String(studentId || "").trim();
    const dept = String(department || "").trim();
    const hasStudent = Boolean(sName || sId);

    let primaryLine = "";
    let metaLine = "";
    if (hasStudent) {
      primaryLine = sName || sId;
      const parts = [];
      if (sName && sId) parts.push(sId);
      if (dept) parts.push(dept);
      metaLine = parts.join("  |  ") || String(ceremonySubtitle || "").trim();
    } else {
      metaLine = String(ceremonySubtitle || "").trim() || DEFAULT_SETTINGS.ceremony_subtitle;
    }

    ctx.textBaseline = "top";
    if (isLandscape) {
      let leftX = startX;
      if (logoImg) {
        const lh = Math.max(36, Math.floor(footerAvailH * 0.72));
        const lw = Math.floor(logoImg.naturalWidth * (lh / logoImg.naturalHeight));
        const ly = footerTop + Math.max(0, Math.floor((footerAvailH - lh) / 2));
        ctx.drawImage(logoImg, leftX, ly, lw, lh);
        leftX += lw + Math.max(14, Math.floor(24 * scale));
      }
      const textMaxW = Math.max(120, startX + usedW - leftX);
      const tf = fitCanvasText(ctx, titleText, textMaxW, Math.max(16, Math.floor(footerAvailH * 0.25)), 12, true, true);
      const nf = primaryLine
        ? fitCanvasText(ctx, primaryLine, textMaxW, Math.max(18, Math.floor(footerAvailH * 0.30)), 13, true, true)
        : null;
      const mf = fitCanvasText(ctx, metaLine, textMaxW, Math.max(13, Math.floor(footerAvailH * 0.18)), 11, false, false);
      const lineGap = Math.max(4, Math.floor(footerAvailH * 0.06));
      const totalH = tf.size + (nf ? nf.size + lineGap : 0) + (mf.text ? mf.size + lineGap : 0);
      let ty = footerTop + Math.max(0, Math.floor((footerAvailH - totalH) / 2));

      ctx.textAlign = "left";
      ctx.font = tf.font;
      ctx.fillStyle = theme.title;
      ctx.fillText(tf.text, leftX, ty);
      ty += tf.size + lineGap;
      if (nf) {
        ctx.font = nf.font;
        ctx.fillStyle = theme.name_color;
        ctx.fillText(nf.text, leftX, ty);
        ty += nf.size + lineGap;
      }
      if (mf.text) {
        ctx.font = mf.font;
        ctx.fillStyle = theme.meta;
        ctx.fillText(mf.text, leftX, ty);
      }
    } else {
      let yCursor = footerTop;
      if (logoImg) {
        let lh = Math.max(32, Math.floor(footerAvailH * 0.30));
        let lw = Math.floor(logoImg.naturalWidth * (lh / logoImg.naturalHeight));
        const maxLw = Math.floor(usedW * 0.45);
        if (lw > maxLw) {
          lw = maxLw;
          lh = Math.max(24, Math.floor(logoImg.naturalHeight * (lw / logoImg.naturalWidth)));
        }
        ctx.drawImage(logoImg, Math.floor(cx - lw / 2), yCursor, lw, lh);
        yCursor += lh + Math.max(8, Math.floor(footerAvailH * 0.06));
      }

      ctx.textAlign = "center";
      const tf = fitCanvasText(ctx, titleText, maxTextW, Math.max(15, Math.floor(footerAvailH * 0.145)), 11, true, true);
      ctx.font = tf.font;
      ctx.fillStyle = theme.title;
      ctx.fillText(tf.text, cx, yCursor);
      yCursor += tf.size + Math.max(6, Math.floor(footerAvailH * 0.045));

      if (primaryLine) {
        const nf = fitCanvasText(ctx, primaryLine, maxTextW, Math.max(18, Math.floor(footerAvailH * 0.19)), 13, true, true);
        ctx.font = nf.font;
        ctx.fillStyle = theme.name_color;
        ctx.fillText(nf.text, cx, yCursor);
        yCursor += nf.size + Math.max(5, Math.floor(footerAvailH * 0.035));
      }

      if (metaLine) {
        const mf = fitCanvasText(ctx, metaLine, maxTextW, Math.max(12, Math.floor(footerAvailH * 0.115)), 10, false, false);
        ctx.font = mf.font;
        ctx.fillStyle = theme.meta;
        ctx.fillText(mf.text, cx, yCursor);
      }
    }

    return new Promise((resolve) =>
      canvas.toBlob((blob) => resolve(blob), "image/png")
    );
  }

  // ------------------------------------------------------------------
  // IndexedDB Wrapper
  // ------------------------------------------------------------------
  const DB_NAME = "gradbooth_web_v1";
  const DB_VERSION = 1;
  let _dbPromise = null;

  function openIdb() {
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains("sessions")) db.createObjectStore("sessions", { keyPath: "id" });
        if (!db.objectStoreNames.contains("photos")) db.createObjectStore("photos", { keyPath: "id" });
        if (!db.objectStoreNames.contains("graduates")) db.createObjectStore("graduates", { keyPath: "id", autoIncrement: true });
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv", { keyPath: "key" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return _dbPromise;
  }

  async function idbGetAll(storeName) {
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(storeName, key) {
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbPut(storeName, value) {
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const req = tx.objectStore(storeName).put(value);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbDelete(storeName, key) {
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const req = tx.objectStore(storeName).delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  // ------------------------------------------------------------------
  // Runtime State & Sync Engine
  // ------------------------------------------------------------------
  const urlCache = new Map();
  function cachedUrl(cacheKey, blob) {
    if (!blob) return "";
    const existing = urlCache.get(cacheKey);
    if (existing && existing.blob === blob) return existing.url;
    if (existing) URL.revokeObjectURL(existing.url);
    const url = URL.createObjectURL(blob);
    urlCache.set(cacheKey, { blob, url });
    return url;
  }

  function makeId(prefix) {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const rand = Math.random().toString(16).slice(2, 8).toUpperCase();
    return `${prefix}-${stamp}-${rand}`;
  }

  function safeFilePart(value) {
    return String(value || "").trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  }

  function normalizeDepartment(val) {
    const cleaned = String(val || "").trim();
    if (!cleaned) return "";
    const found = DEPARTMENTS.find((d) => d.toLowerCase() === cleaned.toLowerCase());
    if (!found) throw new Error(`Invalid department '${cleaned}'.`);
    return found;
  }

  const runtime = {
    mode: "static", // "server" | "static"
    bridgeConnected: false,
    bridgeUrl: localStorage.getItem("gradbooth_bridge_url") || "http://127.0.0.1:8000",
    activeSessionId: "",
    syncState: "off", // "off" | "idle" | "syncing" | "synced" | "locked" | "error"
    syncMessage: "",
    syncRevision: -1,
    passcodeRequired: false,
    lockRequested: false,
    _sessionPasscode: sessionStorage.getItem("gradbooth_team_passcode") || "",
    _syncTimer: null,
    _syncBusy: false,
    _pendingThumbFetches: new Set(),
    _pendingOrigFetches: new Map(),
    _folderWatch: null,
    onSyncStateChange: null,
    onSyncDataUpdated: null,
    onAuthRequired: null,

    _setSyncState(state, message = "") {
      this.syncState = state;
      this.syncMessage = message;
      if (typeof this.onSyncStateChange === "function") {
        this.onSyncStateChange({ state, message, passcodeRequired: this.passcodeRequired });
      }
    },

    async getSettings() {
      const row = await idbGet("kv", "settings");
      const merged = { ...DEFAULT_SETTINGS, ...(row ? row.value : {}) };
      if (!merged.team_passcode && this._sessionPasscode) {
        merged.team_passcode = this._sessionPasscode;
      }
      return merged;
    },

    async saveSettings(patch) {
      const cur = await this.getSettings();
      const next = { ...cur, ...patch };
      if ("team_passcode" in patch) {
        this._sessionPasscode = String(patch.team_passcode || "");
        if (this._sessionPasscode) {
          sessionStorage.setItem("gradbooth_team_passcode", this._sessionPasscode);
        } else {
          sessionStorage.removeItem("gradbooth_team_passcode");
        }
      }
      await idbPut("kv", { key: "settings", value: next });
      return next;
    },

    async getEffectivePasscode() {
      if (this._sessionPasscode) return this._sessionPasscode;
      const s = await this.getSettings();
      return String(s.team_passcode || "");
    },

    async setTeamPasscode(passcode, remember = false) {
      this._sessionPasscode = String(passcode || "");
      if (this._sessionPasscode) {
        sessionStorage.setItem("gradbooth_team_passcode", this._sessionPasscode);
      } else {
        sessionStorage.removeItem("gradbooth_team_passcode");
      }
      if (remember) {
        await this.saveSettings({ team_passcode: this._sessionPasscode });
      }
    },

    async checkBridge(customUrl) {
      const target = String(customUrl || this.bridgeUrl || "http://127.0.0.1:8000").replace(/\/+$/, "");
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 1100);
        const res = await fetch(`${target}/api/status`, { signal: ctrl.signal });
        clearTimeout(t);
        if (!res.ok) throw new Error("Bridge error");
        const data = await res.json();
        if (data && data.camera && data.settings) {
          this.bridgeConnected = true;
          this.bridgeUrl = target;
          localStorage.setItem("gradbooth_bridge_url", target);
          return { connected: true, url: target, status: data };
        }
      } catch {
        // bridge not running
      }
      this.bridgeConnected = false;
      return { connected: false, url: target };
    },

    async init() {
      // Handle shareable URL query params (?drive=...&lock=1)
      const params = new URLSearchParams(window.location.search);
      const urlDrive = (params.get("drive") || "").trim();
      const urlLock = params.get("lock") === "1";
      if (urlLock) this.lockRequested = true;

      // Probe same-origin Python server first
      let serverDetected = false;
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 1500);
        const res = await fetch("./api/status", { signal: ctrl.signal });
        clearTimeout(timer);
        if (res.ok) {
          const ct = res.headers.get("Content-Type") || "";
          if (ct.includes("application/json")) {
            const data = await res.json();
            if (data && data.camera && data.settings) serverDetected = true;
          }
        }
      } catch {
        serverDetected = false;
      }

      this.mode = serverDetected ? "server" : "static";

      if (this.mode === "static") {
        if (urlDrive) {
          await this.saveSettings({ drive_webapp_url: urlDrive, team_sync_enabled: true });
        }
        if (urlDrive || urlLock) {
          window.history.replaceState({}, "", window.location.pathname + window.location.hash);
        }
        await this.checkBridge();
        const settings = await this.getSettings();
        if (settings.drive_webapp_url && settings.team_sync_enabled) {
          this.startSyncLoop();
        }
      } else if (urlDrive || urlLock) {
        window.history.replaceState({}, "", window.location.pathname + window.location.hash);
      }

      return { mode: this.mode, bridgeConnected: this.bridgeConnected };
    },

    async callAppsScript(webappUrl, payload) {
      const url = String(webappUrl || "").trim();
      if (!url) throw new Error("Apps Script Web App URL is not configured.");
      const passcode = payload.passcode !== undefined ? payload.passcode : await this.getEffectivePasscode();
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ ...payload, passcode }),
        redirect: "follow",
      });
      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error("Drive bridge did not return JSON. Verify Apps Script access is 'Anyone'.");
      }
      if (data && data.auth_required) {
        this.passcodeRequired = true;
        this._setSyncState("locked", data.error || "Team passcode required");
        if (typeof this.onAuthRequired === "function") this.onAuthRequired(data.error || "");
      }
      return data;
    },

    startSyncLoop() {
      if (this._syncTimer) clearInterval(this._syncTimer);
      this.syncNow().catch(() => {});
      this._syncTimer = setInterval(() => {
        this.syncNow().catch(() => {});
      }, 6000);
    },

    stopSyncLoop() {
      if (this._syncTimer) {
        clearInterval(this._syncTimer);
        this._syncTimer = null;
      }
    },

    async ensurePhotoOriginalBlob(photo) {
      if (!photo) return null;
      const stored = await idbGet("photos", photo.id);
      if (stored?.original_blob) return stored.original_blob;
      const fid = stored?.original_file_id || photo.original_file_id;
      if (!fid) return null;

      if (this._pendingOrigFetches.has(photo.id)) {
        return this._pendingOrigFetches.get(photo.id);
      }

      const promise = (async () => {
        try {
          const s = await this.getSettings();
          if (!s.drive_webapp_url) return null;
          const res = await this.callAppsScript(s.drive_webapp_url, {
            action: "sync_get_file",
            folder_id: s.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID,
            file_id: fid,
          });
          if (!res.ok || !res.data_base64) return null;
          const blob = dataUrlToBlob(`data:${res.mime_type || "image/jpeg"};base64,${res.data_base64}`);
          if (stored) {
            stored.original_blob = blob;
            if (!stored.thumb_blob) stored.thumb_blob = blob;
            await idbPut("photos", stored);
          }
          return blob;
        } finally {
          this._pendingOrigFetches.delete(photo.id);
        }
      })();

      this._pendingOrigFetches.set(photo.id, promise);
      return promise;
    },

    async _fetchMissingRemoteThumb(photo) {
      if (!photo?.thumb_file_id || this._pendingThumbFetches.has(photo.id)) return false;
      this._pendingThumbFetches.add(photo.id);
      try {
        const s = await this.getSettings();
        if (!s.drive_webapp_url) return false;
        const res = await this.callAppsScript(s.drive_webapp_url, {
          action: "sync_get_file",
          folder_id: s.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID,
          file_id: photo.thumb_file_id,
        });
        if (!res.ok || !res.data_base64) return false;
        const blob = dataUrlToBlob(`data:${res.mime_type || "image/jpeg"};base64,${res.data_base64}`);
        const existing = await idbGet("photos", photo.id);
        if (existing) {
          existing.thumb_blob = blob;
          await idbPut("photos", existing);
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        this._pendingThumbFetches.delete(photo.id);
      }
    },

    async _fetchMissingRemoteCollage(sess) {
      if (!sess?.collage_file_id) return false;
      try {
        const s = await this.getSettings();
        if (!s.drive_webapp_url) return false;
        const res = await this.callAppsScript(s.drive_webapp_url, {
          action: "sync_get_file",
          folder_id: s.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID,
          file_id: sess.collage_file_id,
        });
        if (!res.ok || !res.data_base64) return false;
        const blob = dataUrlToBlob(`data:${res.mime_type || "image/png"};base64,${res.data_base64}`);
        const existing = await idbGet("sessions", sess.id);
        if (existing) {
          existing.collage_blob = blob;
          existing.collage_filename = existing.collage_filename || `${sess.id}.png`;
          await idbPut("sessions", existing);
          return true;
        }
        return false;
      } catch {
        return false;
      }
    },

    async syncNow(force = false) {
      if (this.mode !== "static") return { ok: true };
      const settings = await this.getSettings();
      const url = String(settings.drive_webapp_url || "").trim();
      if (!url || !settings.team_sync_enabled) {
        this._setSyncState("off", "");
        return { ok: false };
      }

      if (this.lockRequested && !(await this.getEffectivePasscode()) && !force) {
        this.passcodeRequired = true;
        this._setSyncState("locked", "Enter team passcode to view & sync team photos");
        if (typeof this.onAuthRequired === "function") this.onAuthRequired("");
        return { ok: false, auth_required: true };
      }

      if (this._syncBusy) return { ok: true };
      this._syncBusy = true;
      this._setSyncState("syncing", "Syncing...");

      try {
        const res = await this.callAppsScript(url, {
          action: "sync_list",
          folder_id: settings.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID,
        });
        if (!res.ok) {
          if (!res.auth_required) this._setSyncState("error", res.error || "Sync failed");
          return res;
        }
        this.passcodeRequired = Boolean(res.passcode_required);
        this.lockRequested = false;

        let changed = false;
        if (force || res.revision !== this.syncRevision) {
          this.syncRevision = res.revision;
          const remoteSessions = Array.isArray(res.sessions) ? res.sessions : [];
          const thumbsToFetch = [];
          const collagesToFetch = [];

          for (const rs of remoteSessions) {
            const localS = await idbGet("sessions", rs.id);
            const mergedS = {
              ...(localS || {}),
              id: rs.id,
              session_number: Math.max(Number(rs.session_number || 1), Number(localS?.session_number || 0)),
              label: rs.label || localS?.label || `Session #${rs.session_number || 1}`,
              student_id: rs.student_id ?? localS?.student_id ?? "",
              student_name: rs.student_name ?? localS?.student_name ?? "",
              department: rs.department ?? localS?.department ?? "",
              status: rs.status || localS?.status || "shooting",
              frame_template: rs.frame_template || localS?.frame_template || "grid_6",
              frame_theme: rs.frame_theme || localS?.frame_theme || "iispp_ivory",
              selected_photo_ids: Array.isArray(rs.selected_photo_ids) ? rs.selected_photo_ids : (localS?.selected_photo_ids || []),
              collage_filename: rs.collage_filename || localS?.collage_filename || "",
              collage_file_id: rs.collage_file_id || localS?.collage_file_id || "",
              drive_url: rs.drive_url || localS?.drive_url || "",
              drive_folder_url: rs.drive_folder_url || localS?.drive_folder_url || "",
              created_at: localS?.created_at || rs.created_at || new Date().toISOString(),
            };
            await idbPut("sessions", mergedS);
            changed = true;
            if (mergedS.collage_file_id && !mergedS.collage_blob) {
              collagesToFetch.push(mergedS);
            }

            const remotePhotos = Array.isArray(rs.photos) ? rs.photos : [];
            for (const rp of remotePhotos) {
              const localP = await idbGet("photos", rp.id);
              const mergedP = {
                ...(localP || {}),
                id: rp.id,
                session_id: rs.id,
                student_id: rp.student_id || mergedS.student_id || "",
                student_name: rp.student_name || mergedS.student_name || "",
                department: rp.department || mergedS.department || "",
                source: rp.source || localP?.source || "sync",
                original_filename: rp.original_filename || localP?.original_filename || `${rp.id}.png`,
                thumb_filename: rp.thumb_filename || localP?.thumb_filename || `${rp.id}.png`,
                print_filename: rp.print_filename || localP?.print_filename || `${rp.id}.png`,
                original_file_id: rp.original_file_id || localP?.original_file_id || "",
                thumb_file_id: rp.thumb_file_id || localP?.thumb_file_id || "",
                created_at: localP?.created_at || rp.created_at || new Date().toISOString(),
                synced: true,
              };
              await idbPut("photos", mergedP);
              if (!mergedP.thumb_blob && mergedP.thumb_file_id) {
                thumbsToFetch.push(mergedP);
              }
            }
          }

          // Merge graduates if any
          const remoteGrads = Array.isArray(res.graduates) ? res.graduates : [];
          if (remoteGrads.length > 0) {
            const localGrads = await idbGetAll("graduates");
            const bySid = new Map(localGrads.map((g) => [g.student_id, g]));
            for (const rg of remoteGrads) {
              if (rg.student_id && !bySid.has(rg.student_id)) {
                await idbPut("graduates", {
                  student_id: rg.student_id,
                  full_name: rg.full_name || "",
                  department: rg.department || "",
                  status: rg.status || "waiting",
                  created_at: rg.created_at || new Date().toISOString(),
                });
                changed = true;
              }
            }
          }

          if (thumbsToFetch.length > 0 || collagesToFetch.length > 0) {
            await Promise.all([
              ...thumbsToFetch.slice(0, 8).map((p) => this._fetchMissingRemoteThumb(p)),
              ...collagesToFetch.slice(0, 3).map((s) => this._fetchMissingRemoteCollage(s)),
            ]);
          }
        }

        this._setSyncState("synced", "Synced");
        if (changed && typeof this.onSyncDataUpdated === "function") {
          this.onSyncDataUpdated();
        }
        return { ok: true };
      } catch (err) {
        this._setSyncState("error", err.message || "Sync offline");
        return { ok: false, error: err.message };
      } finally {
        this._syncBusy = false;
      }
    },

    async _pushPhotoBackground(session, photo) {
      const s = await this.getSettings();
      if (!s.drive_webapp_url || !s.team_sync_enabled) return;
      try {
        const [origB64, thumbB64] = await Promise.all([
          blobToJpegBase64(photo.original_blob, 1920, 0.86),
          blobToJpegBase64(photo.thumb_blob || photo.original_blob, 480, 0.82),
        ]);
        const res = await this.callAppsScript(s.drive_webapp_url, {
          action: "sync_push_photo",
          folder_id: s.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID,
          session: {
            id: session.id,
            session_number: session.session_number,
            label: session.label,
            student_id: session.student_id,
            student_name: session.student_name,
            department: session.department,
            status: session.status,
            frame_template: session.frame_template,
            frame_theme: session.frame_theme,
            selected_photo_ids: session.selected_photo_ids || [],
            created_at: session.created_at,
          },
          photo: {
            id: photo.id,
            session_id: session.id,
            student_id: photo.student_id,
            student_name: photo.student_name,
            department: photo.department,
            source: photo.source,
            original_filename: photo.original_filename,
            thumb_filename: photo.thumb_filename,
            print_filename: photo.print_filename,
            created_at: photo.created_at,
          },
          original_mime: "image/jpeg",
          original_base64: origB64,
          thumb_mime: "image/jpeg",
          thumb_base64: thumbB64,
        });
        if (res.ok) {
          const saved = await idbGet("photos", photo.id);
          if (saved) {
            saved.original_file_id = res.original_file_id || "";
            saved.thumb_file_id = res.thumb_file_id || "";
            saved.synced = true;
            await idbPut("photos", saved);
          }
          if (typeof res.revision === "number") this.syncRevision = res.revision;
          this._setSyncState("synced", "Synced");
        }
      } catch {
        this._setSyncState("error", "Sync retry pending");
      }
    },

    async _pushSessionBackground(session, collageBlob = null) {
      const s = await this.getSettings();
      if (!s.drive_webapp_url || !s.team_sync_enabled) return;
      try {
        const payload = {
          action: "sync_push_session",
          folder_id: s.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID,
          session: {
            id: session.id,
            session_number: session.session_number,
            label: session.label,
            student_id: session.student_id,
            student_name: session.student_name,
            department: session.department,
            status: session.status,
            frame_template: session.frame_template,
            frame_theme: session.frame_theme,
            selected_photo_ids: session.selected_photo_ids || [],
            collage_filename: session.collage_filename || "",
            drive_url: session.drive_url || "",
            drive_folder_url: session.drive_folder_url || "",
            created_at: session.created_at,
          },
        };
        if (collageBlob) {
          payload.collage_base64 = await blobToBase64(collageBlob);
        }
        const res = await this.callAppsScript(s.drive_webapp_url, payload);
        if (res.ok && typeof res.revision === "number") {
          this.syncRevision = res.revision;
          this._setSyncState("synced", "Synced");
        }
      } catch {
        // ignore transient background error
      }
    },

    async _enrichPhotoRecord(p) {
      const origUrl = p.original_blob ? cachedUrl(`photo:${p.id}:orig`, p.original_blob) : "";
      const thumbBlob = p.thumb_blob || p.original_blob;
      const thumbUrl = thumbBlob ? cachedUrl(`photo:${p.id}:thumb`, thumbBlob) : "";
      return {
        ...p,
        original_url: origUrl || thumbUrl || "./iispp-logo.png",
        thumb_url: thumbUrl || origUrl || "./iispp-logo.png",
        print_url: origUrl || thumbUrl || "./iispp-logo.png",
      };
    },

    async _enrichSessionRecord(sess) {
      const allPhotos = await idbGetAll("photos");
      const sessPhotos = allPhotos
        .filter((p) => p.session_id === sess.id)
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      const enrichedPhotos = await Promise.all(sessPhotos.map((p) => this._enrichPhotoRecord(p)));
      const collageUrl = sess.collage_blob
        ? cachedUrl(`collage:${sess.id}`, sess.collage_blob)
        : "";
      const driveUrl = String(sess.drive_url || "").trim();
      return {
        ...sess,
        photos: enrichedPhotos,
        photo_count: enrichedPhotos.length,
        collage_url: collageUrl,
        share_url: driveUrl,
        share_source: driveUrl ? "drive" : "pending",
        qr_url: driveUrl ? renderQrDataUrl(driveUrl) : "",
      };
    },

    async _getStats() {
      const [sessions, photos, grads] = await Promise.all([
        idbGetAll("sessions"),
        idbGetAll("photos"),
        idbGetAll("graduates"),
      ]);
      return {
        total_sessions: sessions.length,
        total_photos: photos.length,
        total_graduates: grads.length,
      };
    },

    async _resolvePhotoImages(session, photoIds, slots) {
      const allPhotos = (await idbGetAll("photos"))
        .filter((p) => p.session_id === session.id)
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      const byId = new Map(allPhotos.map((p) => [p.id, p]));
      let chosenIds = (photoIds || []).filter((id) => byId.has(id));
      if (chosenIds.length === 0) {
        chosenIds = allPhotos.slice(0, slots).map((p) => p.id);
      }
      chosenIds = chosenIds.slice(0, slots);
      const images = [];
      for (const id of chosenIds) {
        const p = byId.get(id);
        let blob = p.original_blob;
        if (!blob && p.original_file_id) {
          blob = await this.ensurePhotoOriginalBlob(p);
        }
        if (!blob) blob = p.thumb_blob;
        if (blob) {
          images.push(await blobToImage(blob));
        }
      }
      return { chosenIds, images };
    },

    async getCollagePreviewUrl(sessionId, { template, theme, photos }) {
      if (this.mode === "server") {
        const params = new URLSearchParams({
          template,
          theme,
          photos: (photos || []).join(","),
          t: String(Date.now()),
        });
        return `./api/sessions/${encodeURIComponent(sessionId)}/preview?${params.toString()}`;
      }

      const sess = await idbGet("sessions", sessionId);
      if (!sess) return "";
      const settings = await this.getSettings();
      const tpl = FRAME_TEMPLATES.find((t) => t.id === template) || FRAME_TEMPLATES[4];
      const allPhotos = (await idbGetAll("photos"))
        .filter((p) => p.session_id === sessionId)
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      const byId = new Map(allPhotos.map((p) => [p.id, p]));
      let chosenIds = (photos && photos.length ? photos : sess.selected_photo_ids || []).filter((id) => byId.has(id));
      if (chosenIds.length === 0) chosenIds = allPhotos.slice(0, tpl.slots).map((p) => p.id);
      chosenIds = chosenIds.slice(0, tpl.slots);

      const images = [];
      for (const id of chosenIds) {
        const p = byId.get(id);
        const blob = p.thumb_blob || p.original_blob;
        if (blob) images.push(await blobToImage(blob));
      }

      const blob = await renderCollageCanvasBlob({
        photoImages: images,
        templateId: tpl.id,
        themeId: theme,
        studentName: sess.student_name,
        studentId: sess.student_id,
        department: sess.department,
        ceremonyTitle: settings.ceremony_title,
        ceremonySubtitle: settings.ceremony_subtitle,
        scale: 0.45,
      });
      return cachedUrl(`preview:${sessionId}`, blob);
    },

    getLiveStreamUrl(port = "") {
      const qs = port ? `port=${encodeURIComponent(port)}&` : "";
      const base = this.mode === "server" ? "." : (this.bridgeConnected ? this.bridgeUrl : "");
      return base ? `${base}/api/camera/live?${qs}t=${Date.now()}` : "";
    },

    getEventStreamUrl() {
      if (this.mode === "server") return "./api/events";
      if (this.bridgeConnected) return `${this.bridgeUrl}/api/events`;
      return "";
    },

    async getPhotoFullUrl(photo) {
      if (!photo) return "";
      if (this.mode === "server") return photo.original_url;
      if (photo.original_blob) return cachedUrl(`photo:${photo.id}:orig`, photo.original_blob);
      if (photo.original_file_id) {
        const blob = await this.ensurePhotoOriginalBlob(photo);
        if (blob) return cachedUrl(`photo:${photo.id}:orig`, blob);
      }
      return photo.thumb_url || photo.original_url;
    },

    // ----------------------------------------------------------------
    // Browser Folder Watcher (Chrome / Edge on Windows, macOS, Linux)
    // ----------------------------------------------------------------
    isFolderWatchRunning() {
      return Boolean(this._folderWatch?.running);
    },

    async startBrowserFolderWatch(onNewImageBlob) {
      if (this._folderWatch?.running) {
        this.stopBrowserFolderWatch();
        return { running: false, folderName: "" };
      }
      if (typeof window.showDirectoryPicker !== "function") {
        throw new Error(
          "Watch folder requires Chrome or Edge. Or drag & drop photos onto the stage, or run Start_Photo_Booth."
        );
      }
      const dirHandle = await window.showDirectoryPicker({ mode: "read" });
      const seen = new Set();
      const exts = /\.(jpe?g|png)$/i;
      for await (const [name, handle] of dirHandle.entries()) {
        if (handle.kind === "file" && exts.test(name)) seen.add(name);
      }

      const watcher = { running: true, dirHandle, seen, timer: null, busy: false };
      this._folderWatch = watcher;

      const poll = async () => {
        if (!watcher.running || watcher.busy) return;
        watcher.busy = true;
        try {
          const candidates = [];
          for await (const [name, handle] of dirHandle.entries()) {
            if (handle.kind === "file" && exts.test(name) && !seen.has(name)) {
              candidates.push([name, handle]);
            }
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
          // ignore transient read lock while Canon EOS Utility writes file
        } finally {
          watcher.busy = false;
        }
      };

      watcher.timer = setInterval(poll, 600);
      return { running: true, folderName: dirHandle.name };
    },

    stopBrowserFolderWatch() {
      if (this._folderWatch) {
        this._folderWatch.running = false;
        if (this._folderWatch.timer) clearInterval(this._folderWatch.timer);
        this._folderWatch = null;
      }
    },

    // ----------------------------------------------------------------
    // CSV & ZIP Exports
    // ----------------------------------------------------------------
    async exportCsv() {
      if (this.mode === "server") {
        window.location.href = "./api/export/csv";
        return;
      }
      const csvText = await this._buildCsvText();
      this._triggerDownload(
        new Blob([csvText], { type: "text/csv;charset=utf-8" }),
        "iispp_graduation_photos.csv"
      );
    },

    async exportZip() {
      if (this.mode === "server") {
        window.location.href = "./api/export/zip";
        return;
      }
      const [photos, sessions] = await Promise.all([
        idbGetAll("photos"),
        idbGetAll("sessions"),
      ]);
      const csvText = await this._buildCsvText();
      const entries = [{ name: "manifest.csv", data: csvText }];

      for (const s of sessions) {
        if (s.collage_blob) {
          const buf = new Uint8Array(await s.collage_blob.arrayBuffer());
          const sName = safeFilePart(s.student_name || s.student_id || `Session_${s.session_number}`);
          entries.push({ name: `collages/${sName}_${s.id}.png`, data: buf });
        }
      }

      for (const p of photos) {
        let blob = p.original_blob;
        if (!blob && p.original_file_id) blob = await this.ensurePhotoOriginalBlob(p);
        if (!blob) blob = p.thumb_blob;
        if (!blob) continue;
        const base = [safeFilePart(p.student_id), safeFilePart(p.student_name), p.id]
          .filter(Boolean)
          .join("_");
        const buf = new Uint8Array(await blob.arrayBuffer());
        entries.push({ name: `originals/${base}.jpg`, data: buf });
      }

      const zipBytes = buildZipBytes(entries);
      this._triggerDownload(
        new Blob([zipBytes], { type: "application/zip" }),
        "iispp_graduation_photos.zip"
      );
    },

    async _buildCsvText() {
      const photos = (await idbGetAll("photos")).sort((a, b) =>
        String(a.created_at).localeCompare(String(b.created_at))
      );
      const esc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
      const lines = [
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
        ].join(","),
      ];
      for (const p of photos) {
        lines.push(
          [
            p.id,
            p.created_at,
            p.student_id,
            p.student_name,
            p.department,
            p.source,
            p.frame_enabled ? "yes" : "no",
            p.printed_count || 0,
            p.notes || "",
            p.original_filename,
            p.print_filename,
          ]
            .map(esc)
            .join(",")
        );
      }
      return lines.join("\n");
    },

    _triggerDownload(blob, filename) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    },

    // ----------------------------------------------------------------
    // Unified API Dispatcher (Server or Static IndexedDB)
    // ----------------------------------------------------------------
    async request(url, options = {}) {
      const cleanUrl = url.startsWith("/") ? `.${url}` : url;
      if (this.mode === "server") {
        const res = await fetch(cleanUrl, {
          headers: { "Content-Type": "application/json", ...(options.headers || {}) },
          ...options,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
        return data;
      }

      const parsed = new URL(cleanUrl, window.location.href);
      let path = parsed.pathname;
      const apiIdx = path.indexOf("/api/");
      if (apiIdx >= 0) path = path.slice(apiIdx);

      const method = String(options.method || "GET").toUpperCase();
      const body = options.body ? JSON.parse(options.body) : {};

      // Proxy hardware Canon endpoints to optional local bridge if connected
      if ((path === "/api/capture" || path === "/api/camera/tether") && this.bridgeConnected) {
        const res = await fetch(`${this.bridgeUrl}${path}`, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Bridge failed (${res.status})`);
        return data;
      }

      if (path === "/api/status" && method === "GET") {
        const settings = await this.getSettings();
        let camera = {
          gphoto2_installed: false,
          connected: false,
          cameras: [],
          tether_running: false,
          tether_ports: [],
          live_running: false,
          shutter_watch_active: this.isFolderWatchRunning(),
          folder_watch_running: this.isFolderWatchRunning(),
          hint: "Hosted web mode: use Webcam / EOS Webcam Utility, Watch folder, or Drag & drop photos.",
        };
        if (this.bridgeConnected) {
          const check = await this.checkBridge();
          if (check.connected && check.status?.camera) {
            camera = check.status.camera;
          }
        }
        return {
          mode: "static",
          bridge_connected: this.bridgeConnected,
          camera,
          printers: [],
          settings,
          stats: await this._getStats(),
          departments: DEPARTMENTS,
          frame_templates: FRAME_TEMPLATES,
          frame_themes: FRAME_THEMES,
          drive: {
            configured: Boolean(String(settings.drive_webapp_url || "").trim()),
            connected: Boolean(String(settings.drive_webapp_url || "").trim()),
            mode: settings.drive_webapp_url ? "apps_script" : "none",
            rclone_installed: false,
            folder_id: settings.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID,
            folder_url: `https://drive.google.com/drive/folders/${settings.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID}`,
          },
        };
      }

      if (path === "/api/settings" && method === "PATCH") {
        const updated = await this.saveSettings(body);
        if (updated.drive_webapp_url && updated.team_sync_enabled) {
          this.startSyncLoop();
        } else {
          this.stopSyncLoop();
          this._setSyncState("off", "");
        }
        return { settings: updated };
      }

      if (path === "/api/drive/script" && method === "GET") {
        return { script: APPS_SCRIPT_SOURCE };
      }

      if (path === "/api/drive/test" && method === "POST") {
        const s = await this.getSettings();
        const webappUrl = String(body.drive_webapp_url ?? s.drive_webapp_url ?? "").trim();
        const folderId = String(body.drive_folder_id ?? s.drive_folder_id ?? DEFAULT_DRIVE_FOLDER_ID).trim();
        const passcode = String(body.team_passcode ?? (await this.getEffectivePasscode()));
        if (!webappUrl) {
          throw new Error("Paste your Google Apps Script Web App URL in Settings first.");
        }
        const res = await this.callAppsScript(webappUrl, {
          action: "ping",
          folder_id: folderId,
          passcode,
        });
        if (!res.ok) throw new Error(res.error || "Drive connection failed");
        this.passcodeRequired = Boolean(res.passcode_required);
        return {
          ok: true,
          mode: "apps_script",
          folder_name: res.folder_name || "Google Drive",
          folder_url: res.folder_url || "",
          passcode_required: Boolean(res.passcode_required),
        };
      }

      if (path === "/api/sessions" && method === "GET") {
        const q = (parsed.searchParams.get("q") || "").trim().toLowerCase();
        const dept = (parsed.searchParams.get("department") || "").trim();
        const all = await idbGetAll("sessions");
        all.sort((a, b) => (b.session_number - a.session_number) || String(b.created_at).localeCompare(String(a.created_at)));
        const filtered = all.filter((s) => {
          if (dept && s.department !== dept) return false;
          if (!q) return true;
          const hay = `${s.label} ${s.student_name} ${s.student_id} ${s.department} ${s.id}`.toLowerCase();
          return hay.includes(q);
        });
        const sessions = await Promise.all(filtered.map((s) => this._enrichSessionRecord(s)));
        return { sessions, stats: await this._getStats() };
      }

      if (path === "/api/sessions" && method === "POST") {
        const settings = await this.getSettings();
        const all = await idbGetAll("sessions");
        const nextNum = all.reduce((max, s) => Math.max(max, Number(s.session_number || 0)), 0) + 1;
        const sid = makeId("S");
        const studentName = String(body.student_name || "").trim();
        const dept = normalizeDepartment(body.department || "");
        const sess = {
          id: sid,
          session_number: nextNum,
          label: String(body.label || "").trim() || studentName || `Session #${nextNum}`,
          graduate_id: body.graduate_id || null,
          student_id: String(body.student_id || "").trim(),
          student_name: studentName,
          department: dept,
          status: "shooting",
          frame_template: body.frame_template || settings.frame_template || "grid_6",
          frame_theme: body.frame_theme || settings.frame_theme || "iispp_ivory",
          selected_photo_ids: [],
          collage_filename: "",
          collage_blob: null,
          collage_file_id: "",
          drive_url: "",
          drive_folder_url: "",
          created_at: new Date().toISOString(),
        };
        await idbPut("sessions", sess);
        this.activeSessionId = sid;
        this._pushSessionBackground(sess);
        return {
          session: await this._enrichSessionRecord(sess),
          stats: await this._getStats(),
        };
      }

      const activateMatch = path.match(/^\/api\/sessions\/([^/]+)\/activate$/);
      if (activateMatch && method === "POST") {
        const sid = decodeURIComponent(activateMatch[1]);
        this.activeSessionId = sid;
        return { active_session_id: sid };
      }

      const collageMatch = path.match(/^\/api\/sessions\/([^/]+)\/collage$/);
      if (collageMatch && method === "POST") {
        const sid = decodeURIComponent(collageMatch[1]);
        const sess = await idbGet("sessions", sid);
        if (!sess) throw new Error("Session not found");
        const settings = await this.getSettings();
        const tplId = body.frame_template || sess.frame_template || "grid_6";
        const themeId = body.frame_theme || sess.frame_theme || "iispp_ivory";
        const tpl = FRAME_TEMPLATES.find((t) => t.id === tplId) || FRAME_TEMPLATES[4];
        const reqIds = Array.isArray(body.selected_photo_ids) ? body.selected_photo_ids : (sess.selected_photo_ids || []);
        const { chosenIds, images } = await this._resolvePhotoImages(sess, reqIds, tpl.slots);
        if (images.length === 0) throw new Error("Select at least one photo for the frame.");

        const studentName = String(body.student_name ?? sess.student_name ?? "").trim();
        const studentId = String(body.student_id ?? sess.student_id ?? "").trim();
        const department = normalizeDepartment(body.department ?? sess.department ?? "");

        const collageBlob = await renderCollageCanvasBlob({
          photoImages: images,
          templateId: tpl.id,
          themeId,
          studentName,
          studentId,
          department,
          ceremonyTitle: settings.ceremony_title,
          ceremonySubtitle: settings.ceremony_subtitle,
          scale: 1.0,
        });

        let driveResult = null;
        let driveUrl = sess.drive_url || "";
        let driveFolderUrl = sess.drive_folder_url || "";
        const uploadRequested = body.upload_to_drive !== false;
        const webappUrl = String(settings.drive_webapp_url || "").trim();
        const folderId = String(settings.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID).trim();

        if (uploadRequested) {
          if (!webappUrl) {
            driveResult = {
              ok: false,
              error: "Paste your Google Apps Script Web App URL in Settings to generate a 4G/5G Drive QR code.",
            };
          } else {
            const safeName = safeFilePart(studentName || studentId || `Session_${sess.session_number}`);
            const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
            const uploadName = `IISPP_S${String(sess.session_number).padStart(3, "0")}_${safeName}_${tpl.id}_${stamp}.png`;
            const filesPayload = [
              {
                filename: uploadName,
                mime_type: "image/png",
                data_base64: await blobToBase64(collageBlob),
              },
            ];
            if (settings.drive_upload_originals) {
              const allPhotos = (await idbGetAll("photos")).filter((p) => p.session_id === sid);
              for (let i = 0; i < allPhotos.length; i += 1) {
                const p = allPhotos[i];
                const ob = p.original_blob || (await this.ensurePhotoOriginalBlob(p));
                if (ob) {
                  filesPayload.push({
                    filename: `shot_${String(i + 1).padStart(2, "0")}_${p.id}.jpg`,
                    mime_type: ob.type || "image/jpeg",
                    data_base64: await blobToBase64(ob),
                  });
                }
              }
            }
            try {
              const res = await this.callAppsScript(webappUrl, {
                action: "upload",
                folder_id: folderId,
                session_folder: settings.drive_upload_originals ? `Session_${String(sess.session_number).padStart(3, "0")}_${safeName}` : "",
                files: filesPayload,
              });
              if (res.ok) {
                driveUrl = res.url || res.file_url || "";
                driveFolderUrl = res.folder_url || "";
                driveResult = { ok: true, url: driveUrl, folder_url: driveFolderUrl };
              } else {
                driveResult = { ok: false, error: res.error || "Drive upload failed" };
              }
            } catch (err) {
              driveResult = { ok: false, error: err.message };
            }
          }
        }

        const updated = {
          ...sess,
          student_name: studentName,
          student_id: studentId,
          label: studentName || sess.label,
          department,
          frame_template: tpl.id,
          frame_theme: themeId,
          selected_photo_ids: chosenIds,
          collage_filename: `${sid}.png`,
          collage_blob: collageBlob,
          drive_url: driveUrl,
          drive_folder_url: driveFolderUrl,
          status: "completed",
        };
        await idbPut("sessions", updated);
        this._pushSessionBackground(updated, collageBlob);

        return {
          session: await this._enrichSessionRecord(updated),
          drive_result: driveResult,
          stats: await this._getStats(),
        };
      }

      const sessMatch = path.match(/^\/api\/sessions\/([^/]+)$/);
      if (sessMatch) {
        const sid = decodeURIComponent(sessMatch[1]);
        if (method === "GET") {
          const sess = await idbGet("sessions", sid);
          if (!sess) throw new Error("Session not found");
          return { session: await this._enrichSessionRecord(sess) };
        }
        if (method === "PATCH") {
          const sess = await idbGet("sessions", sid);
          if (!sess) throw new Error("Session not found");
          const dept = "department" in body ? normalizeDepartment(body.department) : sess.department;
          const sName = "student_name" in body ? String(body.student_name || "").trim() : sess.student_name;
          const updated = {
            ...sess,
            ...body,
            department: dept,
            student_name: sName,
            label: sName || sess.label,
          };
          await idbPut("sessions", updated);
          this._pushSessionBackground(updated);
          return {
            session: await this._enrichSessionRecord(updated),
            stats: await this._getStats(),
          };
        }
        if (method === "DELETE") {
          const allPhotos = await idbGetAll("photos");
          for (const p of allPhotos) {
            if (p.session_id === sid) await idbDelete("photos", p.id);
          }
          await idbDelete("sessions", sid);
          const s = await this.getSettings();
          if (s.drive_webapp_url && s.team_sync_enabled) {
            this.callAppsScript(s.drive_webapp_url, {
              action: "sync_delete_session",
              folder_id: s.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID,
              session_id: sid,
            }).catch(() => {});
          }
          return { deleted: sid, stats: await this._getStats() };
        }
      }

      if (path === "/api/capture/upload" && method === "POST") {
        const imageData = String(body.image_data || "").trim();
        if (!imageData) throw new Error("image_data is required");
        const rawBlob = dataUrlToBlob(imageData.startsWith("data:") ? imageData : `data:image/jpeg;base64,${imageData}`);
        const { originalBlob, thumbBlob } = await processUploadedBlob(rawBlob);
        const sid = String(body.session_id || this.activeSessionId || "").trim();
        const pid = makeId("GB");
        const photo = {
          id: pid,
          session_id: sid,
          graduate_id: body.graduate_id || null,
          student_id: String(body.student_id || "").trim(),
          student_name: String(body.student_name || "").trim(),
          department: normalizeDepartment(body.department || ""),
          source: String(body.source || "upload"),
          original_filename: `${pid}.jpg`,
          thumb_filename: `${pid}.jpg`,
          print_filename: `${pid}.jpg`,
          frame_enabled: Boolean(body.frame_enabled),
          notes: String(body.notes || "").trim(),
          printed_count: 0,
          created_at: new Date().toISOString(),
          original_blob: originalBlob,
          thumb_blob: thumbBlob,
          synced: false,
        };
        await idbPut("photos", photo);
        const sess = sid ? await idbGet("sessions", sid) : null;
        if (sess) this._pushPhotoBackground(sess, photo);
        return {
          photo: await this._enrichPhotoRecord(photo),
          print_job: null,
          stats: await this._getStats(),
        };
      }

      const photoMatch = path.match(/^\/api\/photos\/([^/]+)$/);
      if (photoMatch && method === "DELETE") {
        const pid = decodeURIComponent(photoMatch[1]);
        await idbDelete("photos", pid);
        const s = await this.getSettings();
        if (s.drive_webapp_url && s.team_sync_enabled) {
          this.callAppsScript(s.drive_webapp_url, {
            action: "sync_delete_photo",
            folder_id: s.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID,
            photo_id: pid,
          }).catch(() => {});
        }
        return { deleted: pid, stats: await this._getStats() };
      }

      if (path === "/api/graduates" && method === "GET") {
        const q = (parsed.searchParams.get("q") || "").trim().toLowerCase();
        const all = await idbGetAll("graduates");
        const filtered = all.filter((g) => {
          if (!q) return true;
          return `${g.student_id} ${g.full_name} ${g.department}`.toLowerCase().includes(q);
        });
        return { graduates: filtered };
      }

      if (path === "/api/graduates" && method === "POST") {
        const s = await this.getSettings();
        if ("csv" in body) {
          const lines = String(body.csv || "").trim().split(/\r?\n/);
          let added = 0;
          const all = await idbGetAll("graduates");
          const bySid = new Map(all.map((g) => [g.student_id, g]));
          for (let i = 0; i < lines.length; i += 1) {
            const cols = lines[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
            if (i === 0 && /student_id|name/i.test(cols[0] || "")) continue;
            if (!cols[0] || !cols[1]) continue;
            const dept = cols[2] ? normalizeDepartment(cols[2]) : "";
            const existing = bySid.get(cols[0]);
            const rec = {
              ...(existing || {}),
              student_id: cols[0],
              full_name: cols[1],
              department: dept,
              status: existing?.status || "waiting",
              created_at: existing?.created_at || new Date().toISOString(),
            };
            await idbPut("graduates", rec);
            added += 1;
          }
          const updatedList = await idbGetAll("graduates");
          if (s.drive_webapp_url && s.team_sync_enabled) {
            this.callAppsScript(s.drive_webapp_url, {
              action: "sync_push_graduates",
              folder_id: s.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID,
              graduates: updatedList,
            }).catch(() => {});
          }
          return { added, graduates: updatedList };
        }

        const sid = String(body.student_id || "").trim();
        const name = String(body.full_name || "").trim();
        const dept = normalizeDepartment(body.department || "");
        if (!sid || !name) throw new Error("Both student_id and full_name are required.");
        const all = await idbGetAll("graduates");
        const existing = all.find((g) => g.student_id === sid);
        const rec = {
          ...(existing || {}),
          student_id: sid,
          full_name: name,
          department: dept,
          status: existing?.status || "waiting",
          created_at: existing?.created_at || new Date().toISOString(),
        };
        const id = await idbPut("graduates", rec);
        rec.id = rec.id || id;
        const updatedList = await idbGetAll("graduates");
        if (s.drive_webapp_url && s.team_sync_enabled) {
          this.callAppsScript(s.drive_webapp_url, {
            action: "sync_push_graduates",
            folder_id: s.drive_folder_id || DEFAULT_DRIVE_FOLDER_ID,
            graduates: updatedList,
          }).catch(() => {});
        }
        return { graduate: rec, graduates: updatedList };
      }

      const gradMatch = path.match(/^\/api\/graduates\/(\d+)$/);
      if (gradMatch && method === "DELETE") {
        const id = Number(gradMatch[1]);
        await idbDelete("graduates", id);
        return { deleted: id };
      }

      throw new Error(`Unsupported route in static mode: ${method} ${path}`);
    },
  };

  window.GradBoothRuntime = runtime;
})();
