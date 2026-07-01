/**
 * Theme setting: System (follow the OS) / Light / Dark.
 *
 * The stylesheet's dark tokens live under `html.dark` (no media queries), so this
 * store is the single switch: it persists the chosen mode, applies/removes the
 * class, keeps the <meta name="theme-color"> tags and the native status bar in
 * step, and — in System mode — follows prefers-color-scheme changes live.
 */
import { create } from "zustand";

export type ThemeMode = "system" | "light" | "dark";

const KEY = "tentacle.theme";
const CB_KEY = "tentacle.colorblind";
const SCALE_KEY = "tentacle.textScale";
const LIGHT_BG = "#e8dbc0";
const DARK_BG = "#100c0a";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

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

/** Push the effective theme into the DOM, browser chrome, and native status bar. */
function apply(mode: ThemeMode): void {
  if (typeof document === "undefined") return;
  const effective = resolveTheme(mode, systemPrefersDark());
  document.documentElement.classList.toggle("dark", effective === "dark");
  const bg = effective === "dark" ? DARK_BG : LIGHT_BG;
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
  /** Opt-in colorblind-safe grade palette (drives html[data-cb]). */
  colorblind: boolean;
  setColorblind: (on: boolean) => void;
  /** Accessibility text scale (multiplies the root font size; TEXT_SCALE_MIN..MAX). */
  textScale: number;
  setTextScale: (scale: number) => void;
}

export const useTheme = create<ThemeState>((set) => ({
  mode: load(),
  setMode: (mode) => {
    if (canStore()) {
      try {
        localStorage.setItem(KEY, mode);
      } catch {
        /* ignore */
      }
    }
    apply(mode);
    set({ mode });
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
  apply(useTheme.getState().mode);
  applyColorblind(useTheme.getState().colorblind);
  applyTextScale(useTheme.getState().textScale);
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (useTheme.getState().mode === "system") apply("system");
    };
    if (typeof mq.addEventListener === "function") mq.addEventListener("change", onChange);
  }
}
