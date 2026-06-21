import { useState } from "react";
import { apiBaseUrl, defaultApiBaseUrl, setApiBaseUrl } from "../api/client.ts";
import { community } from "../api/community.ts";
import { CalibrateLatencyButton } from "../live/LiveSettings.tsx";
import { useTheme, type ThemeMode } from "../state/useTheme.ts";
import { ENGINE_OPTIONS, useAnalysisEngine } from "../state/useAnalysisEngine.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { STRING_INSTRUMENTS, useInstrument, type InstrumentId } from "../state/useInstrument.ts";
import {
  useNotificationPrefs,
  type NotificationPrefs,
} from "../state/useNotificationPrefs.ts";
import { Select } from "../ui/Select.tsx";
import { Toggle } from "../ui/Toggle.tsx";

const MODES: { id: ThemeMode; label: string }[] = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

/**
 * Where the app finds its backend. On a phone the build default (localhost) is
 * the device itself, so pointing at the computer running the server — e.g.
 * http://192.168.1.20:8000 — is what makes Library/Score/Import work at all.
 */
/**
 * Picks the pitch detector used to grade UPLOADED recordings. Uploads run on the
 * server and can afford a heavier, more accurate engine than the on-device live
 * path — so this is a quality/speed trade the player chooses. CREPE needs the
 * server to have its packages; if not, the server falls back to YIN.
 */
function AnalysisEngineRow() {
  const engine = useAnalysisEngine((s) => s.engine);
  const setEngine = useAnalysisEngine((s) => s.setEngine);
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">Analysis accuracy</span>
        <span className="settings-row-sub">
          Detector for graded recordings. More accurate = slower. CREPE needs server support.
        </span>
      </div>
      <Select
        value={engine}
        onChange={(v) => setEngine(v as typeof engine)}
        options={ENGINE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
        title="Pitch detector for recording analysis"
      />
    </div>
  );
}

/**
 * The player's instrument — one app-wide choice that tunes the scale section's
 * default scale + range, the practice drills (open-string scales in the right
 * register), and the clef/range the OMR server reads a part against.
 */
function InstrumentRow() {
  const id = useInstrument((s) => s.id);
  const setInstrument = useInstrument((s) => s.setInstrument);
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">Instrument</span>
        <span className="settings-row-sub">
          Tunes scales, drills and sheet-music reading to your instrument's range and clef.
        </span>
      </div>
      <Select
        value={id}
        onChange={(v) => setInstrument(v as InstrumentId)}
        options={STRING_INSTRUMENTS.map((i) => ({ value: i.id, label: i.name }))}
        title="Your instrument"
      />
    </div>
  );
}

/** The notification opt-ins. Each row is a single persisted switch. */
const NOTIFICATION_ROWS: { key: keyof NotificationPrefs; title: string; sub: string }[] = [
  {
    key: "practiceReminders",
    title: "Practice reminders",
    sub: "A daily nudge to pick up your instrument.",
  },
  {
    key: "streakReminders",
    title: "Streak reminders",
    sub: "A heads-up before your practice streak resets.",
  },
  {
    key: "community",
    title: "Community activity",
    sub: "Likes, comments and new followers on your posts.",
  },
];

function NotificationsPanel() {
  const prefs = useNotificationPrefs();
  return (
    <div className="panel">
      <div className="row">
        <strong>Notifications</strong>
      </div>
      {NOTIFICATION_ROWS.map((r) => (
        <div className="settings-row" key={r.key}>
          <div className="settings-row-text">
            <span className="settings-row-title">{r.title}</span>
            <span className="settings-row-sub">{r.sub}</span>
          </div>
          <Toggle checked={prefs[r.key]} onChange={(v) => prefs.set(r.key, v)} label={r.title} />
        </div>
      ))}
      <p className="hint">
        Choose what Tentacle may notify you about — turn everything off to keep it silent.
      </p>
    </div>
  );
}

function ServerRow() {
  const [value, setValue] = useState(apiBaseUrl());
  const [msg, setMsg] = useState<string | null>(null);

  const save = () => {
    const v = value.trim();
    if (v && !/^https?:\/\//i.test(v)) {
      setMsg("Must start with http:// or https://");
      return;
    }
    setApiBaseUrl(v || null);
    setValue(apiBaseUrl());
    setMsg("Saved.");
  };

  return (
    // Stacked, not side-by-side: a URL input needs the full row width on a phone.
    <div className="settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
      <div className="settings-row-text">
        <span className="settings-row-title">Practice server</span>
        <span className="settings-row-sub">
          Where scores and grading live. On a phone, use your computer's address (e.g.
          http://192.168.1.20:8000).
        </span>
        {msg && (
          <span className={msg === "Saved." ? "status-ok" : "status-bad"} style={{ fontSize: 12 }}>
            {msg}
          </span>
        )}
      </div>
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <input
          type="url"
          value={value}
          placeholder={defaultApiBaseUrl()}
          onChange={(e) => {
            setValue(e.target.value);
            setMsg(null);
          }}
          style={{ flex: 1, minWidth: 0 }}
          aria-label="Practice server URL"
        />
        <button className="tonal" onClick={save}>
          Save
        </button>
      </div>
    </div>
  );
}

/**
 * Account section — the signed-in identity plus the Sign out control (moved here
 * from the Community profile so it lives with the rest of the app's settings).
 * Signing out drops the local session, tells the server to revoke the token, and
 * hands control back to the shell via onSignedOut (which returns to Welcome).
 * Renders nothing when signed out — there's no account to act on.
 */
function AccountRow({ onSignedOut }: { onSignedOut?: () => void }) {
  const token = useCommunityAuth((s) => s.token);
  const user = useCommunityAuth((s) => s.user);
  const signOut = useCommunityAuth((s) => s.signOut);
  const [busy, setBusy] = useState(false);

  if (token == null || user == null) return null;

  const handleSignOut = async () => {
    setBusy(true);
    try {
      await community.logout(token);
    } catch {
      /* the local session goes regardless */
    }
    signOut();
    onSignedOut?.();
  };

  return (
    <div className="panel">
      <div className="row">
        <strong>Account</strong>
      </div>
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="settings-row-title">{user.display_name}</span>
          <span className="settings-row-sub">@{user.username}</span>
        </div>
        <button className="tonal" onClick={handleSignOut} disabled={busy}>
          {busy ? "Signing out…" : "Sign out"}
        </button>
      </div>
    </div>
  );
}

/**
 * App settings. Today: appearance (System/Light/Dark), the player's instrument,
 * Sound Check, the per-device latency calibration, the practice-server address,
 * replaying the guided tour, notification opt-ins, and the account (sign out).
 */
export function SettingsView({
  onRunSoundCheck,
  onReplayTour,
  onSignedOut,
}: {
  onRunSoundCheck?: () => void;
  onReplayTour?: () => void;
  /** Called after a successful sign-out so the shell can return to Welcome. */
  onSignedOut?: () => void;
}) {
  const mode = useTheme((s) => s.mode);
  const setMode = useTheme((s) => s.setMode);

  return (
    <>
      <div className="panel">
        <div className="row">
          <strong>Appearance</strong>
        </div>
        <div className="segmented" role="radiogroup" aria-label="Theme" style={{ marginTop: 12 }}>
          {MODES.map((m) => (
            <button
              key={m.id}
              role="radio"
              aria-checked={mode === m.id}
              className={`segment ${mode === m.id ? "segment-active" : ""}`}
              onClick={() => setMode(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>
        <p className="hint">
          System follows your device's appearance; Light and Dark pin the theme.
        </p>
      </div>

      <div className="panel">
        <div className="row">
          <strong>Practice</strong>
        </div>
        <InstrumentRow />
        {onRunSoundCheck && (
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-title">Sound Check</span>
              <span className="settings-row-sub">
                The 60-second setup: mic check, timing calibration, tuning reference.
              </span>
            </div>
            <button className="tonal" onClick={onRunSoundCheck}>
              Run
            </button>
          </div>
        )}
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-title">Audio latency</span>
            <span className="settings-row-sub">
              Measure this device's mic delay for tighter live timing (speakers on).
            </span>
          </div>
          <CalibrateLatencyButton />
        </div>
        <AnalysisEngineRow />
        <ServerRow />
      </div>

      {onReplayTour && (
        <div className="panel">
          <div className="row">
            <strong>Help</strong>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-title">App tour</span>
              <span className="settings-row-sub">
                Replay the guided walkthrough of every section.
              </span>
            </div>
            <button className="tonal" onClick={onReplayTour}>
              Replay
            </button>
          </div>
        </div>
      )}

      <NotificationsPanel />

      <AccountRow onSignedOut={onSignedOut} />
    </>
  );
}
