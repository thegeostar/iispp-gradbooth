// IISPP GradBooth -> Google Drive Uploader & Private Team Sync (Google Apps Script)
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
  if (id) {
    return DriveApp.getFolderById(id);
  }
  var defaultName = 'IISPP GradBooth 2026';
  var existing = DriveApp.getFoldersByName(defaultName);
  if (existing.hasNext()) return existing.next();
  return DriveApp.createFolder(defaultName);
}

function getOrCreateSubfolder_(parent, name, makePublic) {
  var existing = parent.getFoldersByName(name);
  if (existing.hasNext()) return existing.next();
  var folder = parent.createFolder(name);
  if (makePublic) {
    folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  }
  return folder;
}

function getSyncFolders_(rootFolder) {
  // Kept private (no ANYONE_WITH_LINK) so raw team photos stay protected in your Drive
  var syncFolder = getOrCreateSubfolder_(rootFolder, '_GradBooth_Sync', false);
  var mediaFolder = getOrCreateSubfolder_(syncFolder, 'media', false);
  return { syncFolder: syncFolder, mediaFolder: mediaFolder };
}

function readSyncIndex_(syncFolder) {
  var files = syncFolder.getFilesByName('sync_index.json');
  if (!files.hasNext()) {
    return { revision: 0, updated_at: '', sessions: {}, graduates: [] };
  }
  try {
    var parsed = JSON.parse(files.next().getBlob().getDataAsString('UTF-8'));
    if (!parsed || typeof parsed !== 'object') {
      return { revision: 0, updated_at: '', sessions: {}, graduates: [] };
    }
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
  if (files.hasNext()) {
    files.next().setContent(text);
  } else {
    syncFolder.createFile('sync_index.json', text, MimeType.PLAIN_TEXT);
  }
}

function savePrivateMedia_(mediaFolder, filename, mimeType, dataBase64) {
  var bytes = Utilities.base64Decode(dataBase64);
  var blob = Utilities.newBlob(bytes, mimeType || 'image/jpeg', filename);
  var file = mediaFolder.createFile(blob);
  return file.getId();
}

function safeTrashFileById_(fileId) {
  if (!fileId) return;
  try {
    DriveApp.getFileById(fileId).setTrashed(true);
  } catch (e) {}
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
  for (var i = 0; i < keys.length; i++) {
    list.push(sessionsMap[keys[i]]);
  }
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
            mergedS.collage_file_id = savePrivateMedia_(
              sf.mediaFolder,
              'collage_' + s.id + '.png',
              'image/png',
              payload.collage_base64
            );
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
            id: ps.id,
            session_number: ps.session_number || 1,
            label: ps.label || '',
            student_id: ps.student_id || '',
            student_name: ps.student_name || '',
            department: ps.department || '',
            status: ps.status || 'shooting',
            frame_template: ps.frame_template || 'grid_6',
            frame_theme: ps.frame_theme || 'iispp_ivory',
            selected_photo_ids: Array.isArray(ps.selected_photo_ids) ? ps.selected_photo_ids : [],
            collage_filename: ps.collage_filename || '',
            collage_file_id: '',
            drive_url: ps.drive_url || '',
            drive_folder_url: ps.drive_folder_url || '',
            created_at: ps.created_at || new Date().toISOString(),
            updated_at: new Date().toISOString(),
            photos: []
          };
          var photosArr = Array.isArray(sess.photos) ? sess.photos : [];
          var foundIdx = -1;
          for (var pi = 0; pi < photosArr.length; pi++) {
            if (photosArr[pi].id === ph.id) {
              foundIdx = pi;
              break;
            }
          }
          var existingPh = foundIdx >= 0 ? photosArr[foundIdx] : {};
          var origFileId = existingPh.original_file_id || '';
          var thumbFileId = existingPh.thumb_file_id || '';
          if (!origFileId && payload.original_base64) {
            origFileId = savePrivateMedia_(
              sf.mediaFolder,
              'orig_' + ph.id + '.jpg',
              payload.original_mime || 'image/jpeg',
              payload.original_base64
            );
          }
          if (!thumbFileId && payload.thumb_base64) {
            thumbFileId = savePrivateMedia_(
              sf.mediaFolder,
              'thumb_' + ph.id + '.jpg',
              payload.thumb_mime || 'image/jpeg',
              payload.thumb_base64
            );
          }
          var mergedPh = {
            id: ph.id,
            session_id: ps.id,
            student_id: ph.student_id || sess.student_id || '',
            student_name: ph.student_name || sess.student_name || '',
            department: ph.department || sess.department || '',
            source: ph.source || 'upload',
            original_filename: ph.original_filename || (ph.id + '.png'),
            thumb_filename: ph.thumb_filename || (ph.id + '.png'),
            print_filename: ph.print_filename || (ph.id + '.png'),
            original_file_id: origFileId,
            thumb_file_id: thumbFileId,
            created_at: ph.created_at || existingPh.created_at || new Date().toISOString()
          };
          if (foundIdx >= 0) photosArr[foundIdx] = mergedPh;
          else photosArr.push(mergedPh);
          sess.photos = photosArr;
          sess.updated_at = new Date().toISOString();
          idxMut.sessions[ps.id] = sess;
          idxMut.revision = (idxMut.revision || 0) + 1;
          idxMut.updated_at = sess.updated_at;
          writeSyncIndex_(sf.syncFolder, idxMut);
          return jsonOut_({
            ok: true,
            revision: idxMut.revision,
            original_file_id: origFileId,
            thumb_file_id: thumbFileId
          });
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
              } else {
                kept.push(curS.photos[k]);
              }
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

    // Default action: 'upload' public framed collage (and optional originals) for student QR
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
      ok: true,
      url: primaryUrl,
      file_url: uploaded.length > 0 ? uploaded[0].file_url : '',
      folder_url: folderUrl,
      uploaded: uploaded
    });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}
