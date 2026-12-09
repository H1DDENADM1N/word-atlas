import { Pause, Play, Repeat, Repeat1, SkipBack, SkipForward, X } from "lucide-react";
import { useAtlas } from "../atlas/context";
import { openWord } from "../lib/router";
import {
  closeListen,
  nextListen,
  prevListen,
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
 */
export function MiniPlayer() {
  const state = useListen();
  const atlas = useAtlas();
  const track = state.open ? state.tracks[state.index] : undefined;
  if (!track) return null;

  const ref = atlas.byId.get(track.id);
  const artwork = (ref ? atlas.img(ref, "thumb") : null) ?? track.artwork;
  const total = state.tracks.length;
  const repeatOne = state.repeat === "one";

  return (
    <div className="mini-player" role="region" aria-label="磨耳朵连播控制器">
      <div className="mini-progress" aria-hidden="true">
        <i
          style={{
            width: `${((state.index + 1) / Math.max(1, total)) * 100}%`,
          }}
        />
      </div>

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
        <span className="mini-word-row">
          <span className="mini-word" lang="en">
            {track.title}
          </span>
          <span className="mini-idx">
            {state.index + 1} / {total}
          </span>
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
  );
}
