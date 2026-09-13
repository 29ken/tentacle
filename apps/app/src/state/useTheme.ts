/**
 * Theme setting: System (follow the OS) / Light / Dark.
 *
 * The stylesheet's dark tokens live under `html.dark` (no media queries), so this
 * store is the single switch: it persists the chosen mode, applies/removes the
 * class, keeps the <meta name="theme-color"> tags and the native status bar in
 * step, and — in System mode — follows prefers-color-scheme changes live.
 */
import { create } from "zustand";
import { canStore } from "./canStore.ts";
import { syncAppIcon } from "../skins/appIcon.ts";
import { publishWidgetSkin } from "./widgetBridge.ts";

export type ThemeMode = "system" | "light" | "dark";

/**
 * UI style ("skin") — a whole visual identity, orthogonal to light/dark:
 *  - "classic":  the shipped UI, untouched (no data-skin attribute at all).
 *  - others:     complete second design systems (tokens + new shell chrome +
 *                hero home) living under `html[data-skin=<id>]` in skins/*.css.
 * Each identity ships BOTH a light and a dark variant, so the mode axis keeps
 * meaning whatever the skin.
 */
export type Skin = "classic" | "deep";
export const SKIN_IDS: Skin[] = ["classic", "deep"];

/**
 * Which look the home-screen widgets wear — deliberately its own axis, because
 * the widget is a different surface from the app: the identity you want on your
 * Home Screen next to everyone else's icons isn't always the one you want inside
 * Tentacle.
 *  - "auto":    follow the app's skin (what the widgets have always done).
 *  - "classic": the original brass-on-cream widget.
 *  - "deep":    the octopus world's teal-on-abyss widget.
 */
export type WidgetStyle = "auto" | "classic" | "deep";
export const WIDGET_STYLES: WidgetStyle[] = ["auto", "classic", "deep"];

/** The skin the widgets are told to wear (pure — unit-tested). */
export function widgetSkinFor(style: WidgetStyle, skin: Skin): Skin {
  return style === "auto" ? skin : style;
}

const KEY = "tentacle.theme";
const SKIN_KEY = "tentacle.skin";
const CB_KEY = "tentacle.colorblind";
const SCALE_KEY = "tentacle.textScale";
const WIDGET_KEY = "tentacle.widgetStyle";
const LIGHT_BG = "#e8dbc0";
const DARK_BG = "#100c0a";

/** Surface color per skin × appearance — keeps <meta theme-color> and the native
 *  status bar in step with whichever world is active (mirrors each skin's
 *  --md-surface in skins/<id>.css — skins.test.ts holds the two in sync). */
export const SKIN_BG: Record<Skin, { light: string; dark: string }> = {
  classic: { light: LIGHT_BG, dark: DARK_BG },
  deep: { light: "#ffffff", dark: "#000000" },
};

function load(): ThemeMode {
  // Dark-first: a fresh install opens dark (the site's default look).
  if (!canStore()) return "dark";
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" || v === "system" ? v : "dark";
  } catch {
    return "dark";
  }
}

function systemPrefersDark(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

/** The theme that actually shows for a mode (pure — unit-tested). */
export function resolveTheme(mode: ThemeMode, sysDark: boolean): "light" | "dark" {
  if (mode === "system") return sysDark ? "dark" : "light";
  return mode;
}

function loadSkin(): Skin {
  if (!canStore()) return "classic";
  try {
    const v = localStorage.getItem(SKIN_KEY);
    return v && v !== "classic" && (SKIN_IDS as string[]).includes(v) ? (v as Skin) : "classic";
  } catch {
    return "classic";
  }
}

function loadWidgetStyle(): WidgetStyle {
  if (!canStore()) return "auto";
  try {
    const v = localStorage.getItem(WIDGET_KEY);
    return (WIDGET_STYLES as string[]).includes(v ?? "") ? (v as WidgetStyle) : "auto";
  } catch {
    return "auto";
  }
}

// The skin's stylesheets, loaded on demand (see skins/deepStyles.ts). One promise for
// the session: a second switch to the Deep is instant, and a failed fetch (offline on
// the very first switch) is forgotten so the next attempt tries again.
let skinStyles: Promise<void> | null = null;
let skinStylesReady = false;

/** Resolve once the skin's CSS is in the document. Immediate for classic. */
export function ensureSkinStyles(skin: Skin): Promise<void> {
  if (skin === "classic" || skinStylesReady) return Promise.resolve();
  skinStyles ??= import("../skins/deepStyles.ts")
    .then(() => {
      skinStylesReady = true;
    })
    .catch((e) => {
      skinStyles = null;
      throw e;
    });
  return skinStyles;
}

/**
 * What the first render waits for: the persisted skin's stylesheets.
 *
 * initTheme() starts the Deep's chunk loading but does not wait for it, and
 * React's first commit does not either — so on a Deep launch the boot veil
 * painted in classic's parchment (or its near-black) for however many frames
 * the chunk took, then snapped to the Deep's white or black with the intro
 * already running, on every launch. Before the sheets became a chunk this could
 * not happen: they were part of the render-blocking entry stylesheet, and the
 * first paint was already the Deep. Waiting here restores that ordering for the
 * one moment it is visible; the chunk is local and small, so the wait is a few
 * milliseconds, and classic resolves at once. A load that fails — a broken
 * bundle, nothing the player can fix — must not blank the app: the wait
 * swallows it and the app boots in classic, which is where apply() leaves it.
 */
export function skinStylesForFirstPaint(): Promise<void> {
  return ensureSkinStyles(useTheme.getState().skin).catch(() => undefined);
}

/** Test seam: forget the loaded sheets. */
export function _resetSkinStylesForTests(): void {
  skinStyles = null;
  skinStylesReady = false;
}

/** Push the effective theme into the DOM, browser chrome, and native status bar. */
function apply(mode: ThemeMode, skin: Skin): void {
  if (typeof document === "undefined") return;
  const effective = resolveTheme(mode, systemPrefersDark());
  document.documentElement.classList.toggle("dark", effective === "dark");
  // Classic renders with NO attribute, so every existing selector is untouched;
  // the new identities live entirely under html[data-skin=…]. The attribute goes on
  // only once that skin's CSS is present: set it earlier and the whole app paints
  // in classic's colours under a skin's layout for a frame or two — worst at boot,
  // where the intro would flash — and there is nothing the attribute buys before
  // the sheet that matches it exists.
  if (skin === "classic") {
    document.documentElement.removeAttribute("data-skin");
  } else if (skinStylesReady) {
    document.documentElement.setAttribute("data-skin", skin);
  } else {
    void ensureSkinStyles(skin)
      .then(() => {
        // Still the chosen skin? A switch back to classic while the fetch ran wins.
        if (useTheme.getState().skin === skin) document.documentElement.setAttribute("data-skin", skin);
      })
      .catch(() => {
        /* offline on the first switch: classic stays until the next apply */
      });
  }
  const bg = SKIN_BG[skin][effective];
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    m.setAttribute("content", bg);
  });
  // Native (Capacitor) status bar follows along; no-op on the web.
  void (async () => {
    try {
      const { Capacitor } = await import("@capacitor/core");
      if (!Capacitor.isNativePlatform()) return;
      const { StatusBar, Style } = await import("@capacitor/status-bar");
      await StatusBar.setStyle({ style: effective === "dark" ? Style.Dark : Style.Light });
    } catch {
      /* plugin unavailable — ignore */
    }
  })();
}

/** Colorblind palette: a persisted opt-in that sets `html[data-cb]` (styles.css
 *  remaps the grade hues there). Orthogonal to light/dark. */
function loadColorblind(): boolean {
  if (!canStore()) return false;
  try {
    return localStorage.getItem(CB_KEY) === "1";
  } catch {
    return false;
  }
}

function applyColorblind(on: boolean): void {
  if (typeof document === "undefined") return;
  document.documentElement.toggleAttribute("data-cb", on);
}

/** Accessibility text scale — a persisted multiplier on the root font size (styles.css
 *  sets html font-size = 100% × --text-scale). WKWebView ignores iOS Dynamic Type, so
 *  this is the in-app substitute. */
export const TEXT_SCALE_MIN = 0.85;
export const TEXT_SCALE_MAX = 1.5;

function clampScale(n: number): number {
  return Number.isFinite(n) ? Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, n)) : 1;
}

function loadTextScale(): number {
  if (!canStore()) return 1;
  try {
    const v = localStorage.getItem(SCALE_KEY);
    return v ? clampScale(parseFloat(v)) : 1;
  } catch {
    return 1;
  }
}

function applyTextScale(scale: number): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.setProperty("--text-scale", String(clampScale(scale)));
}

interface ThemeState {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  /** Active UI style — "classic" or one of the skin identities (drives html[data-skin]). */
  skin: Skin;
  setSkin: (skin: Skin) => void;
  /** Look the home-screen widgets wear — "auto" follows `skin`. */
  widgetStyle: WidgetStyle;
  setWidgetStyle: (style: WidgetStyle) => void;
  /** Opt-in colorblind-safe grade palette (drives html[data-cb]). */
  colorblind: boolean;
  setColorblind: (on: boolean) => void;
  /** Accessibility text scale (multiplies the root font size; TEXT_SCALE_MIN..MAX). */
  textScale: number;
  setTextScale: (scale: number) => void;
}

export const useTheme = create<ThemeState>((set, get) => ({
  mode: load(),
  setMode: (mode) => {
    if (canStore()) {
      try {
        localStorage.setItem(KEY, mode);
      } catch {
        /* ignore */
      }
    }
    apply(mode, get().skin);
    set({ mode });
  },
  skin: loadSkin(),
  setSkin: (skin) => {
    if (canStore()) {
      try {
        localStorage.setItem(SKIN_KEY, skin);
      } catch {
        /* ignore */
      }
    }
    apply(get().mode, skin);
    set({ skin });
    // The home screen follows the identity you picked — the app's tile always,
    // the widgets unless they've been pinned to a look of their own. iOS only,
    // fire and forget: the skin has already changed either way, and decoration
    // must never hold up the app.
    void syncAppIcon(skin);
    void publishWidgetSkin(widgetSkinFor(get().widgetStyle, skin));
  },
  widgetStyle: loadWidgetStyle(),
  setWidgetStyle: (widgetStyle) => {
    if (canStore()) {
      try {
        localStorage.setItem(WIDGET_KEY, widgetStyle);
      } catch {
        /* ignore */
      }
    }
    set({ widgetStyle });
    // Publish straight away: the widget has no other reason to redraw, so
    // waiting for the next skin change or launch would leave the old look on
    // the Home Screen for hours.
    void publishWidgetSkin(widgetSkinFor(widgetStyle, get().skin));
  },
  colorblind: loadColorblind(),
  setColorblind: (on) => {
    if (canStore()) {
      try {
        localStorage.setItem(CB_KEY, on ? "1" : "0");
      } catch {
        /* ignore */
      }
    }
    applyColorblind(on);
    set({ colorblind: on });
  },
  textScale: loadTextScale(),
  setTextScale: (scale) => {
    const s = clampScale(scale);
    if (canStore()) {
      try {
        localStorage.setItem(SCALE_KEY, String(s));
      } catch {
        /* ignore */
      }
    }
    applyTextScale(s);
    set({ textScale: s });
  },
}));

/** Apply the persisted theme at startup and track the OS while in System mode. */
export function initTheme(): void {
  apply(useTheme.getState().mode, useTheme.getState().skin);
  applyColorblind(useTheme.getState().colorblind);
  applyTextScale(useTheme.getState().textScale);
  // Re-publish on launch so a widget added *after* the skin was chosen doesn't
  // sit in Classic colours until the next time the player changes skins.
  void publishWidgetSkin(
    widgetSkinFor(useTheme.getState().widgetStyle, useTheme.getState().skin),
  );
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      const s = useTheme.getState();
      if (s.mode === "system") apply("system", s.skin);
    };
    if (typeof mq.addEventListener === "function") mq.addEventListener("change", onChange);
  }
}
