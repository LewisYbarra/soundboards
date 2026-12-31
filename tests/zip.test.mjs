import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { crc32, createZip, parseZip, parseZipAsync } from '../js/zip.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

test('crc32 matches standard test vector', () => {
  assert.equal(crc32(encoder.encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0x00000000);
});

test('createZip and parseZip round-trip UTF-8 Spanish names and binary data', () => {
  const binary = new Uint8Array(256);
  for (let i = 0; i < 256; i++) binary[i] = i;

  const entries = [
    {
      name: 'manifest.json',
      data: encoder.encode(JSON.stringify({ board: 'Doblaje español', ok: true })),
    },
    {
      name: 'audio/Iván Muelas — Ñ.mp3',
      data: binary,
    },
    {
      name: 'audio/Miguel Ángel Jenner.wav',
      data: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0xff]),
    },
    {
      name: 'empty.txt',
      data: new Uint8Array(0),
    },
  ];

  const zipBytes = createZip(entries);
  const parsed = parseZip(zipBytes);

  assert.equal(parsed.length, entries.length);
  for (let i = 0; i < entries.length; i++) {
    assert.equal(parsed[i].name, entries[i].name);
    assert.deepEqual(parsed[i].data, entries[i].data);
  }

  const manifest = JSON.parse(decoder.decode(parsed[0].data));
  assert.equal(manifest.board, 'Doblaje español');
});

test('parseZip throws on corrupted payload (CRC mismatch)', () => {
  const zipBytes = createZip([
    { name: 'hola.txt', data: encoder.encode('contenido original intacto') },
  ]);

  // Corrupt one byte inside the stored file payload (starts after 30-byte header + 8-byte name)
  const corrupted = new Uint8Array(zipBytes);
  corrupted[38] ^= 0xff;

  assert.throws(() => parseZip(corrupted), /CRC-32/i);
});

test('parseZip throws on truncated or invalid data', () => {
  assert.throws(() => parseZip(new Uint8Array([1, 2, 3])));
  assert.throws(() => parseZip(new Uint8Array(64)));
});

function buildMixedZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const raw = entry.data;
    const method = entry.deflate ? 8 : 0;
    const payload = entry.deflate ? new Uint8Array(zlib.deflateRawSync(raw)) : raw;
    const crc = crc32(raw);

    const local = new Uint8Array(30 + nameBytes.length + payload.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(payload, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const centralOffset = offset;
  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of [...localParts, ...centralParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

test('parseZipAsync supports both STORE and DEFLATE entries', async () => {
  const storeData = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const deflateData = encoder.encode('Sonido comprimido repetido '.repeat(40));

  const zipBytes = buildMixedZip([
    { name: 'store.bin', data: storeData, deflate: false },
    { name: 'manifest.json', data: deflateData, deflate: true },
  ]);

  const parsed = await parseZipAsync(zipBytes);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, 'store.bin');
  assert.deepEqual(parsed[0].data, storeData);
  assert.equal(parsed[1].name, 'manifest.json');
  assert.deepEqual(parsed[1].data, deflateData);
});
