const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

export function isRecordingSupported() {
  return Boolean(
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === 'function' &&
    typeof window.MediaRecorder === 'function'
  );
}

function chooseMimeType() {
  if (typeof window.MediaRecorder?.isTypeSupported !== 'function') return '';
  for (const mime of PREFERRED_MIME_TYPES) {
    if (window.MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export class AudioRecorder {
  constructor() {
    this.mediaRecorder = null;
    this.stream = null;
    this.chunks = [];
    this.startedAt = 0;
    this.mimeType = '';
  }

  get isRecording() {
    return Boolean(this.mediaRecorder && this.mediaRecorder.state === 'recording');
  }

  async start() {
    if (!isRecordingSupported()) {
      throw new Error('Tu navegador no admite la grabación de audio desde el micrófono.');
    }
    this.cancel();

    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.stream = stream;
    this.chunks = [];

    const mimeType = chooseMimeType();
    const recorder = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream);

    this.mediaRecorder = recorder;
    this.mimeType = recorder.mimeType || mimeType || 'audio/webm';
    this.startedAt = Date.now();

    recorder.addEventListener('dataavailable', (event) => {
      if (event.data && event.data.size > 0) {
        this.chunks.push(event.data);
      }
    });

    recorder.start();
  }

  async stop() {
    if (!this.mediaRecorder || this.mediaRecorder.state === 'inactive') {
      this._releaseStream();
      return null;
    }

    const recorder = this.mediaRecorder;
    const elapsedSeconds = Math.max(0, (Date.now() - this.startedAt) / 1000);

    const blob = await new Promise((resolve, reject) => {
      recorder.addEventListener(
        'stop',
        () => {
          const finalMime = recorder.mimeType || this.mimeType || 'audio/webm';
          resolve(new Blob(this.chunks, { type: finalMime }));
        },
        { once: true }
      );
      recorder.addEventListener(
        'error',
        (event) => reject(event.error || new Error('Error durante la grabación.')),
        { once: true }
      );
      recorder.stop();
    });

    this.mediaRecorder = null;
    this.chunks = [];
    this._releaseStream();

    return {
      blob,
      mimeType: blob.type || 'audio/webm',
      duration: elapsedSeconds,
    };
  }

  cancel() {
    if (this.mediaRecorder) {
      try {
        if (this.mediaRecorder.state !== 'inactive') {
          this.mediaRecorder.stop();
        }
      } catch {
        // ignore
      }
      this.mediaRecorder = null;
    }
    this.chunks = [];
    this._releaseStream();
  }

  _releaseStream() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
  }
}
