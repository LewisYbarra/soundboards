import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml,
  normalizeText,
  cleanFileNameToTitle,
  formatDuration,
  sortSounds,
  filterSounds,
  sanitizeDownloadName,
  getExtensionFromMime,
  isSupportedAudioFile,
} from '../js/utils.js';

test('escapeHtml escapes dangerous HTML characters', () => {
  assert.equal(
    escapeHtml(`<script>"alert('x&y')"</script>`),
    '&lt;script&gt;&quot;alert(&#39;x&amp;y&#39;)&quot;&lt;/script&gt;'
  );
  assert.equal(escapeHtml(null), '');
});

test('normalizeText removes Spanish accents and lowercases', () => {
  assert.equal(normalizeText('  Iván Muelas — Ñandú  '), 'ivan muelas — nandu');
  assert.equal(normalizeText('Miguel Ángel Jenner'), 'miguel angel jenner');
});

test('cleanFileNameToTitle strips extension and cleans underscores/spaces', () => {
  assert.equal(cleanFileNameToTitle('Aitor_González__01.mp3'), 'Aitor González 01');
  assert.equal(cleanFileNameToTitle('C:\\audio\\Luis_Posada.wav'), 'Luis Posada');
  assert.equal(cleanFileNameToTitle('sinextension'), 'sinextension');
  assert.equal(cleanFileNameToTitle(''), 'Sonido sin nombre');
});

test('formatDuration formats seconds as m:ss', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(5.9), '0:05');
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(600), '10:00');
  assert.equal(formatDuration(-3), '0:00');
  assert.equal(formatDuration(NaN), '0:00');
});

test('sortSounds handles name-asc, name-desc, date-desc, date-asc, and custom', () => {
  const sounds = [
    { id: '1', name: 'José Posada', order: 2, createdAt: 100 },
    { id: '2', name: 'Aitor González', order: 1, createdAt: 300 },
    { id: '3', name: 'Iván Muelas', order: 0, createdAt: 200 },
    { id: '4', name: 'Track 10', order: 4, createdAt: 400 },
    { id: '5', name: 'Track 2', order: 3, createdAt: 500 },
  ];

  assert.deepEqual(
    sortSounds(sounds, 'name-asc').map((s) => s.name),
    ['Aitor González', 'Iván Muelas', 'José Posada', 'Track 2', 'Track 10']
  );

  assert.deepEqual(
    sortSounds(sounds, 'name-desc').map((s) => s.name),
    ['Track 10', 'Track 2', 'José Posada', 'Iván Muelas', 'Aitor González']
  );

  assert.deepEqual(
    sortSounds(sounds, 'date-desc').map((s) => s.id),
    ['5', '4', '2', '3', '1']
  );

  assert.deepEqual(
    sortSounds(sounds, 'date-asc').map((s) => s.id),
    ['1', '3', '2', '4', '5']
  );

  assert.deepEqual(
    sortSounds(sounds, 'custom').map((s) => s.id),
    ['3', '2', '1', '5', '4']
  );

  // Does not mutate input array
  assert.deepEqual(sounds.map((s) => s.id), ['1', '2', '3', '4', '5']);
});

test('filterSounds matches accent-insensitively', () => {
  const sounds = [
    { id: '1', name: 'Iván Muelas' },
    { id: '2', name: 'Miguel Ángel Jenner' },
    { id: '3', name: 'Beatriz Berciano' },
  ];
  assert.deepEqual(filterSounds(sounds, 'ivan').map((s) => s.id), ['1']);
  assert.deepEqual(filterSounds(sounds, 'ANGEL').map((s) => s.id), ['2']);
  assert.deepEqual(filterSounds(sounds, '  ').map((s) => s.id), ['1', '2', '3']);
  assert.deepEqual(filterSounds(sounds, 'inexistente'), []);
});

test('sanitizeDownloadName and getExtensionFromMime', () => {
  assert.equal(sanitizeDownloadName('Doblaje / Español: 2026?'), 'Doblaje-Español-2026');
  assert.equal(sanitizeDownloadName('   '), 'soundboard');
  assert.equal(getExtensionFromMime('audio/webm;codecs=opus', 'x.bin'), 'webm');
  assert.equal(getExtensionFromMime('audio/mpeg', 'clip'), 'mp3');
  assert.equal(getExtensionFromMime('application/octet-stream', 'voz.m4a'), 'm4a');
  assert.equal(getExtensionFromMime('video/mp4', 'clip'), 'm4a');
  assert.equal(getExtensionFromMime('audio/3gpp', 'nota'), '3gp');
  assert.equal(getExtensionFromMime('audio/amr', 'voz'), 'amr');
  assert.equal(getExtensionFromMime('audio/x-caf', 'ios'), 'caf');
  assert.equal(getExtensionFromMime('', ''), 'bin');
});

test('isSupportedAudioFile handles mobile MIME quirks and strict mode', () => {
  assert.equal(isSupportedAudioFile({ name: 'voz.mp3', type: 'audio/mpeg' }), true);
  assert.equal(isSupportedAudioFile({ name: 'nota.opus', type: '' }), true);
  assert.equal(isSupportedAudioFile({ name: 'grabacion.3gp', type: 'video/3gpp' }), true);
  assert.equal(isSupportedAudioFile({ name: 'audio.amr', type: 'application/octet-stream' }), true);
  assert.equal(isSupportedAudioFile({ name: 'document_1234', type: '' }), true);
  assert.equal(isSupportedAudioFile({ name: 'document_1234', type: '' }, { strict: true }), false);
  assert.equal(isSupportedAudioFile({ name: 'foto.jpg', type: '' }), false);
  assert.equal(isSupportedAudioFile({ name: 'manual.pdf', type: 'application/octet-stream' }), false);
  assert.equal(isSupportedAudioFile({ name: 'backup.zip', type: '' }), false);
});
