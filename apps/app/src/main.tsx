import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Capacitor } from "@capacitor/core";
import { App } from "./App.tsx";
import { QuestToaster } from "./quests/widgets.tsx";
import { NoticeBar } from "./ui/NoticeBar.tsx";
import { LiveAnnouncer } from "./ui/LiveAnnouncer.tsx";
import { StreakRestorePrompt } from "./quests/StreakRestorePrompt.tsx";
import { DiagnosticBanner } from "./onboarding/Diagnostic.tsx";
import { SupportNote } from "./ui/SupportNote.tsx";
import { ErrorBoundary } from "./ui/ErrorBoundary.tsx";
import { apiBaseUrl } from "./api/client.ts";
import { initTheme, skinStylesForFirstPaint } from "./state/useTheme.ts";
import { initLocale, startI18n } from "./i18n.ts";
import { initSentry } from "./boot/sentry.ts";
import "./styles.css";
// The identity skin's stylesheets are NOT imported here. They are a quarter-megabyte
// keyed entirely on html[data-skin="deep"], so state/useTheme.ts loads them (as one
// chunk, skins/deepStyles.ts) the moment the skin becomes the Deep and sets the
// attribute only once they have arrived. A launch on the classic skin parses none
// of it. Load order still puts them after styles.css — a later-inserted <link>
// wins equal-specificity ties by source order, exactly as the static import did.

// Apply the persisted theme (System/Light/Dark) before first paint; the theme
// store also keeps the native status-bar STYLE in step.
initTheme();

// Set <html lang> from the persisted language before first paint.
initLocale();

// Start crash reporting (inert unless VITE_SENTRY_DSN is configured).
void initSentry();

// Warm the connection to the practice server during boot, so the first real
// request (library browse, score fetch) skips DNS + TCP + TLS setup.
try {
  const link = document.createElement("link");
  link.rel = "preconnect";
  link.href = apiBaseUrl();
  document.head.appendChild(link);
} catch {
  /* cosmetic warm-up only */
}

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

// The first paint is the boot veil, and the veil is painted in the skin's own
// surface tokens — so it waits for the persisted skin's stylesheets, which
// initTheme() only STARTED loading. Without the wait a Deep launch painted the
// veil in classic's colours and snapped to the Deep's a few frames in, with the
// intro already running. Classic resolves at once; a failed load boots classic.
void skinStylesForFirstPaint().then(() => {
  createRoot(rootEl).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
        {/* Celebration toasts (quest done / badge earned / streak extended) —
            outside App so page-turn transitions never unmount one mid-show. */}
        <QuestToaster />
        {/* One-line notices any module can raise (ui/notices.ts) — same reason. */}
        <NoticeBar />
        {/* The one live region a screen reader hears the notices, the offline bar
            and the lock nudge through (ui/announcer.ts). Permanent by design: a
            region that appears together with its text goes unspoken. */}
        <LiveAnnouncer />
        {/* The freeze-spending moment: a broken streak offered back. Mounted here
            so it holds over any tab, and layered under the boot veil so a launch
            never opens on top of it. */}
        <StreakRestorePrompt />
        {/* Cold-start skill-check notification — mounted here (not inside App) so it
            drops down on every launch, over any tab or pushed view, until it's done. */}
        <DiagnosticBanner />
        {/* How the app is funded, said out loud roughly twice a year and only to
            adults — armed by a finished practice session, never by a launch, and
            it yields the slot to the skill check above. See ui/supportNote.ts. */}
        <SupportNote />
      </ErrorBoundary>
    </StrictMode>,
  );

  // Localize the rendered UI into the active language and keep it in step as React
  // renders new views. Nothing is watched while the language is English — the
  // observer is installed the first time another one is chosen.
  startI18n();

  void setupNative();
});
