import { useRef } from "react";
import type { Tick } from "../lib/messages";

const label: Record<Tick, string> = {
  pending: "Sending",
  failed: "Not sent",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
};

/**
 * The delivery state of your own message. Each change animates: the second
 * check draws in when it's delivered, and both turn amber when it's read.
 * Ticks that are already in their final state when they appear (history)
 * don't animate, so opening a chat is calm.
 */
export function Ticks({ tick }: { tick: Tick }) {
  const initial = useRef(tick);
  const live = tick !== initial.current;
  // The first check draws only if it wasn't already on screen.
  const fromPending = initial.current === "pending";

  return (
    <span className={`ticks tick-${tick} ${live ? "live" : ""} ${fromPending ? "from-pending" : ""}`} title={label[tick]} aria-label={label[tick]} role="img">
      {tick === "pending" ? (
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path className="clock-hand" d="M8 4.5V8l2.2 1.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      ) : tick === "failed" ? (
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <circle cx="8" cy="8" r="6.5" fill="currentColor" />
          <path d="M8 4.5v4.2M8 11.2v.3" stroke="var(--surface)" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      ) : (
        <svg viewBox="0 0 22 16" width="19" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path className="tick-path tick-path-1" pathLength={1} d="M1.5 8.5l3.8 3.8L13 4" />
          {tick !== "sent" && <path className="tick-path tick-path-2" pathLength={1} d="M8.6 11.6l.7.7L17 4.5" />}
        </svg>
      )}
    </span>
  );
}

export { label as tickLabel };
