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
  'audio/mpeg3': 'mp3',
  'audio/x-mpeg-3': 'mp3',
  'audio/wav': 'wav',
  'audio/wave': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'application/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'video/mp4': 'm4a',
  'audio/mp4a-latm': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/3gpp': '3gp',
  'video/3gpp': '3gp',
  'audio/3gpp2': '3g2',
  'video/3gpp2': '3g2',
  'audio/amr': 'amr',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
  'audio/x-caf': 'caf',
  'audio/x-ms-wma': 'wma',
};

const AUDIO_EXT_RE = /\.(mp3|wav|wave|ogg|oga|opus|m4a|m4b|mp4|aac|flac|webm|weba|3gp|3ga|3g2|amr|awb|caf|aif|aiff|aifc|wma|mka|mid|midi)$/i;
const NON_AUDIO_EXT_RE = /\.(zip|json|txt|pdf|jpg|jpeg|png|gif|webp|svg|html|css|js|mjs|apk|exe|doc|docx|xls|xlsx)$/i;
const MOBILE_MEDIA_CONTAINER_MIMES = new Set(['video/mp4', 'video/3gpp', 'video/3gpp2', 'video/webm']);

export function isSupportedAudioFile(file, { strict = false } = {}) {
  if (!file || typeof file.name !== 'string') return false;
  const mime = String(file.type || '').split(';')[0].trim().toLowerCase();
  if (mime.startsWith('audio/') || mime === 'application/ogg') return true;
  if (AUDIO_EXT_RE.test(file.name)) return true;
  if (strict) return false;
  if (MOBILE_MEDIA_CONTAINER_MIMES.has(mime)) {
    return !NON_AUDIO_EXT_RE.test(file.name);
  }
  if (mime === '' || mime === 'application/octet-stream') {
    return !NON_AUDIO_EXT_RE.test(file.name);
  }
  return false;
}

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
