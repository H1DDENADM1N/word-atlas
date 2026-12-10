import { useRef, useState, type CSSProperties } from "react";
import { Pause, Play, Repeat, Repeat1, SkipBack, SkipForward, X } from "lucide-react";
import { useAtlas } from "../atlas/context";
import { openWord } from "../lib/router";
import {
  closeListen,
  nextListen,
  prevListen,
  seekListen,
  setListenRepeat,
  toggleListen,
  useListen,
} from "../store/listen";

/**
 * The docked 磨耳朵连播 bar.
 *
 * A music-player mini player rather than a floating card: it spans the width
 * just above the tab bar, stays put across pages, and never covers the page's
 * last row (the shell adds the bar's height to the page's bottom padding).
 * Tapping the artwork or the word opens the card; the transport buttons are
 * deliberately small so five of them fit a 360 px phone.
 *
 * The bar is two rows: the word gets a line of its own (a 17-letter entry like
 * "telecommunication" used to be squeezed to its first letters next to the
 * "115 / 7298" counter), and the counter itself became a scrubber pinned along
 * the bottom edge, where dragging it jumps to that word in the list.
 */
export function MiniPlayer() {
  const state = useListen();
  const atlas = useAtlas();
  /** Track the finger is on while scrubbing; null once it is released. */
  const [scrub, setScrub] = useState<number | null>(null);
  const dragging = useRef(false);

  const total = state.tracks.length;
  const last = Math.max(0, total - 1);

  // The list position, not the audio time: each entry is a word, so "progress"
  // is which word of the list is sounding now. While the finger is down the
  // preview follows it, so the bar shows what the release will land on.
  const position = Math.min(scrub ?? state.index, last);
  const pct = last > 0 ? (position / last) * 100 : 0;

  const track = state.open ? state.tracks[position] : undefined;
  if (!track) return null;

  const ref = atlas.byId.get(track.id);
  const artwork = (ref ? atlas.img(ref, "thumb") : null) ?? track.artwork;
  const repeatOne = state.repeat === "one";

  const commit = (value: number) => {
    dragging.current = false;
    setScrub(null);
    seekListen(value);
  };

  // Long headwords step down a size or two so the whole word still fits the
  // line next to the transport buttons (see `.mini-word` in app.css).
  const letters = track.title.length;
  const wordClass =
    letters >= 17
      ? "mini-word is-xxlong"
      : letters >= 16
        ? "mini-word is-xlong"
        : letters >= 13
          ? "mini-word is-long"
          : "mini-word";

  return (
    <div className="mini-player" role="region" aria-label="磨耳朵连播控制器">
      <div className="mini-main">
        <button
          type="button"
          className="mini-art"
          onClick={() => openWord(track.id)}
          aria-label={`打开 ${track.title} 词卡`}
          title="查看词卡"
        >
          {artwork ? (
            <img src={artwork} alt="" draggable={false} />
          ) : (
            <span aria-hidden="true">{track.title.slice(0, 1)}</span>
          )}
        </button>

        <button
          type="button"
          className="mini-info"
          onClick={() => openWord(track.id)}
          title="查看词卡"
        >
          <span className={wordClass} lang="en">
            {track.title}
          </span>
          <span className="mini-zh">{ref?.zh ?? track.artist ?? ""}</span>
        </button>

        <div className="mini-controls">
          <button
            type="button"
            className={`mini-btn ${repeatOne ? "is-on" : ""}`}
            onClick={() => setListenRepeat(repeatOne ? "all" : "one")}
            aria-pressed={repeatOne}
            aria-label={repeatOne ? "单曲循环" : "列表循环"}
            title={
              repeatOne ? "单曲循环（点击切回列表循环）" : "列表循环（点击切换单曲循环）"
            }
          >
            {repeatOne ? <Repeat1 size={15} /> : <Repeat size={15} />}
          </button>
          <button
            type="button"
            className="mini-btn"
            onClick={prevListen}
            aria-label="上一个词"
            title="上一个词"
          >
            <SkipBack size={17} />
          </button>
          <button
            type="button"
            className="mini-btn mini-play"
            onClick={toggleListen}
            aria-label={state.playing ? "暂停连播" : "继续连播"}
            title={state.playing ? "暂停" : "播放"}
          >
            {state.playing ? <Pause size={18} /> : <Play size={18} />}
          </button>
          <button
            type="button"
            className="mini-btn"
            onClick={nextListen}
            aria-label="下一个词"
            title="下一个词"
          >
            <SkipForward size={17} />
          </button>
          <button
            type="button"
            className="mini-btn mini-close"
            onClick={closeListen}
            aria-label="关闭磨耳朵连播"
            title="关闭"
          >
            <X size={17} />
          </button>
        </div>
      </div>

      {/* A plain range input: it drags, taps and arrow-keys for free, and the
          WebView's own touch handling keeps the page from scrolling under it. */}
      <div className={`mini-seek-row ${scrub !== null ? "is-scrubbing" : ""}`}>
        <input
          type="range"
          className="mini-seek"
          min={0}
          max={last}
          step={1}
          value={position}
          style={{ "--seek": `${pct}%` } as CSSProperties}
          disabled={last === 0}
          onChange={(event) => {
            const value = Number(event.currentTarget.value);
            setScrub(value);
            // Keyboard and tap-to-jump come through here without a drag, so
            // they seek at once instead of waiting for a release.
            if (!dragging.current) seekListen(value);
          }}
          onPointerDown={() => {
            dragging.current = true;
          }}
          onPointerUp={(event) => commit(Number(event.currentTarget.value))}
          onPointerCancel={() => {
            dragging.current = false;
            setScrub(null);
          }}
          // iOS Safari reports no pointerup for a range drag in some versions;
          // committing twice is harmless because a no-op seek is ignored.
          onTouchEnd={(event) => commit(Number(event.currentTarget.value))}
          aria-label="连播进度"
          aria-valuetext={`第 ${position + 1} 个，共 ${total} 个`}
          title={`第 ${position + 1} 个，共 ${total} 个`}
        />
      </div>
    </div>
  );
}
