import { generateId } from './utils.js';

const DB_NAME = 'SoundboardDB';
const DB_VERSION = 1;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('boards')) {
        db.createObjectStore('boards', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('sounds')) {
        const soundsStore = db.createObjectStore('sounds', { keyPath: 'id' });
        soundsStore.createIndex('by_boardId', 'boardId', { unique: false });
      }
      if (!db.objectStoreNames.contains('blobs')) {
        const blobsStore = db.createObjectStore('blobs', { keyPath: 'id' });
        blobsStore.createIndex('by_boardId', 'boardId', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error('No se pudo abrir la base de datos local.'));
    };
  });
  return dbPromise;
}

function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Error en la transacción de IndexedDB.'));
    tx.onabort = () => reject(tx.error || new Error('Transacción cancelada en IndexedDB.'));
  });
}

export async function getAllBoards() {
  const db = await openDB();
  const tx = db.transaction('boards', 'readonly');
  const boards = await reqToPromise(tx.objectStore('boards').getAll());
  return boards.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

export async function getBoard(id) {
  const db = await openDB();
  const tx = db.transaction('boards', 'readonly');
  return (await reqToPromise(tx.objectStore('boards').get(id))) || null;
}

export async function createBoard({ name, columns = 3, sortBy = 'custom' }) {
  const db = await openDB();
  const now = Date.now();
  const board = {
    id: generateId(),
    name: String(name || 'Nuevo soundboard').trim() || 'Nuevo soundboard',
    columns: [2, 3, 4].includes(Number(columns)) ? Number(columns) : 3,
    sortBy,
    createdAt: now,
    updatedAt: now,
  };
  const tx = db.transaction('boards', 'readwrite');
  tx.objectStore('boards').put(board);
  await txDone(tx);
  return board;
}

export async function updateBoard(id, patch) {
  const db = await openDB();
  const tx = db.transaction('boards', 'readwrite');
  const store = tx.objectStore('boards');
  const existing = await reqToPromise(store.get(id));
  if (!existing) {
    tx.abort();
    throw new Error('El soundboard no existe.');
  }
  const updated = {
    ...existing,
    ...patch,
    id: existing.id,
    updatedAt: Date.now(),
  };
  if (typeof updated.name === 'string') {
    updated.name = updated.name.trim() || existing.name;
  }
  store.put(updated);
  await txDone(tx);
  return updated;
}

export async function deleteBoard(id) {
  const db = await openDB();
  const tx = db.transaction(['boards', 'sounds', 'blobs'], 'readwrite');
  tx.objectStore('boards').delete(id);

  const soundKeys = await reqToPromise(
    tx.objectStore('sounds').index('by_boardId').getAllKeys(id)
  );
  const soundsStore = tx.objectStore('sounds');
  for (const key of soundKeys) {
    soundsStore.delete(key);
  }

  const blobKeys = await reqToPromise(
    tx.objectStore('blobs').index('by_boardId').getAllKeys(id)
  );
  const blobsStore = tx.objectStore('blobs');
  for (const key of blobKeys) {
    blobsStore.delete(key);
  }

  await txDone(tx);
  return { deletedSoundIds: soundKeys };
}

export async function getSoundsByBoard(boardId) {
  const db = await openDB();
  const tx = db.transaction('sounds', 'readonly');
  return await reqToPromise(tx.objectStore('sounds').index('by_boardId').getAll(boardId));
}

export async function getSoundCountsByBoard() {
  const db = await openDB();
  const tx = db.transaction('sounds', 'readonly');
  const allSounds = await reqToPromise(tx.objectStore('sounds').getAll());
  const counts = {};
  for (const sound of allSounds) {
    counts[sound.boardId] = (counts[sound.boardId] || 0) + 1;
  }
  return counts;
}

/**
 * Adds a new sound and its audio ArrayBuffer atomically.
 * IMPORTANT: Read file.arrayBuffer() before calling this function.
 */
export async function addSound(boardId, soundMeta, arrayBuffer) {
  if (!(arrayBuffer instanceof ArrayBuffer)) {
    throw new TypeError('arrayBuffer debe ser una instancia de ArrayBuffer.');
  }
  const db = await openDB();
  const tx = db.transaction(['sounds', 'blobs', 'boards'], 'readwrite');
  const now = Date.now();
  const id = soundMeta.id || generateId();

  const sound = {
    id,
    boardId,
    name: String(soundMeta.name || 'Sonido').trim() || 'Sonido',
    mimeType: soundMeta.mimeType || 'audio/mpeg',
    fileName: soundMeta.fileName || '',
    duration: Number.isFinite(soundMeta.duration) ? soundMeta.duration : 0,
    volume: Number.isFinite(soundMeta.volume) ? soundMeta.volume : 1,
    loop: Boolean(soundMeta.loop),
    color: soundMeta.color || null,
    order: Number.isFinite(soundMeta.order) ? soundMeta.order : now,
    createdAt: Number.isFinite(soundMeta.createdAt) ? soundMeta.createdAt : now,
  };

  tx.objectStore('sounds').put(sound);
  tx.objectStore('blobs').put({
    id,
    boardId,
    data: arrayBuffer,
    mimeType: sound.mimeType,
  });

  const board = await reqToPromise(tx.objectStore('boards').get(boardId));
  if (board) {
    board.updatedAt = now;
    tx.objectStore('boards').put(board);
  }

  await txDone(tx);
  return sound;
}

export async function updateSound(id, patch) {
  const db = await openDB();
  const tx = db.transaction('sounds', 'readwrite');
  const store = tx.objectStore('sounds');
  const existing = await reqToPromise(store.get(id));
  if (!existing) {
    tx.abort();
    throw new Error('El sonido no existe.');
  }
  const updated = {
    ...existing,
    ...patch,
    id: existing.id,
    boardId: existing.boardId,
  };
  if (typeof updated.name === 'string') {
    updated.name = updated.name.trim() || existing.name;
  }
  store.put(updated);
  await txDone(tx);
  return updated;
}

export async function replaceSoundAudio(id, arrayBuffer, mimeType, fileName, duration = 0) {
  if (!(arrayBuffer instanceof ArrayBuffer)) {
    throw new TypeError('arrayBuffer debe ser una instancia de ArrayBuffer.');
  }
  const db = await openDB();
  const tx = db.transaction(['sounds', 'blobs'], 'readwrite');
  const soundsStore = tx.objectStore('sounds');
  const existing = await reqToPromise(soundsStore.get(id));
  if (!existing) {
    tx.abort();
    throw new Error('El sonido no existe.');
  }
  const updated = {
    ...existing,
    mimeType: mimeType || existing.mimeType || 'audio/mpeg',
    fileName: fileName || existing.fileName || '',
    duration: Number.isFinite(duration) ? duration : 0,
  };
  soundsStore.put(updated);
  tx.objectStore('blobs').put({
    id,
    boardId: existing.boardId,
    data: arrayBuffer,
    mimeType: updated.mimeType,
  });
  await txDone(tx);
  return updated;
}

export async function deleteSound(id) {
  const db = await openDB();
  const tx = db.transaction(['sounds', 'blobs'], 'readwrite');
  tx.objectStore('sounds').delete(id);
  tx.objectStore('blobs').delete(id);
  await txDone(tx);
}

export async function reorderSounds(boardId, orderedIds) {
  const db = await openDB();
  const tx = db.transaction(['sounds', 'boards'], 'readwrite');
  const soundsStore = tx.objectStore('sounds');
  const all = await reqToPromise(soundsStore.index('by_boardId').getAll(boardId));
  const byId = new Map(all.map((s) => [s.id, s]));

  orderedIds.forEach((id, index) => {
    const sound = byId.get(id);
    if (sound) {
      sound.order = index;
      soundsStore.put(sound);
    }
  });

  const board = await reqToPromise(tx.objectStore('boards').get(boardId));
  if (board) {
    board.sortBy = 'custom';
    board.updatedAt = Date.now();
    tx.objectStore('boards').put(board);
  }

  await txDone(tx);
}

export async function getSoundAudio(id) {
  const db = await openDB();
  const tx = db.transaction('blobs', 'readonly');
  const record = await reqToPromise(tx.objectStore('blobs').get(id));
  if (!record) return null;
  return record;
}
