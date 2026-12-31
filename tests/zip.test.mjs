import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, createZip, parseZip } from '../js/zip.js';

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
