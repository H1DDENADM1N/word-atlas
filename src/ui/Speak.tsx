import { Volume2 } from "lucide-react";
import { useEffect, useState } from "react";
import { play, prepareVoice } from "../lib/audio";

export function Speak({
  url,
  text,
  accent = "uk",
  label,
  size = "md",
  rate = 1,
  className = "",
  kbd,
  keepFocus = false,
  refocus,
  onPlay,
}: {
  url: string | null;
  text: string;
  accent?: "uk" | "us";
  label?: React.ReactNode;
  size?: "sm" | "md" | "lg";
  rate?: number;
  className?: string;
  kbd?: string;
  /** Hold the press so the field being typed into keeps the focus (and the IME). */
  keepFocus?: boolean;
  /** Called after a `keepFocus` press, to restore the caret if the focus did move. */
  refocus?: () => void;
  onPlay?: () => void;
}) {
  const [on, setOn] = useState(false);
  // No recording means the bundled voice will read this text. Render it while
  // the button is just sitting there, so the tap does not wait for synthesis.
  useEffect(() => {
    if (!url) prepareVoice(text, accent, rate);
  }, [url, text, accent, rate]);
  const run = async (e: React.MouseEvent) => {
    e.stopPropagation();
    onPlay?.();
    // A native button takes the focus on press. On Android that dismisses the
    // keyboard, which is the whole point of the question being typed: ask for
    // the caret back before anything else happens.
    if (keepFocus) requestAnimationFrame(() => refocus?.());
    setOn(true);
    try {
      await play(url, text, accent, rate);
    } finally {
      setOn(false);
    }
  };
  return (
    <button
      type="button"
      className={`speak speak-${size} ${on ? "is-on" : ""} ${label ? "has-label" : ""} ${className}`}
      onMouseDown={keepFocus ? (e) => e.preventDefault() : undefined}
      onClick={run}
      aria-label={typeof label === "string" ? `朗读 ${label}` : `朗读 ${text}`}
      title={kbd ? `朗读（${kbd}）` : "朗读"}
    >
      <span className="speak-icon">
        <Volume2 size={size === "lg" ? 22 : size === "sm" ? 15 : 18} strokeWidth={1.8} />
        <span className="speak-waves" />
      </span>
      {label && <span className="speak-label">{label}</span>}
    </button>
  );
}
