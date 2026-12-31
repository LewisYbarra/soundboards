import { icons } from './icons.js';
import {
  escapeHtml,
  cleanFileNameToTitle,
  formatDuration,
  sortSounds,
  filterSounds,
  isSupportedAudioFile,
  getExtensionFromMime,
} from './utils.js';
import {
  getAllBoards,
  createBoard,
  updateBoard,
  deleteBoard,
  getSoundsByBoard,
  getSoundCountsByBoard,
  addSound,
  updateSound,
  replaceSoundAudio,
  deleteSound,
  reorderSounds,
} from './db.js';
import { audioEngine } from './audio.js';
import {
  downloadBackup,
  shareBoard,
  importBackupFile,
  downloadSingleSound,
  shareSingleSound,
} from './backup.js';
import { AudioRecorder, isRecordingSupported } from './recorder.js';

const SETTINGS_KEY = 'soundboard_settings_v1';
const AUDIO_ACCEPT_ATTR = 'audio/*,.mp3,.wav,.ogg,.opus,.m4a,.aac,.flac,.webm,.3gp,.amr,.caf,.wma,.aiff';
const ACCENT_COLORS = [
  { id: null, label: 'Ninguno', hex: null },
  { id: '#7aa2f7', label: 'Azul', hex: '#7aa2f7' },
  { id: '#73daca', label: 'Verde', hex: '#73daca' },
  { id: '#e0af68', label: 'Ámbar', hex: '#e0af68' },
  { id: '#f7768e', label: 'Rosa', hex: '#f7768e' },
  { id: '#bb9af7', label: 'Violeta', hex: '#bb9af7' },
];

const SORT_LABELS = {
  'name-asc': 'Nombre (A–Z)',
  'name-desc': 'Nombre (Z–A)',
  'date-desc': 'Más recientes',
  'date-asc': 'Más antiguos',
  custom: 'Orden personalizado',
};

const defaultSettings = {
  theme: 'dark',
  masterVolume: 1,
  playbackMode: 'single',
  tapPlayingBehavior: 'stop',
};

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...defaultSettings };
    const parsed = JSON.parse(raw);
    return {
      theme: parsed.theme === 'light' ? 'light' : 'dark',
      masterVolume: Number.isFinite(parsed.masterVolume)
        ? Math.max(0, Math.min(1, parsed.masterVolume))
        : 1,
      playbackMode: parsed.playbackMode === 'overlap' ? 'overlap' : 'single',
      tapPlayingBehavior: parsed.tapPlayingBehavior === 'restart' ? 'restart' : 'stop',
    };
  } catch {
    return { ...defaultSettings };
  }
}

function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

const state = {
  settings: loadSettings(),
  boards: [],
  soundCounts: {},
  currentBoardId: null,
  sounds: [],
  searchOpen: false,
  searchQuery: '',
  editMode: false,
  drawerOpen: false,
  openMenu: null, // null | 'home' | 'board' | 'sort' | 'volume'
  deferredInstallPrompt: null,
  replacingSoundId: null,
  playingIds: new Set(),
  progressById: {},
  suppressTileClickUntil: 0,
  lastLongPress: { id: null, at: 0 },
  dragSourceId: null,
};

const appEl = document.getElementById('app');
const drawerRoot = document.getElementById('drawer-root');
const menuRoot = document.getElementById('menu-root');
const modalRoot = document.getElementById('modal-root');
const toastRoot = document.getElementById('toast-root');
const dropOverlay = document.getElementById('drop-overlay');
const inputMultipleAudio = document.getElementById('input-multiple-audio');
const inputReplaceAudio = document.getElementById('input-replace-audio');
const inputImportBackup = document.getElementById('input-import-backup');

let activeModalCleanup = null;
const recorder = new AudioRecorder();

function applyTheme() {
  document.documentElement.dataset.theme = state.settings.theme;
  const meta = document.getElementById('meta-theme-color');
  if (meta) {
    meta.content = state.settings.theme === 'light' ? '#FFFFFF' : '#1A1A1D';
  }
}

function applyAudioSettings() {
  audioEngine.setMasterVolume(state.settings.masterVolume);
  audioEngine.setPlaybackMode(state.settings.playbackMode);
  audioEngine.setTapPlayingBehavior(state.settings.tapPlayingBehavior);
}

function showToast(message, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast${type === 'error' ? ' is-error' : ''}`;
  el.textContent = message;
  toastRoot.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3000);
}

function getCurrentBoard() {
  if (!state.currentBoardId) return null;
  return state.boards.find((b) => b.id === state.currentBoardId) || null;
}

function getVisibleSounds() {
  const board = getCurrentBoard();
  const sortBy = board?.sortBy || 'custom';
  const sorted = sortSounds(state.sounds, sortBy);
  return filterSounds(sorted, state.searchQuery);
}

async function refreshBoardsAndCounts() {
  const [boards, counts] = await Promise.all([getAllBoards(), getSoundCountsByBoard()]);
  state.boards = boards;
  state.soundCounts = counts;
}

async function loadBoardSounds(boardId) {
  state.sounds = await getSoundsByBoard(boardId);
}

function parseRoute() {
  const hash = window.location.hash || '#/';
  const match = hash.match(/^#\/board\/([^/]+)$/);
  if (match) {
    return { view: 'board', boardId: decodeURIComponent(match[1]) };
  }
  return { view: 'home', boardId: null };
}

function navigateToHome() {
  if (window.location.hash === '#/' || window.location.hash === '') {
    syncRoute();
  } else {
    window.location.hash = '#/';
  }
}

function navigateToBoard(boardId) {
  const target = `#/board/${encodeURIComponent(boardId)}`;
  if (window.location.hash === target) {
    syncRoute();
  } else {
    window.location.hash = target;
  }
}

async function syncRoute() {
  resetDropOverlay();
  closeMenu();
  closeDrawer();
  closeModal();
  state.searchOpen = false;
  state.searchQuery = '';
  state.editMode = false;

  const prevBoardId = state.currentBoardId;
  await refreshBoardsAndCounts();
  const route = parseRoute();

  if (route.view === 'board' && state.boards.some((b) => b.id === route.boardId)) {
    state.currentBoardId = route.boardId;
    await loadBoardSounds(route.boardId);
  } else {
    state.currentBoardId = null;
    state.sounds = [];
    if (route.view === 'board') {
      window.location.replace('#/');
    }
  }

  if (prevBoardId && prevBoardId !== state.currentBoardId) {
    audioEngine.stopAll();
  }

  render();
}

function render() {
  const board = getCurrentBoard();
  if (board) {
    renderBoardView(board);
  } else {
    renderHomeView();
  }
  renderDrawer();
  renderMenu();
}

function renderHomeView() {
  const countLabel = (n) => (n === 1 ? '1 sonido' : `${n} sonidos`);

  const listHtml =
    state.boards.length === 0
      ? `
        <div class="empty-state">
          <div class="empty-state-icon">${icons.play}</div>
          <h2 class="empty-state-title">Todavía no tienes soundboards</h2>
          <p class="empty-state-text">
            Crea tu primer soundboard personalizado para organizar y reproducir tus sonidos al instante, incluso sin conexión.
          </p>
          <div class="empty-state-actions">
            <button type="button" class="btn btn-primary" data-action="new-board">
              ${icons.plus}<span>Crear soundboard</span>
            </button>
            <button type="button" class="btn btn-secondary" data-action="import-backup">
              ${icons.restore}<span>Importar copia</span>
            </button>
          </div>
        </div>
      `
      : `
        <div class="board-list">
          ${state.boards
            .map((board) => {
              const count = state.soundCounts[board.id] || 0;
              return `
                <div class="board-card" role="button" tabindex="0" data-open-board="${escapeHtml(board.id)}">
                  <div class="board-card-info">
                    <span class="board-card-name">${escapeHtml(board.name)}</span>
                    <span class="board-card-meta">${escapeHtml(countLabel(count))}</span>
                  </div>
                  <button
                    type="button"
                    class="icon-btn board-card-edit"
                    data-edit-board="${escapeHtml(board.id)}"
                    aria-label="Editar ${escapeHtml(board.name)}"
                    title="Editar soundboard"
                  >${icons.pencil}</button>
                </div>
              `;
            })
            .join('')}
        </div>
      `;

  appEl.innerHTML = `
    <header class="topbar">
      <h1 class="topbar-title">Soundboards</h1>
      <div class="topbar-actions">
        <button type="button" class="icon-btn" data-action="toggle-home-menu" aria-label="Más opciones" title="Más opciones">
          ${icons.moreVert}
        </button>
      </div>
    </header>
    <main class="content">${listHtml}</main>
    <button type="button" class="fab" data-action="new-board" aria-label="Nuevo soundboard" title="Nuevo soundboard">
      ${icons.plus}
    </button>
  `;
}

function buildSoundGridHtml(board, visibleSounds) {
  const cols = [2, 3, 4].includes(board.columns) ? board.columns : 3;
  const desktopCols = Math.min(5, cols + 1);
  const wideCols = Math.min(6, cols + 2);
  const canReorder = state.editMode && !state.searchQuery.trim();

  return `
    <div
      class="sound-grid"
      style="--cols:${cols};--cols-desktop:${desktopCols};--cols-wide:${wideCols};"
    >
      ${visibleSounds
        .map((sound, index) => {
          const isPlaying = state.playingIds.has(sound.id);
          const progress = isPlaying ? Math.round((state.progressById[sound.id] || 0) * 100) : 0;
          const accentStyle = sound.color ? ` style="--tile-accent:${escapeHtml(sound.color)}"` : '';
          const colorClass = sound.color ? ' has-color' : '';
          const playingClass = isPlaying ? ' is-playing' : '';

          if (state.editMode) {
            return `
              <div
                class="sound-tile is-edit-mode${colorClass}${playingClass}"
                data-sound-id="${escapeHtml(sound.id)}"
                ${canReorder ? 'draggable="true"' : ''}
                ${accentStyle}
              >
                ${sound.loop ? `<span class="sound-tile-loop-badge" title="En bucle">${icons.loop}</span>` : ''}
                <button
                  type="button"
                  class="sound-tile-main-btn"
                  data-edit-sound-id="${escapeHtml(sound.id)}"
                  aria-label="Editar ${escapeHtml(sound.name)}"
                >
                  <span class="sound-tile-icon">${isPlaying ? icons.stop : icons.play}</span>
                  <span class="sound-tile-label">${escapeHtml(sound.name)}</span>
                </button>
                <div class="sound-tile-edit-controls">
                  <button type="button" class="sound-tile-mini-btn" data-move-sound="left" data-move-id="${escapeHtml(sound.id)}" title="Mover a la izquierda" aria-label="Mover a la izquierda" ${!canReorder || index === 0 ? 'disabled' : ''}>${icons.arrowLeft}</button>
                  <button type="button" class="sound-tile-mini-btn" data-edit-sound-id="${escapeHtml(sound.id)}" title="Editar sonido" aria-label="Editar sonido">${icons.pencil}</button>
                  <button type="button" class="sound-tile-mini-btn" data-move-sound="right" data-move-id="${escapeHtml(sound.id)}" title="Mover a la derecha" aria-label="Mover a la derecha" ${!canReorder || index === visibleSounds.length - 1 ? 'disabled' : ''}>${icons.arrowRight}</button>
                </div>
                <span class="sound-tile-progress" aria-hidden="true">
                  <span class="sound-tile-progress-bar" style="width:${progress}%"></span>
                </span>
              </div>
            `;
          }

          return `
            <button
              type="button"
              class="sound-tile${colorClass}${playingClass}"
              data-sound-id="${escapeHtml(sound.id)}"
              ${accentStyle}
              aria-label="${escapeHtml(sound.name)}"
              aria-pressed="${isPlaying ? 'true' : 'false'}"
            >
              ${sound.loop ? `<span class="sound-tile-loop-badge" title="En bucle">${icons.loop}</span>` : ''}
              <span class="sound-tile-icon">${isPlaying ? icons.stop : icons.play}</span>
              <span class="sound-tile-label">${escapeHtml(sound.name)}</span>
              <span class="sound-tile-progress" aria-hidden="true">
                <span class="sound-tile-progress-bar" style="width:${progress}%"></span>
              </span>
            </button>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderBoardView(board) {
  const visibleSounds = getVisibleSounds();
  const isPlayingAny = state.playingIds.size > 0;

  const topbarHtml = state.searchOpen
    ? `
      <header class="topbar">
        <button type="button" class="icon-btn" data-action="close-search" aria-label="Cerrar búsqueda" title="Cerrar búsqueda">
          ${icons.arrowBack}
        </button>
        <input
          id="board-search-input"
          type="search"
          class="search-bar-input"
          placeholder="Buscar sonidos..."
          value="${escapeHtml(state.searchQuery)}"
          autocomplete="off"
        />
        ${state.searchQuery
          ? `<button type="button" class="icon-btn" data-action="clear-search" aria-label="Limpiar búsqueda">${icons.close}</button>`
          : ''}
      </header>
    `
    : `
      <header class="topbar">
        <button type="button" class="icon-btn" data-action="open-drawer" aria-label="Abrir menú" title="Soundboards">
          ${icons.menu}
        </button>
        <h1 class="topbar-title">${escapeHtml(board.name)}</h1>
        <div class="topbar-actions">
          <button
            type="button"
            class="icon-btn${isPlayingAny || state.openMenu === 'volume' ? ' is-active' : ''}"
            data-action="toggle-volume-menu"
            aria-label="Volumen y reproducción"
            title="Volumen y reproducción"
          >${state.settings.masterVolume <= 0 ? icons.volumeMuted : icons.volume}</button>
          <button type="button" class="icon-btn" data-action="open-search" aria-label="Buscar" title="Buscar sonidos">
            ${icons.search}
          </button>
          <button type="button" class="icon-btn" data-action="toggle-board-menu" aria-label="Más opciones" title="Más opciones">
            ${icons.moreVert}
          </button>
        </div>
      </header>
    `;

  const editBannerHtml = state.editMode
    ? `
      <div class="edit-banner">
        <span class="edit-banner-text">Modo edición: arrastra o usa las flechas para reordenar</span>
        <button type="button" class="btn btn-primary btn-sm" data-action="exit-edit-mode">
          ${icons.check}<span>Listo</span>
        </button>
      </div>
    `
    : '';

  let bodyHtml;
  if (state.sounds.length === 0) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon">${icons.volume}</div>
        <h2 class="empty-state-title">Este soundboard está vacío</h2>
        <p class="empty-state-text">
          Añade archivos de audio (MP3, WAV, OGG, M4A...), graba desde el micrófono o arrastra archivos aquí.
        </p>
        <div class="empty-state-actions">
          <button type="button" class="btn btn-primary" data-action="add-sound">
            ${icons.plus}<span>Añadir sonido</span>
          </button>
        </div>
      </div>
    `;
  } else if (visibleSounds.length === 0) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon">${icons.search}</div>
        <h2 class="empty-state-title">Sin resultados</h2>
        <p class="empty-state-text">No hay sonidos que coincidan con “${escapeHtml(state.searchQuery)}”.</p>
        <div class="empty-state-actions">
          <button type="button" class="btn btn-secondary" data-action="clear-search">Mostrar todos</button>
        </div>
      </div>
    `;
  } else {
    bodyHtml = buildSoundGridHtml(board, visibleSounds);
  }

  appEl.innerHTML = `
    ${topbarHtml}
    ${editBannerHtml}
    <main class="content">${bodyHtml}</main>
    <button type="button" class="fab" data-action="add-sound" aria-label="Añadir sonido" title="Añadir sonido">
      ${icons.plus}
    </button>
  `;

  if (state.searchOpen) {
    const input = document.getElementById('board-search-input');
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      input.addEventListener('input', (e) => {
        state.searchQuery = e.target.value;
        updateGridOnly();
      });
    }
  }
}

function updateGridOnly() {
  const board = getCurrentBoard();
  if (!board) return;
  const contentEl = appEl.querySelector('.content');
  if (!contentEl) return;

  const visibleSounds = getVisibleSounds();

  if (visibleSounds.length === 0) {
    contentEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">${icons.search}</div>
        <h2 class="empty-state-title">Sin resultados</h2>
        <p class="empty-state-text">No hay sonidos que coincidan con “${escapeHtml(state.searchQuery)}”.</p>
        <div class="empty-state-actions">
          <button type="button" class="btn btn-secondary" data-action="clear-search">Mostrar todos</button>
        </div>
      </div>
    `;
    return;
  }

  contentEl.innerHTML = buildSoundGridHtml(board, visibleSounds);
}

function syncPlayingUI() {
  const tiles = appEl.querySelectorAll('.sound-tile');
  for (const tile of tiles) {
    const id = tile.getAttribute('data-sound-id');
    const isPlaying = state.playingIds.has(id);
    const wasPlaying = tile.classList.contains('is-playing');
    if (isPlaying !== wasPlaying) {
      tile.classList.toggle('is-playing', isPlaying);
      tile.setAttribute('aria-pressed', isPlaying ? 'true' : 'false');
      const iconEl = tile.querySelector('.sound-tile-icon');
      if (iconEl) {
        iconEl.innerHTML = isPlaying ? icons.stop : icons.play;
      }
    }
    const bar = tile.querySelector('.sound-tile-progress-bar');
    if (bar) {
      const pct = isPlaying ? Math.min(100, Math.round((state.progressById[id] || 0) * 100)) : 0;
      bar.style.width = `${pct}%`;
    }
  }

  const volBtn = appEl.querySelector('[data-action="toggle-volume-menu"]');
  if (volBtn) {
    volBtn.classList.toggle('is-active', state.playingIds.size > 0 || state.openMenu === 'volume');
  }
}

function renderDrawer() {
  if (!state.drawerOpen) {
    drawerRoot.innerHTML = '';
    return;
  }

  drawerRoot.innerHTML = `
    <div class="drawer-backdrop" data-action="close-drawer"></div>
    <aside class="drawer-panel" aria-label="Menú de soundboards">
      <div class="drawer-header">
        <h2 class="drawer-title">Soundboards</h2>
        <button type="button" class="icon-btn" data-action="close-drawer" aria-label="Cerrar menú">${icons.close}</button>
      </div>
      <div class="drawer-list">
        <button type="button" class="drawer-item${!state.currentBoardId ? ' is-active' : ''}" data-drawer-home="true">
          <span class="drawer-item-left">${icons.home}<span class="drawer-item-name">Todos los soundboards</span></span>
        </button>
        <div class="menu-divider"></div>
        ${state.boards
          .map((board) => {
            const count = state.soundCounts[board.id] || 0;
            const active = state.currentBoardId === board.id;
            return `
              <button type="button" class="drawer-item${active ? ' is-active' : ''}" data-drawer-board="${escapeHtml(board.id)}">
                <span class="drawer-item-left">${icons.volume}<span class="drawer-item-name">${escapeHtml(board.name)}</span></span>
                <span class="drawer-item-count">${count}</span>
              </button>
            `;
          })
          .join('')}
      </div>
      <div class="drawer-footer">
        <button type="button" class="btn btn-primary" style="width:100%" data-action="drawer-new-board">
          ${icons.plus}<span>Nuevo soundboard</span>
        </button>
      </div>
    </aside>
  `;
}

function closeDrawer() {
  if (!state.drawerOpen) return;
  state.drawerOpen = false;
  renderDrawer();
}

function closeMenu() {
  if (!state.openMenu) return;
  state.openMenu = null;
  renderMenu();
}

function renderMenu() {
  if (!state.openMenu) {
    menuRoot.innerHTML = '';
    return;
  }

  let panelHtml = '';

  if (state.openMenu === 'home') {
    const isDark = state.settings.theme === 'dark';
    panelHtml = `
      <div class="menu-panel" role="menu">
        <button type="button" class="menu-item" role="menuitem" data-action="import-backup">
          <span class="menu-item-left">${icons.restore}<span>Importar copia de seguridad</span></span>
        </button>
        <button type="button" class="menu-item" role="menuitem" data-action="export-all-backup">
          <span class="menu-item-left">${icons.backup}<span>Crear copia de seguridad</span></span>
        </button>
        <div class="menu-divider"></div>
        <button type="button" class="menu-item" role="menuitem" data-action="toggle-theme">
          <span class="menu-item-left">${isDark ? icons.sun : icons.moon}<span>Tema: ${isDark ? 'Cambiar a claro' : 'Cambiar a oscuro'}</span></span>
        </button>
        ${state.deferredInstallPrompt
          ? `
            <button type="button" class="menu-item" role="menuitem" data-action="install-pwa">
              <span class="menu-item-left">${icons.install}<span>Instalar aplicación</span></span>
            </button>
          `
          : ''}
      </div>
    `;
  } else if (state.openMenu === 'board') {
    panelHtml = `
      <div class="menu-panel" role="menu">
        <button type="button" class="menu-item" role="menuitem" data-action="menu-add-multiple">
          <span>Añadir varios archivos</span>
        </button>
        <button type="button" class="menu-item" role="menuitem" data-action="menu-share-board">
          <span>Compartir</span>
        </button>
        <button type="button" class="menu-item" role="menuitem" data-action="menu-edit-board">
          <span>Editar soundboard</span>
        </button>
        <button type="button" class="menu-item" role="menuitem" data-action="menu-open-sort">
          <span>Ordenar sonidos</span>
          ${icons.chevronRight}
        </button>
        <button type="button" class="menu-item" role="menuitem" data-action="menu-backup-board">
          <span>Crear copia de seguridad</span>
        </button>
      </div>
    `;
  } else if (state.openMenu === 'sort') {
    const board = getCurrentBoard();
    const currentSort = board?.sortBy || 'custom';
    panelHtml = `
      <div class="menu-panel" role="menu">
        <div class="menu-subheader">
          <button type="button" class="icon-btn" style="width:32px;height:32px" data-action="toggle-board-menu" aria-label="Volver">
            ${icons.arrowBack}
          </button>
          <span>Ordenar sonidos</span>
        </div>
        ${Object.entries(SORT_LABELS)
          .map(
            ([key, label]) => `
              <button type="button" class="menu-item${currentSort === key ? ' is-selected' : ''}" role="menuitemradio" aria-checked="${currentSort === key}" data-sort-by="${key}">
                <span>${escapeHtml(label)}</span>
                ${currentSort === key ? icons.check : ''}
              </button>
            `
          )
          .join('')}
      </div>
    `;
  } else if (state.openMenu === 'volume') {
    const volPct = Math.round(state.settings.masterVolume * 100);
    panelHtml = `
      <div class="menu-panel volume-panel" role="dialog" aria-label="Volumen y reproducción">
        <div>
          <span class="field-label-sm">Volumen maestro</span>
          <div class="volume-row">
            <span id="volume-icon-indicator">${volPct <= 0 ? icons.volumeMuted : icons.volume}</span>
            <input id="master-volume-slider" type="range" min="0" max="100" value="${volPct}" />
            <span id="master-volume-label" class="volume-value">${volPct}%</span>
          </div>
        </div>
        <div>
          <span class="field-label-sm">Modo de reproducción</span>
          <div class="segmented">
            <button type="button" class="${state.settings.playbackMode === 'single' ? 'is-active' : ''}" data-playback-mode="single">Un sonido</button>
            <button type="button" class="${state.settings.playbackMode === 'overlap' ? 'is-active' : ''}" data-playback-mode="overlap">Superponer</button>
          </div>
        </div>
        <div>
          <span class="field-label-sm">Al tocar sonido activo</span>
          <div class="segmented">
            <button type="button" class="${state.settings.tapPlayingBehavior === 'stop' ? 'is-active' : ''}" data-tap-behavior="stop">Detener</button>
            <button type="button" class="${state.settings.tapPlayingBehavior === 'restart' ? 'is-active' : ''}" data-tap-behavior="restart">Reiniciar</button>
          </div>
        </div>
        <button type="button" class="btn btn-secondary" data-action="stop-all-sounds">
          ${icons.stop}<span>Detener todo</span>
        </button>
      </div>
    `;
  }

  menuRoot.innerHTML = `<div class="menu-backdrop" data-action="close-menu"></div>${panelHtml}`;

  if (state.openMenu === 'volume') {
    const slider = document.getElementById('master-volume-slider');
    const label = document.getElementById('master-volume-label');
    const iconIndicator = document.getElementById('volume-icon-indicator');
    if (slider) {
      slider.addEventListener('input', (e) => {
        const pct = Number(e.target.value);
        state.settings.masterVolume = pct / 100;
        saveSettings(state.settings);
        audioEngine.setMasterVolume(state.settings.masterVolume);
        if (label) label.textContent = `${pct}%`;
        if (iconIndicator) iconIndicator.innerHTML = pct <= 0 ? icons.volumeMuted : icons.volume;
        const topVolBtn = appEl.querySelector('[data-action="toggle-volume-menu"]');
        if (topVolBtn) topVolBtn.innerHTML = pct <= 0 ? icons.volumeMuted : icons.volume;
      });
    }
  }
}

function closeModal() {
  if (activeModalCleanup) {
    activeModalCleanup();
    activeModalCleanup = null;
  }
  modalRoot.innerHTML = '';
}

function openModal(html, { onMount, onCleanup } = {}) {
  closeMenu();
  closeModal();
  modalRoot.innerHTML = `
    <div class="modal-backdrop" data-modal-backdrop="true">
      <div class="modal-card" role="dialog" aria-modal="true">
        ${html}
      </div>
    </div>
  `;
  if (onCleanup) activeModalCleanup = onCleanup;
  if (onMount) onMount(modalRoot);
}

function openNewBoardModal() {
  openModal(
    `
      <div class="modal-header">
        <h2 class="modal-title">Nuevo soundboard</h2>
        <button type="button" class="icon-btn" data-action="close-modal" aria-label="Cerrar">${icons.close}</button>
      </div>
      <form id="new-board-form" class="modal-body">
        <div class="form-field">
          <label class="form-label" for="new-board-name">Nombre</label>
          <input id="new-board-name" class="text-input" type="text" placeholder="Ej. Doblaje, Efectos, Memes..." required maxlength="60" />
        </div>
        <div class="form-field">
          <span class="form-label">Columnas en móvil</span>
          <div class="segmented" style="grid-template-columns:1fr 1fr 1fr;">
            <button type="button" data-pick-cols="2">2</button>
            <button type="button" class="is-active" data-pick-cols="3">3</button>
            <button type="button" data-pick-cols="4">4</button>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" data-action="close-modal">Cancelar</button>
          <button type="submit" class="btn btn-primary">Crear</button>
        </div>
      </form>
    `,
    {
      onMount(root) {
        let selectedCols = 3;
        const input = root.querySelector('#new-board-name');
        const form = root.querySelector('#new-board-form');
        input?.focus();

        root.querySelectorAll('[data-pick-cols]').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedCols = Number(btn.getAttribute('data-pick-cols'));
            root.querySelectorAll('[data-pick-cols]').forEach((b) =>
              b.classList.toggle('is-active', b === btn)
            );
          });
        });

        form?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = input.value.trim();
          if (!name) return;
          try {
            const board = await createBoard({ name, columns: selectedCols });
            closeModal();
            showToast(`Soundboard “${board.name}” creado`);
            navigateToBoard(board.id);
          } catch (err) {
            showToast(err.message || 'No se pudo crear el soundboard.', 'error');
          }
        });
      },
    }
  );
}

function openEditBoardModal(boardId) {
  const board = state.boards.find((b) => b.id === boardId);
  if (!board) return;
  const isCurrentBoard = state.currentBoardId === board.id;

  openModal(
    `
      <div class="modal-header">
        <h2 class="modal-title">Editar soundboard</h2>
        <button type="button" class="icon-btn" data-action="close-modal" aria-label="Cerrar">${icons.close}</button>
      </div>
      <form id="edit-board-form" class="modal-body">
        <div class="form-field">
          <label class="form-label" for="edit-board-name">Nombre</label>
          <input id="edit-board-name" class="text-input" type="text" value="${escapeHtml(board.name)}" required maxlength="60" />
        </div>
        <div class="form-field">
          <span class="form-label">Columnas en móvil</span>
          <div class="segmented" style="grid-template-columns:1fr 1fr 1fr;">
            <button type="button" class="${board.columns === 2 ? 'is-active' : ''}" data-pick-cols="2">2</button>
            <button type="button" class="${(board.columns || 3) === 3 ? 'is-active' : ''}" data-pick-cols="3">3</button>
            <button type="button" class="${board.columns === 4 ? 'is-active' : ''}" data-pick-cols="4">4</button>
          </div>
        </div>
        ${isCurrentBoard
          ? `
            <button type="button" class="btn btn-secondary" id="enter-edit-mode-btn">
              ${icons.drag}<span>Reordenar y editar sonidos</span>
            </button>
          `
          : ''}
        <div class="modal-footer modal-footer-split">
          <button type="button" class="btn btn-danger" id="delete-board-btn">
            ${icons.trash}<span>Eliminar</span>
          </button>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-ghost" data-action="close-modal">Cancelar</button>
            <button type="submit" class="btn btn-primary">Guardar</button>
          </div>
        </div>
      </form>
    `,
    {
      onMount(root) {
        let selectedCols = [2, 3, 4].includes(board.columns) ? board.columns : 3;
        const input = root.querySelector('#edit-board-name');
        const form = root.querySelector('#edit-board-form');
        input?.focus();
        input?.select();

        root.querySelectorAll('[data-pick-cols]').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedCols = Number(btn.getAttribute('data-pick-cols'));
            root.querySelectorAll('[data-pick-cols]').forEach((b) =>
              b.classList.toggle('is-active', b === btn)
            );
          });
        });

        root.querySelector('#enter-edit-mode-btn')?.addEventListener('click', () => {
          closeModal();
          state.searchOpen = false;
          state.searchQuery = '';
          state.editMode = true;
          render();
        });

        root.querySelector('#delete-board-btn')?.addEventListener('click', () => {
          openConfirmModal({
            title: 'Eliminar soundboard',
            message: `Se eliminará “${board.name}” junto con todos sus sonidos. Esta acción no se puede deshacer.`,
            confirmLabel: 'Eliminar',
            danger: true,
            onConfirm: async () => {
              const { deletedSoundIds } = await deleteBoard(board.id);
              for (const sid of deletedSoundIds) {
                audioEngine.evict(sid);
              }
              showToast(`Soundboard “${board.name}” eliminado`);
              if (state.currentBoardId === board.id) {
                navigateToHome();
              } else {
                await refreshBoardsAndCounts();
                render();
              }
            },
          });
        });

        form?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = input.value.trim();
          if (!name) return;
          try {
            await updateBoard(board.id, { name, columns: selectedCols });
            await refreshBoardsAndCounts();
            closeModal();
            render();
            showToast('Soundboard actualizado');
          } catch (err) {
            showToast(err.message || 'No se pudo actualizar el soundboard.', 'error');
          }
        });
      },
    }
  );
}

function openConfirmModal({ title, message, confirmLabel = 'Confirmar', danger = false, onConfirm }) {
  openModal(
    `
      <div class="modal-header">
        <h2 class="modal-title">${escapeHtml(title)}</h2>
        <button type="button" class="icon-btn" data-action="close-modal" aria-label="Cerrar">${icons.close}</button>
      </div>
      <div class="modal-body">
        <p style="margin:0;color:var(--text-secondary);font-size:0.95rem;">${escapeHtml(message)}</p>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-ghost" data-action="close-modal">Cancelar</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="confirm-modal-btn">${escapeHtml(confirmLabel)}</button>
      </div>
    `,
    {
      onMount(root) {
        root.querySelector('#confirm-modal-btn')?.addEventListener('click', async () => {
          try {
            await onConfirm();
          } catch (err) {
            showToast(err.message || 'Ocurrió un error.', 'error');
          } finally {
            closeModal();
          }
        });
      },
    }
  );
}

function openAddSoundModal() {
  const board = getCurrentBoard();
  if (!board) return;

  let activeTab = 'upload';
  let selectedFiles = [];
  let recordedData = null; // { blob, mimeType, duration, previewUrl }
  let timerInterval = null;
  let recordingSeconds = 0;

  const stopTimer = () => {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  };

  const cleanupRecording = () => {
    stopTimer();
    recorder.cancel();
    if (recordedData?.previewUrl) {
      URL.revokeObjectURL(recordedData.previewUrl);
      recordedData = null;
    }
  };

  openModal(
    `
      <div class="modal-header">
        <h2 class="modal-title">Añadir sonido</h2>
        <button type="button" class="icon-btn" data-action="close-modal" aria-label="Cerrar">${icons.close}</button>
      </div>
      <div class="modal-body">
        <div class="tabs">
          <button type="button" class="tab-btn is-active" data-tab="upload">${icons.upload}<span>Subir audio</span></button>
          <button type="button" class="tab-btn" data-tab="record">${icons.mic}<span>Grabar</span></button>
        </div>

        <div id="tab-upload-panel" class="modal-body">
          <label class="file-drop-zone" for="modal-audio-file-input">
            ${icons.upload}
            <span>Pulsa para elegir uno o varios audios</span>
            <span style="font-size:0.8rem;color:var(--text-muted);">MP3, WAV, OGG, M4A, WebM, FLAC…</span>
            <input id="modal-audio-file-input" type="file" accept="${AUDIO_ACCEPT_ATTR}" multiple hidden />
          </label>
          <div id="upload-file-summary" class="file-summary" hidden></div>
          <div id="upload-single-name-field" class="form-field" hidden>
            <label class="form-label" for="upload-sound-name">Nombre del sonido</label>
            <input id="upload-sound-name" class="text-input" type="text" maxlength="80" placeholder="Ej. Aplausos" />
          </div>
          <div class="modal-footer" style="margin-top:4px;">
            <button type="button" class="btn btn-ghost" data-action="close-modal">Cancelar</button>
            <button type="button" class="btn btn-primary" id="save-upload-sound-btn" disabled>Añadir</button>
          </div>
        </div>

        <div id="tab-record-panel" class="modal-body" hidden>
          ${isRecordingSupported()
            ? `
              <div class="recorder-box">
                <div class="recorder-timer" id="recorder-timer">0:00</div>
                <button type="button" class="recorder-btn" id="recorder-toggle-btn">
                  ${icons.mic}<span>Iniciar grabación</span>
                </button>
                <audio id="recorder-preview" class="recorder-preview" controls hidden></audio>
              </div>
              <div class="form-field">
                <label class="form-label" for="record-sound-name">Nombre del sonido</label>
                <input id="record-sound-name" class="text-input" type="text" maxlength="80" placeholder="Ej. Nota de voz" />
              </div>
              <div class="modal-footer" style="margin-top:4px;">
                <button type="button" class="btn btn-ghost" data-action="close-modal">Cancelar</button>
                <button type="button" class="btn btn-primary" id="save-record-sound-btn" disabled>Guardar</button>
              </div>
            `
            : `
              <div class="file-summary">Tu navegador no admite la grabación directa desde el micrófono.</div>
              <div class="modal-footer">
                <button type="button" class="btn btn-secondary" data-action="close-modal">Cerrar</button>
              </div>
            `}
        </div>
      </div>
    `,
    {
      onCleanup: cleanupRecording,
      onMount(root) {
        const uploadPanel = root.querySelector('#tab-upload-panel');
        const recordPanel = root.querySelector('#tab-record-panel');

        root.querySelectorAll('[data-tab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            activeTab = btn.getAttribute('data-tab');
            root.querySelectorAll('[data-tab]').forEach((b) =>
              b.classList.toggle('is-active', b === btn)
            );
            uploadPanel.hidden = activeTab !== 'upload';
            recordPanel.hidden = activeTab !== 'record';
          });
        });

        // Upload tab
        const fileInput = root.querySelector('#modal-audio-file-input');
        const summary = root.querySelector('#upload-file-summary');
        const singleNameField = root.querySelector('#upload-single-name-field');
        const singleNameInput = root.querySelector('#upload-sound-name');
        const saveUploadBtn = root.querySelector('#save-upload-sound-btn');

        fileInput?.addEventListener('change', () => {
          selectedFiles = Array.from(fileInput.files || []);
          if (selectedFiles.length === 0) {
            summary.hidden = true;
            singleNameField.hidden = true;
            saveUploadBtn.disabled = true;
            saveUploadBtn.textContent = 'Añadir';
            return;
          }
          if (selectedFiles.length === 1) {
            summary.hidden = false;
            summary.textContent = `Archivo seleccionado: ${selectedFiles[0].name}`;
            singleNameField.hidden = false;
            singleNameInput.value = cleanFileNameToTitle(selectedFiles[0].name);
            saveUploadBtn.disabled = false;
            saveUploadBtn.textContent = 'Añadir sonido';
          } else {
            summary.hidden = false;
            summary.textContent = `${selectedFiles.length} archivos seleccionados. Se usarán sus nombres limpios.`;
            singleNameField.hidden = true;
            saveUploadBtn.disabled = false;
            saveUploadBtn.textContent = `Añadir ${selectedFiles.length} sonidos`;
          }
        });

        saveUploadBtn?.addEventListener('click', async () => {
          if (selectedFiles.length === 0) return;
          saveUploadBtn.disabled = true;
          saveUploadBtn.textContent = 'Guardando...';
          try {
            const customName = selectedFiles.length === 1 ? singleNameInput.value.trim() : null;
            await importAudioFiles(board.id, selectedFiles, customName);
            closeModal();
          } catch (err) {
            showToast(err.message || 'No se pudieron añadir los sonidos.', 'error');
            saveUploadBtn.disabled = false;
            saveUploadBtn.textContent = 'Añadir';
          }
        });

        // Record tab
        const toggleBtn = root.querySelector('#recorder-toggle-btn');
        const timerEl = root.querySelector('#recorder-timer');
        const previewEl = root.querySelector('#recorder-preview');
        const recordNameInput = root.querySelector('#record-sound-name');
        const saveRecordBtn = root.querySelector('#save-record-sound-btn');

        toggleBtn?.addEventListener('click', async () => {
          if (!recorder.isRecording) {
            try {
              if (recordedData?.previewUrl) {
                URL.revokeObjectURL(recordedData.previewUrl);
                recordedData = null;
              }
              previewEl.hidden = true;
              previewEl.src = '';
              saveRecordBtn.disabled = true;
              await recorder.start();
              recordingSeconds = 0;
              timerEl.textContent = '0:00';
              stopTimer();
              timerInterval = setInterval(() => {
                recordingSeconds += 1;
                timerEl.textContent = formatDuration(recordingSeconds);
              }, 1000);
              toggleBtn.classList.add('is-recording');
              toggleBtn.innerHTML = `${icons.stop}<span>Detener</span>`;
            } catch (err) {
              showToast(err.message || 'No se pudo acceder al micrófono.', 'error');
            }
          } else {
            stopTimer();
            toggleBtn.classList.remove('is-recording');
            toggleBtn.innerHTML = `${icons.mic}<span>Grabar de nuevo</span>`;
            const result = await recorder.stop();
            if (result && result.blob.size > 0) {
              const previewUrl = URL.createObjectURL(result.blob);
              recordedData = { ...result, previewUrl };
              previewEl.src = previewUrl;
              previewEl.hidden = false;
              timerEl.textContent = formatDuration(result.duration);
              if (!recordNameInput.value.trim()) {
                recordNameInput.value = `Grabación ${new Date().toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}`;
              }
              saveRecordBtn.disabled = false;
            } else {
              showToast('La grabación está vacía.', 'error');
            }
          }
        });

        saveRecordBtn?.addEventListener('click', async () => {
          if (!recordedData) return;
          saveRecordBtn.disabled = true;
          saveRecordBtn.textContent = 'Guardando...';
          try {
            const arrayBuffer = await recordedData.blob.arrayBuffer();
            const mimeType = recordedData.mimeType || 'audio/webm';
            const ext = getExtensionFromMime(mimeType, 'grabacion.webm');
            const maxOrder = state.sounds.reduce((m, s) => Math.max(m, s.order ?? 0), -1);
            await addSound(
              board.id,
              {
                name: recordNameInput.value.trim() || 'Grabación',
                mimeType,
                fileName: `grabacion.${ext}`,
                duration: Number.isFinite(recordedData.duration) ? recordedData.duration : 0,
                order: maxOrder + 1,
              },
              arrayBuffer
            );
            navigator.storage?.persist?.().catch(() => {});
            await Promise.all([loadBoardSounds(board.id), refreshBoardsAndCounts()]);
            closeModal();
            render();
            showToast('Grabación guardada');
          } catch (err) {
            showToast(err.message || 'No se pudo guardar la grabación.', 'error');
            saveRecordBtn.disabled = false;
            saveRecordBtn.textContent = 'Guardar';
          }
        });
      },
    }
  );
}

function openSoundActionsModal(soundId) {
  const sound = state.sounds.find((s) => s.id === soundId);
  if (!sound) return;

  let selectedColor = sound.color || null;
  let loopEnabled = Boolean(sound.loop);
  let volumePct = Math.round((sound.volume ?? 1) * 100);

  openModal(
    `
      <div class="modal-header">
        <h2 class="modal-title">Editar sonido</h2>
        <button type="button" class="icon-btn" data-action="close-modal" aria-label="Cerrar">${icons.close}</button>
      </div>
      <form id="edit-sound-form" class="modal-body">
        <div class="form-field">
          <label class="form-label" for="edit-sound-name">Nombre</label>
          <input id="edit-sound-name" class="text-input" type="text" value="${escapeHtml(sound.name)}" required maxlength="80" />
        </div>

        <div class="form-field">
          <span class="form-label">Volumen individual</span>
          <div class="volume-row">
            <span>${icons.volume}</span>
            <input id="sound-volume-slider" type="range" min="0" max="150" value="${volumePct}" />
            <span id="sound-volume-label" class="volume-value">${volumePct}%</span>
          </div>
        </div>

        <label class="toggle-row" style="cursor:pointer;">
          <span style="display:flex;align-items:center;gap:10px;">
            ${icons.loop}
            <span>Reproducir en bucle</span>
          </span>
          <input id="sound-loop-checkbox" type="checkbox" ${loopEnabled ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--accent);" />
        </label>

        <div class="form-field">
          <span class="form-label">Color de acento</span>
          <div class="color-swatches">
            ${ACCENT_COLORS.map((c) => {
              const selected = selectedColor === c.hex;
              if (!c.hex) {
                return `<button type="button" class="color-swatch is-none${selected ? ' is-selected' : ''}" data-pick-color="" title="${c.label}">${selected ? icons.check : icons.close}</button>`;
              }
              return `<button type="button" class="color-swatch${selected ? ' is-selected' : ''}" style="background:${c.hex}" data-pick-color="${c.hex}" title="${c.label}">${selected ? icons.check : ''}</button>`;
            }).join('')}
          </div>
        </div>

        <div class="action-list">
          <button type="button" class="action-list-btn" id="sound-replace-btn">
            ${icons.replace}<span>Reemplazar archivo de audio</span>
          </button>
          <button type="button" class="action-list-btn" id="sound-share-btn">
            ${icons.share}<span>Compartir sonido</span>
          </button>
          <button type="button" class="action-list-btn" id="sound-download-btn">
            ${icons.download}<span>Descargar sonido</span>
          </button>
          <button type="button" class="action-list-btn is-danger" id="sound-delete-btn">
            ${icons.trash}<span>Eliminar sonido</span>
          </button>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" data-action="close-modal">Cancelar</button>
          <button type="submit" class="btn btn-primary">Guardar</button>
        </div>
      </form>
    `,
    {
      onMount(root) {
        const form = root.querySelector('#edit-sound-form');
        const nameInput = root.querySelector('#edit-sound-name');
        const volSlider = root.querySelector('#sound-volume-slider');
        const volLabel = root.querySelector('#sound-volume-label');
        const loopCb = root.querySelector('#sound-loop-checkbox');

        volSlider?.addEventListener('input', (e) => {
          volumePct = Number(e.target.value);
          volLabel.textContent = `${volumePct}%`;
        });

        loopCb?.addEventListener('change', (e) => {
          loopEnabled = e.target.checked;
        });

        root.querySelectorAll('[data-pick-color]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const val = btn.getAttribute('data-pick-color');
            selectedColor = val || null;
            root.querySelectorAll('[data-pick-color]').forEach((b) => {
              const bVal = b.getAttribute('data-pick-color') || null;
              const isSel = bVal === selectedColor;
              b.classList.toggle('is-selected', isSel);
              if (!bVal) {
                b.innerHTML = isSel ? icons.check : icons.close;
              } else {
                b.innerHTML = isSel ? icons.check : '';
              }
            });
          });
        });

        root.querySelector('#sound-replace-btn')?.addEventListener('click', () => {
          state.replacingSoundId = sound.id;
          inputReplaceAudio.click();
        });

        root.querySelector('#sound-share-btn')?.addEventListener('click', async () => {
          try {
            const res = await shareSingleSound(sound);
            if (res.mode === 'download') showToast(`Descargado ${res.fileName}`);
          } catch (err) {
            showToast(err.message || 'No se pudo compartir el sonido.', 'error');
          }
        });

        root.querySelector('#sound-download-btn')?.addEventListener('click', async () => {
          try {
            const res = await downloadSingleSound(sound);
            showToast(`Descargado ${res.fileName}`);
          } catch (err) {
            showToast(err.message || 'No se pudo descargar el sonido.', 'error');
          }
        });

        root.querySelector('#sound-delete-btn')?.addEventListener('click', () => {
          openConfirmModal({
            title: 'Eliminar sonido',
            message: `¿Seguro que quieres eliminar “${sound.name}”?`,
            confirmLabel: 'Eliminar',
            danger: true,
            onConfirm: async () => {
              audioEngine.evict(sound.id);
              await deleteSound(sound.id);
              await Promise.all([loadBoardSounds(sound.boardId), refreshBoardsAndCounts()]);
              render();
              showToast('Sonido eliminado');
            },
          });
        });

        form?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = nameInput.value.trim();
          if (!name) return;
          try {
            await updateSound(sound.id, {
              name,
              volume: volumePct / 100,
              loop: loopEnabled,
              color: selectedColor,
            });
            audioEngine.updateSoundParams(sound.id, {
              volume: volumePct / 100,
              loop: loopEnabled,
            });
            await loadBoardSounds(sound.boardId);
            closeModal();
            render();
            showToast('Sonido actualizado');
          } catch (err) {
            showToast(err.message || 'No se pudo guardar los cambios.', 'error');
          }
        });
      },
    }
  );
}

async function importAudioFiles(boardId, fileList, singleCustomName = null, { strictFilter = false } = {}) {
  const rawFiles = Array.from(fileList || []).filter(Boolean);
  const validFiles = rawFiles.filter((f) => isSupportedAudioFile(f, { strict: strictFilter }));
  const skippedCount = rawFiles.length - validFiles.length;

  if (validFiles.length === 0) {
    showToast('No se encontraron archivos de audio compatibles.', 'error');
    return;
  }

  let maxOrder = state.sounds.reduce((m, s) => Math.max(m, s.order ?? 0), -1);
  let added = 0;
  let failed = 0;

  for (const file of validFiles) {
    try {
      // Read bytes completely BEFORE opening any IndexedDB transaction
      const arrayBuffer = await file.arrayBuffer();
      if (!arrayBuffer || arrayBuffer.byteLength === 0) {
        failed += 1;
        continue;
      }

      const title = validFiles.length === 1 && singleCustomName
        ? singleCustomName
        : cleanFileNameToTitle(file.name);

      maxOrder += 1;
      await addSound(
        boardId,
        {
          name: title,
          mimeType: file.type || 'audio/mpeg',
          fileName: file.name,
          duration: 0,
          order: maxOrder,
        },
        arrayBuffer
      );
      added += 1;
    } catch (err) {
      failed += 1;
      console.warn('No se pudo importar archivo de audio:', file?.name, err);
    }
  }

  if (added > 0) {
    navigator.storage?.persist?.().catch(() => {});
    await refreshBoardsAndCounts();
    if (state.currentBoardId === boardId) {
      await loadBoardSounds(boardId);
    }
    render();
  }

  const totalNotAdded = failed + skippedCount;
  if (added === 0) {
    showToast('No se pudieron leer los archivos seleccionados.', 'error');
  } else if (totalNotAdded > 0) {
    showToast(`${added} añadidos (${totalNotAdded} omitidos o con error)`);
  } else {
    showToast(added === 1 ? '1 sonido añadido' : `${added} sonidos añadidos`);
  }
}

async function moveSoundByOffset(soundId, delta) {
  const board = getCurrentBoard();
  if (!board) return;
  const currentList = sortSounds(state.sounds, board.sortBy || 'custom');
  const idx = currentList.findIndex((s) => s.id === soundId);
  const targetIdx = idx + delta;
  if (idx === -1 || targetIdx < 0 || targetIdx >= currentList.length) return;

  const [moved] = currentList.splice(idx, 1);
  currentList.splice(targetIdx, 0, moved);
  const orderedIds = currentList.map((s) => s.id);
  await reorderSounds(board.id, orderedIds);
  await Promise.all([refreshBoardsAndCounts(), loadBoardSounds(board.id)]);
  render();
}

async function moveSoundBeforeTarget(sourceId, targetId) {
  const board = getCurrentBoard();
  if (!board || sourceId === targetId) return;
  const currentList = sortSounds(state.sounds, board.sortBy || 'custom');
  const fromIdx = currentList.findIndex((s) => s.id === sourceId);
  const toIdx = currentList.findIndex((s) => s.id === targetId);
  if (fromIdx === -1 || toIdx === -1) return;

  const [moved] = currentList.splice(fromIdx, 1);
  currentList.splice(toIdx, 0, moved);
  await reorderSounds(board.id, currentList.map((s) => s.id));
  await Promise.all([refreshBoardsAndCounts(), loadBoardSounds(board.id)]);
  render();
}

async function handleAction(action, target) {
  const board = getCurrentBoard();

  switch (action) {
    case 'new-board':
    case 'drawer-new-board':
      closeDrawer();
      openNewBoardModal();
      break;
    case 'open-drawer':
      state.drawerOpen = true;
      closeMenu();
      renderDrawer();
      break;
    case 'close-drawer':
      closeDrawer();
      break;
    case 'toggle-home-menu':
      state.openMenu = state.openMenu === 'home' ? null : 'home';
      renderMenu();
      break;
    case 'toggle-board-menu':
      state.openMenu = state.openMenu === 'board' ? null : 'board';
      renderMenu();
      break;
    case 'toggle-volume-menu':
      state.openMenu = state.openMenu === 'volume' ? null : 'volume';
      renderMenu();
      break;
    case 'close-menu':
      closeMenu();
      break;
    case 'close-modal':
      closeModal();
      break;
    case 'menu-open-sort':
      state.openMenu = 'sort';
      renderMenu();
      break;
    case 'open-search':
      closeMenu();
      state.searchOpen = true;
      render();
      break;
    case 'close-search':
      state.searchOpen = false;
      state.searchQuery = '';
      render();
      break;
    case 'clear-search':
      state.searchQuery = '';
      render();
      break;
    case 'add-sound':
      openAddSoundModal();
      break;
    case 'menu-add-multiple':
      closeMenu();
      inputMultipleAudio.click();
      break;
    case 'menu-edit-board':
      closeMenu();
      if (board) openEditBoardModal(board.id);
      break;
    case 'exit-edit-mode':
      state.editMode = false;
      render();
      break;
    case 'menu-share-board':
      closeMenu();
      if (!board) return;
      try {
        const res = await shareBoard(board.id);
        if (res.mode === 'download') {
          showToast(`Copia descargada: ${res.fileName}`);
        } else if (res.mode === 'share') {
          showToast('Soundboard compartido');
        }
      } catch (err) {
        showToast(err.message || 'No se pudo compartir el soundboard.', 'error');
      }
      break;
    case 'menu-backup-board':
      closeMenu();
      if (!board) return;
      try {
        const res = await downloadBackup([board.id]);
        showToast(`Copia creada: ${res.fileName}`);
      } catch (err) {
        showToast(err.message || 'No se pudo crear la copia de seguridad.', 'error');
      }
      break;
    case 'export-all-backup':
      closeMenu();
      try {
        const res = await downloadBackup(null);
        showToast(`Copia creada (${res.boardsCount} boards, ${res.soundsCount} sonidos)`);
      } catch (err) {
        showToast(err.message || 'No se pudo crear la copia de seguridad.', 'error');
      }
      break;
    case 'import-backup':
      closeMenu();
      inputImportBackup.click();
      break;
    case 'toggle-theme':
      state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
      saveSettings(state.settings);
      applyTheme();
      closeMenu();
      break;
    case 'install-pwa':
      closeMenu();
      if (state.deferredInstallPrompt) {
        state.deferredInstallPrompt.prompt();
        await state.deferredInstallPrompt.userChoice.catch(() => {});
        state.deferredInstallPrompt = null;
      }
      break;
    case 'stop-all-sounds':
      audioEngine.stopAll();
      closeMenu();
      break;
    default:
      break;
  }
}

// Event delegation for clicks
let backdropPointerDown = false;

document.addEventListener('pointerdown', (event) => {
  backdropPointerDown = Boolean(event.target.matches?.('[data-modal-backdrop="true"]'));
}, true);

document.addEventListener('click', async (event) => {
  // Backdrop click closes modal only if pointer started on the backdrop itself
  if (event.target.matches('[data-modal-backdrop="true"]')) {
    if (backdropPointerDown) {
      closeModal();
    }
    backdropPointerDown = false;
    return;
  }

  // Sound edit controls in edit mode
  const moveBtn = event.target.closest('[data-move-sound]');
  if (moveBtn) {
    event.stopPropagation();
    if (moveBtn.disabled) return;
    const dir = moveBtn.getAttribute('data-move-sound');
    const id = moveBtn.getAttribute('data-move-id');
    await moveSoundByOffset(id, dir === 'left' ? -1 : 1);
    return;
  }

  const editSoundMiniBtn = event.target.closest('[data-edit-sound-id]');
  if (editSoundMiniBtn) {
    event.stopPropagation();
    openSoundActionsModal(editSoundMiniBtn.getAttribute('data-edit-sound-id'));
    return;
  }

  // Sound tile tap
  const soundTile = event.target.closest('.sound-tile');
  if (soundTile) {
    if (performance.now() < state.suppressTileClickUntil) {
      state.suppressTileClickUntil = 0;
      return;
    }
    const soundId = soundTile.getAttribute('data-sound-id');
    if (state.editMode) {
      openSoundActionsModal(soundId);
      return;
    }
    const sound = state.sounds.find((s) => s.id === soundId);
    if (sound) {
      try {
        await audioEngine.toggle(sound);
      } catch (err) {
        showToast(err.message || 'No se pudo reproducir el sonido.', 'error');
      }
    }
    return;
  }

  // Edit board pencil icon on Home card
  const editBoardBtn = event.target.closest('[data-edit-board]');
  if (editBoardBtn) {
    event.stopPropagation();
    openEditBoardModal(editBoardBtn.getAttribute('data-edit-board'));
    return;
  }

  // Open board card on Home
  const openBoardCard = event.target.closest('[data-open-board]');
  if (openBoardCard) {
    navigateToBoard(openBoardCard.getAttribute('data-open-board'));
    return;
  }

  // Drawer links
  const drawerHome = event.target.closest('[data-drawer-home]');
  if (drawerHome) {
    closeDrawer();
    navigateToHome();
    return;
  }

  const drawerBoard = event.target.closest('[data-drawer-board]');
  if (drawerBoard) {
    closeDrawer();
    navigateToBoard(drawerBoard.getAttribute('data-drawer-board'));
    return;
  }

  // Sort option
  const sortBtn = event.target.closest('[data-sort-by]');
  if (sortBtn) {
    const sortBy = sortBtn.getAttribute('data-sort-by');
    const board = getCurrentBoard();
    if (board) {
      await updateBoard(board.id, { sortBy });
      await refreshBoardsAndCounts();
      closeMenu();
      if (sortBy === 'custom') {
        state.editMode = true;
      }
      render();
      showToast(`Ordenado: ${SORT_LABELS[sortBy] || sortBy}`);
    }
    return;
  }

  // Playback mode segmented toggle
  const modeBtn = event.target.closest('[data-playback-mode]');
  if (modeBtn) {
    state.settings.playbackMode = modeBtn.getAttribute('data-playback-mode');
    saveSettings(state.settings);
    audioEngine.setPlaybackMode(state.settings.playbackMode);
    renderMenu();
    return;
  }

  // Tap playing behavior segmented toggle
  const tapBtn = event.target.closest('[data-tap-behavior]');
  if (tapBtn) {
    state.settings.tapPlayingBehavior = tapBtn.getAttribute('data-tap-behavior');
    saveSettings(state.settings);
    audioEngine.setTapPlayingBehavior(state.settings.tapPlayingBehavior);
    renderMenu();
    return;
  }

  // Generic data-action buttons
  const actionBtn = event.target.closest('[data-action]');
  if (actionBtn) {
    await handleAction(actionBtn.getAttribute('data-action'), actionBtn);
  }
});

// Keyboard accessibility for board cards
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    resetDropOverlay();
    if (modalRoot.children.length > 0) closeModal();
    else if (state.openMenu) closeMenu();
    else if (state.drawerOpen) closeDrawer();
    else if (state.searchOpen) {
      state.searchOpen = false;
      state.searchQuery = '';
      render();
    }
    return;
  }

  if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('.board-card')) {
    event.preventDefault();
    navigateToBoard(event.target.getAttribute('data-open-board'));
  }
});

// Context menu (right-click) opens sound edit sheet
document.addEventListener('contextmenu', (event) => {
  const tile = event.target.closest('.sound-tile');
  if (!tile) return;
  event.preventDefault();
  cancelLongPress();
  const soundId = tile.getAttribute('data-sound-id');
  if (
    state.lastLongPress.id === soundId &&
    performance.now() - state.lastLongPress.at < 600
  ) {
    return;
  }
  openSoundActionsModal(soundId);
});

// Long-press for mobile (canceled if scrolling >10px or second finger touches)
let longPressTimer = null;
let pressStartX = 0;
let pressStartY = 0;

document.addEventListener('pointerdown', (event) => {
  if (state.suppressTileClickUntil && performance.now() >= state.suppressTileClickUntil) {
    state.suppressTileClickUntil = 0;
  }
  if (!event.isPrimary) {
    cancelLongPress();
    return;
  }
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  const tile = event.target.closest('.sound-tile');
  if (!tile || state.editMode) return;
  pressStartX = event.clientX;
  pressStartY = event.clientY;
  const soundId = tile.getAttribute('data-sound-id');

  clearTimeout(longPressTimer);
  longPressTimer = setTimeout(() => {
    const now = performance.now();
    state.suppressTileClickUntil = now + 800;
    state.lastLongPress = { id: soundId, at: now };
    longPressTimer = null;
    if (navigator.vibrate) navigator.vibrate(15);
    openSoundActionsModal(soundId);
  }, 500);
});

document.addEventListener('pointermove', (event) => {
  if (!longPressTimer) return;
  const dx = event.clientX - pressStartX;
  const dy = event.clientY - pressStartY;
  if (Math.hypot(dx, dy) > 10) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
});

const cancelLongPress = () => {
  if (longPressTimer) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
};
document.addEventListener('pointerup', cancelLongPress);
document.addEventListener('pointercancel', cancelLongPress);

// Drag & Drop reordering in edit mode + OS file drag-and-drop import
let fileDragDepth = 0;

function resetDropOverlay() {
  fileDragDepth = 0;
  dropOverlay.hidden = true;
}

window.addEventListener('blur', resetDropOverlay);

document.addEventListener('dragstart', (event) => {
  const tile = event.target.closest('.sound-tile[draggable="true"]');
  if (!tile || !state.editMode) return;
  state.dragSourceId = tile.getAttribute('data-sound-id');
  tile.classList.add('is-dragging');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', state.dragSourceId);
});

document.addEventListener('dragend', () => {
  resetDropOverlay();
  state.dragSourceId = null;
  document.querySelectorAll('.sound-tile.is-dragging, .sound-tile.is-drag-over').forEach((el) => {
    el.classList.remove('is-dragging', 'is-drag-over');
  });
});

document.addEventListener('dragenter', (event) => {
  if (state.dragSourceId) return;
  if (event.dataTransfer?.types?.includes('Files') && getCurrentBoard()) {
    event.preventDefault();
    fileDragDepth += 1;
    dropOverlay.hidden = false;
  }
});

document.addEventListener('dragover', (event) => {
  if (state.dragSourceId) {
    const tile = event.target.closest('.sound-tile[draggable="true"]');
    if (tile) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      document.querySelectorAll('.sound-tile.is-drag-over').forEach((el) =>
        el.classList.toggle('is-drag-over', el === tile)
      );
    }
    return;
  }
  if (event.dataTransfer?.types?.includes('Files') && getCurrentBoard()) {
    event.preventDefault();
  }
});

document.addEventListener('dragleave', () => {
  if (state.dragSourceId) return;
  if (fileDragDepth > 0) {
    fileDragDepth -= 1;
    if (fileDragDepth === 0) {
      dropOverlay.hidden = true;
    }
  }
});

document.addEventListener('drop', async (event) => {
  if (state.dragSourceId) {
    event.preventDefault();
    const targetTile = event.target.closest('.sound-tile[draggable="true"]');
    const sourceId = state.dragSourceId;
    state.dragSourceId = null;
    document.querySelectorAll('.sound-tile.is-dragging, .sound-tile.is-drag-over').forEach((el) => {
      el.classList.remove('is-dragging', 'is-drag-over');
    });
    if (targetTile) {
      const targetId = targetTile.getAttribute('data-sound-id');
      await moveSoundBeforeTarget(sourceId, targetId);
    }
    return;
  }

  resetDropOverlay();
  const board = getCurrentBoard();
  if (board && event.dataTransfer?.files?.length) {
    event.preventDefault();
    try {
      await importAudioFiles(board.id, event.dataTransfer.files, null, { strictFilter: true });
    } catch (err) {
      showToast(err.message || 'No se pudieron importar los archivos.', 'error');
    }
  }
});

// Hidden file inputs — reset value in finally so Android/iOS content:// URIs stay readable
inputMultipleAudio.addEventListener('change', async () => {
  const board = getCurrentBoard();
  const files = Array.from(inputMultipleAudio.files || []);
  try {
    if (!board || files.length === 0) return;
    await importAudioFiles(board.id, files);
  } catch (err) {
    showToast(err.message || 'No se pudieron añadir los archivos.', 'error');
  } finally {
    inputMultipleAudio.value = '';
  }
});

inputReplaceAudio.addEventListener('change', async () => {
  const soundId = state.replacingSoundId;
  const file = inputReplaceAudio.files?.[0];
  state.replacingSoundId = null;

  try {
    if (!soundId || !file) return;
    const arrayBuffer = await file.arrayBuffer();
    if (!arrayBuffer || arrayBuffer.byteLength === 0) {
      throw new Error('El archivo de audio está vacío.');
    }
    await replaceSoundAudio(soundId, arrayBuffer, file.type || 'audio/mpeg', file.name, 0);
    audioEngine.evict(soundId);
    const board = getCurrentBoard();
    if (board) {
      await loadBoardSounds(board.id);
    }
    closeModal();
    render();
    showToast('Audio reemplazado');
  } catch (err) {
    showToast(err.message || 'No se pudo reemplazar el audio.', 'error');
  } finally {
    inputReplaceAudio.value = '';
  }
});

inputImportBackup.addEventListener('change', async () => {
  const file = inputImportBackup.files?.[0];
  try {
    if (!file) return;
    const { boardsCount, soundsCount } = await importBackupFile(file);
    await refreshBoardsAndCounts();
    render();
    showToast(`Importado: ${boardsCount} soundboard(s) y ${soundsCount} sonido(s)`);
  } catch (err) {
    showToast(err.message || 'No se pudo importar la copia de seguridad.', 'error');
  } finally {
    inputImportBackup.value = '';
  }
});

// Audio playback updates (without tearing down DOM)
audioEngine.subscribe(({ playingIds, progressById }) => {
  state.playingIds = new Set(playingIds);
  state.progressById = progressById;
  syncPlayingUI();
});

// PWA install prompt
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  state.deferredInstallPrompt = event;
});

window.addEventListener('appinstalled', () => {
  state.deferredInstallPrompt = null;
  showToast('Soundboards instalada correctamente');
});

// Hash routing
window.addEventListener('hashchange', syncRoute);

// Register Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// Init
applyTheme();
applyAudioSettings();
syncRoute();
