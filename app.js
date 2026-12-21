const BASE = 'music/';
const audio = document.getElementById('audio');
const statusEl = document.getElementById('status');
const trackListEl = document.getElementById('track-list');
const emptyLibraryEl = document.getElementById('empty-library');
const recsEl = document.getElementById('recommendations');
const recListEl = document.getElementById('rec-list');
const playerEl = document.getElementById('player');
const npTitle = document.getElementById('np-title');
const npArtist = document.getElementById('np-artist');
const coverEl = document.getElementById('cover');
const progress = document.getElementById('progress');
const timeCurrent = document.getElementById('time-current');
const timeTotal = document.getElementById('time-total');
const playPauseBtn = document.getElementById('play-pause');
const prevBtn = document.getElementById('prev');
const nextBtn = document.getElementById('next');
const shuffleBtn = document.getElementById('shuffle');
const repeatBtn = document.getElementById('repeat');
const searchInput = document.getElementById('search');
const tabs = document.querySelectorAll('.tab');
const sleepBtn = document.getElementById('sleep-btn');
const sleepInfo = document.getElementById('sleep-info');
const addSection = document.getElementById('add-section');
const addBtn = document.getElementById('add-btn');
const addInput = document.getElementById('add-input');
const addedList = document.getElementById('added-list');

const LS = {
  library: 'mp_library',
  history: 'mp_history',
  current: 'mp_current',
  position: 'mp_position',
  shuffle: 'mp_shuffle',
  repeat: 'mp_repeat',
};

let tracks = [];
let queue = [];
let queuePos = -1;
let currentIndex = -1;
let currentTab = 'all';
let library = loadSet(LS.library);
let history = loadArray(LS.history);
let shuffle = localStorage.getItem(LS.shuffle) === '1';
let repeatMode = localStorage.getItem(LS.repeat) || 'off';
let sleepTimer = null;
let sleepAt = 0;
let sleepInterval = null;
let searchDebounce = null;
let userTracks = [];
let userTracksMeta = [];

// ---------- storage ----------
function loadSet(key) {
  try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); }
  catch { return new Set(); }
}
function saveSet(key, set) { localStorage.setItem(key, JSON.stringify([...set])); }
function loadArray(key) {
  try { return JSON.parse(localStorage.getItem(key) || '[]'); }
  catch { return []; }
}
function saveArray(key, arr) { localStorage.setItem(key, JSON.stringify(arr)); }

// ---------- утилиты ----------
function formatTime(sec) {
  if (!isFinite(sec)) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}
function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}
function trackKey(t) { return t.url; }
function findTrackIndexByKey(key) { return tracks.findIndex(t => trackKey(t) === key); }

// ---------- IndexedDB ----------
const IDB_NAME = 'mp_user_tracks';
const IDB_STORE = 'tracks';

function openIDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAll() {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbAdd(record) {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const req = tx.objectStore(IDB_STORE).add(record);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(id) {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const req = tx.objectStore(IDB_STORE).delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ---------- загрузка ----------
async function loadPlaylist() {
  try {
    const res = await fetch(BASE + 'playlist.json');
    if (!res.ok) throw new Error('playlist.json не найден');
    const list = await res.json();
    tracks = list.map(item => ({
      title: item.title || item.file,
      artist: item.artist || 'Неизвестный',
      album: item.album || '',
      url: BASE + item.file,
      duration: 0,
      cover: null,
    }));
    render();
    measureDurations();
    readTags();
    await loadUserTracks();
    restoreState();
  } catch (err) {
    statusEl.textContent = 'Не удалось загрузить список: ' + err.message;
  }
}

function measureDurations() {
  tracks.forEach(t => {
    if (t.duration) return;
    const p = new Audio();
    p.preload = 'metadata';
    p.src = t.url;
    p.addEventListener('loadedmetadata', () => {
      t.duration = p.duration || 0;
      render();
    }, { once: true });
  });
}

// ---------- теги ----------
function readTags() {
  if (typeof jsmediatags === 'undefined') return;
  tracks.forEach(t => {
    if (t._tagsRead) return;
    t._tagsRead = true;
    jsmediatags.read(t.url, {
      onSuccess: (tag) => {
        const tags = tag.tags || {};
        if (tags.title) t.title = tags.title;
        if (tags.artist) t.artist = tags.artist;
        if (tags.album) t.album = tags.album;
        if (tags.picture) {
          const { data, format } = tags.picture;
          const bytes = new Uint8Array(data);
          const blob = new Blob([bytes], { type: format });
          t.cover = URL.createObjectURL(blob);
        }
        render();
        if (currentIndex >= 0 && tracks[currentIndex] === t) updateNowPlayingUI();
      },
      onError: () => {},
    });
  });
}

// ---------- пользовательские треки ----------
async function loadUserTracks() {
  userTracks = await idbGetAll();
  userTracksMeta = [];

  for (const rec of userTracks) {
    const url = URL.createObjectURL(rec.blob);
    userTracksMeta.push({
      id: rec.id,
      title: rec.title,
      artist: rec.artist,
      album: rec.album || '',
      duration: rec.duration || 0,
      url,
      cover: rec.cover || null,
      isUser: true,
    });
  }

  const base = tracks.filter(t => !t.isUser);
  tracks = [...base, ...userTracksMeta];

  renderAddedList();
  render();
  measureDurations();
  readTags();
}

function renderAddedList() {
  if (userTracks.length === 0) {
    addedList.innerHTML = '';
    return;
  }
  addedList.innerHTML = '';
  userTracks.forEach(rec => {
    const li = document.createElement('li');
    li.innerHTML = `
      <span class="added-name">${escapeHtml(rec.title)} — ${escapeHtml(rec.artist)}</span>
      <button class="added-remove" aria-label="Удалить">✕</button>
    `;
    li.querySelector('.added-remove').addEventListener('click', async () => {
      await idbDelete(rec.id);
      const meta = userTracksMeta.find(m => m.id === rec.id);
      if (meta) {
        library.delete(meta.url);
        saveSet(LS.library, library);
        history = history.filter(k => k !== meta.url);
        saveArray(LS.history, history);
      }
      await loadUserTracks();
    });
    addedList.appendChild(li);
  });
}

function parseName(filename) {
  const name = filename.replace(/\.[^.]+$/, '');
  const parts = name.split(' - ');
  if (parts.length >= 2) {
    return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  }
  return { artist: 'Неизвестный', title: name.trim() };
}

function getDurationFromBlob(blob) {
  return new Promise(resolve => {
    const a = new Audio();
    a.preload = 'metadata';
    a.src = URL.createObjectURL(blob);
    a.addEventListener('loadedmetadata', () => {
      URL.revokeObjectURL(a.src);
      resolve(a.duration || 0);
    }, { once: true });
    a.addEventListener('error', () => resolve(0), { once: true });
  });
}

addBtn.addEventListener('click', () => addInput.click());

addInput.addEventListener('change', async (e) => {
  const files = [...e.target.files].filter(f =>
    f.type.startsWith('audio/') ||
    /\.(mp3|flac|ogg|wav|m4a|aac|opus)$/i.test(f.name)
  );
  if (files.length === 0) return;

  addBtn.disabled = true;
  addBtn.textContent = 'Сохранение...';

  for (const file of files) {
    const { title, artist } = parseName(file.name);
    const duration = await getDurationFromBlob(file);
    await idbAdd({
      title,
      artist,
      album: '',
      duration,
      blob: file,
      fileName: file.name,
      addedAt: Date.now(),
    });
  }

  addBtn.disabled = false;
  addBtn.textContent = 'Выбрать MP3';
  addInput.value = '';
  await loadUserTracks();
});

// ---------- состояние ----------
function restoreState() {
  const savedKey = localStorage.getItem(LS.current);
  if (savedKey) {
    const idx = findTrackIndexByKey(savedKey);
    if (idx >= 0) {
      currentIndex = idx;
      setNowPlayingUI(tracks[idx]);
      const pos = parseFloat(localStorage.getItem(LS.position) || '0');
      if (pos > 0) {
        audio.addEventListener('loadedmetadata', () => {
          audio.currentTime = pos;
        }, { once: true });
      }
      audio.src = tracks[idx].url;
    }
  }
  if (shuffle) shuffleBtn.classList.add('active');
  updateRepeatBtn();
  render();
}

function saveCurrentState() {
  if (currentIndex >= 0) {
    localStorage.setItem(LS.current, trackKey(tracks[currentIndex]));
    localStorage.setItem(LS.position, String(audio.currentTime || 0));
  }
}

// ---------- видимый список ----------
function getVisibleTracks() {
  let list = tracks;
  if (currentTab === 'library') list = list.filter(t => library.has(trackKey(t)));
  if (currentTab === 'recent') {
    const ordered = [...history].reverse()
      .map(k => tracks.find(t => trackKey(t) === k))
      .filter(Boolean);
    list = ordered;
  }
  const q = searchInput.value.trim().toLowerCase();
  if (q) {
    list = list.filter(t =>
      t.title.toLowerCase().includes(q) ||
      t.artist.toLowerCase().includes(q) ||
      (t.album || '').toLowerCase().includes(q)
    );
  }
  return list;
}

// ---------- рендер ----------
function render() {
  renderTracks();
  renderRecommendations();
}

function renderTracks() {
  if (currentTab === 'add') {
    addSection.hidden = false;
    trackListEl.hidden = true;
    recsEl.hidden = true;
    emptyLibraryEl.hidden = true;
    statusEl.hidden = true;
    return;
  }
  addSection.hidden = true;

  const list = getVisibleTracks();

  if (tracks.length === 0) {
    statusEl.textContent = 'Список пуст';
    statusEl.hidden = false;
    trackListEl.hidden = true;
    emptyLibraryEl.hidden = true;
    return;
  }
  statusEl.hidden = true;

  if (currentTab === 'library' && library.size === 0) {
    trackListEl.hidden = true;
    emptyLibraryEl.hidden = false;
    emptyLibraryEl.textContent = 'В библиотеке пока пусто. Нажми ☆ у трека.';
    return;
  }
  if (currentTab === 'recent' && history.length === 0) {
    trackListEl.hidden = true;
    emptyLibraryEl.hidden = false;
    emptyLibraryEl.textContent = 'Ты ещё ничего не слушал.';
    return;
  }

  emptyLibraryEl.hidden = true;

  if (list.length === 0) {
    trackListEl.hidden = false;
    trackListEl.innerHTML = '<li style="justify-content:center;color:var(--text-dim);border:none;">Ничего не найдено</li>';
    return;
  }

  trackListEl.hidden = false;
  trackListEl.innerHTML = '';
  list.forEach(track => {
    const realIndex = tracks.indexOf(track);
    trackListEl.appendChild(buildTrackItem(track, realIndex));
  });
}

function buildTrackItem(track, realIndex) {
  const li = document.createElement('li');
  if (realIndex === currentIndex) li.classList.add('playing');

  const key = trackKey(track);
  const isSaved = library.has(key);

  const cover = document.createElement('div');
  cover.className = 'track-cover';
  if (track.cover) cover.style.backgroundImage = `url(${track.cover})`;
  else cover.textContent = '♪';

  const info = document.createElement('div');
  info.className = 'track-info';
  info.innerHTML = `
    <div class="track-title">${escapeHtml(track.title)}</div>
    <div class="track-artist">${escapeHtml(track.artist)}</div>
  `;
  info.addEventListener('click', () => playFromVisible(track));

  const duration = document.createElement('span');
  duration.className = 'track-duration';
  duration.textContent = track.duration ? formatTime(track.duration) : '';

  const saveBtn = document.createElement('button');
  saveBtn.className = 'track-save' + (isSaved ? ' saved' : '');
  saveBtn.setAttribute('aria-label', isSaved ? 'Убрать из библиотеки' : 'Добавить в библиотеку');
  saveBtn.textContent = isSaved ? '★' : '☆';
  saveBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSave(track);
  });

  li.appendChild(cover);
  li.appendChild(info);
  li.appendChild(duration);
  li.appendChild(saveBtn);
  return li;
}

function toggleSave(track) {
  const key = trackKey(track);
  if (library.has(key)) library.delete(key);
  else library.add(key);
  saveSet(LS.library, library);
  render();
}

// ---------- рекомендации ----------
function renderRecommendations() {
  if (currentTab === 'add' || history.length === 0 || tracks.length < 2) {
    recsEl.hidden = true;
    return;
  }
  const lastKey = history[history.length - 1];
  const last = tracks.find(t => trackKey(t) === lastKey);
  if (!last) { recsEl.hidden = true; return; }

  const words = last.artist !== 'Неизвестный'
    ? last.artist.toLowerCase().split(/\s+/).filter(w => w.length > 2)
    : last.title.toLowerCase().split(/\s+/).filter(w => w.length > 3);

  const scored = tracks
    .filter(t => trackKey(t) !== lastKey)
    .map(t => {
      let score = 0;
      const hay = (t.title + ' ' + t.artist + ' ' + (t.album || '')).toLowerCase();
      words.forEach(w => { if (hay.includes(w)) score += 1; });
      return { t, score };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  if (scored.length === 0) { recsEl.hidden = true; return; }

  recsEl.hidden = false;
  recListEl.innerHTML = '';
  scored.forEach(({ t }) => {
    recListEl.appendChild(buildTrackItem(t, tracks.indexOf(t)));
  });
}

// ---------- очередь ----------
function buildQueue(visibleTracks, startTrack) {
  queue = visibleTracks.map(t => tracks.indexOf(t));
  queuePos = queue.indexOf(tracks.indexOf(startTrack));
  if (shuffle) shuffleQueueKeepStart(queuePos);
}

function shuffleQueueKeepStart(startPos) {
  const start = queue[startPos];
  const rest = queue.filter((_, i) => i !== startPos);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  queue = [start, ...rest];
  queuePos = 0;
}

function playFromVisible(track) {
  const visible = getVisibleTracks();
  buildQueue(visible, track);
  playQueuePos(queuePos);
}

function playQueuePos(pos) {
  if (pos < 0 || pos >= queue.length) return;
  queuePos = pos;
  currentIndex = queue[pos];
  playCurrent();
}

function playCurrent() {
  const track = tracks[currentIndex];
  if (!track) return;
  audio.src = track.url;
  audio.play().catch(err => {
    console.warn('Ошибка:', err);
    setTimeout(() => nextTrack(), 800);
  });
  setNowPlayingUI(track);
  addToHistory(track);
  render();
  updateMediaSession(track);
}

function setNowPlayingUI(track) {
  playerEl.hidden = false;
  npTitle.textContent = track.title;
  npArtist.textContent = track.artist;
  if (track.cover) coverEl.style.backgroundImage = `url(${track.cover})`;
  else { coverEl.style.backgroundImage = ''; coverEl.textContent = '♪'; }
}
function updateNowPlayingUI() {
  if (currentIndex >= 0) setNowPlayingUI(tracks[currentIndex]);
}

function addToHistory(track) {
  const key = trackKey(track);
  history = history.filter(k => k !== key);
  history.push(key);
  if (history.length > 50) history = history.slice(-50);
  saveArray(LS.history, history);
}

function nextTrack() {
  if (repeatMode === 'one' && currentIndex >= 0) {
    audio.currentTime = 0;
    audio.play();
    return;
  }
  if (queuePos < queue.length - 1) {
    playQueuePos(queuePos + 1);
  } else if (repeatMode === 'all' && queue.length > 0) {
    playQueuePos(0);
  } else {
    audio.pause();
  }
}

function prevTrack() {
  if (audio.currentTime > 3) {
    audio.currentTime = 0;
    return;
  }
  if (queuePos > 0) playQueuePos(queuePos - 1);
}

// ---------- repeat / shuffle ----------
function updateRepeatBtn() {
  repeatBtn.classList.toggle('active', repeatMode !== 'off');
  repeatBtn.textContent = repeatMode === 'one' ? '🔂' : '🔁';
  repeatBtn.setAttribute('aria-label',
    repeatMode === 'off' ? 'Повтор выключен' :
    repeatMode === 'all' ? 'Повтор всего' : 'Повтор одного трека');
}

repeatBtn.addEventListener('click', () => {
  repeatMode = repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off';
  localStorage.setItem(LS.repeat, repeatMode);
  updateRepeatBtn();
});

shuffleBtn.addEventListener('click', () => {
  shuffle = !shuffle;
  localStorage.setItem(LS.shuffle, shuffle ? '1' : '0');
  shuffleBtn.classList.toggle('active', shuffle);
  if (shuffle && queue.length > 0) shuffleQueueKeepStart(queuePos);
  if (!shuffle && queue.length > 0) {
    const visible = getVisibleTracks();
    queue = visible.map(t => tracks.indexOf(t));
    queuePos = queue.indexOf(currentIndex);
  }
});

// ---------- управление ----------
playPauseBtn.addEventListener('click', () => {
  if (audio.paused) audio.play();
  else audio.pause();
});
prevBtn.addEventListener('click', prevTrack);
nextBtn.addEventListener('click', nextTrack);

audio.addEventListener('play', () => { playPauseBtn.textContent = '⏸'; });
audio.addEventListener('pause', () => { playPauseBtn.textContent = '▶'; });
audio.addEventListener('ended', () => {
  if (repeatMode === 'one') {
    audio.currentTime = 0;
    audio.play();
    return;
  }
  nextTrack();
});
audio.addEventListener('loadedmetadata', () => {
  timeTotal.textContent = formatTime(audio.duration);
});
audio.addEventListener('timeupdate', () => {
  if (audio.duration) {
    progress.value = (audio.currentTime / audio.duration) * 1000;
    timeCurrent.textContent = formatTime(audio.currentTime);
  }
  if (currentIndex >= 0 && Math.floor(audio.currentTime) % 5 === 0) {
    localStorage.setItem(LS.position, String(audio.currentTime));
  }
});
progress.addEventListener('input', () => {
  if (audio.duration) audio.currentTime = (progress.value / 1000) * audio.duration;
});
window.addEventListener('beforeunload', saveCurrentState);

// ---------- Media Session ----------
function updateMediaSession(track) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: track.artist,
    album: track.album || '',
    artwork: track.cover ? [{ src: track.cover, sizes: '512x512' }] : [],
  });
  navigator.mediaSession.setActionHandler('play', () => audio.play());
  navigator.mediaSession.setActionHandler('pause', () => audio.pause());
  navigator.mediaSession.setActionHandler('previoustrack', prevTrack);
  navigator.mediaSession.setActionHandler('nexttrack', nextTrack);
  navigator.mediaSession.setActionHandler('seekto', (d) => {
    if (d.seekTime != null) audio.currentTime = d.seekTime;
  });
}

// ---------- вкладки / поиск ----------
tabs.forEach(tab => {
  tab.addEventListener('click', () => {
    tabs.forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    currentTab = tab.dataset.tab;
    if (currentTab !== 'add') {
      addSection.hidden = true;
      renderTracks();
    } else {
      renderTracks();
    }
  });
});

searchInput.addEventListener('input', () => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(renderTracks, 150);
});

// ---------- клавиатура ----------
document.addEventListener('keydown', (e) => {
  if (document.activeElement === searchInput) return;
  if (e.code === 'Space') { e.preventDefault(); playPauseBtn.click(); }
  if (e.code === 'ArrowRight') { audio.currentTime += 5; }
  if (e.code === 'ArrowLeft') { audio.currentTime -= 5; }
});

// ---------- таймер сна ----------
const SLEEP_OPTIONS = [15, 30, 45, 60, 90];
sleepBtn.addEventListener('click', () => {
  if (sleepTimer) {
    clearTimeout(sleepTimer);
    clearInterval(sleepInterval);
    sleepTimer = null;
    sleepInterval = null;
    sleepInfo.textContent = '';
    return;
  }
  const minutes = prompt('Через сколько минут остановить? Варианты: ' + SLEEP_OPTIONS.join(', '), '30');
  if (!minutes) return;
  const m = parseInt(minutes, 10);
  if (!isFinite(m) || m <= 0) return;
  sleepAt = Date.now() + m * 60000;
  sleepTimer = setTimeout(() => {
    audio.pause();
    sleepTimer = null;
    clearInterval(sleepInterval);
    sleepInterval = null;
    sleepInfo.textContent = '';
  }, m * 60000);
  sleepInterval = setInterval(() => {
    const left = Math.max(0, sleepAt - Date.now());
    const mm = Math.floor(left / 60000);
    const ss = Math.floor((left % 60000) / 1000).toString().padStart(2, '0');
    sleepInfo.textContent = `⏱ ${mm}:${ss}`;
  }, 1000);
});

// ---------- PWA ----------
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

loadPlaylist();