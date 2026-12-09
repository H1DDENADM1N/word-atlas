import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Compass,
  Github,
  Keyboard,
  Moon,
  Search,
  Sun,
  User,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { AtlasContext, useAtlas, useEntry } from "./atlas/context";
import { loadOpenAtlas, loadPrivateAtlas } from "./atlas/data";
import type { Atlas } from "./atlas/types";
import { REPO_URL } from "./config";
import {
  closeWord,
  currentLocation,
  go,
  openWord,
  useLocation,
  type Route,
} from "./lib/router";
import { setChrome, setSurface } from "./lib/native";
import { PALETTE_EVENT } from "./lib/palette";
import { M3_VARS } from "./lib/m3";
import { chromeColor, useThemeSettings } from "./lib/theme";
import { HistoryPage } from "./pages/History";
import { Today } from "./pages/Today";
import { cue } from "./lib/sound";
import { store, useStore } from "./store/store";
import { refreshListen, useListen } from "./store/listen";
import { EntryView } from "./ui/EntryView";
import { AmbienceController, AmbiencePicker } from "./ui/Ambience";
import { Logo } from "./ui/Logo";
import { MiniPlayer } from "./ui/MiniPlayer";
import { Palette } from "./ui/Palette";
import { PullToSearch } from "./ui/PullToSearch";
import { Sheet } from "./ui/Sheet";
import { shouldShowSplash } from "./ui/splashState";
import { Starfield } from "./ui/Starfield";
import { Toasts } from "./ui/Toast";
import { installWidgetLaunch, installWidgetPublisher } from "./lib/widget";

const AtlasPage = lazy(() => import("./pages/Atlas").then((m) => ({ default: m.AtlasPage })));
const About = lazy(() => import("./pages/About").then((m) => ({ default: m.About })));
const Learn = lazy(() => import("./pages/Learn").then((m) => ({ default: m.Learn })));
const Me = lazy(() => import("./pages/Me").then((m) => ({ default: m.Me })));
const Onboarding = lazy(() => import("./pages/Onboarding").then((m) => ({ default: m.Onboarding })));
const Practice = lazy(() => import("./pages/Practice").then((m) => ({ default: m.Practice })));
const Splash = lazy(() => import("./ui/Splash").then((m) => ({ default: m.Splash })));

const NAV: { page: Route["page"]; label: string; icon: typeof Compass }[] = [
  { page: "today", label: "今日", icon: Compass },
  { page: "atlas", label: "图鉴", icon: BookOpen },
  { page: "practice", label: "练习", icon: Keyboard },
  { page: "me", label: "我的", icon: User },
];

/**
 * The palette's scrim (`rgba(14, 18, 30, 0.4)`) over a paper colour, flattened
 * to one hex. The native surfaces behind the page take this while search is
 * up, so the gap the keyboard opens is the same tone as the dimmed page.
 */
function scrimmed(hex: string) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  const n = Number.parseInt(hex.slice(1), 16);
  const over = (c: number, s: number) => Math.round(c * 0.6 + s * 0.4);
  const r = over((n >> 16) & 255, 14);
  const g = over((n >> 8) & 255, 18);
  const b = over(n & 255, 30);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}

function useTheme() {
  const { family, mode, nightSkin, palette } = useThemeSettings();
  const font = useStore((s) => s.settings.wordFont);
  const cjk = useStore((s) => s.settings.cjkFont);
  const uiScale = useStore((s) => s.settings.uiScale);
  const textScale = useStore((s) => s.settings.textScale);
  useEffect(() => {
    const root = document.documentElement;
    // Always explicit: "system" has already been resolved against the phone's
    // setting, and an explicit attribute overrides the WebView's own idea of it.
    root.setAttribute("data-theme", mode);
    root.setAttribute("data-family", family);
    if (family === "night") root.setAttribute("data-skin", nightSkin);
    else root.removeAttribute("data-skin");
    root.setAttribute("data-font", font);
    // Only the bundled face gets an attribute; the phone's own is the default
    // stack, so removing it is the whole switch back.
    if (cjk === "wenkai") root.setAttribute("data-cjk", "wenkai");
    else root.removeAttribute("data-cjk");
    // The two scales are plain numbers the stylesheet multiplies by, so they
    // travel as custom properties rather than attributes.
    root.style.setProperty("--ui-scale", String(uiScale));
    root.style.setProperty("--text-scale", String(textScale));
    // Expressive colours are computed, not authored in CSS: write them inline,
    // and clear every one on the way out or the paper theme inherits them.
    for (const k of M3_VARS) {
      const v = family === "m3e" ? palette?.[k] : "";
      if (v) root.style.setProperty(k, v);
      else root.style.removeProperty(k);
    }
    const color = chromeColor(family, mode, nightSkin, palette);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", color);
    // Keep the Android system bars in step with the page.
    setChrome(color, mode === "dark");
  }, [family, mode, nightSkin, palette, font, cjk, uiScale, textScale]);
  return mode;
}

export default function App() {
  const [atlas, setAtlas] = useState<Atlas | null>(null);
  const [open, setOpen] = useState<Atlas | null>(null);
  const [priv, setPriv] = useState<Atlas | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dataset = useStore((s) => s.settings.dataset);
  useTheme();

  useEffect(() => {
    loadOpenAtlas().then(
      (a) => {
        setOpen(a);
        if (import.meta.env.DEV) loadPrivateAtlas(a).then(setPriv, () => null);
      },
      (e: Error) => setError(e.message),
    );
  }, []);

  useEffect(() => {
    const next = dataset === "private" && priv ? priv : open;
    if (next && next !== atlas) {
      store.useDataset(next.id);
      setAtlas(next);
    }
  }, [dataset, open, priv, atlas]);

  // Android widgets: honour a one-shot launch flag, then keep the launcher fed
  // with a compact snapshot. No-op in the browser (the shell method is absent).
  useEffect(() => {
    if (!atlas) return;
    const stopLaunch = installWidgetLaunch(atlas);
    const stopPublish = installWidgetPublisher(atlas);
    return () => {
      stopLaunch();
      stopPublish();
    };
  }, [atlas]);

  if (error)
    return (
      <div className="boot">
        <Logo />
        <p>{error}</p>
        <button className="btn btn-primary" onClick={() => location.reload()}>
          重新加载
        </button>
      </div>
    );
  if (!atlas)
    return (
      <div className="boot" aria-busy="true">
        <Logo />
        <span className="spinner" />
      </div>
    );
  return (
    <AtlasContext.Provider value={atlas}>
      <Shell privateAvailable={!!priv} />
    </AtlasContext.Provider>
  );
}

function Shell({ privateAvailable }: { privateAvailable: boolean }) {
  const { route, word } = useLocation();
  const atlas = useAtlas();
  const listen = useListen();
  const accent = useStore((s) => s.settings.accent);
  const onboarded = useStore((s) => s.settings.onboarded);
  const hidePractice = useStore((s) => s.settings.hidePractice);
  const nav = hidePractice
    ? NAV.filter((item) => item.page !== "practice")
    : NAV;
  const { family, mode, nightSkin, palette: m3 } = useThemeSettings();
  const [palette, setPalette] = useState(false);
  const [splash, setSplash] = useState(shouldShowSplash);
  // The page keeps the "search is up" layout for a beat after the palette
  // closes: the keyboard is still sliding away, and a tab bar that reappeared
  // above it would ride the IME back down the screen.
  const [searchShell, setSearchShell] = useState(false);
  useEffect(() => {
    if (palette) {
      setSearchShell(true);
      return;
    }
    const t = window.setTimeout(() => setSearchShell(false), 240);
    return () => window.clearTimeout(t);
  }, [palette]);
  // The keyboard opens a gap between the page and itself, and the native
  // surfaces behind the page are what show through it. While search is up
  // those surfaces have to be the palette's dim, not the paper: the page under
  // the scrim is dark, and a paper-coloured gap read as a bright band.
  const paper = chromeColor(family, mode, nightSkin, m3);
  useEffect(() => {
    setSurface(searchShell ? scrimmed(paper) : paper);
  }, [searchShell, paper]);
  // The document canvas keeps painting the full WebView surface even when the
  // keyboard shrinks the viewport. That strip — the area the IME is about to
  // cover — is what flashed as a solid band of paper colour, so the canvas is
  // told to paint the palette's own dim instead. A class on <html> is the only
  // level that reaches it: the overlay stops at the layout viewport.
  useEffect(() => {
    document.documentElement.classList.toggle("is-search", searchShell);
    return () => document.documentElement.classList.remove("is-search");
  }, [searchShell]);
  const focus = route.page === "learn";
  // The history page is reached from "我的", so keep that tab looking current.
  const activePage = route.page === "history" ? "me" : route.page;
  // A UK/US switch must also retarget an open listen session: the words stay
  // put, only the recordings they point at change.
  useEffect(() => {
    refreshListen(atlas, accent);
  }, [atlas, accent]);
  const closePalette = useCallback(() => setPalette(false), []);

  // A hidden practice page has no tab to select. A direct link, a browser
  // back navigation, or toggling the switch while standing on that page must
  // not leave the reader on an orphaned screen.
  useEffect(() => {
    if (hidePractice && route.page === "practice")
      go({ page: "today" }, null, true);
  }, [hidePractice, route.page]);

  // Any page (the empty history state, in particular) can raise the palette
  // without threading an open callback through the router.
  useEffect(() => {
    const on = () => setPalette(true);
    window.addEventListener(PALETTE_EVENT, on);
    return () => window.removeEventListener(PALETTE_EVENT, on);
  }, []);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.tagName === "INPUT" || t.tagName === "TEXTAREA";
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      } else if (e.key === "/" && !typing && !focus) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [focus]);

  useEffect(() => {
    if (!word) window.scrollTo({ top: 0 });
  }, [route.page]); // eslint-disable-line react-hooks/exhaustive-deps

  const dark = mode === "dark";
  // The pull belongs to the three root tabs. A word card, the palette, the
  // onboarding sheet and the splash all sit above the page and want the drag
  // for themselves.
  const pullSearch =
    !word &&
    !palette &&
    !splash &&
    onboarded &&
    (route.page === "today" || route.page === "atlas" || route.page === "me");

  return (
    <div
      className={`app${focus ? " is-focus" : ""}${searchShell ? " is-search" : ""}${listen.open ? " has-listen" : ""}`}
    >
      <Starfield />
      {!focus && (
        <header className="topbar">
          <a
            className="topbar-logo"
            href="#/"
            aria-label="词光 Word Atlas 首页"
          >
            <Logo />
          </a>
          <nav className="topnav" aria-label="主导航">
            {nav.map(({ page, label }) => (
              <a
                key={page}
                href={page === "today" ? "#/" : `#/${page}`}
                className={activePage === page ? "is-on" : ""}
                aria-current={activePage === page ? "page" : undefined}
              >
                {label}
              </a>
            ))}
          </nav>
          <div className="topbar-end">
            <button
              className="search-pill"
              onClick={() => setPalette(true)}
              aria-label="搜索单词"
              aria-haspopup="dialog"
            >
              <Search size={17} />
              <span>搜索单词</span>
              <kbd>⌘K</kbd>
            </button>
            <div className="topbar-tools">
              <AmbiencePicker />
              <button
                className="icon-btn"
                onClick={() =>
                  // The night family ignores the mode, so its switch leaves the
                  // family instead of writing a field nothing reads.
                  family === "night"
                    ? store.settings({
                        themeFamily: "ink",
                        themeMode: dark ? "light" : "dark",
                      })
                    : store.settings({ themeMode: dark ? "light" : "dark" })
                }
                aria-label={
                  family === "night"
                    ? "退出夜空，切换到纸墨"
                    : dark
                      ? "切换到浅色"
                      : "切换到深色"
                }
              >
                {dark ? <Sun size={19} /> : <Moon size={19} />}
              </button>
              <a
                className="icon-btn hide-sm"
                href="#/about"
                aria-label="关于与开源"
                title="关于与开源"
              >
                <Github size={19} />
              </a>
            </div>
          </div>
        </header>
      )}

      <main className="main" id="main">
<Suspense
          fallback={
            <div className="boot" aria-busy="true">
              <span className="spinner" />
            </div>
          }
        >
          {route.page === "today" && <Today paused={splash} />}
          {route.page === "atlas" && <AtlasPage route={route} />}
          {route.page === "learn" && <Learn />}
          {route.page === "practice" && <Practice />}
          {route.page === "me" && <Me privateAvailable={privateAvailable} />}
          {route.page === "history" && <HistoryPage />}
          {route.page === "about" && <About />}
        </Suspense>
      </main>

      <PullToSearch enabled={pullSearch} onOpen={() => setPalette(true)} />

      {!focus && (
        <footer className="footer">
          <Logo compact />
          <p>
            一词一画，点亮雅思 · 免费开源 ·{" "}
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              GitHub
            </a>{" "}
            · <a href="#/about">关于</a>
          </p>
        </footer>
      )}

      {/* The bar is the one surface that would ride the keyboard up the screen;
          while the modal is open it steps aside instead. */}
      {!focus && !searchShell && (
        <nav className="tabbar" aria-label="主导航">
          {nav.map(({ page, label, icon: Icon }) => (
            <a
              key={page}
              href={page === "today" ? "#/" : `#/${page}`}
              className={activePage === page ? "is-on" : ""}
              aria-current={activePage === page ? "page" : undefined}
            >
              <Icon size={22} strokeWidth={route.page === page ? 2.1 : 1.7} />
              <span>{label}</span>
            </a>
          ))}
        </nav>
      )}

      {/* A music-player mini player, docked just above the tab bar. It is the
          same session on every page, so 磨耳朵 keeps going while browsing. */}
      {!focus && !searchShell && <MiniPlayer />}

      <WordSheet id={word} />
<Palette open={palette} onClose={closePalette} />
      {!onboarded && route.page !== "about" && !splash && (
        <Suspense fallback={null}>
          <Onboarding />
        </Suspense>
      )}
      {splash && (
        <Suspense fallback={null}>
          <Splash onDone={() => setSplash(false)} />
        </Suspense>
      )}
      <Toasts />
      <AmbienceController />
    </div>
  );
}

function WordSheet({ id }: { id: string | null }) {
  const atlas = useAtlas();
  const opened = id !== null;
  useEffect(() => {
    if (opened && store.get().settings.sfx) void cue("page");
  }, [opened]);
  const { entry, error } = useEntry(id);
  const ref = id ? atlas.byId.get(id) : undefined;
  const neighbor = useCallback(
    (d: number) => {
      if (!ref) return;
      const n = atlas.words[ref.order + d];
      if (n) go(currentLocation().route, n.id, true);
    },
    [atlas, ref],
  );
  useEffect(() => {
    if (!id) return;
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "INPUT") return;
      if (e.key === "ArrowLeft") neighbor(-1);
      if (e.key === "ArrowRight") neighbor(1);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [id, neighbor]);
  return (
    <Sheet
      open={!!id}
      onClose={closeWord}
      label={ref ? `${ref.word} 词条` : "词条"}
      wide
    >
      {entry ? (
        <EntryView key={entry.id} entry={entry} />
      ) : error ? (
        <p className="sheet-error">{error}</p>
      ) : (
        <span className="spinner" />
      )}
      {ref && (
        <nav className="sheet-nav" aria-label="切换词条">
          <button
            className="icon-btn"
            onClick={() => neighbor(-1)}
            disabled={ref.order === 0}
            aria-label="上一个"
          >
            <ChevronLeft size={20} />
          </button>
          <span>
            {(ref.order + 1).toLocaleString()} / {atlas.count.toLocaleString()}
          </span>
          <button
            className="icon-btn"
            onClick={() => neighbor(1)}
            disabled={ref.order >= atlas.count - 1}
            aria-label="下一个"
          >
            <ChevronRight size={20} />
          </button>
        </nav>
      )}
    </Sheet>
  );
}

export { openWord };
