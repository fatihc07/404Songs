/* =========================================================
   404Songs — Storage Layer
   - Songs, categories & member names: localStorage
   - Uploaded vocal-removed MP3 blobs: IndexedDB
   ========================================================= */

const STATE_KEY = '404songs_state_v1';
const DB_NAME = '404songs_audio_db';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';

export const DEFAULT_CATEGORIES = [
  { id: 'yeniler', name: 'Yeniler', kind: 'new' },
  { id: 'bakilacak', name: 'Bakılacak', kind: 'review' },
  { id: 'calisiliyor', name: 'Çalışılıyor', kind: 'active' },
  { id: 'yarim', name: 'Yarım', kind: 'partial' },
  { id: 'tamam', name: 'Sahne Hazır', kind: 'done' },
];

export const DEFAULT_MEMBERS = ['Ben', 'Öğrenci 1', 'Öğrenci 2'];

export function createDefaultState(songs = []) {
  return {
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    members: [...DEFAULT_MEMBERS],
    songs,
    updatedAt: new Date().toISOString(),
  };
}

export function loadLocalState() {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.songs) || !Array.isArray(parsed.categories)) {
      return null;
    }
    const categories = parsed.categories.length
      ? parsed.categories.map((c) =>
          c.id === 'tamam' && c.name === 'Tamamlanmış' ? { ...c, name: 'Sahne Hazır', kind: 'done' } : c
        )
      : DEFAULT_CATEGORIES.map((c) => ({ ...c }));
    return {
      categories,
      members:
        Array.isArray(parsed.members) && parsed.members.length === 3
          ? parsed.members
          : [...DEFAULT_MEMBERS],
      songs: parsed.songs,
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
      categories:
        Array.isArray(data.categories) && data.categories.length
          ? data.categories
          : DEFAULT_CATEGORIES.map((c) => ({ ...c })),
      members:
        Array.isArray(data.members) && data.members.length === 3
          ? data.members
          : [...DEFAULT_MEMBERS],
      songs: Array.isArray(data.songs) ? data.songs : [],
      updatedAt: data.updatedAt || new Date().toISOString(),
    };
  } catch {
    return createDefaultState([]);
  }
}

/* URL-hash share support (compact base64 UTF-8 JSON without binary MP3s) */
export function encodeShareHash(state) {
  const payload = {
    categories: state.categories,
    members: state.members,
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
    if (!parsed || !Array.isArray(parsed.songs) || !Array.isArray(parsed.categories)) {
      return null;
    }
    return {
      categories: parsed.categories,
      members:
        Array.isArray(parsed.members) && parsed.members.length === 3
          ? parsed.members
          : [...DEFAULT_MEMBERS],
      songs: parsed.songs,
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
