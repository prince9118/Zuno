import { toWaveform } from "./messages";

/** Voice notes stop recording on their own after this long. */
export const MAX_VOICE_SECONDS = 5 * 60;
const SAMPLE_EVERY_MS = 80;

/** The first audio format this browser can record: Opus in WebM (Chrome, Firefox), else AAC in MP4 (Safari). */
function pickMimeType() {
  for (const type of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return "";
}

export type Recording = { blob: Blob; duration: number; waveform: number[] };

export type Recorder = {
  /** Stops and returns the note. */
  stop: () => Promise<Recording>;
  /** Stops and throws the note away. */
  cancel: () => void;
};

/** Why recording couldn't start, in words for the user. */
export function recordingError(err: unknown) {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError") return "Microphone access is blocked. Allow it in your browser's site settings.";
  if (name === "NotFoundError") return "No microphone found.";
  return "Couldn't start recording.";
}

export const canRecord = () => typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);

/**
 * Starts recording from the microphone. While recording, `onLevel` gets the
 * loudness (0 to 1) several times a second, for the live meter; the same
 * samples become the note's waveform.
 *
 * The duration is measured here rather than read from the file: Chrome writes
 * WebM recordings without a duration, so players can't tell how long they are.
 */
export async function startRecording(onLevel: (level: number) => void, onLimit: () => void): Promise<Recorder> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const mimeType = pickMimeType();
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);

  // Loudness: the root mean square of each slice of the signal.
  const audio = new AudioContext();
  const analyser = audio.createAnalyser();
  analyser.fftSize = 1024;
  audio.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const levels: number[] = [];
  const sampler = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const v of samples) sum += v * v;
    // Speech is quiet in absolute terms; scale it up so the meter moves.
    const level = Math.min(1, Math.sqrt(sum / samples.length) * 4);
    levels.push(level);
    onLevel(level);
  }, SAMPLE_EVERY_MS);

  const started = performance.now();
  const limit = setTimeout(onLimit, MAX_VOICE_SECONDS * 1000);
  recorder.start(250);

  function release() {
    clearInterval(sampler);
    clearTimeout(limit);
    for (const track of stream.getTracks()) track.stop(); // turns the browser's mic indicator off
    void audio.close();
  }

  return {
    stop: () =>
      new Promise<Recording>((resolve) => {
        recorder.onstop = () => {
          release();
          resolve({
            blob: new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" }),
            duration: Math.min(MAX_VOICE_SECONDS, (performance.now() - started) / 1000),
            waveform: toWaveform(levels),
          });
        };
        recorder.stop();
      }),
    cancel: () => {
      recorder.onstop = release;
      if (recorder.state !== "inactive") recorder.stop();
      else release();
    },
  };
}
