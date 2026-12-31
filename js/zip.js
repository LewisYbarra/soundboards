const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;

export function crc32(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function getDosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((Math.floor(date.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Creates an uncompressed (STORE) ZIP archive supporting UTF-8 filenames.
 * @param {Array<{ name: string, data: Uint8Array }>} entries
 * @returns {Uint8Array}
 */
export function createZip(entries) {
  if (!Array.isArray(entries)) {
    throw new TypeError('entries debe ser un array');
  }

  const { dosTime, dosDate } = getDosDateTime();
  const prepared = entries.map((entry) => {
    const nameBytes = textEncoder.encode(String(entry.name));
    const dataBytes = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    return {
      nameBytes,
      dataBytes,
      crc: crc32(dataBytes),
      offset: 0,
    };
  });

  let localSize = 0;
  let centralSize = 0;
  for (const item of prepared) {
    localSize += 30 + item.nameBytes.length + item.dataBytes.length;
    centralSize += 46 + item.nameBytes.length;
  }

  const totalSize = localSize + centralSize + 22;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);

  let offset = 0;

  // Local file headers + file contents
  for (const item of prepared) {
    item.offset = offset;
    view.setUint32(offset, LOCAL_FILE_HEADER_SIG, true);
    view.setUint16(offset + 4, 20, true); // version needed
    view.setUint16(offset + 6, UTF8_FLAG, true); // UTF-8 filename flag
    view.setUint16(offset + 8, 0, true); // STORE compression
    view.setUint16(offset + 10, dosTime, true);
    view.setUint16(offset + 12, dosDate, true);
    view.setUint32(offset + 14, item.crc, true);
    view.setUint32(offset + 18, item.dataBytes.length, true); // compressed size
    view.setUint32(offset + 22, item.dataBytes.length, true); // uncompressed size
    view.setUint16(offset + 26, item.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // extra field length
    offset += 30;

    output.set(item.nameBytes, offset);
    offset += item.nameBytes.length;

    output.set(item.dataBytes, offset);
    offset += item.dataBytes.length;
  }

  const centralDirOffset = offset;

  // Central directory headers
  for (const item of prepared) {
    view.setUint32(offset, CENTRAL_DIR_HEADER_SIG, true);
    view.setUint16(offset + 4, 20, true); // version made by
    view.setUint16(offset + 6, 20, true); // version needed
    view.setUint16(offset + 8, UTF8_FLAG, true); // UTF-8 filename flag
    view.setUint16(offset + 10, 0, true); // STORE compression
    view.setUint16(offset + 12, dosTime, true);
    view.setUint16(offset + 14, dosDate, true);
    view.setUint32(offset + 16, item.crc, true);
    view.setUint32(offset + 20, item.dataBytes.length, true);
    view.setUint32(offset + 24, item.dataBytes.length, true);
    view.setUint16(offset + 28, item.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true); // extra length
    view.setUint16(offset + 32, 0, true); // comment length
    view.setUint16(offset + 34, 0, true); // disk number start
    view.setUint16(offset + 36, 0, true); // internal attrs
    view.setUint32(offset + 38, 0, true); // external attrs
    view.setUint32(offset + 42, item.offset, true); // relative offset of local header
    offset += 46;

    output.set(item.nameBytes, offset);
    offset += item.nameBytes.length;
  }

  const centralDirSize = offset - centralDirOffset;

  // End of central directory record
  view.setUint32(offset, EOCD_SIG, true);
  view.setUint16(offset + 4, 0, true); // disk number
  view.setUint16(offset + 6, 0, true); // disk with central dir
  view.setUint16(offset + 8, prepared.length, true);
  view.setUint16(offset + 10, prepared.length, true);
  view.setUint32(offset + 12, centralDirSize, true);
  view.setUint32(offset + 16, centralDirOffset, true);
  view.setUint16(offset + 20, 0, true); // comment length

  return output;
}

function readZipDirectory(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 22) {
    throw new Error('El archivo ZIP es demasiado pequeño o está corrupto.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate EOCD scanning backwards (max comment length 65535)
  const minEocdOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minEocdOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new Error('No se encontró el directorio central del archivo ZIP.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirSize = view.getUint32(eocdOffset + 12, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);

  if (centralDirOffset + centralDirSize > bytes.length) {
    throw new Error('El directorio central del ZIP está truncado.');
  }

  const records = [];
  let cursor = centralDirOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIG) {
      throw new Error('Cabecera de directorio central ZIP inválida.');
    }

    const compression = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    if (nameStart + nameLen > bytes.length) {
      throw new Error('Nombre de archivo truncado en el directorio central ZIP.');
    }
    const name = textDecoder.decode(bytes.subarray(nameStart, nameStart + nameLen));

    cursor = nameStart + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_HEADER_SIG) {
      throw new Error(`Cabecera local inválida para "${name}".`);
    }

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataEnd > bytes.length) {
      throw new Error(`Datos truncados para "${name}".`);
    }

    records.push({
      name,
      compression,
      expectedCrc,
      compressedSize,
      uncompressedSize,
      dataStart,
      dataEnd,
    });
  }

  return { bytes, records };
}

async function inflateRaw(compressedBytes) {
  if (typeof globalThis.DecompressionStream !== 'function') {
    throw new Error('Tu navegador no admite copias ZIP comprimidas (DEFLATE).');
  }
  const ds = new globalThis.DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(compressedBytes).then(() => writer.close());
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await writePromise;

  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

/**
 * Parses an uncompressed (STORE) ZIP archive and validates CRC-32 checksums.
 * @param {Uint8Array | ArrayBuffer} input
 * @returns {Array<{ name: string, data: Uint8Array }>}
 */
export function parseZip(input) {
  const { bytes, records } = readZipDirectory(input);
  const entries = [];

  for (const rec of records) {
    if (rec.compression !== 0) {
      throw new Error('Solo se admiten copias de seguridad ZIP sin compresión (STORE).');
    }
    if (rec.compressedSize !== rec.uncompressedSize) {
      throw new Error('Tamaño incoherente en entrada ZIP.');
    }

    const data = bytes.slice(rec.dataStart, rec.dataEnd);
    const actualCrc = crc32(data);
    if (actualCrc !== rec.expectedCrc) {
      throw new Error(`Suma CRC-32 incorrecta para "${rec.name}". El archivo puede estar dañado.`);
    }

    entries.push({ name: rec.name, data });
  }

  return entries;
}

/**
 * Parses STORE (0) and DEFLATE (8) ZIP archives and validates CRC-32 checksums.
 * @param {Uint8Array | ArrayBuffer} input
 * @returns {Promise<Array<{ name: string, data: Uint8Array }>>}
 */
export async function parseZipAsync(input) {
  const { bytes, records } = readZipDirectory(input);
  const entries = [];

  for (const rec of records) {
    let data;
    if (rec.compression === 0) {
      if (rec.compressedSize !== rec.uncompressedSize) {
        throw new Error('Tamaño incoherente en entrada ZIP.');
      }
      data = bytes.slice(rec.dataStart, rec.dataEnd);
    } else if (rec.compression === 8) {
      const compressed = bytes.slice(rec.dataStart, rec.dataEnd);
      data = await inflateRaw(compressed);
      if (data.byteLength !== rec.uncompressedSize) {
        throw new Error(`Tamaño descomprimido incoherente para "${rec.name}".`);
      }
    } else {
      throw new Error(`Método de compresión ZIP no compatible (${rec.compression}) para "${rec.name}".`);
    }

    const actualCrc = crc32(data);
    if (actualCrc !== rec.expectedCrc) {
      throw new Error(`Suma CRC-32 incorrecta para "${rec.name}". El archivo puede estar dañado.`);
    }

    entries.push({ name: rec.name, data });
  }

  return entries;
}
