import { useSyncExternalStore } from "react";
import type { Atlas, WordRef } from "../atlas/types";
import { AudioPlaylist, type PlaylistTrack, type RepeatMode } from "../lib/audio";
import {
  parseListenSaved,
  resumeIndex,
  type ListenSaved,
} from "../lib/listen-progress";
import { shell, shellStopSpeak } from "../lib/native";
import { duck } from "../lib/sound";

/**
 * 磨耳朵连播, lifted out of the atlas page.
 *
 * The player used to live inside {@link AtlasPage}: leaving the page destroyed
 * the playlist, and the bar could only sit at the bottom of that one screen.
 * Keeping the session at module scope makes it a real mini player — it survives
 * navigation, remembers where the reader stopped, and, in the APK, hands the
 * playback to a native foreground service so it keeps going in the background
 * and shows up in the system media controls.
 *
 * The web keeps using {@link AudioPlaylist}; the app delegates to the shell
 * (`WordAtlasAndroid.listen*`). Both paths publish the same snapshot here, so
 * the component tree does not care which one is playing.
 */

const STORAGE_KEY = "word-atlas:listen";
const GAP_MS = 650;

export interface ListenSnapshot {
  open: boolean;
  tracks: PlaylistTrack[];
  index: number;
  playing: boolean;
  repeat: RepeatMode;
}

const CLOSED: ListenSnapshot = {
  open: false,
  tracks: [],
  index: 0,
  playing: false,
  repeat: "all",
};

let snapshot: ListenSnapshot = CLOSED;
/** Identity of the filtered atlas list the session was started from. */
let sourceKey = "";
/** The words behind the current session, kept for an accent switch. */
let wordRefs: WordRef[] = [];
let atlasRef: Atlas | null = null;
let web: AudioPlaylist | null = null;
let syncingFull = false;
const listeners = new Set<() => void>();

function emit(patch: Partial<ListenSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function getSnapshot(): ListenSnapshot {
  return snapshot;
}

/** Subscribe a component to the play session. */
export function useListen(): ListenSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function nativePlayback(): boolean {
  return !!shell?.listenStart;
}

export function listenTracks(
  atlas: Atlas,
  words: readonly WordRef[],
  accent: "uk" | "us",
): PlaylistTrack[] {
  return words.map((w) => ({
    id: w.id,
    // Both accents ship for every entry; the fallback only matters for a
    // hand-made dataset that happens to miss one of them.
    url: atlas.audio(w, accent) ?? atlas.audio(w, accent === "uk" ? "us" : "uk"),
    text: w.word,
    accent,
    title: w.word,
    artist: [w.zh, atlas.cefr[w.cefr]].filter(Boolean).join(" · "),
    artwork: atlas.img(w, "thumb"),
  }));
}

function readSaved(): ListenSaved | null {
  try {
    return parseListenSaved(localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeSaved() {
  const track = snapshot.tracks[snapshot.index];
  if (!snapshot.open || !track) return;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        source: sourceKey,
        index: snapshot.index,
        id: track.id,
        repeat: snapshot.repeat,
        at: Date.now(),
      }),
    );
  } catch {
    /* private mode / full quota: progress is nice to have, not required */
  }
}

function destroyWeb() {
  if (!web) return;
  web.destroy();
  web = null;
}

/**
 * Start (or restart) a session over the list the atlas is showing now,
 * resuming the word the reader last heard when that word is still in it.
 */
export function startListen(
  atlas: Atlas,
  words: readonly WordRef[],
  options: { sourceKey: string; accent: "uk" | "us" },
) {
  if (words.length === 0) return;
  const tracks = listenTracks(atlas, words, options.accent);
  if (tracks.length === 0) return;

  const saved = readSaved();
  const index = resumeIndex(
    tracks.map((t) => t.id),
    saved,
    options.sourceKey,
  );
  const repeat = saved?.repeat ?? "all";

  sourceKey = options.sourceKey;
  wordRefs = [...words];
  atlasRef = atlas;

  if (nativePlayback()) {
    destroyWeb();
    // A card's word may still be coming out of the offline voice; the list
    // should start clean rather than over it.
    shellStopSpeak();
    shell!.listenStart!(
      JSON.stringify({ tracks, index, repeat, gapMs: GAP_MS, autoplay: true }),
    );
    emit({ open: true, tracks, index, playing: true, repeat });
    writeSaved();
    return;
  }

  destroyWeb();
  const playlist = new AudioPlaylist(tracks, {
    accent: options.accent,
    repeat,
    gapMs: GAP_MS,
  });
  web = playlist;
  playlist.subscribe(() => {
    if (web !== playlist) return;
    const state = playlist.getState();
    emit({
      open: true,
      tracks: state.tracks,
      index: state.index,
      playing: state.playing,
      repeat: state.repeat,
    });
    writeSaved();
  });
  playlist.start(index);
}

export function toggleListen() {
  if (!snapshot.open) return;
  if (nativePlayback()) {
    if (snapshot.playing) shell!.listenPause?.();
    else shell!.listenPlay?.();
    emit({ playing: !snapshot.playing });
    return;
  }
  web?.toggle();
}

function step(delta: 1 | -1) {
  const total = snapshot.tracks.length;
  if (!snapshot.open || total === 0) return;
  if (nativePlayback()) {
    if (delta > 0) shell!.listenNext?.();
    else shell!.listenPrev?.();
    emit({ index: (snapshot.index + delta + total) % total });
    writeSaved();
    return;
  }
  if (delta > 0) web?.next();
  else web?.prev();
}

export function nextListen() {
  step(1);
}

export function prevListen() {
  step(-1);
}

/**
 * Jump to a word by its place in the list — the mini player's scrubber.
 *
 * The list is the timeline here, so seeking is picking another track rather
 * than moving inside one file. The shell exposes a direct seek; an older APK
 * without it still gets the right word by restarting the session on that
 * index, which is what it does for an accent switch too.
 */
export function seekListen(index: number) {
  const total = snapshot.tracks.length;
  if (!snapshot.open || total === 0) return;
  const target = Math.max(0, Math.min(total - 1, Math.floor(index)));
  if (target === snapshot.index) return;

  if (nativePlayback()) {
    if (shell!.listenSeek) shell!.listenSeek(target);
    else
      shell!.listenStart!(
        JSON.stringify({
          tracks: snapshot.tracks,
          index: target,
          repeat: snapshot.repeat,
          gapMs: GAP_MS,
          autoplay: snapshot.playing,
        }),
      );
  } else {
    web?.jump(target);
  }
  emit({ index: target });
  writeSaved();
}

export function setListenRepeat(mode: RepeatMode) {
  if (!snapshot.open || snapshot.repeat === mode) return;
  if (nativePlayback()) shell!.listenRepeat?.(mode);
  else web?.setRepeat(mode);
  emit({ repeat: mode });
}

/** Stop playback, hide the mini player, keep the position for next time. */
export function closeListen() {
  writeSaved();
  if (nativePlayback()) shell!.listenStop?.();
  destroyWeb();
  duck(false);
  emit({ open: false, tracks: [], index: 0, playing: false });
}

/**
 * Rebuild the track URLs when the reader switches UK/US while a session is
 * open. Only the URL changes, so the session stays on the same word.
 */
export function refreshListen(atlas: Atlas, accent: "uk" | "us") {
  if (!snapshot.open || wordRefs.length === 0 || atlasRef !== atlas) return;
  const tracks = listenTracks(atlas, wordRefs, accent);
  if (tracks.length === 0) return;
  const index = Math.min(snapshot.index, tracks.length - 1);

  if (nativePlayback()) {
    shell!.listenStart!(
      JSON.stringify({
        tracks,
        index,
        repeat: snapshot.repeat,
        gapMs: GAP_MS,
        autoplay: snapshot.playing,
      }),
    );
  } else if (web) {
    web.setTracks(tracks, index);
  }
  emit({ tracks, index });
}

interface NativeState {
  open?: boolean;
  playing?: boolean;
  index?: number;
  repeat?: string;
  tracks?: unknown[];
}

function asTrack(raw: unknown): PlaylistTrack | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.id !== "string" ||
    typeof value.title !== "string" ||
    typeof value.url !== "string"
  )
    return null;
  return {
    id: value.id,
    url: value.url,
    text: typeof value.text === "string" ? value.text : value.title,
    title: value.title,
    artist: typeof value.artist === "string" ? value.artist : undefined,
    artwork: typeof value.artwork === "string" ? value.artwork : null,
  };
}

/** The shell pushes lightweight state here on every play/pause/track change. */
export function applyNativeListenState(json: string) {
  let raw: NativeState;
  try {
    raw = JSON.parse(json) as NativeState;
  } catch {
    return;
  }
  if (typeof raw.open !== "boolean") return;

  if (!raw.open) {
    // Persist where it stopped before the snapshot loses the track.
    writeSaved();
    duck(false);
    destroyWeb();
    emit({ ...CLOSED, repeat: snapshot.repeat });
    return;
  }

  const pushed = Array.isArray(raw.tracks)
    ? raw.tracks
        .map(asTrack)
        .filter((track): track is PlaylistTrack => !!track)
    : null;

  // A status message carries no list. If this page has never seen one (it was
  // reloaded while the service kept playing), ask for the full snapshot.
  if (!pushed && snapshot.tracks.length === 0) {
    syncNativeListen();
    return;
  }

  const tracks = pushed ?? snapshot.tracks;
  if (tracks.length === 0) return;
  const index = Math.max(
    0,
    Math.min(
      tracks.length - 1,
      typeof raw.index === "number" ? Math.floor(raw.index) : snapshot.index,
    ),
  );
  const repeat: RepeatMode =
    raw.repeat === "one" || raw.repeat === "none" ? raw.repeat : "all";

  emit({
    open: true,
    tracks,
    index,
    playing: !!raw.playing,
    repeat,
  });
  duck(!!raw.playing);
  writeSaved();
}

/**
 * Pull the session state from the shell. The full form includes the track
 * list; once this page knows the list, the lightweight form is enough and
 * avoids ferrying a few hundred kilobytes of JSON on every resume.
 */
export function syncNativeListen() {
  if (!shell) return;
  if (syncingFull) return;
  syncingFull = true;
  try {
    const json = snapshot.tracks.length
      ? (shell.listenStatus?.() ?? shell.listenState?.())
      : shell.listenState?.();
    if (json) applyNativeListenState(json);
  } catch {
    /* an older shell without the media bridge */
  } finally {
    syncingFull = false;
  }
}

if (typeof window !== "undefined") {
  window.__waListenState = applyNativeListenState;
  window.__waListenSync = syncNativeListen;
  // MainActivity dispatches wa:resume after re-enabling WebView timers.
  window.addEventListener("wa:resume", syncNativeListen);
  // The service may still be playing after a page reload (or after the task
  // was swiped away): restore the mini player as soon as the bridge is up.
  window.setTimeout(syncNativeListen, 0);
}
