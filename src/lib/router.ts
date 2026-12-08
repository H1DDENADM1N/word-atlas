import { useSyncExternalStore } from "react";
import { transition } from "./motion";

export type Route =
  | { page: "today" }
  | { page: "atlas"; topic?: string; level?: string; q?: string; view?: string; waSource?: string }
  | { page: "learn" }
  | { page: "practice" }
  | { page: "me" }
  | { page: "history" }
  | { page: "about" };

export interface Location {
  route: Route;
  /** Word sheet open on top of the route. */
  word: string | null;
}

function safeDecode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function parse(hash: string): Location {
  const [path, query = ""] = hash.replace(/^#/, "").split("?");
  const params = new URLSearchParams(query);
  const word = params.get("w");
  const seg = path.split("/").filter(Boolean);
  let route: Route = { page: "today" };
  if (seg[0] === "atlas")
    route = { page: "atlas", topic: params.get("topic") || undefined, level: params.get("level") || undefined, q: params.get("q") || undefined, view: params.get("view") || undefined, waSource: params.get("waSource") || undefined };
  else if (seg[0] === "learn") route = { page: "learn" };
  else if (seg[0] === "practice") route = { page: "practice" };
  else if (seg[0] === "me") route = { page: "me" };
  else if (seg[0] === "history") route = { page: "history" };
  else if (seg[0] === "about") route = { page: "about" };
  else if (seg[0] === "w" && seg[1]) return { route: { page: "atlas" }, word: safeDecode(seg[1]) };
  return { route, word };
}

export function href(route: Route, word?: string | null) {
  const params = new URLSearchParams();
  if (route.page === "atlas") {
    if (route.topic) params.set("topic", route.topic);
    if (route.level) params.set("level", route.level);
    if (route.q) params.set("q", route.q);
    if (route.view) params.set("view", route.view);
    if (route.waSource) params.set("waSource", route.waSource);
  }
  if (word) params.set("w", word);
  const q = params.toString();
  return `#/${route.page === "today" ? "" : route.page}${q ? `?${q}` : ""}`;
}

let loc: Location = typeof location !== "undefined" ? parse(location.hash) : { route: { page: "today" }, word: null };
/** In-app entries pushed on top of the entry page; drives the hardware back key. */
let depth = 0;
const subs = new Set<() => void>();

/** Number of in-app history entries behind the current one. */
export const historyDepth = () => depth;

function syncLocation(next: Location) {
  if (next.word === loc.word && href(next.route, next.word) === href(loc.route, loc.word)) return;
  const pageChange = next.route.page !== loc.route.page;
  const update = () => {
    loc = next;
    subs.forEach((f) => f());
    window.dispatchEvent(new Event("wa:loc"));
  };
  // Crossfade between pages; the word sheet animates on its own.
  if (pageChange && !next.word) transition(update);
  else update();
}

if (typeof window !== "undefined") {
  window.addEventListener("hashchange", () => syncLocation(parse(location.hash)));
  window.addEventListener("popstate", () => {
    depth = Math.max(0, depth - 1);
    syncLocation(parse(location.hash));
  });
}

export const useLocation = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => loc,
  );

export function go(route: Route, word?: string | null, replace = false) {
  const h = href(route, word);
  if (replace) history.replaceState(null, "", h);
  else {
    history.pushState(null, "", h);
    depth++;
  }
  syncLocation(parse(h));
}

export const openWord = (id: string) => go(loc.route, id);
/** Closing replaces the current entry so the back key never reopens the sheet. */
export const closeWord = () => go(loc.route, null, true);
export const currentLocation = () => loc;
