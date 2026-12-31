import { getSoundAudio } from './db.js';

const MAX_CACHE_ENTRIES = 40;

class SoundAudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.masterVolume = 1;
    this.playbackMode = 'single'; // 'single' | 'overlap'
    this.tapPlayingBehavior = 'stop'; // 'stop' | 'restart'

    this.bufferCache = new Map(); // soundId -> AudioBuffer
    this.active = new Map(); // soundId -> Set<entry>
    this.listeners = new Set();
    this.playGeneration = 0;
    this.stopAllGen = 0;
    this.soundGen = new Map(); // soundId -> generation counter
    this.loadingCounts = new Map(); // soundId -> active load count
    this.rafId = null;
  }

  _bumpSoundGen(soundId) {
    this.soundGen.set(soundId, (this.soundGen.get(soundId) || 0) + 1);
  }

  isPlayingOrLoading(soundId) {
    return this.isPlaying(soundId) || (this.loadingCounts.get(soundId) || 0) > 0;
  }

  ensureUnlocked() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.masterVolume;
        this.masterGain.connect(this.ctx.destination);
      }
    }
    if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
      this.ctx.resume().catch(() => {});
    }
  }

  setMasterVolume(volume) {
    const clamped = Math.max(0, Math.min(1, Number(volume) || 0));
    this.masterVolume = clamped;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.value = clamped;
      this.masterGain.gain.setValueAtTime(clamped, this.ctx.currentTime);
    }
    for (const entries of this.active.values()) {
      for (const entry of entries) {
        if (entry.type === 'html' && entry.audio) {
          entry.audio.volume = Math.max(0, Math.min(1, clamped * entry.soundVolume));
        }
      }
    }
  }

  updateSoundParams(soundId, { volume, loop } = {}) {
    const entries = this.active.get(soundId);
    if (!entries) return;
    for (const entry of entries) {
      if (volume !== undefined) {
        const soundVolume = Math.max(0, Math.min(1.5, Number(volume)));
        entry.soundVolume = soundVolume;
        if (entry.type === 'webaudio' && entry.gain) {
          entry.gain.gain.value = soundVolume;
        } else if (entry.type === 'html' && entry.audio) {
          entry.audio.volume = Math.max(0, Math.min(1, this.masterVolume * soundVolume));
        }
      }
      if (loop !== undefined) {
        const loopBool = Boolean(loop);
        entry.loop = loopBool;
        if (entry.type === 'webaudio' && entry.source) {
          entry.source.loop = loopBool;
        } else if (entry.type === 'html' && entry.audio) {
          entry.audio.loop = loopBool;
        }
      }
    }
  }

  setPlaybackMode(mode) {
    this.playbackMode = mode === 'overlap' ? 'overlap' : 'single';
  }

  setTapPlayingBehavior(behavior) {
    this.tapPlayingBehavior = behavior === 'restart' ? 'restart' : 'stop';
  }

  subscribe(listener) {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  isPlaying(soundId) {
    const entries = this.active.get(soundId);
    return Boolean(entries && entries.size > 0);
  }

  getSnapshot() {
    const playingIds = [];
    const progressById = {};
    const nowPerf = performance.now();

    for (const [soundId, entries] of this.active.entries()) {
      if (entries.size === 0) continue;
      playingIds.push(soundId);
      let latest = null;
      for (const entry of entries) {
        latest = entry;
      }
      if (latest) {
        if (latest.type === 'webaudio' && latest.duration > 0) {
          const elapsed = Math.max(0, (nowPerf - latest.startedAt) / 1000);
          progressById[soundId] = latest.loop
            ? (elapsed % latest.duration) / latest.duration
            : Math.min(1, elapsed / latest.duration);
        } else if (
          latest.type === 'html' &&
          latest.audio &&
          Number.isFinite(latest.audio.duration) &&
          latest.audio.duration > 0
        ) {
          progressById[soundId] = Math.min(1, latest.audio.currentTime / latest.audio.duration);
        } else {
          progressById[soundId] = 0;
        }
      }
    }

    return { playingIds, progressById };
  }

  _emit() {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
    this._syncRaf();
  }

  _syncRaf() {
    const hasActive = this.active.size > 0;
    if (hasActive && this.rafId === null) {
      const tick = () => {
        if (this.active.size === 0) {
          this.rafId = null;
          return;
        }
        const snapshot = this.getSnapshot();
        for (const listener of this.listeners) {
          listener(snapshot);
        }
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    } else if (!hasActive && this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _touchCache(soundId, buffer) {
    if (this.bufferCache.has(soundId)) {
      this.bufferCache.delete(soundId);
    }
    this.bufferCache.set(soundId, buffer);
    if (this.bufferCache.size > MAX_CACHE_ENTRIES) {
      const oldestKey = this.bufferCache.keys().next().value;
      this.bufferCache.delete(oldestKey);
    }
  }

  evict(soundId) {
    this.stop(soundId);
    this.bufferCache.delete(soundId);
  }

  _registerEntry(soundId, entry) {
    let entries = this.active.get(soundId);
    if (!entries) {
      entries = new Set();
      this.active.set(soundId, entries);
    }
    entries.add(entry);
    this._emit();
  }

  _unregisterEntry(soundId, entry) {
    const entries = this.active.get(soundId);
    if (!entries) return;
    entries.delete(entry);
    if (entries.size === 0) {
      this.active.delete(soundId);
    }
    this._emit();
  }

  _stopEntry(entry) {
    if (entry.stopped) return;
    entry.stopped = true;
    if (entry.type === 'webaudio') {
      try {
        entry.source.onended = null;
        entry.source.stop();
        entry.source.disconnect();
        entry.gain.disconnect();
      } catch {
        // Ignore already-stopped source errors
      }
    } else if (entry.type === 'html') {
      try {
        entry.audio.pause();
        entry.audio.src = '';
      } catch {
        // Ignore cleanup errors
      }
      if (entry.objectUrl) {
        URL.revokeObjectURL(entry.objectUrl);
      }
    }
  }

  stop(soundId) {
    this._bumpSoundGen(soundId);
    const entries = this.active.get(soundId);
    if (!entries) return;
    for (const entry of [...entries]) {
      this._stopEntry(entry);
    }
    this.active.delete(soundId);
    this._emit();
  }

  stopAll() {
    this.playGeneration += 1;
    this.stopAllGen += 1;
    for (const [, entries] of this.active.entries()) {
      for (const entry of [...entries]) {
        this._stopEntry(entry);
      }
    }
    this.active.clear();
    this._emit();
  }

  async toggle(sound) {
    // Unlock AudioContext synchronously during user gesture before any await
    this.ensureUnlocked();
    if (this.isPlayingOrLoading(sound.id)) {
      if (this.tapPlayingBehavior === 'stop') {
        this.stop(sound.id);
        return;
      }
      this.stop(sound.id);
    }
    await this.play(sound);
  }

  async play(sound) {
    this.ensureUnlocked();

    const gen = ++this.playGeneration;
    const stopAllGen = this.stopAllGen;
    const soundGen = this.soundGen.get(sound.id) || 0;
    const isStale = () =>
      stopAllGen !== this.stopAllGen ||
      (this.soundGen.get(sound.id) || 0) !== soundGen ||
      (this.playbackMode === 'single' && gen !== this.playGeneration);

    if (this.playbackMode === 'single') {
      // Stop existing sounds immediately for crisp response
      for (const [, entries] of this.active.entries()) {
        for (const entry of [...entries]) {
          this._stopEntry(entry);
        }
      }
      this.active.clear();
      this._emit();
    }

    const soundVolume = Math.max(0, Math.min(1.5, Number(sound.volume ?? 1)));
    this.loadingCounts.set(sound.id, (this.loadingCounts.get(sound.id) || 0) + 1);

    try {
      // Fast path: decoded buffer already cached
      let buffer = this.bufferCache.get(sound.id);
      let record = null;

      if (!buffer) {
        record = await getSoundAudio(sound.id);
        if (!record || !record.data) {
          throw new Error('No se encontró el archivo de audio para este sonido.');
        }
        if (isStale()) return;

        if (this.ctx) {
          try {
            const copy = record.data.slice(0);
            buffer = await this.ctx.decodeAudioData(copy);
            this._touchCache(sound.id, buffer);
          } catch {
            buffer = null;
          }
        }
      } else {
        this._touchCache(sound.id, buffer);
      }

      if (isStale()) return;

      if (buffer && this.ctx && this.masterGain) {
        const source = this.ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = Boolean(sound.loop);

        const gain = this.ctx.createGain();
        gain.gain.value = soundVolume;

        source.connect(gain);
        gain.connect(this.masterGain);

        const entry = {
          type: 'webaudio',
          source,
          gain,
          loop: Boolean(sound.loop),
          duration: buffer.duration || 0,
          startedAt: performance.now(),
          soundVolume,
          stopped: false,
        };

        source.onended = () => {
          if (entry.stopped) return;
          entry.stopped = true;
          try {
            source.disconnect();
            gain.disconnect();
          } catch {
            // ignore
          }
          this._unregisterEntry(sound.id, entry);
        };

        this._registerEntry(sound.id, entry);
        source.start(0);
        return;
      }

      // Fallback: HTMLAudioElement for exotic codecs
      if (!record) {
        record = await getSoundAudio(sound.id);
        if (!record || !record.data) {
          throw new Error('No se encontró el archivo de audio para este sonido.');
        }
      }
      if (isStale()) return;

      const blob = new Blob([record.data], { type: record.mimeType || sound.mimeType || 'audio/mpeg' });
      const objectUrl = URL.createObjectURL(blob);
      const audio = new Audio(objectUrl);
      audio.loop = Boolean(sound.loop);
      audio.volume = Math.max(0, Math.min(1, this.masterVolume * soundVolume));

      const entry = {
        type: 'html',
        audio,
        objectUrl,
        soundVolume,
        stopped: false,
      };

      const cleanup = () => {
        if (entry.stopped) return;
        entry.stopped = true;
        URL.revokeObjectURL(objectUrl);
        this._unregisterEntry(sound.id, entry);
      };

      audio.addEventListener('ended', cleanup, { once: true });
      audio.addEventListener('error', cleanup, { once: true });

      this._registerEntry(sound.id, entry);
      try {
        await audio.play();
      } catch (err) {
        cleanup();
        throw err;
      }
    } finally {
      const remaining = (this.loadingCounts.get(sound.id) || 1) - 1;
      if (remaining <= 0) {
        this.loadingCounts.delete(sound.id);
      } else {
        this.loadingCounts.set(sound.id, remaining);
      }
    }
  }

  async decodeDuration(arrayBuffer) {
    try {
      this.ensureUnlocked();
      if (this.ctx) {
        const buffer = await this.ctx.decodeAudioData(arrayBuffer.slice(0));
        return Number.isFinite(buffer.duration) ? buffer.duration : 0;
      }
    } catch {
      // Ignore decode failure and fallback to 0
    }
    return 0;
  }
}

export const audioEngine = new SoundAudioEngine();
