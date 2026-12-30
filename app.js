import {
  DEFAULT_CATEGORIES,
  createDefaultState,
  decodeShareHash,
  deleteAudioBlob,
  encodeShareHash,
  fetchSeedData,
  getAudioBlob,
  loadLocalState,
  saveAudioBlob,
  saveLocalState,
} from './storage.js';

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

function persist() {
  saveLocalState(state);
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
    return {
      src: song.audioUrl.trim(),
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
    toast('Bağlantı doğrudan oynatılamadı. Google Drive linki ise tarayıcıda açmayı deneyin.');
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
  $('#announcementStats').textContent = `${total} şarkı · ${backing} vokalsiz MP3`;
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
      return `<button type="button" class="filter-chip ${active ? 'active' : ''}" data-cat="${escapeHtml(cat.id)}" role="tab" aria-selected="${active}">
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
  const checks = Array.isArray(song.memberChecks) ? song.memberChecks : [false, false, false];
  const isPlaying = ui.playingSongId === song.id && !audioEl.paused;

  const badgeClass = done ? 'status-badge is-done' : activeCat ? 'status-badge is-active' : 'status-badge';

  return `
    <article class="song-card" data-song-id="${escapeHtml(song.id)}">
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

        <div class="member-pills" aria-label="Çalışma onayları">
          ${state.members
            .map(
              (name, idx) => `
              <button type="button" class="member-pill ${checks[idx] ? 'checked' : ''}" data-toggle-member="${escapeHtml(song.id)}" data-member-idx="${idx}" title="${escapeHtml(name)} çalıştı olarak işaretle">
                <span>${checks[idx] ? '✓' : '·'}</span>
                <span>${escapeHtml(name)}</span>
              </button>`
            )
            .join('')}
        </div>
      </div>

      <div class="song-card-footer">
        <select class="quick-status-select" data-quick-status="${escapeHtml(song.id)}" aria-label="Kategori değiştir">
          ${state.categories
            .map(
              (c) =>
                `<option value="${escapeHtml(c.id)}" ${c.id === song.categoryId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
            )
            .join('')}
        </select>

        <div class="card-action-group">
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
          <button type="button" class="icon-btn" data-edit-id="${escapeHtml(song.id)}" title="Düzenle" aria-label="Düzenle">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
          </button>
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
        <select class="quick-status-select" data-quick-status="${escapeHtml(song.id)}" aria-label="Kategori değiştir">
          ${state.categories
            .map(
              (c) =>
                `<option value="${escapeHtml(c.id)}" ${c.id === song.categoryId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
            )
            .join('')}
        </select>
      </div>
      <div class="list-specs">${song.bpm ? `${escapeHtml(song.bpm)} BPM` : '—'} ${song.key ? `· ${escapeHtml(song.key)}` : ''}</div>
      <div class="list-mp3">
        ${backing ? `<span class="backing-pill">MP3</span>` : `<span class="meta-tag">—</span>`}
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
        <button type="button" class="icon-btn" data-edit-id="${escapeHtml(song.id)}" title="Düzenle" aria-label="Düzenle">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        </button>
      </div>
    </div>
  `;
}

function renderAll() {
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
  const canonicalUrl = `https://www.youtube.com/watch?v=${id}`;
  showYtPreview(id, 'Başlık alınıyor...', canonicalUrl);
  const btn = $('#fetchYtMetaBtn');
  btn.textContent = 'Alınıyor...';
  btn.disabled = true;

  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
    const res = await fetch(oembedUrl);
    if (!res.ok) throw new Error('oembed fail');
    const data = await res.json();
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

  if (ui.pendingRemoveMp3 && audioBlobKey) {
    await deleteAudioBlob(audioBlobKey);
    const cached = objectUrlCache.get(audioBlobKey);
    if (cached) {
      URL.revokeObjectURL(cached);
      objectUrlCache.delete(audioBlobKey);
    }
    audioBlobKey = null;
    audioFileName = null;
    audioFileSize = null;
  }

  if (ui.pendingMp3File) {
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

  const songData = {
    id: existing ? existing.id : uid('song'),
    title,
    artist: $('#songArtistInput').value.trim(),
    categoryId: $('#songCategoryInput').value || state.categories[0]?.id,
    youtubeUrl: ytUrl || (ytId ? `https://www.youtube.com/watch?v=${ytId}` : ''),
    youtubeId: ytId || null,
    bpm: $('#songBpmInput').value ? Number($('#songBpmInput').value) : null,
    key: $('#songKeyInput').value.trim(),
    audioUrl,
    audioBlobKey,
    audioFileName: audioBlobKey ? audioFileName : audioUrl ? audioUrl.split('/').pop() : null,
    audioFileSize: audioBlobKey ? audioFileSize : null,
    notes: $('#songNotesInput').value.trim(),
    memberChecks: existing?.memberChecks || [false, false, false],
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

async function handleDeleteCurrentSong() {
  const id = $('#songIdInput').value;
  if (!id) return;
  const song = state.songs.find((s) => s.id === id);
  if (!song) return;
  if (!confirm(`"${song.title}" şarkısını silmek istediğinize emin misiniz?`)) return;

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
  closeModal('songModal');
  renderAll();
  toast('Şarkı silindi.');
}

/* Detail / Rehearsal Modal */
async function openDetailModal(songId) {
  const song = state.songs.find((s) => s.id === songId);
  if (!song) return;
  ui.activeDetailSongId = songId;

  const cat = getCategoryById(song.categoryId);
  const done = isDoneCategory(cat);

  const badge = $('#detailCategoryBadge');
  badge.className = done ? 'status-badge is-done' : cat.kind === 'active' ? 'status-badge is-active' : 'status-badge';
  badge.innerHTML = `<span class="dot"></span>${escapeHtml(cat.name)}`;

  $('#detailTitle').textContent = song.title;
  $('#detailArtist').textContent = song.artist || 'Sanatçı belirtilmedi';
  $('#detailBpm').textContent = song.bpm ? `${song.bpm}` : '—';
  $('#detailKey').textContent = song.key || '—';
  $('#detailNotesInput').value = song.notes || '';

  renderCategoryOptions($('#detailCategorySelect'), song.categoryId);

  // YouTube embed
  if (song.youtubeId) {
    $('#detailYtWrap').hidden = false;
    $('#detailYtEmpty').hidden = true;
    $('#detailYtIframe').src = `https://www.youtube.com/embed/${song.youtubeId}?rel=0`;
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

  renderDetailMemberChecks(song);
  openModal('detailModal');
  updatePlaybackUI();
}

function renderDetailMemberChecks(song) {
  const checks = Array.isArray(song.memberChecks) ? song.memberChecks : [false, false, false];
  $('#detailMemberChecks').innerHTML = state.members
    .map(
      (name, idx) => `
      <button type="button" class="member-check-btn ${checks[idx] ? 'checked' : ''}" data-detail-member="${idx}">
        <span>${escapeHtml(name)}</span>
        <span class="member-check-state">${checks[idx] ? 'HAZIR ✓' : 'BEKLİYOR'}</span>
      </button>`
    )
    .join('');
}

/* Category Manager Modal */
function openCategoryModal() {
  renderCategoryManageList();
  openModal('categoryModal');
}

function renderCategoryManageList() {
  const counts = new Map();
  state.songs.forEach((s) => counts.set(s.categoryId, (counts.get(s.categoryId) || 0) + 1));

  $('#categoryManageList').innerHTML = state.categories
    .map(
      (cat) => `
      <li class="cat-item" data-cat-item="${escapeHtml(cat.id)}">
        <div class="cat-item-left">
          <span class="live-dot" style="opacity:${isDoneCategory(cat) ? 1 : 0.25}"></span>
          <input type="text" class="cat-name-input" value="${escapeHtml(cat.name)}" data-rename-cat="${escapeHtml(cat.id)}" aria-label="Kategori adı" />
        </div>
        <span class="cat-count mono">${counts.get(cat.id) || 0} şarkı</span>
        <button type="button" class="icon-btn" data-delete-cat="${escapeHtml(cat.id)}" title="Kategoriyi sil" aria-label="Kategoriyi sil">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </li>`
    )
    .join('');
}

/* Share Modal */
function openShareModal() {
  $('#memberName0').value = state.members[0] || 'Ben';
  $('#memberName1').value = state.members[1] || 'Öğrenci 1';
  $('#memberName2').value = state.members[2] || 'Öğrenci 2';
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
  // Top nav
  $$('.topbar-nav [data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.topbar-nav [data-nav]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const nav = btn.dataset.nav;
      if (nav === 'backing') {
        ui.railMode = 'backing';
        syncRailButtons('backing');
      } else {
        ui.railMode = 'all';
        syncRailButtons('all');
      }
      renderAll();
      $('#board').scrollIntoView({ behavior: 'smooth' });
    });
  });

  // Open modals
  ['#openAddSongBtn', '#heroAddSongBtn', '#emptyAddBtn'].forEach((sel) => {
    $(sel).addEventListener('click', () => openSongModal(null));
  });
  ['#openCategoriesNavBtn', '#heroManageCatsBtn', '#inlineAddCatBtn', '#railAddCatBtn'].forEach((sel) => {
    $(sel).addEventListener('click', openCategoryModal);
  });
  ['#openShareBtn', '#openShareTopBtn', '#footerShareBtn'].forEach((sel) => {
    $(sel).addEventListener('click', openShareModal);
  });

  // Clear samples button
  $('#footerClearSamplesBtn').addEventListener('click', () => {
    if (!state.songs.length) {
      toast('Liste zaten boş.');
      return;
    }
    if (!confirm('Listedeki tüm örnek/mevcut şarkıları temizlemek istiyor musunuz?')) return;
    state.songs = [];
    persist();
    renderAll();
    toast('Liste temizlendi. Kendi şarkılarınızı ekleyebilirsiniz.');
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

  // Side rail
  $$('.rail-btn[data-rail]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.rail;
      if (mode === 'list') {
        ui.viewMode = ui.viewMode === 'list' ? 'grid' : 'list';
      } else {
        ui.railMode = ui.railMode === mode ? 'all' : mode;
      }
      syncRailButtons(ui.railMode);
      renderAll();
    });
  });

  $('#resetModeFilterBtn').addEventListener('click', () => {
    ui.railMode = 'all';
    syncRailButtons('all');
    renderAll();
  });

  // Search & Sort & View toggle
  $('#searchInput').addEventListener('input', (e) => {
    ui.searchQuery = e.target.value;
    renderAll();
  });
  $('#sortSelect').addEventListener('change', (e) => {
    ui.sortBy = e.target.value;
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
    const editBtn = e.target.closest('[data-edit-id]');
    if (editBtn) {
      e.stopPropagation();
      openSongModal(editBtn.dataset.editId);
      return;
    }
    const memberBtn = e.target.closest('[data-toggle-member]');
    if (memberBtn) {
      e.stopPropagation();
      const song = state.songs.find((s) => s.id === memberBtn.dataset.toggleMember);
      if (!song) return;
      if (!Array.isArray(song.memberChecks)) song.memberChecks = [false, false, false];
      const idx = Number(memberBtn.dataset.memberIdx);
      song.memberChecks[idx] = !song.memberChecks[idx];
      persist();
      renderAll();
      return;
    }
    const openDetail = e.target.closest('[data-open-detail]');
    if (openDetail) {
      openDetailModal(openDetail.dataset.openDetail);
    }
  });

  $('#songsContainer').addEventListener('change', (e) => {
    const select = e.target.closest('[data-quick-status]');
    if (!select) return;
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
    const song = state.songs.find((s) => s.id === ui.activeDetailSongId);
    if (!song) return;
    song.categoryId = e.target.value;
    const cat = getCategoryById(song.categoryId);
    const badge = $('#detailCategoryBadge');
    badge.className = isDoneCategory(cat)
      ? 'status-badge is-done'
      : cat.kind === 'active'
      ? 'status-badge is-active'
      : 'status-badge';
    badge.innerHTML = `<span class="dot"></span>${escapeHtml(cat.name)}`;
    persist();
    renderAll();
  });

  $('#detailNotesInput').addEventListener('input', (e) => {
    const song = state.songs.find((s) => s.id === ui.activeDetailSongId);
    if (!song) return;
    song.notes = e.target.value;
    persist();
  });

  $('#detailMemberChecks').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-detail-member]');
    if (!btn) return;
    const song = state.songs.find((s) => s.id === ui.activeDetailSongId);
    if (!song) return;
    if (!Array.isArray(song.memberChecks)) song.memberChecks = [false, false, false];
    const idx = Number(btn.dataset.detailMember);
    song.memberChecks[idx] = !song.memberChecks[idx];
    persist();
    renderDetailMemberChecks(song);
    renderAll();
  });

  $('#detailAudioPlayBtn').addEventListener('click', () => {
    if (ui.activeDetailSongId) togglePlaySong(ui.activeDetailSongId);
  });

  $('#detailAddMp3Btn').addEventListener('click', () => {
    const id = ui.activeDetailSongId;
    closeModal('detailModal');
    if (id) openSongModal(id);
  });

  $('#detailEditBtn').addEventListener('click', () => {
    const id = ui.activeDetailSongId;
    closeModal('detailModal');
    if (id) openSongModal(id);
  });

  // Category modal events
  $('#addCategoryForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('#newCategoryInput').value.trim();
    if (!name) return;
    let id = slugify(name);
    if (state.categories.some((c) => c.id === id)) {
      id = `${id}-${Date.now().toString(36).slice(-3)}`;
    }
    state.categories.push({ id, name, kind: /tamam|hazır|hazir|bitti/i.test(name) ? 'done' : 'custom' });
    $('#newCategoryInput').value = '';
    persist();
    renderCategoryManageList();
    renderAll();
    toast(`"${name}" kategorisi eklendi.`);
  });

  $('#categoryManageList').addEventListener('change', (e) => {
    const input = e.target.closest('[data-rename-cat]');
    if (!input) return;
    const cat = state.categories.find((c) => c.id === input.dataset.renameCat);
    if (!cat) return;
    const val = input.value.trim();
    if (!val) {
      input.value = cat.name;
      return;
    }
    cat.name = val;
    persist();
    renderAll();
    toast('Kategori güncellendi.');
  });

  $('#categoryManageList').addEventListener('click', (e) => {
    const delBtn = e.target.closest('[data-delete-cat]');
    if (!delBtn) return;
    if (state.categories.length <= 1) {
      toast('En az bir kategori kalmalıdır.');
      return;
    }
    const id = delBtn.dataset.deleteCat;
    const fallback = state.categories.find((c) => c.id !== id);
    const affected = state.songs.filter((s) => s.categoryId === id).length;
    if (affected && !confirm(`Bu kategoride ${affected} şarkı var. Silinirse "${fallback.name}" kategorisine taşınacak.`)) {
      return;
    }
    state.songs.forEach((s) => {
      if (s.categoryId === id) s.categoryId = fallback.id;
    });
    state.categories = state.categories.filter((c) => c.id !== id);
    if (ui.selectedCategory === id) ui.selectedCategory = 'all';
    persist();
    renderCategoryManageList();
    renderAll();
    toast('Kategori silindi.');
  });

  // Share modal events
  $('#saveMembersBtn').addEventListener('click', () => {
    state.members = [
      $('#memberName0').value.trim() || 'Ben',
      $('#memberName1').value.trim() || 'Öğrenci 1',
      $('#memberName2').value.trim() || 'Öğrenci 2',
    ];
    persist();
    renderAll();
    toast('Grup üyesi isimleri güncellendi.');
  });

  $('#copyShareLinkBtn').addEventListener('click', () => {
    const base = window.location.href.split('#')[0];
    const url = base + encodeShareHash(state);
    copyText(url, 'Paylaşım linki kopyalandı.');
  });

  $('#exportJsonBtn').addEventListener('click', () => {
    const clean = {
      categories: state.categories,
      members: state.members,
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
        categories:
          Array.isArray(parsed.categories) && parsed.categories.length
            ? parsed.categories
            : state.categories,
        members:
          Array.isArray(parsed.members) && parsed.members.length === 3
            ? parsed.members
            : state.members,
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

  const local = loadLocalState();
  if (local) {
    state = local;
  } else {
    state = await fetchSeedData();
    persist();
  }

  renderAll();
}

init();
