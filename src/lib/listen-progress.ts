import type { RepeatMode } from "./audio";

/**
 * The little bit of a listen session that outlives the page: which filtered
 * list was playing, which word it had reached, and how it was repeating.
 *
 * Stored per device in `localStorage`; the full track list is never written —
 * the atlas can rebuild it from the current filter, and a few thousand URLs
 * would only eat the quota.
 */
export interface ListenSaved {
  source: string;
  index: number;
  id: string;
  repeat: RepeatMode;
  at: number;
}

export function parseListenSaved(raw: string | null): ListenSaved | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<ListenSaved>;
    if (typeof value.id !== "string" || !value.id) return null;
    const index = Number(value.index);
    return {
      source: typeof value.source === "string" ? value.source : "",
      index: Number.isFinite(index) && index > 0 ? Math.floor(index) : 0,
      id: value.id,
      repeat:
        value.repeat === "one" || value.repeat === "none" ? value.repeat : "all",
      at: typeof value.at === "number" && Number.isFinite(value.at) ? value.at : 0,
    };
  } catch {
    return null;
  }
}

/**
 * Where a fresh tap on 磨耳朵连播 should begin.
 *
 * Same filter → the exact spot the reader left. A different filter still has
 * a good answer when the last word is somewhere in the new list: jump to it
 * rather than making the reader sit through the alphabet again. Otherwise
 * start at the top.
 */
export function resumeIndex(
  ids: readonly string[],
  saved: ListenSaved | null,
  source: string,
): number {
  if (!saved || ids.length === 0) return 0;
  if (saved.source === source && ids[saved.index] === saved.id) return saved.index;
  const found = ids.indexOf(saved.id);
  return found >= 0 ? found : 0;
}
