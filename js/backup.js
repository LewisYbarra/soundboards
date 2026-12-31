import { createZip, parseZipAsync } from './zip.js';
import {
  getAllBoards,
  getBoard,
  getSoundsByBoard,
  getSoundAudio,
  createBoard,
  addSound,
} from './db.js';
import { getExtensionFromMime, sanitizeDownloadName, sortSounds } from './utils.js';

const BACKUP_FORMAT = 'soundboard-pwa-backup';
const BACKUP_VERSION = 1;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

function triggerBlobDownload(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export async function exportBoardsBackup(boardIds = null) {
  const allBoards = await getAllBoards();
  const targetBoards = Array.isArray(boardIds) && boardIds.length > 0
    ? allBoards.filter((b) => boardIds.includes(b.id))
    : allBoards;

  if (targetBoards.length === 0) {
    throw new Error('No hay soundboards para exportar.');
  }

  const entries = [];
  const manifestBoards = [];
  const manifestSounds = [];

  for (const board of targetBoards) {
    manifestBoards.push({
      id: board.id,
      name: board.name,
      columns: board.columns ?? 3,
      sortBy: board.sortBy ?? 'custom',
      createdAt: board.createdAt ?? Date.now(),
    });

    const sounds = sortSounds(await getSoundsByBoard(board.id), 'custom');
    for (const sound of sounds) {
      const audioRecord = await getSoundAudio(sound.id);
      if (!audioRecord || !audioRecord.data) continue;
      const ext = getExtensionFromMime(sound.mimeType || audioRecord.mimeType, sound.fileName);
      const entryPath = `audio/${sound.id}.${ext}`;
      entries.push({
        name: entryPath,
        data: new Uint8Array(audioRecord.data),
      });
      manifestSounds.push({
        id: sound.id,
        boardId: board.id,
        name: sound.name,
        mimeType: sound.mimeType || audioRecord.mimeType || 'audio/mpeg',
        fileName: sound.fileName || `${sound.name}.${ext}`,
        duration: sound.duration ?? 0,
        volume: sound.volume ?? 1,
        loop: Boolean(sound.loop),
        color: sound.color || null,
        order: sound.order ?? 0,
        createdAt: sound.createdAt ?? Date.now(),
        entryPath,
      });
    }
  }

  const manifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    boards: manifestBoards,
    sounds: manifestSounds,
  };

  entries.unshift({
    name: 'manifest.json',
    data: textEncoder.encode(JSON.stringify(manifest, null, 2)),
  });

  const zipBytes = createZip(entries);
  const blob = new Blob([zipBytes], { type: 'application/zip' });
  const dateTag = new Date().toISOString().slice(0, 10);
  const baseName = targetBoards.length === 1
    ? `soundboard-${sanitizeDownloadName(targetBoards[0].name)}-${dateTag}`
    : `soundboards-backup-${dateTag}`;

  return { blob, fileName: `${baseName}.zip`, boardsCount: manifestBoards.length, soundsCount: manifestSounds.length };
}

export async function downloadBackup(boardIds = null, suggestedName = null) {
  const result = await exportBoardsBackup(boardIds);
  const finalName = suggestedName || result.fileName;
  triggerBlobDownload(result.blob, finalName);
  return { ...result, fileName: finalName };
}

export async function shareBoard(boardId) {
  const board = await getBoard(boardId);
  if (!board) throw new Error('No se encontró el soundboard.');

  const { blob, fileName } = await exportBoardsBackup([boardId]);
  const file = new File([blob], fileName, { type: 'application/zip' });

  if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
    try {
      await navigator.share({
        title: board.name,
        text: `Soundboard "${board.name}"`,
        files: [file],
      });
      return { mode: 'share', fileName };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { mode: 'cancelled', fileName };
      }
      // Fallback to download if share fails unexpectedly
    }
  }

  triggerBlobDownload(blob, fileName);
  return { mode: 'download', fileName };
}

export async function importBackupFile(file) {
  const buffer = await file.arrayBuffer();
  const entries = await parseZipAsync(buffer);
  const entryMap = new Map(entries.map((e) => [e.name, e.data]));

  const manifestBytes = entryMap.get('manifest.json');
  if (!manifestBytes) {
    throw new Error('La copia de seguridad no contiene manifest.json.');
  }

  let manifest;
  try {
    manifest = JSON.parse(textDecoder.decode(manifestBytes));
  } catch {
    throw new Error('El archivo manifest.json no es válido.');
  }

  if (
    !manifest ||
    manifest.format !== BACKUP_FORMAT ||
    !Array.isArray(manifest.boards) ||
    !Array.isArray(manifest.sounds)
  ) {
    throw new Error('El archivo no es una copia de seguridad válida de Soundboards.');
  }

  const boardIdMap = new Map();
  let boardsCount = 0;
  let soundsCount = 0;

  for (const oldBoard of manifest.boards) {
    const newBoard = await createBoard({
      name: oldBoard.name || 'Soundboard importado',
      columns: oldBoard.columns ?? 3,
      sortBy: oldBoard.sortBy ?? 'custom',
    });
    boardIdMap.set(oldBoard.id, newBoard.id);
    boardsCount += 1;
  }

  for (const oldSound of manifest.sounds) {
    const targetBoardId = boardIdMap.get(oldSound.boardId);
    if (!targetBoardId) continue;

    const audioBytes = entryMap.get(oldSound.entryPath);
    if (!audioBytes) continue;

    const exactBuffer = audioBytes.buffer.slice(
      audioBytes.byteOffset,
      audioBytes.byteOffset + audioBytes.byteLength
    );

    await addSound(
      targetBoardId,
      {
        name: oldSound.name || 'Sonido importado',
        mimeType: oldSound.mimeType || 'audio/mpeg',
        fileName: oldSound.fileName || '',
        duration: oldSound.duration ?? 0,
        volume: oldSound.volume ?? 1,
        loop: Boolean(oldSound.loop),
        color: oldSound.color || null,
        order: oldSound.order ?? soundsCount,
        createdAt: oldSound.createdAt ?? Date.now(),
      },
      exactBuffer
    );
    soundsCount += 1;
  }

  return { boardsCount, soundsCount };
}

export async function downloadSingleSound(sound) {
  const record = await getSoundAudio(sound.id);
  if (!record || !record.data) {
    throw new Error('No se encontró el archivo de audio.');
  }
  const mime = record.mimeType || sound.mimeType || 'audio/mpeg';
  const ext = getExtensionFromMime(mime, sound.fileName);
  const fileName = `${sanitizeDownloadName(sound.name)}.${ext}`;
  const blob = new Blob([record.data], { type: mime });
  triggerBlobDownload(blob, fileName);
  return { fileName };
}

export async function shareSingleSound(sound) {
  const record = await getSoundAudio(sound.id);
  if (!record || !record.data) {
    throw new Error('No se encontró el archivo de audio.');
  }
  const mime = record.mimeType || sound.mimeType || 'audio/mpeg';
  const ext = getExtensionFromMime(mime, sound.fileName);
  const fileName = `${sanitizeDownloadName(sound.name)}.${ext}`;
  const file = new File([record.data], fileName, { type: mime });

  if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
    try {
      await navigator.share({ title: sound.name, files: [file] });
      return { mode: 'share', fileName };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { mode: 'cancelled', fileName };
      }
    }
  }

  triggerBlobDownload(file, fileName);
  return { mode: 'download', fileName };
}
