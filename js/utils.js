const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function cleanFileNameToTitle(fileName) {
  const raw = String(fileName ?? '').trim();
  if (!raw) return 'Sonido sin nombre';
  const baseName = raw.replace(/^.*[\\/]/, '');
  const withoutExt = baseName.replace(/\.[^.]+$/, '');
  const cleaned = withoutExt
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || baseName || 'Sonido sin nombre';
}

export function formatDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return '0:00';
  const totalSeconds = Math.floor(value);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function sortSounds(sounds, sortBy = 'custom') {
  const list = Array.isArray(sounds) ? [...sounds] : [];
  switch (sortBy) {
    case 'name-asc':
      return list.sort((a, b) =>
        String(a.name ?? '').localeCompare(String(b.name ?? ''), 'es', {
          sensitivity: 'base',
          numeric: true,
        })
      );
    case 'name-desc':
      return list.sort((a, b) =>
        String(b.name ?? '').localeCompare(String(a.name ?? ''), 'es', {
          sensitivity: 'base',
          numeric: true,
        })
      );
    case 'date-desc':
      return list.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    case 'date-asc':
      return list.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
    case 'custom':
    default:
      return list.sort((a, b) => {
        const orderDiff = (a.order ?? 0) - (b.order ?? 0);
        if (orderDiff !== 0) return orderDiff;
        return (a.createdAt ?? 0) - (b.createdAt ?? 0);
      });
  }
}

export function filterSounds(sounds, query) {
  const list = Array.isArray(sounds) ? sounds : [];
  const normQuery = normalizeText(query);
  if (!normQuery) return [...list];
  return list.filter((sound) => normalizeText(sound.name).includes(normQuery));
}

export function sanitizeDownloadName(name) {
  const cleaned = String(name ?? '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  return cleaned || 'soundboard';
}

const MIME_EXTENSION_MAP = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/wave': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
};

export function getExtensionFromMime(mimeType, fallbackFileName = '') {
  const normalizedMime = String(mimeType ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (MIME_EXTENSION_MAP[normalizedMime]) {
    return MIME_EXTENSION_MAP[normalizedMime];
  }
  const match = String(fallbackFileName ?? '').match(/\.([a-zA-Z0-9]{1,8})$/);
  if (match) {
    return match[1].toLowerCase();
  }
  return 'bin';
}

export function generateId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
