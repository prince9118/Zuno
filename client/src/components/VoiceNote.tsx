import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { formatDuration } from "../lib/messages";

/** Only one voice note plays at a time, as in every chat app. */
let playing: HTMLAudioElement | null = null;

const RATES = [1, 1.5, 2];
const FLAT = Array.from({ length: 40 }, () => 6);

/**
 * A voice note: play and pause, the waveform filling up as it plays (tap or
 * drag on it to seek), the time, and playback speed.
 *
 * Progress is measured against the duration recorded with the note, not the
 * file's: WebM recordings from Chrome don't say how long they are.
 */
export function VoiceNote({ src, duration, waveform }: { src: string | null; duration: number; waveform?: number[] }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [isPlaying, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [rate, setRate] = useState(1);
  const bars = waveform?.length ? waveform : FLAT;

  // While playing, follow the audio every frame: "timeupdate" only fires a
  // few times a second, which makes the waveform fill in jerky steps.
  useEffect(() => {
    if (!isPlaying) return;
    let frame = requestAnimationFrame(function tick() {
      if (audio.current) setPosition(audio.current.currentTime);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [isPlaying]);

  useEffect(() => {
    if (audio.current) audio.current.playbackRate = rate;
  }, [rate]);

  // Stop if the note disappears (deleted, or the chat closed) while playing.
  useEffect(() => {
    const el = audio.current;
    return () => {
      el?.pause();
      if (playing === el) playing = null;
    };
  }, []);

  async function toggle() {
    const el = audio.current;
    if (!el || !src) return;
    if (!el.paused) return el.pause();
    if (playing && playing !== el) playing.pause();
    playing = el;
    if (position >= duration - 0.05) el.currentTime = 0;
    el.playbackRate = rate;
    await el.play().catch(() => setPlaying(false));
  }

  function seekTo(seconds: number) {
    const el = audio.current;
    const at = Math.max(0, Math.min(duration, seconds));
    if (el) el.currentTime = at;
    setPosition(at);
  }

  function onPointer(e: PointerEvent<HTMLDivElement>) {
    if (e.type === "pointermove" && e.buttons !== 1) return;
    const box = e.currentTarget.getBoundingClientRect();
    seekTo(((e.clientX - box.left) / box.width) * duration);
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowLeft: -5, ArrowRight: 5 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    seekTo(position + step);
  }

  const progress = duration ? position / duration : 0;
  const started = isPlaying || position > 0;

  return (
    <div className={`voice-note ${isPlaying ? "playing" : ""}`}>
      <audio
        ref={audio}
        src={src ?? undefined}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setPosition(0);
        }}
      />
      <button type="button" className="voice-play" onClick={toggle} disabled={!src} aria-label={isPlaying ? "Pause voice message" : "Play voice message"}>
        {isPlaying ? (
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <rect x="6" y="5" width="4" height="14" rx="1.2" fill="currentColor" />
            <rect x="14" y="5" width="4" height="14" rx="1.2" fill="currentColor" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path d="M8 5.5v13a1 1 0 001.5.86l10.5-6.5a1 1 0 000-1.72L9.5 4.64A1 1 0 008 5.5z" fill="currentColor" />
          </svg>
        )}
      </button>
      <div className="voice-body">
        <div
          className="voice-wave"
          role="slider"
          tabIndex={0}
          aria-label="Position"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(position)}
          aria-valuetext={`${formatDuration(position)} of ${formatDuration(duration)}`}
          onPointerDown={onPointer}
          onPointerMove={onPointer}
          onKeyDown={onKey}
        >
          {bars.map((v, i) => (
            <span
              key={i}
              className={(i + 0.5) / bars.length <= progress ? "done" : ""}
              style={{ height: `${Math.max(12, (v / 31) * 100)}%` }}
            />
          ))}
        </div>
        <div className="voice-meta">
          <span className="voice-time">{formatDuration(started ? position : duration)}</span>
          {started ? (
            <button
              type="button"
              className="voice-rate"
              title="Playback speed"
              onClick={() => setRate(RATES[(RATES.indexOf(rate) + 1) % RATES.length])}
            >
              {rate}×
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
