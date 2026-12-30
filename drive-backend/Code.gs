/**
 * 404Songs — Google Drive Veritabanı & MP3 Depolama Köprüsü (Apps Script Web App)
 *
 * Kurulum (1 kez, ~2 dakika):
 * 1. https://script.google.com adresine git → "Yeni proje"
 * 2. Bu dosyanın tamamını yapıştır ve kaydet.
 * 3. Sağ üst "Dağıt (Deploy)" → "Yeni dağıtım (New deployment)"
 * 4. Tür: "Web uygulaması (Web app)"
 *    - Şu kişi olarak çalıştır: Ben (fcakmakci07@gmail.com)
 *    - Erişimi olanlar: Herkes (Anyone)
 * 5. Çıkan Web App URL'sini (https://script.google.com/macros/s/.../exec)
 *    404Songs → Ayarlar / Yedek → "Google Drive API URL" alanına yapıştır.
 */

const FOLDER_ID = '1ha1JxNSDogJrrubT_gI10-M8XQMjxTAl'; // 404Songs
const MP3_FOLDER_ID = '12-RPqW0UEe6NhGBsIY92-nfeLw9eRVWA'; // 404Songs/mp3
const BACKUPS_FOLDER_ID = '1g0GdqygZzFbIHgFDzlZd5TwgD82n81jX'; // 404Songs/backups
const DB_FILE_ID = '1_6U4_Dsgd3SOMeApoFzICf5_e85lP2Xd'; // 404Songs/songs.json
const MAX_BACKUPS = 30;

// Varsayılan şifre ("4040") SHA-256 özeti
const DEFAULT_ADMIN_HASH = 'b411746bdf09bde7f1fe70ddc8fa57241a0cb79d14d6e9c27e598635ca7dae4d';

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function sha256Hex_(input) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(input || ''));
  return bytes
    .map(function (b) {
      const v = b < 0 ? b + 256 : b;
      return ('0' + v.toString(16)).slice(-2);
    })
    .join('');
}

function getStoredAdminHash_() {
  const props = PropertiesService.getScriptProperties();
  return props.getProperty('ADMIN_PASS_HASH') || DEFAULT_ADMIN_HASH;
}

function verifyPassword_(passHash) {
  if (!passHash) return false;
  return String(passHash) === getStoredAdminHash_();
}

function readDb_() {
  const file = DriveApp.getFileById(DB_FILE_ID);
  const text = file.getBlob().getDataAsString('UTF-8');
  return JSON.parse(text);
}

function createBackupSnapshot_(reason) {
  const folder = DriveApp.getFolderById(BACKUPS_FOLDER_ID);
  const current = readDb_();
  const stamp = Utilities.formatDate(new Date(), 'Europe/Istanbul', 'yyyy-MM-dd_HH-mm-ss');
  const tag = reason ? '_' + String(reason).replace(/[^a-z0-9_-]/gi, '') : '';
  const name = '404Songs-backup-' + stamp + tag + '.json';
  const payload = {
    backedUpAt: new Date().toISOString(),
    reason: reason || 'auto',
    categories: current.categories || [],
    songs: current.songs || [],
  };
  const file = folder.createFile(name, JSON.stringify(payload, null, 2), MimeType.PLAIN_TEXT);

  // En yeni MAX_BACKUPS yedeği tut, eskileri çöpe taşı
  const files = folder.getFiles();
  const list = [];
  while (files.hasNext()) {
    const f = files.next();
    if (!f.isTrashed()) list.push({ file: f, ts: f.getDateCreated().getTime() });
  }
  list.sort(function (a, b) { return b.ts - a.ts; });
  for (var i = MAX_BACKUPS; i < list.length; i++) {
    list[i].file.setTrashed(true);
  }
  return { id: file.getId(), name: file.getName(), songCount: (current.songs || []).length };
}

function listBackups_() {
  const folder = DriveApp.getFolderById(BACKUPS_FOLDER_ID);
  const files = folder.getFiles();
  const out = [];
  while (files.hasNext()) {
    const f = files.next();
    if (f.isTrashed()) continue;
    out.push({
      id: f.getId(),
      name: f.getName(),
      createdAt: f.getDateCreated().toISOString(),
      size: f.getSize(),
    });
  }
  out.sort(function (a, b) { return b.createdAt.localeCompare(a.createdAt); });
  return out;
}

function writeDb_(data) {
  const file = DriveApp.getFileById(DB_FILE_ID);
  const prev = readDb_();
  const nextSongs = data.songs || [];

  // Şarkı sayısı azaldıysa veya son yedekten 10+ dakika geçtiyse otomatik yedek al
  const props = PropertiesService.getScriptProperties();
  const lastBackupMs = Number(props.getProperty('LAST_BACKUP_MS') || '0');
  const nowMs = Date.now();
  const songDropped = nextSongs.length < (prev.songs || []).length;
  if (songDropped || nowMs - lastBackupMs > 10 * 60 * 1000) {
    try {
      createBackupSnapshot_(songDropped ? 'before-change' : 'auto');
      props.setProperty('LAST_BACKUP_MS', String(nowMs));
    } catch (e) {
      // yedek hatası ana kaydı durdurmasın
    }
  }

  const clean = {
    categories: data.categories || [],
    songs: nextSongs,
    updatedAt: new Date().toISOString(),
  };
  file.setContent(JSON.stringify(clean, null, 2));
  return clean;
}

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'list';
    if (action === 'ping') {
      return jsonResponse({ ok: true, folderId: FOLDER_ID, mp3FolderId: MP3_FOLDER_ID });
    }
    if (action === 'list') {
      const db = readDb_();
      return jsonResponse({ ok: true, data: db });
    }
    return jsonResponse({ ok: false, error: 'Bilinmeyen GET işlemi' });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const action = body.action;
    const passHash = body.passHash || (body.password ? sha256Hex_(body.password) : '');

    if (action === 'verify') {
      return jsonResponse({ ok: verifyPassword_(passHash) });
    }

    // Öğrencilerin şifre gerekmeden yalnızca mevcut şarkının notunu güncellemesine izin ver
    if (action === 'saveNote') {
      const songId = String(body.songId || '').trim();
      const notes = String(body.notes || '').slice(0, 2000);
      if (!songId) {
        return jsonResponse({ ok: false, error: 'songId eksik.' });
      }
      const db = readDb_();
      const idx = (db.songs || []).findIndex(function (s) { return s.id === songId; });
      if (idx === -1) {
        return jsonResponse({ ok: false, error: 'Şarkı bulunamadı.' });
      }
      db.songs[idx].notes = notes;
      db.updatedAt = new Date().toISOString();
      DriveApp.getFileById(DB_FILE_ID).setContent(JSON.stringify(db, null, 2));
      return jsonResponse({ ok: true, songId: songId, updatedAt: db.updatedAt });
    }

    if (!verifyPassword_(passHash)) {
      return jsonResponse({ ok: false, error: 'Yönetici şifresi geçersiz.' });
    }

    if (action === 'save') {
      const saved = writeDb_(body.state || {});
      return jsonResponse({ ok: true, data: saved });
    }

    if (action === 'backup') {
      const info = createBackupSnapshot_('manual');
      return jsonResponse({ ok: true, backup: info });
    }

    if (action === 'listBackups') {
      return jsonResponse({ ok: true, backups: listBackups_() });
    }

    if (action === 'restoreBackup') {
      if (!body.backupFileId) {
        return jsonResponse({ ok: false, error: 'backupFileId eksik.' });
      }
      const backupFile = DriveApp.getFileById(body.backupFileId);
      const parsed = JSON.parse(backupFile.getBlob().getDataAsString('UTF-8'));
      const saved = writeDb_({
        categories: parsed.categories || [],
        songs: parsed.songs || [],
      });
      return jsonResponse({ ok: true, data: saved });
    }

    if (action === 'uploadMp3') {
      if (!body.base64 || !body.fileName) {
        return jsonResponse({ ok: false, error: 'Dosya verisi eksik.' });
      }
      const mp3Folder = DriveApp.getFolderById(MP3_FOLDER_ID);
      const decoded = Utilities.base64Decode(body.base64);
      const mimeType = body.mimeType || 'audio/mpeg';
      const blob = Utilities.newBlob(decoded, mimeType, body.fileName);
      const file = mp3Folder.createFile(blob);

      // Öğrencilerin site üzerinden doğrudan dinleyebilmesi için bağlantıyla görüntüleme izni
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

      const fileId = file.getId();
      return jsonResponse({
        ok: true,
        fileId: fileId,
        fileName: file.getName(),
        fileSize: file.getSize(),
        streamUrl: 'https://drive.google.com/file/d/' + fileId + '/view?usp=sharing',
        previewUrl: 'https://drive.google.com/file/d/' + fileId + '/preview',
      });
    }

    if (action === 'deleteMp3') {
      const fileId = body.fileId;
      if (!fileId) {
        return jsonResponse({ ok: false, error: 'fileId eksik.' });
      }
      try {
        const file = DriveApp.getFileById(fileId);
        file.setTrashed(true);
        return jsonResponse({ ok: true, trashed: true, fileId: fileId });
      } catch (trashErr) {
        return jsonResponse({ ok: false, error: 'Drive dosyası bulunamadı veya silinemedi: ' + trashErr });
      }
    }

    if (action === 'changePassword') {
      if (!body.newPassHash) {
        return jsonResponse({ ok: false, error: 'Yeni şifre özeti eksik.' });
      }
      PropertiesService.getScriptProperties().setProperty('ADMIN_PASS_HASH', String(body.newPassHash));
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ ok: false, error: 'Bilinmeyen POST işlemi: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}
