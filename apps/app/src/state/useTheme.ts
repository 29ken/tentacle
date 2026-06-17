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
const LIGHT_BG = "#ffffff";
const DARK_BG = "#0c0c0c";

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

function load(): ThemeMode {
  if (!canStore()) return "system";
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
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

interface ThemeState {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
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
}));

/** Apply the persisted theme at startup and track the OS while in System mode. */
export function initTheme(): void {
  apply(useTheme.getState().mode);
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (useTheme.getState().mode === "system") apply("system");
    };
    if (typeof mq.addEventListener === "function") mq.addEventListener("change", onChange);
  }
}

/* -----------------------------------------------------------------------------
 * Visual style (skin) — an axis ORTHOGONAL to Light/Dark.
 *
 * Every look-and-feel value in styles.css is a CSS custom property on
 * :root / html.dark, so a skin is just a token-override block keyed off a
 * `data-style` attribute on <html> (e.g. html[data-style="paper"]). The layout
 * never changes — only colour, gradient, shadow and corner-radius tokens. Each
 * skin ships both a light and a dark token block, so the theme toggle above
 * keeps working within any style. "gallery" is the baseline (:root) and has no
 * CSS block; we still set the attribute for it so the hook is always present.
 * -------------------------------------------------------------------------- */
export type StyleSkin =
  | "gallery"
  | "neu"
  | "clay"
  | "swiss"
  | "organic"
  | "spatial";

const STYLE_KEY = "tentacle.style";
export const STYLES: StyleSkin[] = [
  "gallery",
  "neu",
  "clay",
  "swiss",
  "organic",
  "spatial",
];

function loadStyle(): StyleSkin {
  if (!canStore()) return "gallery";
  try {
    const v = localStorage.getItem(STYLE_KEY);
    return STYLES.includes(v as StyleSkin) ? (v as StyleSkin) : "gallery";
  } catch {
    return "gallery";
  }
}

/** Tag <html> with the chosen skin; the CSS token blocks do the rest. */
function applyStyle(style: StyleSkin): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-style", style);
}

interface StyleState {
  style: StyleSkin;
  setStyle: (style: StyleSkin) => void;
}

export const useStyle = create<StyleState>((set) => ({
  style: loadStyle(),
  setStyle: (style) => {
    if (canStore()) {
      try {
        localStorage.setItem(STYLE_KEY, style);
      } catch {
        /* ignore */
      }
    }
    applyStyle(style);
    set({ style });
  },
}));

/** Apply the persisted skin at startup (no OS listener — style never follows the OS). */
export function initStyle(): void {
  applyStyle(useStyle.getState().style);
}
