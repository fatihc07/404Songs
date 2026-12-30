/* =========================================================
   404Songs — Storage Layer
   - Songs, categories & member names: localStorage
   - Uploaded vocal-removed MP3 blobs: IndexedDB
   ========================================================= */

const STATE_KEY = '404songs_state_v1';
const ADMIN_SESSION_KEY = '404songs_admin_session';
const ADMIN_REMEMBER_KEY = '404songs_admin_remember';
// SHA-256 of default PIN "4040"
const DEFAULT_ADMIN_HASH = 'b411746bdf09bde7f1fe70ddc8fa57241a0cb79d14d6e9c27e598635ca7dae4d';

export async function sha256Hex(text) {
  const data = new TextEncoder().encode(String(text));
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function isAdminActive() {
  try {
    return (
      sessionStorage.getItem(ADMIN_SESSION_KEY) === '1' ||
      localStorage.getItem(ADMIN_REMEMBER_KEY) === '1'
    );
  } catch {
    return false;
  }
}

export function setAdminActive(active, remember = true) {
  try {
    if (active) {
      sessionStorage.setItem(ADMIN_SESSION_KEY, '1');
      if (remember) localStorage.setItem(ADMIN_REMEMBER_KEY, '1');
      else localStorage.removeItem(ADMIN_REMEMBER_KEY);
    } else {
      sessionStorage.removeItem(ADMIN_SESSION_KEY);
      localStorage.removeItem(ADMIN_REMEMBER_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getAdminHash(state) {
  return state?.adminPassHash || DEFAULT_ADMIN_HASH;
}
const DB_NAME = '404songs_audio_db';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';

export const DEFAULT_CATEGORIES = [
  { id: 'yeni', name: 'Yeni', kind: 'new' },
  { id: 'calisilacak', name: 'Çalışılacak', kind: 'review' },
  { id: 'prova-yapildi', name: 'Prova Yapıldı', kind: 'active' },
  { id: 'sahneye-hazir', name: 'Sahneye Hazır', kind: 'done' },
];

const LEGACY_CATEGORY_MAP = {
  yeniler: 'yeni',
  bakilacak: 'calisilacak',
  calisiliyor: 'prova-yapildi',
  yarim: 'prova-yapildi',
  tamam: 'sahneye-hazir',
};

export const DEFAULT_MEMBERS = ['Ben', 'Öğrenci 1', 'Öğrenci 2'];

export function createDefaultState(songs = []) {
  return {
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    songs,
    updatedAt: new Date().toISOString(),
  };
}

function normalizeSongs(songs = []) {
  const validIds = new Set(DEFAULT_CATEGORIES.map((c) => c.id));
  return songs.map((s) => {
    const legacyReady = Array.isArray(s.memberChecks)
      ? s.memberChecks.length > 0 && s.memberChecks.every(Boolean)
      : false;
    const mappedCat = LEGACY_CATEGORY_MAP[s.categoryId] || s.categoryId;
    return {
      ...s,
      categoryId: validIds.has(mappedCat) ? mappedCat : 'yeni',
      groupReady: typeof s.groupReady === 'boolean' ? s.groupReady : legacyReady,
    };
  });
}

export function loadLocalState() {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.songs)) {
      return null;
    }
    return {
      categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
      songs: normalizeSongs(parsed.songs),
      adminPassHash: parsed.adminPassHash || null,
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveLocalState(state) {
  try {
    state.updatedAt = new Date().toISOString();
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn('localStorage kaydedilemedi:', err);
  }
}

export async function fetchSeedData() {
  try {
    const res = await fetch('./data/songs.json', { cache: 'no-cache' });
    if (!res.ok) return createDefaultState([]);
    const data = await res.json();
    return {
      categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
      songs: normalizeSongs(Array.isArray(data.songs) ? data.songs : []),
      updatedAt: data.updatedAt || new Date().toISOString(),
    };
  } catch {
    return createDefaultState([]);
  }
}

/* URL-hash share support (compact base64 UTF-8 JSON without binary MP3s) */
export function encodeShareHash(state) {
  const payload = {
    songs: state.songs.map((s) => ({
      ...s,
      audioBlobKey: null,
      audioFileName: s.audioUrl ? s.audioFileName : null,
      audioFileSize: s.audioUrl ? s.audioFileSize : null,
    })),
  };
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return '#share=' + encodeURIComponent(btoa(binary));
}

export function decodeShareHash(hash) {
  if (!hash || !hash.startsWith('#share=')) return null;
  try {
    const b64 = decodeURIComponent(hash.slice('#share='.length));
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json);
    if (!parsed || !Array.isArray(parsed.songs)) {
      return null;
    }
    return {
      categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
      songs: normalizeSongs(parsed.songs),
      updatedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/* IndexedDB helpers for vocal-removed MP3 files */
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function saveAudioBlob(key, fileOrBlob) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(fileOrBlob, key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAudioBlob(key) {
  if (!key) return null;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteAudioBlob(key) {
  if (!key) return;
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore cleanup failures
  }
}
