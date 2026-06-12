import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Capacitor } from "@capacitor/core";
import { App } from "./App.tsx";
import { ErrorBoundary } from "./ui/ErrorBoundary.tsx";
import { initTheme } from "./state/useTheme.ts";
import "./styles.css";

// Apply the persisted theme (System/Light/Dark) before first paint; the theme
// store also keeps the native status-bar STYLE in step from here on.
initTheme();

// On native (iOS/Android via Capacitor), let the web content draw under the
// status bar so our top app bar owns the full top area.
async function setupNative() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const { StatusBar } = await import("@capacitor/status-bar");
    await StatusBar.setOverlaysWebView({ overlay: true });
  } catch {
    // StatusBar plugin not available (e.g. web) — ignore.
  }
}

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Root element #root not found");

createRoot(rootEl).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

void setupNative();
