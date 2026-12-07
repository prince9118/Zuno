import { useEffect, useState } from "react";
import type { Tick } from "../lib/messages";
import { Ticks } from "./Ticks";
import { TypingDots } from "./TypingDots";

/**
 * The sign-in screen's one moment of motion: a short conversation in which
 * your message goes from sending to read. It plays once. With reduced motion
 * it shows the finished conversation straight away.
 */
const STEPS: { at: number; tick?: Tick }[] = [
  { at: 300 }, // 1: their question
  { at: 1300, tick: "pending" }, // 2: your reply, sending
  { at: 2000, tick: "sent" },
  { at: 2700, tick: "delivered" },
  { at: 3600, tick: "read" },
  { at: 4200 }, // 6: they're typing
  { at: 5600 }, // 7: their answer
];
const LAST = STEPS.length;

export function DeliveryDemo() {
  const [step, setStep] = useState(() =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ? LAST : 0,
  );

  useEffect(() => {
    if (step === LAST) return;
    const timers = STEPS.map((s, i) => setTimeout(() => setStep((cur) => Math.max(cur, i + 1)), s.at));
    return () => timers.forEach(clearTimeout);
    // Runs once: the steps are scheduled from mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tick = [...STEPS.slice(0, step)].reverse().find((s) => s.tick)?.tick ?? "pending";

  return (
    <div className="demo" aria-label="Example conversation showing a message being sent, delivered and read">
      <div className="demo-thread">
        {step >= 1 && (
          <div className="bubble-row run-start run-end enter">
            <div className="bubble">
              <span className="body">Landed! Still on for dinner at 8?</span>
              <span className="meta">7:41 PM</span>
            </div>
          </div>
        )}
        {step >= 2 && (
          <div className="bubble-row mine run-start run-end enter">
            <div className="bubble sent">
              <span className="body">Yes, table's booked. See you there</span>
              <span className="meta">
                7:42 PM
                <Ticks tick={tick} />
              </span>
            </div>
          </div>
        )}
        {step === 6 && (
          <div className="bubble-row run-start run-end enter">
            <div className="bubble demo-typing">
              <TypingDots />
            </div>
          </div>
        )}
        {step >= 7 && (
          <div className="bubble-row run-start run-end enter">
            <div className="bubble">
              <span className="body">Perfect, on my way</span>
              <span className="meta">7:42 PM</span>
            </div>
          </div>
        )}
      </div>

      <ul className="tick-legend">
        <li className={tick === "pending" && step >= 2 ? "current" : ""}>
          <Ticks tick="pending" /> Sending
        </li>
        <li className={tick === "sent" ? "current" : ""}>
          <Ticks tick="sent" /> Sent
        </li>
        <li className={tick === "delivered" ? "current" : ""}>
          <Ticks tick="delivered" /> Delivered
        </li>
        <li className={tick === "read" ? "current" : ""}>
          <Ticks tick="read" /> Read
        </li>
      </ul>
    </div>
  );
}
