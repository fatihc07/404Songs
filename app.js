import {
  DEFAULT_CATEGORIES,
  createDefaultState,
  decodeShareHash,
  deleteAudioBlob,
  driveApiGet,
  driveApiPost,
  encodeShareHash,
  fetchDriveState,
  fetchSeedData,
  fileToBase64,
  getAdminHash,
  getAudioBlob,
  getDriveApiUrl,
  getStoredSessionHash,
  isAdminActive,
  loadLocalState,
  saveAudioBlob,
  saveLocalState,
  setAdminActive,
  setDriveApiUrl,
  setStoredSessionHash,
  sha256Hex,
} from './storage.js?v=1.0.29';

/* =========================================================
   State
   ========================================================= */
let state = createDefaultState([]);
let ui = {
  selectedCategory: 'all',
  railMode: 'all', // 'all' | 'backing' | 'youtube'
  viewMode: 'grid', // 'grid' | 'list'
  searchQuery: '',
  sortBy: 'newest',
  activeDetailSongId: null,
  playingSongId: null,
  playingObjectUrl: null,
  pendingMp3File: null,
  pendingRemoveMp3: false,
  editingSongId: null,
  isAdmin: isAdminActive(),
};

const objectUrlCache = new Map();

/* =========================================================
   DOM Shortcuts
   ========================================================= */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const audioEl = $('#globalAudio');

/* =========================================================
   Utilities
   ========================================================= */
function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function escapeHtml(str = '') {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBytes(bytes) {
  if (!bytes || !Number.isFinite(bytes)) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function slugify(str) {
  return (
    str
      .toLowerCase()
      .replace(/ç/g, 'c')
      .replace(/ğ/g, 'g')
      .replace(/ı/g, 'i')
      .replace(/ö/g, 'o')
      .replace(/ş/g, 's')
      .replace(/ü/g, 'u')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || uid('cat')
  );
}

export function extractYouTubeId(url) {
  if (!url) return null;
  const trimmed = url.trim();
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/,
    /youtube\.com\/watch\?.*&v=([A-Za-z0-9_-]{11})/,
  ];
  for (const p of patterns) {
    const m = trimmed.match(p);
    if (m) return m[1];
  }
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  return null;
}

export function parseSongTitleAndArtist(rawTitle = '', channelAuthor = '') {
  // 1) Strip trailing channel/pipe sections & common video noise tags
  let cleaned = String(rawTitle)
    .split('|')[0]
    .replace(/\s*[\(\[]\s*(?:official\s*(?:music\s*)?video|official\s*audio|lyric(?:s)?\s*video|lyrics|audio|hd|4k|mv|hq|live(?:\s+performance)?|acoustic|akustik|remastered(?:\s+\d{4})?|resmi\s*(?:video|klip)|klip|video\s*klip|visualizer|topic|explicit)\s*[\)\]]\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // 2) Normalize dashes & split "Artist - Title"
  let artist = '';
  let title = cleaned;

  const dashMatch = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashMatch) {
    artist = dashMatch[1].trim();
    title = dashMatch[2].trim();
  }

  // 3) Fallback to cleaned channel author if artist wasn't in the title
  const cleanAuthor = String(channelAuthor || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*(?:VEVO|Official|Music|Müzik)$/i, '')
    .trim();

  if (!artist && cleanAuthor) {
    artist = cleanAuthor;
  }

  // 4) Trim stray trailing punctuation
  title = title.replace(/^[-–—:\s]+|[-–—:\s]+$/g, '');
  artist = artist.replace(/^[-–—:\s]+|[-–—:\s]+$/g, '');

  return { title: title || rawTitle.trim(), artist };
}

export function extractDriveFileId(url = '') {
  const m1 = String(url).match(/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/);
  if (m1) return m1[1];
  const m2 = String(url).match(/drive\.google\.com\/open\?id=([A-Za-z0-9_-]+)/);
  if (m2) return m2[1];
  const m3 = String(url).match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (m3 && String(url).includes('drive.google.com')) return m3[1];
  return null;
}

export function normalizeAudioUrl(url = '') {
  const trimmed = String(url || '').trim();
  if (!trimmed) return { src: '', previewUrl: null, kind: 'direct' };

  const driveId = extractDriveFileId(trimmed);
  if (driveId) {
    return {
      src: `https://drive.google.com/uc?export=download&id=${driveId}`,
      previewUrl: `https://drive.google.com/file/d/${driveId}/preview`,
      kind: 'drive',
    };
  }

  if (trimmed.includes('dropbox.com/')) {
    const rawUrl = trimmed.replace(/[?&]dl=0\b/, (m) => (m[0] === '?' ? '?raw=1' : '&raw=1'));
    return {
      src: rawUrl.includes('raw=1') ? rawUrl : rawUrl + (rawUrl.includes('?') ? '&raw=1' : '?raw=1'),
      previewUrl: null,
      kind: 'dropbox',
    };
  }

  return { src: trimmed, previewUrl: null, kind: 'direct' };
}

function ytThumb(id) {
  return id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : '';
}

function hasBackingTrack(song) {
  return Boolean(song.audioBlobKey || (song.audioUrl && song.audioUrl.trim()));
}

function getCategoryById(id) {
  return state.categories.find((c) => c.id === id) || state.categories[0] || DEFAULT_CATEGORIES[0];
}

function isDoneCategory(cat) {
  if (!cat) return false;
  return cat.kind === 'done' || /tamam|hazir|hazır|bitti/i.test(cat.name);
}

function toast(msg) {
  const container = $('#toastContainer');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, 2600);
}

let driveSyncTimer = null;

function setSyncStatus(mode, text) {
  const el = $('#driveSyncIndicator');
  const label = $('#driveSyncText');
  if (!el || !label) return;
  el.classList.toggle('is-syncing', mode === 'syncing');
  el.classList.toggle('is-error', mode === 'error');
  label.textContent = text;
}

function persist() {
  saveLocalState(state);
  if (!getDriveApiUrl() || !ui.isAdmin) return;
  const passHash = getStoredSessionHash() || getAdminHash(state);
  setSyncStatus('syncing', 'Kaydediliyor...');
  clearTimeout(driveSyncTimer);
  driveSyncTimer = setTimeout(async () => {
    try {
      const res = await driveApiPost({ action: 'save', passHash, state });
      if (res && res.ok) {
        setSyncStatus('ok', 'Drive ✓');
      } else {
        setSyncStatus('error', 'Drive hatası');
        toast(`Drive’a kaydedilemedi: ${res?.error || 'Şifreyi kontrol edin.'}`);
      }
    } catch (err) {
      setSyncStatus('error', 'Drive hatası');
      console.warn('Drive senkron başarısız:', err);
    }
  }, 250);
}

/* =========================================================
   Audio Playback Helpers
   ========================================================= */
async function resolveSongAudioSource(song) {
  if (song.audioBlobKey) {
    if (objectUrlCache.has(song.audioBlobKey)) {
      return {
        src: objectUrlCache.get(song.audioBlobKey),
        label: song.audioFileName || 'Vokalsiz MP3 (Yerel)',
        isLocal: true,
      };
    }
    const blob = await getAudioBlob(song.audioBlobKey);
    if (blob) {
      const url = URL.createObjectURL(blob);
      objectUrlCache.set(song.audioBlobKey, url);
      return {
        src: url,
        label: song.audioFileName || 'Vokalsiz MP3 (Yerel)',
        isLocal: true,
      };
    }
  }
  if (song.audioUrl && song.audioUrl.trim()) {
    const normalized = normalizeAudioUrl(song.audioUrl);
    return {
      src: normalized.src,
      previewUrl: normalized.previewUrl,
      kind: normalized.kind,
      label: song.audioFileName || song.audioUrl.trim(),
      isLocal: false,
    };
  }
  return null;
}

async function togglePlaySong(songId) {
  const song = state.songs.find((s) => s.id === songId);
  if (!song) return;

  if (ui.playingSongId === songId && audioEl.src) {
    if (audioEl.paused) {
      await audioEl.play().catch(() => toast('Ses oynatılamadı. Dosya veya linki kontrol edin.'));
    } else {
      audioEl.pause();
    }
    updatePlaybackUI();
    return;
  }

  const resolved = await resolveSongAudioSource(song);
  if (!resolved) {
    toast('Bu şarkıda henüz vokalsiz MP3 yok.');
    return;
  }

  ui.playingSongId = songId;
  audioEl.src = resolved.src;
  audioEl.playbackRate = Number($('#miniSpeed').value) || 1;
  $('#miniTitle').textContent = song.title;
  $('#miniSub').textContent = resolved.label;
  $('#miniPlayer').hidden = false;

  try {
    await audioEl.play();
  } catch {
    if (resolved.previewUrl) {
      toast('Drive dosyası gömülü oynatıcıda açılıyor...');
      await openDetailModal(songId);
    } else {
      toast('Ses doğrudan başlatılamadı. Dosyayı veya linki kontrol edin.');
    }
  }
  updatePlaybackUI();
}

function updatePlaybackUI() {
  const isPlaying = !audioEl.paused && !audioEl.ended && Boolean(ui.playingSongId);

  // Mini player button
  $('#miniPlayIcon').innerHTML = isPlaying
    ? '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>'
    : '<polygon points="7,5 19,12 7,19"/>';

  // Card & list buttons
  $$('[data-play-id]').forEach((btn) => {
    const active = btn.dataset.playId === ui.playingSongId && isPlaying;
    btn.classList.toggle('is-playing', active);
    btn.innerHTML = active
      ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>'
      : '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="7,5 19,12 7,19"/></svg>';
  });

  // Detail modal play button
  if (ui.activeDetailSongId) {
    const detailBtn = $('#detailAudioPlayBtn');
    const detailActive = ui.activeDetailSongId === ui.playingSongId && isPlaying;
    detailBtn.textContent = detailActive ? 'Duraklat' : 'Çal';
  }
}

/* =========================================================
   Filtering & Rendering
   ========================================================= */
function getFilteredSongs() {
  const q = ui.searchQuery.trim().toLowerCase();

  let list = state.songs.filter((song) => {
    if (ui.selectedCategory !== 'all' && song.categoryId !== ui.selectedCategory) {
      return false;
    }
    if (ui.railMode === 'backing' && !hasBackingTrack(song)) {
      return false;
    }
    if (ui.railMode === 'youtube' && !song.youtubeId) {
      return false;
    }
    if (q) {
      const hay = `${song.title} ${song.artist || ''} ${song.notes || ''} ${song.key || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const catOrder = new Map(state.categories.map((c, idx) => [c.id, idx]));

  list.sort((a, b) => {
    if (ui.sortBy === 'title') return a.title.localeCompare(b.title, 'tr');
    if (ui.sortBy === 'category') {
      return (catOrder.get(a.categoryId) ?? 99) - (catOrder.get(b.categoryId) ?? 99);
    }
    if (ui.sortBy === 'bpm') {
      const ab = Number(a.bpm) || 9999;
      const bb = Number(b.bpm) || 9999;
      return ab - bb;
    }
    return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
  });

  return list;
}

function renderMetrics() {
  const total = state.songs.length;
  const done = state.songs.filter((s) => isDoneCategory(getCategoryById(s.categoryId))).length;
  const backing = state.songs.filter(hasBackingTrack).length;
  const pct = total ? Math.round((done / total) * 100) : 0;

  $('#metricTotal').textContent = total;
  $('#metricDone').textContent = done;
  $('#metricBacking').textContent = backing;
  $('#metricProgress').textContent = `${pct}%`;
}

function renderCategoryFilters() {
  const bar = $('#categoryFilterBar');
  const counts = new Map();
  state.songs.forEach((s) => {
    counts.set(s.categoryId, (counts.get(s.categoryId) || 0) + 1);
  });

  const chips = [
    `<button type="button" class="filter-chip ${ui.selectedCategory === 'all' ? 'active' : ''}" data-cat="all" role="tab" aria-selected="${ui.selectedCategory === 'all'}">
      <span>Tümü</span>
      <span class="chip-count">${state.songs.length}</span>
    </button>`,
    ...state.categories.map((cat) => {
      const active = ui.selectedCategory === cat.id;
      const dotCls = cat.kind === 'done' ? 'is-done' : cat.kind === 'active' ? 'is-active' : 'is-review';
      return `<button type="button" class="filter-chip ${active ? 'active' : ''}" data-cat="${escapeHtml(cat.id)}" role="tab" aria-selected="${active}">
        <span class="chip-dot ${dotCls}" aria-hidden="true"></span>
        <span>${escapeHtml(cat.name)}</span>
        <span class="chip-count">${counts.get(cat.id) || 0}</span>
      </button>`;
    }),
  ];

  bar.innerHTML = chips.join('');
}

function renderModeBanner() {
  const banner = $('#activeModeBanner');
  if (ui.railMode === 'backing') {
    $('#activeModeText').textContent = 'Filtre: Yalnızca vokalsiz MP3 eklenmiş şarkılar gösteriliyor.';
    banner.hidden = false;
  } else if (ui.railMode === 'youtube') {
    $('#activeModeText').textContent = 'Filtre: Yalnızca YouTube bağlantısı olan şarkılar gösteriliyor.';
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }
}

function renderCategoryOptions(selectEl, selectedId) {
  selectEl.innerHTML = state.categories
    .map(
      (c) =>
        `<option value="${escapeHtml(c.id)}" ${c.id === selectedId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
    )
    .join('');
}

function renderSongCard(song) {
  const cat = getCategoryById(song.categoryId);
  const done = isDoneCategory(cat);
  const activeCat = cat.kind === 'active';
  const backing = hasBackingTrack(song);
  const thumb = ytThumb(song.youtubeId);
  const isPlaying = ui.playingSongId === song.id && !audioEl.paused;

  const kind = done ? 'done' : cat.kind === 'active' ? 'active' : 'review';
  const badgeClass = `status-badge is-${kind}`;

  return `
    <article class="song-card cat-${kind}" data-song-id="${escapeHtml(song.id)}">
      <div class="song-thumb-wrap" data-open-detail="${escapeHtml(song.id)}">
        ${
          thumb
            ? `<img class="song-thumb" src="${escapeHtml(thumb)}" alt="${escapeHtml(song.title)}" loading="lazy" />`
            : `<div class="song-thumb-placeholder">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
                <span>YouTube görseli yok</span>
              </div>`
        }
        <div class="thumb-overlay-top">
          <span class="${badgeClass}">
            <span class="dot"></span>
            ${escapeHtml(cat.name)}
          </span>
          ${backing ? `<span class="backing-pill">MP3</span>` : ''}
        </div>
        ${
          song.youtubeId
            ? `<span class="thumb-play-indicator" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="8,5 19,12 8,19"/></svg>
              </span>`
            : ''
        }
      </div>

      <div class="song-card-body">
        <div>
          <button type="button" class="song-title-btn" data-open-detail="${escapeHtml(song.id)}">
            ${escapeHtml(song.title)}
          </button>
          <div class="song-artist">${escapeHtml(song.artist || '—')}</div>
        </div>

        ${
          song.bpm || song.key || song.youtubeId
            ? `<div class="song-meta-row">
                ${song.bpm ? `<span class="meta-tag">${escapeHtml(song.bpm)} BPM</span>` : ''}
                ${song.key ? `<span class="meta-tag">${escapeHtml(song.key)}</span>` : ''}
                ${
                  song.youtubeId
                    ? `<a class="yt-link-chip" href="${escapeHtml(song.youtubeUrl || `https://www.youtube.com/watch?v=${song.youtubeId}`)}" target="_blank" rel="noopener noreferrer" data-external-link="1" title="YouTube’da aç">YouTube ↗</a>`
                    : ''
                }
              </div>`
            : ''
        }

        ${song.notes ? `<div class="song-note-preview">${escapeHtml(song.notes)}</div>` : ''}

        ${
          backing
            ? `<div class="card-mp3-strip">
                <button type="button" class="card-mp3-play ${isPlaying ? 'is-playing' : ''}" data-play-id="${escapeHtml(song.id)}" title="Vokalsiz MP3 çal" aria-label="Vokalsiz MP3 çal">
                  ${
                    isPlaying
                      ? '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>'
                      : '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><polygon points="8,5 19,12 8,19"/></svg>'
                  }
                </button>
                <div class="card-mp3-info">
                  <span class="card-mp3-name">${escapeHtml(song.audioFileName || 'Vokalsiz MP3')}</span>
                  <span class="card-mp3-sub">Vokalsiz MP3${song.audioFileSize ? ` · ${escapeHtml(formatBytes(song.audioFileSize))}` : ''}</span>
                </div>
              </div>`
            : `<div class="no-backing-note">Henüz vokalsiz kaydı ekli değil</div>`
        }
      </div>

      <div class="song-card-footer ${ui.isAdmin ? '' : 'is-readonly-footer'}">
        ${
          ui.isAdmin
            ? `<select class="quick-status-select" data-quick-status="${escapeHtml(song.id)}" aria-label="Kategori değiştir">
                ${state.categories
                  .map(
                    (c) =>
                      `<option value="${escapeHtml(c.id)}" ${c.id === song.categoryId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
                  )
                  .join('')}
              </select>`
            : `<button type="button" class="card-note-btn" data-open-note="${escapeHtml(song.id)}" title="Şarkıya not ekle / düzenle">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
                <span>${song.notes ? 'Notu düzenle' : 'Not ekle'}</span>
              </button>`
        }

        <div class="card-action-group">
          ${
            ui.isAdmin
              ? `<button type="button" class="icon-btn" data-open-note="${escapeHtml(song.id)}" title="${song.notes ? 'Notu düzenle' : 'Not ekle'}" aria-label="Not ekle / düzenle">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
                    <path d="M14 2v6h6" />
                    <line x1="8" y1="13" x2="16" y2="13" />
                    <line x1="8" y1="17" x2="13" y2="17" />
                  </svg>
                </button>`
              : ''
          }
          ${
            song.youtubeId
              ? `<button type="button" class="icon-btn" data-open-detail-autoplay="${escapeHtml(song.id)}" title="Videoyu sitede aç" aria-label="Videoyu sitede aç">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="2" y="5" width="20" height="14" rx="4" />
                    <polygon points="10,9 15,12 10,15" fill="currentColor" stroke="none" />
                  </svg>
                </button>`
              : ''
          }
          ${
            backing
              ? `<button type="button" class="icon-btn ${isPlaying ? 'is-playing' : ''}" data-play-id="${escapeHtml(song.id)}" title="Vokalsiz MP3 çal" aria-label="Vokalsiz MP3 çal">
                  ${
                    isPlaying
                      ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>'
                      : '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="7,5 19,12 7,19"/></svg>'
                  }
                </button>`
              : ''
          }
          ${
            ui.isAdmin
              ? `<button type="button" class="icon-btn" data-edit-id="${escapeHtml(song.id)}" title="Düzenle" aria-label="Düzenle">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                  </svg>
                </button>
                <button type="button" class="icon-btn icon-btn-danger" data-delete-id="${escapeHtml(song.id)}" title="Şarkıyı sil" aria-label="Şarkıyı sil">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M3 6h18" />
                    <path d="M8 6V4h8v2" />
                    <path d="M6 6l1 14h10l1-14" />
                  </svg>
                </button>`
              : ''
          }
        </div>
      </div>
    </article>
  `;
}

function renderSongListRow(song, index) {
  const backing = hasBackingTrack(song);
  const thumb = ytThumb(song.youtubeId);
  const isPlaying = ui.playingSongId === song.id && !audioEl.paused;

  return `
    <div class="list-row" data-song-id="${escapeHtml(song.id)}">
      <div class="list-index">${String(index + 1).padStart(2, '0')}</div>
      ${
        thumb
          ? `<img class="list-thumb" src="${escapeHtml(thumb)}" alt="" loading="lazy" />`
          : `<div class="list-thumb"></div>`
      }
      <div class="list-main">
        <button type="button" class="list-title" data-open-detail="${escapeHtml(song.id)}">${escapeHtml(song.title)}</button>
        <div class="list-artist">${escapeHtml(song.artist || '—')}</div>
      </div>
      <div class="list-status-cell">
        ${
          ui.isAdmin
            ? `<select class="quick-status-select" data-quick-status="${escapeHtml(song.id)}" aria-label="Kategori değiştir">
                ${state.categories
                  .map(
                    (c) =>
                      `<option value="${escapeHtml(c.id)}" ${c.id === song.categoryId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
                  )
                  .join('')}
              </select>`
            : `<span class="readonly-status-text">${escapeHtml(getCategoryById(song.categoryId).name)}</span>`
        }
      </div>
      <div class="list-specs">${song.bpm ? `${escapeHtml(song.bpm)} BPM` : '—'} ${song.key ? `· ${escapeHtml(song.key)}` : ''}</div>
      <div class="list-mp3">
        ${backing ? `<span class="backing-pill">MP3</span>` : `<span class="meta-tag">Kayıt yok</span>`}
      </div>
      <div class="list-actions">
        ${
          backing
            ? `<button type="button" class="icon-btn ${isPlaying ? 'is-playing' : ''}" data-play-id="${escapeHtml(song.id)}" title="Vokalsiz MP3 çal" aria-label="Vokalsiz MP3 çal">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="7,5 19,12 7,19"/></svg>
              </button>`
            : ''
        }
        <button type="button" class="icon-btn" data-open-detail="${escapeHtml(song.id)}" title="Prova Modu" aria-label="Prova Modu">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
        </button>
        ${
          ui.isAdmin
            ? `<button type="button" class="icon-btn" data-edit-id="${escapeHtml(song.id)}" title="Düzenle" aria-label="Düzenle">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
              </button>
              <button type="button" class="icon-btn icon-btn-danger" data-delete-id="${escapeHtml(song.id)}" title="Şarkıyı sil" aria-label="Şarkıyı sil">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/></svg>
              </button>`
            : ''
        }
      </div>
    </div>
  `;
}

function syncAdminUI() {
  $$('.admin-only').forEach((el) => {
    el.hidden = !ui.isAdmin;
  });
  $('#adminDot').hidden = !ui.isAdmin;
  $('#adminAuthLabel').textContent = ui.isAdmin ? 'Yönetici · Çıkış' : 'Yönetici Girişi';
  $('#detailCategoryReadonly').hidden = ui.isAdmin;
  $('#detailEditBtn').hidden = !ui.isAdmin;
  $('#detailAddMp3Btn').hidden = !ui.isAdmin;
  $('#detailNotesInput').readOnly = false;
  $('#emptyAddBtn').hidden = !ui.isAdmin;
}

function renderAll() {
  syncAdminUI();
  renderMetrics();
  renderCategoryFilters();
  renderModeBanner();

  const songs = getFilteredSongs();
  const container = $('#songsContainer');
  const empty = $('#emptyState');

  $('#viewGridBtn').classList.toggle('active', ui.viewMode === 'grid');
  $('#viewListBtn').classList.toggle('active', ui.viewMode === 'list');

  if (!songs.length) {
    container.innerHTML = '';
    empty.hidden = false;
    $('#emptyTitle').textContent = ui.searchQuery
      ? 'Aramayla eşleşen şarkı yok'
      : 'Bu görünümde henüz şarkı yok';
    $('#emptyDesc').textContent = ui.searchQuery
      ? 'Farklı bir kelime deneyin veya filtreyi sıfırlayın.'
      : 'YouTube linki veya vokalsiz prova MP3’ü ekleyerek hemen başlayın.';
    return;
  }

  empty.hidden = true;
  if (ui.viewMode === 'list') {
    container.className = 'songs-list';
    container.innerHTML = songs.map((s, idx) => renderSongListRow(s, idx)).join('');
  } else {
    container.className = 'songs-grid';
    container.innerHTML = songs.map(renderSongCard).join('');
  }
  updatePlaybackUI();
}

/* =========================================================
   Modals Control
   ========================================================= */
function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.hidden = true;
  if (id === 'detailModal') {
    $('#detailYtIframe').src = '';
    const driveIframe = $('#detailDriveAudioIframe');
    if (driveIframe) driveIframe.src = '';
    ui.activeDetailSongId = null;
  }
  const anyOpen = $$('.modal-backdrop').some((m) => !m.hidden);
  if (!anyOpen) document.body.style.overflow = '';
}

/* Add / Edit Song Modal */
function openSongModal(songId = null) {
  ui.editingSongId = songId;
  ui.pendingMp3File = null;
  ui.pendingRemoveMp3 = false;

  const form = $('#songForm');
  form.reset();

  renderCategoryOptions(
    $('#songCategoryInput'),
    songId ? state.songs.find((s) => s.id === songId)?.categoryId : ui.selectedCategory !== 'all' ? ui.selectedCategory : state.categories[0]?.id
  );

  $('#mp3AttachedRow').hidden = true;
  $('#ytPreview').hidden = true;
  $('#dropzoneTitle').textContent = 'MP3 dosyası seçin veya sürükleyip bırakın';

  if (songId) {
    const song = state.songs.find((s) => s.id === songId);
    if (!song) return;
    $('#songModalTitle').textContent = 'Şarkıyı Düzenle';
    $('#saveSongBtn').textContent = 'Güncelle';
    $('#deleteSongBtn').hidden = false;

    $('#songIdInput').value = song.id;
    $('#songYoutubeInput').value = song.youtubeUrl || '';
    $('#songTitleInput').value = song.title || '';
    $('#songArtistInput').value = song.artist || '';
    $('#songBpmInput').value = song.bpm || '';
    $('#songKeyInput').value = song.key || '';
    $('#songAudioUrlInput').value = song.audioUrl || '';
    $('#songNotesInput').value = song.notes || '';

    if (song.youtubeId) {
      showYtPreview(song.youtubeId, `${song.artist ? `${song.artist} — ` : ''}${song.title}`, song.youtubeUrl);
    }

    if (song.audioBlobKey) {
      $('#mp3AttachedRow').hidden = false;
      $('#mp3AttachedName').textContent = song.audioFileName || 'Vokalsiz MP3 (Yerel)';
      $('#mp3AttachedSize').textContent = formatBytes(song.audioFileSize);
    }
  } else {
    $('#songModalTitle').textContent = 'Yeni Şarkı Ekle';
    $('#saveSongBtn').textContent = 'Şarkıyı Kaydet';
    $('#deleteSongBtn').hidden = true;
    $('#songIdInput').value = '';
  }

  openModal('songModal');
  setTimeout(() => $('#songYoutubeInput').focus(), 40);
}

let ytFetchTimer = null;
let lastFetchedYtId = null;
let isFetchingYtMeta = false;

function showYtPreview(videoId, titleText = '', fullUrl = '') {
  const preview = $('#ytPreview');
  if (!videoId) {
    preview.hidden = true;
    return;
  }
  const canonicalUrl = fullUrl || `https://www.youtube.com/watch?v=${videoId}`;
  preview.href = canonicalUrl;
  $('#ytPreviewImg').src = ytThumb(videoId);
  $('#ytPreviewTitle').textContent = titleText || 'YouTube bağlantısını aç';
  $('#ytPreviewId').textContent = canonicalUrl;
  preview.hidden = false;
}

async function fetchYouTubeMetadata({ overwrite = true } = {}) {
  const url = $('#songYoutubeInput').value.trim();
  const id = extractYouTubeId(url);
  if (!id) {
    toast('Geçerli bir YouTube linki girin.');
    return;
  }
  if (isFetchingYtMeta) return;
  isFetchingYtMeta = true;
  clearTimeout(ytFetchTimer);

  const canonicalUrl = `https://www.youtube.com/watch?v=${id}`;
  showYtPreview(id, 'Başlık alınıyor...', canonicalUrl);
  const btn = $('#fetchYtMetaBtn');
  btn.textContent = 'Alınıyor...';
  btn.disabled = true;

  try {
    const encoded = encodeURIComponent(canonicalUrl);
    let data = null;

    // 1) noembed.com supports CORS (Access-Control-Allow-Origin: *) reliably from GitHub Pages & localhost
    try {
      const noembedRes = await fetch(`https://noembed.com/embed?url=${encoded}`);
      if (noembedRes.ok) {
        const json = await noembedRes.json();
        if (json && json.title && !json.error) data = json;
      }
    } catch {
      // fall through to youtube oembed
    }

    // 2) Fallback: YouTube oEmbed
    if (!data) {
      const ytRes = await fetch(`https://www.youtube.com/oembed?url=${encoded}&format=json`);
      if (ytRes.ok) {
        const json = await ytRes.json();
        if (json && json.title) data = json;
      }
    }

    if (!data) throw new Error('metadata unavailable');

    const { title, artist } = parseSongTitleAndArtist(data.title || '', data.author_name || '');
    lastFetchedYtId = id;

    showYtPreview(id, data.title || title, canonicalUrl);

    if (title && (overwrite || !$('#songTitleInput').value.trim())) {
      $('#songTitleInput').value = title;
    }
    if (artist && (overwrite || !$('#songArtistInput').value.trim())) {
      $('#songArtistInput').value = artist;
    }
    toast(artist ? `Ayrıştırıldı: ${artist} — ${title}` : 'YouTube bilgileri eklendi.');
  } catch {
    showYtPreview(id, 'YouTube videosu', canonicalUrl);
    toast('Önizleme hazır. Başlık otomatik alınamadıysa elle yazabilirsiniz.');
  } finally {
    isFetchingYtMeta = false;
    btn.textContent = 'Bilgi Çek';
    btn.disabled = false;
  }
}

async function handleSaveSong(e) {
  e.preventDefault();
  const title = $('#songTitleInput').value.trim();
  if (!title) {
    toast('Lütfen şarkı adını yazın.');
    return;
  }

  const ytUrl = $('#songYoutubeInput').value.trim();
  const ytId = extractYouTubeId(ytUrl);
  const audioUrl = $('#songAudioUrlInput').value.trim();
  const existingId = $('#songIdInput').value;
  let existing = existingId ? state.songs.find((s) => s.id === existingId) : null;

  let audioBlobKey = existing?.audioBlobKey || null;
  let audioFileName = existing?.audioFileName || null;
  let audioFileSize = existing?.audioFileSize || null;
  let driveFileId = existing?.driveFileId || null;
  let finalAudioUrl = audioUrl;

  const passHash = getStoredSessionHash() || getAdminHash(state);
  const useDrive = Boolean(getDriveApiUrl());

  if (ui.pendingRemoveMp3) {
    if (driveFileId && useDrive) {
      try {
        await driveApiPost({ action: 'deleteMp3', passHash, fileId: driveFileId });
      } catch (err) {
        console.warn('Drive MP3 silinemedi:', err);
      }
      driveFileId = null;
    }
    if (audioBlobKey) {
      await deleteAudioBlob(audioBlobKey);
      const cached = objectUrlCache.get(audioBlobKey);
      if (cached) {
        URL.revokeObjectURL(cached);
        objectUrlCache.delete(audioBlobKey);
      }
      audioBlobKey = null;
    }
    audioFileName = null;
    audioFileSize = null;
  }

  if (ui.pendingMp3File) {
    if (useDrive) {
      const saveBtn = $('#saveSongBtn');
      const prevText = saveBtn.textContent;
      saveBtn.textContent = 'Drive’a yükleniyor...';
      saveBtn.disabled = true;
      try {
        const base64 = await fileToBase64(ui.pendingMp3File);
        const up = await driveApiPost({
          action: 'uploadMp3',
          passHash,
          fileName: ui.pendingMp3File.name,
          mimeType: ui.pendingMp3File.type || 'audio/mpeg',
          base64,
        });
        if (!up || !up.ok) throw new Error(up?.error || 'Drive upload failed');
        // Replace old Drive file cleanly if updating
        if (driveFileId) {
          driveApiPost({ action: 'deleteMp3', passHash, fileId: driveFileId }).catch(() => {});
        }
        driveFileId = up.fileId;
        finalAudioUrl = up.streamUrl;
        audioFileName = up.fileName;
        audioFileSize = up.fileSize;
        audioBlobKey = null;
        toast('MP3 doğrudan Google Drive’a yüklendi.');
      } catch (err) {
        console.warn('Drive yükleme hatası:', err);
        toast('Drive’a yüklenemedi; dosya yerel olarak kaydedildi.');
        const newKey = uid('mp3');
        await saveAudioBlob(newKey, ui.pendingMp3File);
        audioBlobKey = newKey;
        audioFileName = ui.pendingMp3File.name;
        audioFileSize = ui.pendingMp3File.size;
      } finally {
        saveBtn.textContent = prevText;
        saveBtn.disabled = false;
      }
    } else {
      const newKey = uid('mp3');
      try {
        await saveAudioBlob(newKey, ui.pendingMp3File);
        if (audioBlobKey) {
          await deleteAudioBlob(audioBlobKey);
        }
        audioBlobKey = newKey;
        audioFileName = ui.pendingMp3File.name;
        audioFileSize = ui.pendingMp3File.size;
      } catch {
        toast('MP3 dosyası tarayıcıya kaydedilemedi (alan yetersiz olabilir).');
      }
    }
  }

  const songData = {
    id: existing ? existing.id : uid('song'),
    title,
    artist: $('#songArtistInput').value.trim(),
    categoryId: $('#songCategoryInput').value || state.categories[0]?.id,
    youtubeUrl: ytUrl || (ytId ? `https://www.youtube.com/watch?v=${ytId}` : ''),
    youtubeId: ytId || null,
    bpm: $('#songBpmInput').value ? Number($('#songBpmInput').value) : null,
    key: $('#songKeyInput').value.trim(),
    audioUrl: finalAudioUrl,
    driveFileId,
    audioBlobKey,
    audioFileName: audioBlobKey || driveFileId ? audioFileName : finalAudioUrl ? finalAudioUrl.split('/').pop() : null,
    audioFileSize: audioBlobKey || driveFileId ? audioFileSize : null,
    notes: $('#songNotesInput').value.trim(),
    groupReady: Boolean(existing?.groupReady),
    createdAt: existing?.createdAt || new Date().toISOString(),
  };

  if (existing) {
    const idx = state.songs.findIndex((s) => s.id === existing.id);
    state.songs[idx] = songData;
    toast('Şarkı güncellendi.');
  } else {
    state.songs.unshift(songData);
    toast('Şarkı repertuvara eklendi.');
  }

  persist();
  closeModal('songModal');
  renderAll();
}

async function deleteSongById(id, closeModalId = null) {
  if (!ui.isAdmin) {
    toast('Şarkı silmek için yönetici girişi gerekir.');
    return;
  }
  const song = state.songs.find((s) => s.id === id);
  if (!song) return;
  if (!confirm(`"${song.title}" şarkısını silmek istediğinize emin misiniz?`)) return;

  if (song.driveFileId && getDriveApiUrl()) {
    try {
      const passHash = getStoredSessionHash() || getAdminHash(state);
      const res = await driveApiPost({ action: 'deleteMp3', passHash, fileId: song.driveFileId });
      if (res && res.ok) {
        toast('Bağlı MP3 Google Drive’dan da çöpe taşındı.');
      }
    } catch (err) {
      console.warn('Drive MP3 silinemedi:', err);
    }
  }

  if (song.audioBlobKey) {
    await deleteAudioBlob(song.audioBlobKey);
  }
  if (ui.playingSongId === id) {
    audioEl.pause();
    audioEl.removeAttribute('src');
    ui.playingSongId = null;
    $('#miniPlayer').hidden = true;
  }

  state.songs = state.songs.filter((s) => s.id !== id);
  persist();
  if (closeModalId) closeModal(closeModalId);
  renderAll();
  toast('Şarkı silindi.');
}

async function handleDeleteCurrentSong() {
  const id = $('#songIdInput').value;
  if (id) await deleteSongById(id, 'songModal');
}

/* Detail / Rehearsal Modal */
async function openDetailModal(songId, { autoplayVideo = false, focusNotes = false } = {}) {
  const song = state.songs.find((s) => s.id === songId);
  if (!song) return;
  ui.activeDetailSongId = songId;

  const cat = getCategoryById(song.categoryId);
  const done = isDoneCategory(cat);

  const badge = $('#detailCategoryBadge');
  badge.className = done ? 'status-badge is-done' : cat.kind === 'active' ? 'status-badge is-active' : 'status-badge is-review';
  badge.innerHTML = `<span class="dot"></span>${escapeHtml(cat.name)}`;

  $('#detailTitle').textContent = song.title;
  $('#detailArtist').textContent = song.artist || 'Sanatçı belirtilmedi';
  $('#detailBpm').textContent = song.bpm ? `${song.bpm}` : '—';
  $('#detailKey').textContent = song.key || '—';
  $('#detailNotesInput').value = song.notes || '';
  $('#detailNoteStatus').textContent = '';

  renderCategoryOptions($('#detailCategorySelect'), song.categoryId);
  $('#detailCategoryReadonly').textContent = cat.name;
  syncAdminUI();

  // YouTube embed
  if (song.youtubeId) {
    $('#detailYtWrap').hidden = false;
    $('#detailYtEmpty').hidden = true;
    const autoParam = autoplayVideo ? '&autoplay=1' : '';
    $('#detailYtIframe').src = `https://www.youtube.com/embed/${song.youtubeId}?rel=0&playsinline=1${autoParam}`;
    $('#detailOpenYtLink').href = song.youtubeUrl || `https://www.youtube.com/watch?v=${song.youtubeId}`;
    $('#detailOpenYtLink').hidden = false;
  } else {
    $('#detailYtWrap').hidden = true;
    $('#detailYtEmpty').hidden = false;
    $('#detailYtIframe').src = '';
    $('#detailOpenYtLink').hidden = true;
  }

  // Backing Track MP3
  const backing = hasBackingTrack(song);
  const driveWrap = $('#detailDriveAudioWrap');
  const driveIframe = $('#detailDriveAudioIframe');
  if (driveWrap && driveIframe) {
    driveWrap.hidden = true;
    driveIframe.src = '';
  }

  if (backing) {
    $('#detailAudioEmpty').hidden = true;
    $('#detailAudioActions').hidden = false;
    $('#detailAudioControls').hidden = false;
    const resolved = await resolveSongAudioSource(song);
    if (resolved) {
      $('#detailAudioName').textContent = resolved.label;
      $('#detailAudioDownload').href = resolved.src;
      $('#detailAudioDownload').download = song.audioFileName || `${slugify(song.title)}-vokalsiz.mp3`;
      $('#detailAudioDownload').hidden = false;
      if (resolved.previewUrl && driveWrap && driveIframe) {
        driveWrap.hidden = false;
        driveIframe.src = resolved.previewUrl;
      }
    } else {
      $('#detailAudioName').textContent = 'Yerel dosya bu tarayıcıda bulunamadı.';
      $('#detailAudioDownload').hidden = true;
    }
  } else {
    $('#detailAudioName').textContent = 'Vokalsiz MP3 eklenmemiş';
    $('#detailAudioActions').hidden = true;
    $('#detailAudioControls').hidden = true;
    $('#detailAudioEmpty').hidden = false;
  }

  openModal('detailModal');
  updatePlaybackUI();
  if (focusNotes) {
    setTimeout(() => {
      const notesEl = $('#detailNotesInput');
      notesEl.focus();
      notesEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 80);
  }
}

/* In-App YouTube Search Modal */
const YT_SEARCH_APIS = [
  (q) => `https://api.piped.private.coffee/search?q=${encodeURIComponent(q)}&filter=videos`,
  (q) => `https://pipedapi.kavin.rocks/search?q=${encodeURIComponent(q)}&filter=videos`,
];

let lastYtSearchResults = [];

function openYtSearchModal(initialQuery = '') {
  if (!ui.isAdmin) {
    toast('Şarkı eklemek için yönetici girişi gerekir.');
    return;
  }
  if (initialQuery) {
    $('#ytSearchInput').value = initialQuery;
  }
  openModal('ytSearchModal');
  setTimeout(() => $('#ytSearchInput').focus(), 40);
}

async function runYouTubeSearch(query) {
  const resultsEl = $('#ytSearchResults');
  const submitBtn = $('#ytSearchSubmitBtn');
  submitBtn.textContent = 'Aranıyor...';
  submitBtn.disabled = true;
  resultsEl.innerHTML = '<div class="yt-search-empty">YouTube sonuçları getiriliyor...</div>';

  try {
    let items = null;
    for (const makeUrl of YT_SEARCH_APIS) {
      try {
        const res = await fetch(makeUrl(query));
        if (!res.ok) continue;
        const json = await res.json();
        const raw = Array.isArray(json.items) ? json.items : Array.isArray(json) ? json : [];
        if (raw.length) {
          items = raw
            .map((it) => {
              const id = extractYouTubeId(it.url || it.videoId || '');
              if (!id) return null;
              return {
                id,
                url: `https://www.youtube.com/watch?v=${id}`,
                title: it.title || 'YouTube Videosu',
                channel: it.uploaderName || it.author || '',
                duration: Number(it.duration || it.lengthSeconds || 0),
              };
            })
            .filter(Boolean)
            .slice(0, 12);
          break;
        }
      } catch {
        // try next endpoint
      }
    }

    if (!items || !items.length) {
      const ytUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
      resultsEl.innerHTML = `<div class="yt-search-empty">
        Sonuç alınamadı. <a class="yt-link-chip" href="${escapeHtml(ytUrl)}" target="_blank" rel="noopener noreferrer">YouTube’da aç ↗</a> linki kopyalayıp sayfaya <strong>Cmd+V</strong> ile yapıştırabilirsin.
      </div>`;
      return;
    }

    lastYtSearchResults = items;
    resultsEl.innerHTML = items
      .map(
        (item, idx) => `
        <div class="yt-result-row">
          <div class="yt-result-thumb-wrap">
            <img class="yt-result-thumb" src="${escapeHtml(ytThumb(item.id))}" alt="" loading="lazy" />
            ${item.duration > 0 ? `<span class="yt-result-dur">${escapeHtml(formatTime(item.duration))}</span>` : ''}
          </div>
          <div class="yt-result-meta">
            <div class="yt-result-title">${escapeHtml(item.title)}</div>
            <div class="yt-result-channel">${escapeHtml(item.channel || 'YouTube')}</div>
          </div>
          <div class="yt-result-actions">
            <a class="btn btn-ghost btn-sm" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Aç ↗</a>
            <button type="button" class="btn btn-primary btn-sm" data-pick-yt="${idx}">Seç &amp; Ekle</button>
          </div>
        </div>`
      )
      .join('');
  } finally {
    submitBtn.textContent = 'Ara';
    submitBtn.disabled = false;
  }
}

/* Share Modal */
function openShareModal() {
  const apiUrl = getDriveApiUrl();
  const input = $('#driveApiUrlInput');
  const badge = $('#driveStatusBadge');
  if (input) input.value = apiUrl;
  if (badge) badge.textContent = apiUrl ? 'DRİVE BAĞLI' : 'YEREL';
  openModal('shareModal');
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg);
  } catch {
    prompt('Kopyalamak için Ctrl+C / Cmd+C yapın:', text);
  }
}

/* =========================================================
   Event Bindings
   ========================================================= */
function bindEvents() {
  $('#adminAuthBtn').addEventListener('click', () => {
    if (ui.isAdmin) {
      ui.isAdmin = false;
      setAdminActive(false);
      renderAll();
      toast('Yönetici modundan çıkıldı.');
    } else {
      $('#adminPasswordInput').value = '';
      openModal('adminLoginModal');
      setTimeout(() => $('#adminPasswordInput').focus(), 40);
    }
  });

  $('#adminLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pass = $('#adminPasswordInput').value;
    const hash = await sha256Hex(pass);
    if (hash !== getAdminHash(state)) {
      toast('Şifre hatalı.');
      $('#adminPasswordInput').select();
      return;
    }
    ui.isAdmin = true;
    setAdminActive(true, $('#adminRememberCheckbox').checked, hash);
    closeModal('adminLoginModal');
    renderAll();
    toast('Yönetici girişi yapıldı.');
  });

  $('#driveConfigForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('#driveApiUrlInput').value.trim();
    if (!url) {
      setDriveApiUrl('');
      $('#driveStatusBadge').textContent = 'YEREL';
      toast('Google Drive bağlantısı kaldırıldı.');
      return;
    }
    setDriveApiUrl(url);
    $('#driveStatusBadge').textContent = 'KONTROL...';
    try {
      const ping = await driveApiGet('ping');
      if (!ping || !ping.ok) throw new Error('ping failed');
      $('#driveStatusBadge').textContent = 'DRİVE BAĞLI';
      const remote = await fetchDriveState();
      if (remote) {
        state = remote;
        saveLocalState(state);
        renderAll();
      }
      toast('Google Drive 404Songs klasörüne bağlandı.');
    } catch {
      $('#driveStatusBadge').textContent = 'HATA';
      toast('Web App URL’sine ulaşılamadı. Erişimi "Herkes" olarak dağıttığınızdan emin olun.');
    }
  });

  $('#driveBackupNowBtn').addEventListener('click', async () => {
    const passHash = getStoredSessionHash() || getAdminHash(state);
    try {
      setSyncStatus('syncing', 'Yedekleniyor...');
      const res = await driveApiPost({ action: 'backup', passHash });
      if (res && res.ok) {
        setSyncStatus('ok', 'Drive ✓');
        toast(`Yedek alındı: ${res.backup?.name || 'Drive/backups'}`);
      } else {
        setSyncStatus('error', 'Yedek hatası');
        toast(res?.error || 'Apps Script kodunu güncel sürümle yenilemeniz gerekiyor.');
      }
    } catch {
      setSyncStatus('error', 'Yedek hatası');
      toast('Yedek alınamadı. Bağlantıyı kontrol edin.');
    }
  });

  $('#driveReloadBtn').addEventListener('click', async () => {
    setSyncStatus('syncing', 'Yükleniyor...');
    const remote = await fetchDriveState();
    if (remote) {
      state = remote;
      saveLocalState(state);
      setSyncStatus('ok', 'Drive ✓');
      renderAll();
      toast('Drive’daki güncel liste yüklendi.');
    } else {
      setSyncStatus('error', 'Drive hatası');
      toast('Drive’dan veri okunamadı.');
    }
  });

  $('#driveListBackupsBtn').addEventListener('click', async () => {
    const listEl = $('#driveBackupsList');
    const passHash = getStoredSessionHash() || getAdminHash(state);
    listEl.hidden = false;
    listEl.innerHTML = '<li class="cat-item"><span class="cat-count mono">Yükleniyor...</span></li>';
    try {
      const res = await driveApiPost({ action: 'listBackups', passHash });
      if (!res || !res.ok) {
        listEl.innerHTML = '<li class="cat-item"><span class="cat-count mono">Yedek listesi alınamadı (Code.gs güncel mi?)</span></li>';
        return;
      }
      if (!res.backups.length) {
        listEl.innerHTML = '<li class="cat-item"><span class="cat-count mono">Henüz yedek dosyası yok.</span></li>';
        return;
      }
      listEl.innerHTML = res.backups
        .slice(0, 12)
        .map(
          (b) => `
          <li class="cat-item">
            <div class="cat-item-left" style="flex-direction:column;align-items:flex-start;gap:2px;">
              <span class="mono" style="font-size:12px;">${escapeHtml(b.name)}</span>
              <span class="cat-count mono">${new Date(b.createdAt).toLocaleString('tr-TR')}</span>
            </div>
            <button type="button" class="btn btn-dark btn-sm" data-restore-backup="${escapeHtml(b.id)}">Geri Yükle</button>
          </li>`
        )
        .join('');
    } catch {
      listEl.innerHTML = '<li class="cat-item"><span class="cat-count mono">Yedekler yüklenemedi.</span></li>';
    }
  });

  $('#driveBackupsList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-restore-backup]');
    if (!btn) return;
    if (!confirm('Seçili yedeği geri yüklemek istediğinize emin misiniz? Mevcut liste bu yedekle değiştirilecek.')) return;
    const passHash = getStoredSessionHash() || getAdminHash(state);
    try {
      setSyncStatus('syncing', 'Geri yükleniyor...');
      const res = await driveApiPost({
        action: 'restoreBackup',
        passHash,
        backupFileId: btn.dataset.restoreBackup,
      });
      if (res && res.ok && res.data) {
        state = {
          categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
          songs: res.data.songs || [],
          updatedAt: res.data.updatedAt || new Date().toISOString(),
        };
        saveLocalState(state);
        setSyncStatus('ok', 'Drive ✓');
        renderAll();
        toast('Yedek başarıyla geri yüklendi.');
      } else {
        setSyncStatus('error', 'Hata');
        toast(res?.error || 'Geri yüklenemedi.');
      }
    } catch {
      setSyncStatus('error', 'Hata');
      toast('Geri yükleme sırasında hata oluştu.');
    }
  });

  $('#changeAdminPassForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const next = $('#newAdminPassInput').value;
    if (next.length < 4) {
      toast('Şifre en az 4 karakter olmalı.');
      return;
    }
    const newHash = await sha256Hex(next);
    const oldHash = getStoredSessionHash() || getAdminHash(state);
    state.adminPassHash = newHash;
    setStoredSessionHash(newHash, true);
    if (getDriveApiUrl()) {
      try {
        await driveApiPost({ action: 'changePassword', passHash: oldHash, newPassHash: newHash });
      } catch (err) {
        console.warn('Drive şifre güncellenemedi:', err);
      }
    }
    persist();
    $('#newAdminPassInput').value = '';
    toast('Yönetici şifresi güncellendi.');
  });

  // Open modals
  ['#openAddSongBtn', '#emptyAddBtn'].forEach((sel) => {
    $(sel).addEventListener('click', () => {
      if (!ui.isAdmin) {
        toast('Bu işlem için yönetici girişi gerekir.');
        return;
      }
      openSongModal(null);
    });
  });
  $('#openShareBtn').addEventListener('click', openShareModal);
  $('#openYtSearchBtn').addEventListener('click', () => openYtSearchModal(''));
  $('#modalOpenYtSearchBtn').addEventListener('click', () => {
    const q = $('#songTitleInput').value.trim() || $('#songArtistInput').value.trim();
    openYtSearchModal(q);
  });

  $('#ytSearchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#ytSearchInput').value.trim();
    if (q) runYouTubeSearch(q);
  });

  $('#ytSearchResults').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-yt]');
    if (!btn) return;
    const item = lastYtSearchResults[Number(btn.dataset.pickYt)];
    if (!item) return;

    const { title, artist } = parseSongTitleAndArtist(item.title, item.channel);
    closeModal('ytSearchModal');
    if ($('#songModal').hidden) {
      openSongModal(null);
    }
    $('#songYoutubeInput').value = item.url;
    $('#songTitleInput').value = title;
    $('#songArtistInput').value = artist;
    lastFetchedYtId = item.id;
    showYtPreview(item.id, item.title, item.url);
    toast(artist ? `Seçildi: ${artist} — ${title}` : `Seçildi: ${title}`);
  });

  // Modal close buttons & backdrop click
  $$('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  $$('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  });

  // Search & View toggle
  $('#searchInput').addEventListener('input', (e) => {
    ui.searchQuery = e.target.value;
    renderAll();
  });
  $('#viewGridBtn').addEventListener('click', () => {
    ui.viewMode = 'grid';
    renderAll();
  });
  $('#viewListBtn').addEventListener('click', () => {
    ui.viewMode = 'list';
    renderAll();
  });

  // Category filter bar delegation
  $('#categoryFilterBar').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-cat]');
    if (!chip) return;
    ui.selectedCategory = chip.dataset.cat;
    renderAll();
  });

  // Song grid/list delegation
  $('#songsContainer').addEventListener('click', (e) => {
    const playBtn = e.target.closest('[data-play-id]');
    if (playBtn) {
      e.stopPropagation();
      togglePlaySong(playBtn.dataset.playId);
      return;
    }
    const deleteBtn = e.target.closest('[data-delete-id]');
    if (deleteBtn) {
      e.stopPropagation();
      deleteSongById(deleteBtn.dataset.deleteId);
      return;
    }
    const editBtn = e.target.closest('[data-edit-id]');
    if (editBtn) {
      e.stopPropagation();
      if (!ui.isAdmin) return;
      openSongModal(editBtn.dataset.editId);
      return;
    }
    const openNoteBtn = e.target.closest('[data-open-note]');
    if (openNoteBtn) {
      e.stopPropagation();
      openDetailModal(openNoteBtn.dataset.openNote, { focusNotes: true });
      return;
    }
    const playVideoBtn = e.target.closest('[data-open-detail-autoplay]');
    if (playVideoBtn) {
      e.stopPropagation();
      openDetailModal(playVideoBtn.dataset.openDetailAutoplay, { autoplayVideo: true });
      return;
    }
    const openDetail = e.target.closest('[data-open-detail]');
    if (openDetail) {
      const id = openDetail.dataset.openDetail;
      const isThumb = openDetail.classList.contains('song-thumb-wrap');
      openDetailModal(id, { autoplayVideo: isThumb });
    }
  });

  $('#songsContainer').addEventListener('change', (e) => {
    const select = e.target.closest('[data-quick-status]');
    if (!select) return;
    if (!ui.isAdmin) return;
    const song = state.songs.find((s) => s.id === select.dataset.quickStatus);
    if (!song) return;
    song.categoryId = select.value;
    persist();
    renderAll();
    toast(`"${song.title}" → ${getCategoryById(select.value).name}`);
  });

  // Song form events
  $('#songForm').addEventListener('submit', handleSaveSong);
  $('#deleteSongBtn').addEventListener('click', handleDeleteCurrentSong);
  $('#fetchYtMetaBtn').addEventListener('click', () => fetchYouTubeMetadata({ overwrite: true }));
  $('#songYoutubeInput').addEventListener('input', () => {
    const id = extractYouTubeId($('#songYoutubeInput').value);
    if (!id) {
      $('#ytPreview').hidden = true;
      lastFetchedYtId = null;
      return;
    }
    showYtPreview(id, $('#ytPreviewTitle').textContent || 'YouTube bağlantısını aç', `https://www.youtube.com/watch?v=${id}`);
    clearTimeout(ytFetchTimer);
    if (id !== lastFetchedYtId) {
      ytFetchTimer = setTimeout(() => {
        fetchYouTubeMetadata({ overwrite: !$('#songTitleInput').value.trim() && !$('#songArtistInput').value.trim() });
      }, 350);
    }
  });
  $('#songYoutubeInput').addEventListener('blur', () => {
    const id = extractYouTubeId($('#songYoutubeInput').value);
    if (id) {
      showYtPreview(id, $('#ytPreviewTitle').textContent || 'YouTube bağlantısını aç', `https://www.youtube.com/watch?v=${id}`);
    }
  });

  // MP3 file upload & drag-drop
  const dropzone = $('#mp3Dropzone');
  const fileInput = $('#songMp3FileInput');

  function setSelectedFile(file) {
    if (!file) return;
    ui.pendingMp3File = file;
    ui.pendingRemoveMp3 = false;
    $('#mp3AttachedRow').hidden = false;
    $('#mp3AttachedName').textContent = file.name;
    $('#mp3AttachedSize').textContent = formatBytes(file.size);
    $('#dropzoneTitle').textContent = 'Yeni MP3 seçildi (kaydedince saklanır)';
  }

  fileInput.addEventListener('change', (e) => {
    setSelectedFile(e.target.files?.[0]);
  });

  ['dragenter', 'dragover'].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
    });
  });
  dropzone.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) setSelectedFile(file);
  });

  $('#removeAttachedMp3Btn').addEventListener('click', () => {
    ui.pendingMp3File = null;
    ui.pendingRemoveMp3 = true;
    fileInput.value = '';
    $('#mp3AttachedRow').hidden = true;
    $('#dropzoneTitle').textContent = 'MP3 dosyası seçin veya sürükleyip bırakın';
  });

  // Detail modal events
  $('#detailCategorySelect').addEventListener('change', (e) => {
    if (!ui.isAdmin) return;
    const song = state.songs.find((s) => s.id === ui.activeDetailSongId);
    if (!song) return;
    song.categoryId = e.target.value;
    $('#detailCategoryReadonly').textContent = getCategoryById(song.categoryId).name;
    const cat = getCategoryById(song.categoryId);
    const badge = $('#detailCategoryBadge');
    badge.className = isDoneCategory(cat)
      ? 'status-badge is-done'
      : cat.kind === 'active'
      ? 'status-badge is-active'
      : 'status-badge is-review';
    badge.innerHTML = `<span class="dot"></span>${escapeHtml(cat.name)}`;
    persist();
    renderAll();
  });

  async function commitDetailNote({ showToast = false } = {}) {
    const song = state.songs.find((s) => s.id === ui.activeDetailSongId);
    if (!song) return;
    song.notes = $('#detailNotesInput').value;
    saveLocalState(state);
    renderAll();

    const statusEl = $('#detailNoteStatus');
    const saveBtn = $('#detailSaveNoteBtn');

    if (ui.isAdmin) {
      persist();
      statusEl.textContent = 'Kaydedildi ✓';
      if (showToast) toast('Not kaydedildi.');
      return;
    }

    if (!getDriveApiUrl()) {
      statusEl.textContent = 'Yerel kaydedildi ✓';
      if (showToast) toast('Not kaydedildi.');
      return;
    }

    statusEl.textContent = 'Kaydediliyor...';
    setSyncStatus('syncing', 'Not kaydediliyor...');
    if (showToast) saveBtn.disabled = true;
    try {
      const res = await driveApiPost({ action: 'saveNote', songId: song.id, notes: song.notes });
      if (res && res.ok) {
        statusEl.textContent = 'Drive’a kaydedildi ✓';
        setSyncStatus('ok', 'Drive ✓');
        if (showToast) toast('Not kaydedildi.');
      } else {
        statusEl.textContent = 'Yerel kaydedildi';
        setSyncStatus('error', 'Not kaydedilemedi');
        if (showToast) toast('Not bu cihaza kaydedildi (Drive için Code.gs güncellemesi gerekebilir).');
      }
    } catch {
      statusEl.textContent = 'Yerel kaydedildi';
      setSyncStatus('error', 'Not kaydedilemedi');
      if (showToast) toast('Not bu cihaza kaydedildi.');
    } finally {
      if (showToast) saveBtn.disabled = false;
    }
  }

  let noteSaveTimer = null;
  $('#detailNotesInput').addEventListener('input', () => {
    $('#detailNoteStatus').textContent = 'Kaydedilmemiş değişiklik...';
    clearTimeout(noteSaveTimer);
    noteSaveTimer = setTimeout(() => commitDetailNote({ showToast: false }), 900);
  });

  $('#detailSaveNoteBtn').addEventListener('click', () => {
    clearTimeout(noteSaveTimer);
    commitDetailNote({ showToast: true });
  });

  $('#detailAudioPlayBtn').addEventListener('click', () => {
    if (ui.activeDetailSongId) togglePlaySong(ui.activeDetailSongId);
  });

  $('#detailAddMp3Btn').addEventListener('click', () => {
    const id = ui.activeDetailSongId;
    closeModal('detailModal');
    if (id) openSongModal(id);
  });

  $('#detailDeleteBtn').addEventListener('click', () => {
    if (ui.activeDetailSongId) deleteSongById(ui.activeDetailSongId, 'detailModal');
  });

  $('#detailEditBtn').addEventListener('click', () => {
    const id = ui.activeDetailSongId;
    closeModal('detailModal');
    if (id) openSongModal(id);
  });

  // Share modal events
  $('#copyShareLinkBtn').addEventListener('click', () => {
    const base = window.location.href.split('#')[0];
    const url = base + encodeShareHash(state);
    copyText(url, 'Paylaşım linki kopyalandı.');
  });

  $('#exportJsonBtn').addEventListener('click', () => {
    const clean = {
      categories: state.categories,
      songs: state.songs,
      updatedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'songs.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('songs.json indirildi.');
  });

  $('#importJsonInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed.songs)) throw new Error('bad format');
      state = {
        categories: state.categories,
        songs: parsed.songs,
        updatedAt: new Date().toISOString(),
      };
      persist();
      renderAll();
      toast(`${parsed.songs.length} şarkı içe aktarıldı.`);
    } catch {
      toast('Geçersiz JSON dosyası.');
    }
    e.target.value = '';
  });

  // Audio player events
  $('#miniPlayBtn').addEventListener('click', () => {
    if (ui.playingSongId) togglePlaySong(ui.playingSongId);
  });

  $('#miniSpeed').addEventListener('change', (e) => {
    audioEl.playbackRate = Number(e.target.value) || 1;
  });

  $('#miniLoopBtn').addEventListener('click', (e) => {
    audioEl.loop = !audioEl.loop;
    e.currentTarget.classList.toggle('active', audioEl.loop);
  });

  $('#miniCloseBtn').addEventListener('click', () => {
    audioEl.pause();
    audioEl.removeAttribute('src');
    ui.playingSongId = null;
    $('#miniPlayer').hidden = true;
    updatePlaybackUI();
  });

  const handleSeek = (val) => {
    if (!Number.isFinite(audioEl.duration) || audioEl.duration <= 0) return;
    audioEl.currentTime = (Number(val) / 100) * audioEl.duration;
  };
  $('#miniSeek').addEventListener('input', (e) => handleSeek(e.target.value));
  $('#detailAudioSeek').addEventListener('input', (e) => handleSeek(e.target.value));

  audioEl.addEventListener('timeupdate', () => {
    const pct = audioEl.duration ? (audioEl.currentTime / audioEl.duration) * 100 : 0;
    $('#miniSeek').value = pct;
    $('#miniCurrent').textContent = formatTime(audioEl.currentTime);
    $('#miniDuration').textContent = formatTime(audioEl.duration);

    if (ui.activeDetailSongId && ui.activeDetailSongId === ui.playingSongId) {
      $('#detailAudioSeek').value = pct;
      $('#detailAudioCurrent').textContent = formatTime(audioEl.currentTime);
      $('#detailAudioDuration').textContent = formatTime(audioEl.duration);
    }
  });

  audioEl.addEventListener('play', updatePlaybackUI);
  audioEl.addEventListener('pause', updatePlaybackUI);
  audioEl.addEventListener('ended', updatePlaybackUI);

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (e.key === 'Escape') {
      $$('.modal-backdrop').forEach((m) => {
        if (!m.hidden) closeModal(m.id);
      });
    } else if (e.key === '/' && !typing) {
      e.preventDefault();
      $('#searchInput').focus();
    } else if (e.code === 'Space' && !typing && ui.playingSongId) {
      e.preventDefault();
      togglePlaySong(ui.playingSongId);
    }
  });

  // Global paste: pasting a YouTube URL anywhere opens Add Song modal pre-filled
  document.addEventListener('paste', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) {
      return;
    }
    const text = e.clipboardData?.getData('text')?.trim() || '';
    const ytId = extractYouTubeId(text);
    if (!ytId) return;

    e.preventDefault();
    if (!ui.isAdmin) {
      toast('Şarkı eklemek için yönetici girişi yapın.');
      $('#adminPasswordInput').value = '';
      openModal('adminLoginModal');
      setTimeout(() => $('#adminPasswordInput').focus(), 40);
      return;
    }

    openSongModal(null);
    $('#songYoutubeInput').value = text;
    lastFetchedYtId = null;
    fetchYouTubeMetadata({ overwrite: true });
  });
}

function syncRailButtons(mode) {
  $$('.rail-btn[data-rail]').forEach((btn) => {
    if (btn.dataset.rail === 'list') return;
    btn.classList.toggle('active', btn.dataset.rail === mode);
  });
}

/* =========================================================
   Init
   ========================================================= */
async function init() {
  bindEvents();

  // Check if opened via #share=... link
  const shared = decodeShareHash(window.location.hash);
  if (shared) {
    state = shared;
    persist();
    history.replaceState(null, '', window.location.pathname + window.location.search);
    toast('Paylaşılan repertuvar yüklendi.');
    renderAll();
    return;
  }

  if (getDriveApiUrl()) {
    setSyncStatus('syncing', 'Yükleniyor...');
    const remote = await fetchDriveState();
    if (remote) {
      state = remote;
      saveLocalState(state);
      setSyncStatus('ok', 'Drive ✓');
      renderAll();
      return;
    }
    setSyncStatus('error', 'Yerel');
  }

  const local = loadLocalState();
  if (local) {
    state = local;
  } else {
    state = await fetchSeedData();
    saveLocalState(state);
  }

  renderAll();
}

init();
