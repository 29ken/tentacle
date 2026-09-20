import { useAnalyticsPrefs } from "../state/useAnalyticsPrefs.ts";
import { trackSignOut } from "../analytics/track.ts";
import { useEffect, useId, useRef, useState } from "react";
import { apiBaseUrl, defaultApiBaseUrl, isAllowedApiBase, setApiBaseUrl } from "../api/client.ts";
import { ApiError, community } from "../api/community.ts";
import { ParentConsentPanel } from "../community/ParentConsentPanel.tsx";
import { currentDeviceToken } from "../notifications/push.ts";
import { CalibrateLatencyButton } from "../live/LiveSettings.tsx";
import { useTheme, type Skin, type ThemeMode, type WidgetStyle } from "../state/useTheme.ts";
import { SKINS } from "../skins/index.ts";
import { STUDIO_LAYOUT_META, useStudioLayout } from "../state/useStudioLayout.ts";
import { LayoutThumb } from "../studio/LayoutThumb.tsx";
import { usePreviewStats } from "../state/usePreviewStats.ts";
import { useGacha } from "../skins/deep/gacha.ts";
import { useGlimmers } from "../skins/deep/glimmers.ts";
import { useInkyLook } from "../skins/deep/useInkyLook.ts";
import { useStreakOverride } from "../state/useStreakOverride.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useHistory } from "../state/useHistory.ts";
import { useGamification, normalizePersisted } from "../state/useGamification.ts";
import { STRING_INSTRUMENTS, useInstrument, type InstrumentId } from "../state/useInstrument.ts";
import { useSkillLevel } from "../state/useSkillLevel.ts";
import { type SkillLevel } from "../scoring/grade.ts";
import {
  useNotificationPrefs,
  type NotificationPrefs,
} from "../state/useNotificationPrefs.ts";
import { useStringAge } from "../state/useStringAge.ts";
import { A4_OPTIONS, useA4 } from "../state/useA4.ts";
import { isoDay, stringStatus, STRING_INTERVAL_CHOICES } from "./stringAge.ts";
import { GLIMMER_PRESETS } from "./glimmerPresets.ts";
import { optionClass } from "./pickerOptions.ts";
import { signOutNeedsLessonConfirm } from "./signOutConfirm.ts";
import { Segmented } from "../ui/Segmented.tsx";
import { Select } from "../ui/Select.tsx";
import { shareOrSaveFile } from "../ui/share.ts";
import { useSheetPrefs } from "../state/useSheetPrefs.ts";
import { usePedalPrefs } from "../library/reader/usePagePedal.ts";
import { Toggle } from "../ui/Toggle.tsx";
import { useSessionLock } from "../state/useSessionLock.ts";
import { AppShieldRow } from "./AppShieldRow.tsx";
import { FocusSetup } from "./FocusSetup.tsx";
import { useStudioPrefs } from "../state/useStudioPrefs.ts";
import { useDiagnostic } from "../state/useDiagnostic.ts";
import { DiagnosticRunner } from "../onboarding/Diagnostic.tsx";
import { LOCALES, useLocale, useT, useTf, type MsgKey } from "../i18n.ts";
import { LegalLinks } from "../ui/legalLinks.tsx";

const MODES: { id: ThemeMode; key: MsgKey }[] = [
  { id: "system", key: "theme.system" },
  { id: "light", key: "theme.light" },
  { id: "dark", key: "theme.dark" },
];


// The two looks the home-screen widget can wear, plus "follow the app".
const WIDGET_STYLE_OPTIONS: { id: WidgetStyle; key: MsgKey }[] = [
  { id: "auto", key: "widgetstyle.auto" },
  { id: "classic", key: "widgetstyle.classic" },
  { id: "deep", key: "widgetstyle.deep" },
];

// Discrete text-size steps (scales the root font size via useTheme.textScale).
const TEXT_SIZES: { key: MsgKey; scale: number }[] = [
  { key: "size.small", scale: 0.9 },
  { key: "size.default", scale: 1 },
  { key: "size.large", scale: 1.2 },
  { key: "size.larger", scale: 1.4 },
];

/** App display language — a device-local UI preference (see i18n.ts). */
function LanguageRow() {
  const locale = useLocale((s) => s.locale);
  const setLocale = useLocale((s) => s.setLocale);
  const t = useT();
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">{t("language.title")}</span>
        <span className="settings-row-sub">{t("language.sub")}</span>
      </div>
      <Select
        value={locale}
        onChange={(v) => setLocale(v as (typeof LOCALES)[number]["code"])}
        options={LOCALES.map((l) => ({ value: l.code, label: l.name }))}
        title={t("language.title")}
        aria-label={t("language.title")}
      />
    </div>
  );
}

// Mirrors the server's minimum (community/password_policy.py MIN_PASSWORD_LENGTH);
// a client-side nudge only — the server is the authority on length + blocklist.
// Keep it EQUAL to the server's, not merely "at least as strict": at 15 against
// the server's 10 this button stayed disabled for passwords the server would
// have accepted, with a counter telling the user to keep typing. (The sign-up
// screen had the opposite skew, at 8.)
const MIN_PASSWORD_LENGTH = 10;

/**
 * Where the app finds its backend. On a phone the build default (localhost) is
 * the device itself, so pointing at the computer running the server — e.g.
 * http://192.168.1.20:8000 — is what makes Library/Score/Import work at all.
 */
/**
 * The player's instrument — one app-wide choice that tunes the scale section's
 * default scale + range, the practice drills (open-string scales in the right
 * register), and the clef/range used when reading a part.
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
        aria-label="Your instrument"
      />
    </div>
  );
}

/**
 * The A4 tuning reference — one app-wide pitch standard (state/useA4) that the
 * tuner, the drones, every preview and every graded take share. It lives here
 * and nowhere else: a per-take picker let a player grade against 442 while the
 * accompaniment sounded at 440, which is an audible 8-cent lie.
 */
function TuningReferenceRow() {
  const a4 = useA4((s) => s.a4);
  const setA4 = useA4((s) => s.setA4);
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">Tuning reference</span>
        <span className="settings-row-sub">
          The pitch of A4 everything tunes, sounds and grades against.
        </span>
      </div>
      <Select
        value={String(a4)}
        onChange={(v) => setA4(Number(v))}
        options={A4_OPTIONS.map((hz) => ({ value: String(hz), label: `${hz} Hz` }))}
        title="A4 tuning reference"
        aria-label="A4 tuning reference"
      />
    </div>
  );
}

/**
 * String age — record when the strings were last changed and get reminded when
 * they're due. Clearing the date turns the reminder off; so does the "String
 * change reminders" switch in Notifications, which is what makes "turn
 * everything off to keep it silent" true (see notifications/schedule.ts).
 */
function StringChangeRow() {
  const changedOn = useStringAge((s) => s.changedOn);
  const intervalDays = useStringAge((s) => s.intervalDays);
  const setChangedOn = useStringAge((s) => s.setChangedOn);
  const setIntervalDays = useStringAge((s) => s.setIntervalDays);
  const status = stringStatus({ changedOn, intervalDays });

  const summary = !status
    ? "No date recorded — the reminder is off."
    : status.overdue
      ? `${status.age} days old — due ${status.dueOn} (${-status.daysLeft} days ago).`
      : `${status.age} days old — due ${status.dueOn} (in ${status.daysLeft} days).`;

  return (
    <div className="settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
      <div className="settings-row-text">
        <span className="settings-row-title">Strings last changed</span>
        <span className="settings-row-sub">
          Worn strings go dull and stop holding pitch. Record the date and Tentacle reminds you
          when a set is due.
        </span>
        {/* rem, not px: the text-size setting scales the root font size, and a
            hint pinned in px is the one line on the row that ignores it */}
        <span className={status?.overdue ? "status-bad" : "status-ok"} style={{ fontSize: "0.75rem" }}>
          {summary}
        </span>
      </div>
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <input
          type="date"
          value={changedOn ?? ""}
          max={isoDay()}
          onChange={(e) => setChangedOn(e.target.value || null)}
          style={{ flex: 1, minWidth: 0 }}
          aria-label="Date strings were last changed"
        />
        <button className="tonal" onClick={() => setChangedOn(isoDay())}>
          Today
        </button>
        {changedOn && (
          <button className="tonal" onClick={() => setChangedOn(null)}>
            Clear
          </button>
        )}
      </div>
      <div className="row" style={{ gap: 8, alignItems: "center" }}>
        <span className="settings-row-sub" style={{ flex: 1 }}>
          Remind me after
        </span>
        <Select
          value={String(intervalDays)}
          onChange={(v) => setIntervalDays(Number(v))}
          options={STRING_INTERVAL_CHOICES.map((c) => ({
            value: String(c.days),
            label: c.label,
          }))}
          title="How long a set of strings lasts"
          aria-label="How long a set of strings lasts"
        />
      </div>
    </div>
  );
}

/** Default sheet-music size — the note size the full-screen reader opens at (also
 *  updated whenever you change it in the reader). Device-local. */
function SheetSizeRow() {
  const sizeIdx = useSheetPrefs((s) => s.sizeIdx);
  const setSizeIdx = useSheetPrefs((s) => s.setSizeIdx);
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">Sheet music size</span>
        <span className="settings-row-sub">Note size the full-screen reader opens at.</span>
      </div>
      <Select
        value={String(sizeIdx)}
        onChange={(v) => setSizeIdx(Number(v))}
        options={[
          { value: "0", label: "Small" },
          { value: "1", label: "Medium" },
          { value: "2", label: "Large" },
        ]}
        title="Default sheet-music size"
        aria-label="Default sheet-music size"
      />
    </div>
  );
}

/** Page-turn direction in the full-screen reader — swipe ←→ or ↕ (applies next open). */
function PageDirectionRow() {
  const direction = useSheetPrefs((s) => s.direction);
  const setDirection = useSheetPrefs((s) => s.setDirection);
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">Page turn</span>
        <span className="settings-row-sub">How you flip pages in the full-screen reader.</span>
      </div>
      <Select
        value={direction}
        onChange={(v) => setDirection(v as "horizontal" | "vertical")}
        options={[
          { value: "horizontal", label: "Swipe ← →" },
          { value: "vertical", label: "Swipe ↑ ↓" },
        ]}
        title="Page-turn direction"
        aria-label="Page-turn direction"
      />
    </div>
  );
}

/**
 * The Bluetooth page-turner pedal, switched on or off.
 *
 * WHY THE SWITCH IS HERE AND THE SETUP IS NOT. A page turner is a keyboard (see
 * `library/reader/pagePedal.ts`), so there is nothing to pair in the app and nothing to configure
 * for the great majority of pedals — but this is where a player who has just bought one comes
 * looking, and finding *nothing* reads as "not supported". So the switch and the two facts that
 * unstick a pedal that seems dead live here; the per-key LEARNING stays in the reader's ⚙, where
 * you can watch the page turn as you teach it.
 */
function PagePedalRow() {
  const on = usePedalPrefs((s) => s.map.on);
  const setOn = usePedalPrefs((s) => s.setOn);
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">Page-turner pedal</span>
        <span className="settings-row-sub">
          Turn pages with a Bluetooth foot pedal. Pair it in iOS Settings ▸ Bluetooth; if nothing
          happens, teach it your pedal under ⚙ in the reader.
        </span>
      </div>
      <Toggle checked={on} onChange={setOn} label="Page-turner pedal" />
    </div>
  );
}

/**
 * Grading strictness — how tight the green/yellow intonation bands are, by skill
 * level (state/useSkillLevel). Applies to both the live scorer and the deep report.
 * "Standard" (unset) keeps the historical ±15/35¢, so existing takes grade the same.
 */
function LevelRow() {
  const level = useSkillLevel((s) => s.level);
  const setLevel = useSkillLevel((s) => s.setLevel);
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">Grading strictness</span>
        <span className="settings-row-sub">
          How close to in-tune counts as green. Advanced grades within a few cents; Beginner is more forgiving.
        </span>
      </div>
      <Select
        value={level ?? ""}
        onChange={(v) => setLevel((v as SkillLevel) || null)}
        options={[
          { value: "beginner", label: "Beginner · ±20 / 40¢" },
          { value: "", label: "Standard · ±15 / 35¢" },
          { value: "intermediate", label: "Intermediate · ±12 / 30¢" },
          { value: "advanced", label: "Advanced · ±6 / 18¢" },
        ]}
        title="Grading strictness"
        aria-label="Grading strictness"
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
    key: "stringReminders",
    title: "String change reminders",
    sub: "A reminder when the set under “Strings last changed” is due.",
  },
  {
    key: "community",
    title: "Community activity",
    // This switch now does more than colour the inbox: it is what registers the
    // device for push, so turning it off genuinely stops the phone buzzing (the
    // notifications still collect in the inbox for when you look).
    sub: "Followers, comments and class news — on your phone as they happen.",
  },
];

function NotificationsPanel() {
  const prefs = useNotificationPrefs();
  const t = useT();
  return (
    <div className="panel">
      <div className="row">
        <strong>{t("settings.notifications")}</strong>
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

function PrivacyPanel() {
  const analytics = useAnalyticsPrefs();
  const t = useT();
  return (
    <div className="panel">
      <div className="row">
        <strong>{t("settings.privacy")}</strong>
      </div>
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="settings-row-title">Usage analytics</span>
          <span className="settings-row-sub">
            Share anonymous, coarse usage data to help improve Tentacle — never your recordings,
            messages or personal info. On by default; turn it off to opt out.
          </span>
        </div>
        <Toggle
          checked={analytics.enabled}
          onChange={(v) => analytics.setEnabled(v)}
          label="Usage analytics"
        />
      </div>
      <p className="hint">
        We only measure what helps us improve the app. Turn this off and nothing is collected or sent.
      </p>
      {/* The consent checkboxes name these two documents; until now the only way
          to read them was to be standing on one of those three gates. A parent
          looking for the policy after the fact had nowhere to look. */}
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="settings-row-title">Terms &amp; Privacy</span>
          <span className="settings-row-sub">
            What you agreed to when the account was created, and what we keep. Opens in your
            browser.
          </span>
        </div>
      </div>
      <LegalLinks />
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
    // This row is reachable from Home without signing in, and what it saves is a
    // device-global key that outlives sign-out — so an arbitrary host here aims
    // the NEXT person's sign-in at it. Only our own domain and a local/LAN dev
    // machine are accepted (api/client.ts → isAllowedApiBase).
    if (v && !isAllowedApiBase(v)) {
      setMsg("Only a jointentacle.com address, or a computer on this network.");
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
          <span className={msg === "Saved." ? "status-ok" : "status-bad"} style={{ fontSize: "0.75rem" }}>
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
/** Change-password sub-form: current + new, with the same passphrase floor the
 *  server enforces (MIN_PASSWORD_LENGTH above — never spell the number out again,
 *  the copy below reads it). On success the server revokes this account's other
 *  sessions. */
function ChangePassword({ token }: { token: string }) {
  const tf = useTf();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      await community.changePassword(token, current, next);
      setDone(true);
      setCurrent("");
      setNext("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remaining = MIN_PASSWORD_LENGTH - next.length;

  return (
    <div className="auth-form" style={{ marginTop: 14 }}>
      <strong>Change password</strong>
      <label>
        Current password
        <input
          type="password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          autoComplete="current-password"
        />
      </label>
      <label>
        New password <span className="hint-inline">(a passphrase — a few random words)</span>
        <input
          type="password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          placeholder={`at least ${MIN_PASSWORD_LENGTH} characters`}
        />
      </label>
      {next.length > 0 && remaining > 0 && (
        <p className="hint-inline">
          {/* One phrase, not a count + a spliced plural "s": the translator matches whole text nodes. */}
          {remaining === 1 ? "1 more character" : tf("{n} more characters", { n: remaining })} — random words get there
          fastest.
        </p>
      )}
      {error && <p className="form-error">{error}</p>}
      {done && (
        <p className="hint" style={{ margin: 0 }}>
          Password changed — other devices were signed out.
        </p>
      )}
      <button
        className="tonal"
        onClick={submit}
        disabled={busy || !current || next.length < MIN_PASSWORD_LENGTH}
      >
        {busy ? "Changing…" : "Change password"}
      </button>
    </div>
  );
}

/** Permanent account deletion (App Store 5.1.1(v) / GDPR erasure). Two-step: a
 *  destructive trigger then a typed "DELETE" confirmation, since it can't be undone. */
/** Data export ("download my data") — GDPR Art.20 / CCPA right-to-know. */
function DownloadData({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const download = async () => {
    setBusy(true);
    setErr(null);
    try {
      const data = await community.exportData(token);
      // Through the app's own share/save path, like every other export here.
      // An <a download> is inert in the WKWebView the iOS build runs in — the
      // tap looked like it worked and no file ever arrived, which is the whole
      // right this row exists to serve. Share hands the JSON to Save to Files,
      // Mail or AirDrop; desktop browsers still get the plain download.
      await shareOrSaveFile(
        new File([JSON.stringify(data, null, 2)], "tentacle-data.json", {
          type: "application/json",
        }),
      );
    } catch {
      // ...and a failure has to SAY so: a silent catch here left the button
      // going back to "Download" as though the export had been delivered.
      setErr("Couldn't prepare your data — check your connection and try again.");
    }
    setBusy(false);
  };
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">Download my data</span>
        <span className="settings-row-sub">Export your account, posts and practice data as JSON.</span>
        {err && (
          <span className="settings-row-sub" style={{ color: "var(--md-sys-color-error)" }}>
            {err}
          </span>
        )}
      </div>
      <button className="tonal" onClick={download} disabled={busy}>
        {busy ? "Preparing…" : "Download"}
      </button>
    </div>
  );
}

function DeleteAccount({ token, onDeleted }: { token: string; onDeleted: () => void }) {
  const signOut = useCommunityAuth((s) => s.signOut);
  const [confirming, setConfirming] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    setErr(null);
    try {
      await community.deleteAccount(token);
      // The account is gone; so is the reason to keep anything of it here. The plain
      // sign-out would try to upload first, 401 against the session the cascade just
      // killed, and HOLD the practice on the device for a sign-in that can never come.
      await signOut({ purge: true });
      onDeleted();
    } catch (e) {
      // A refusal is not a network problem, and saying it is sends the one person who
      // can act on it to check their wifi. The server refuses with 409 while this
      // account still owns a class — deleting it would take the roster, the
      // assignments and every student's grades and recordings — and its message names
      // the classes and what to do about them, so show that instead.
      const refused = e instanceof ApiError && e.status === 409;
      setErr(
        refused
          ? (e as ApiError).message
          : "Couldn't delete your account — check your connection and try again.",
      );
      setBusy(false);
    }
  };

  if (!confirming) {
    return (
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="settings-row-title">Delete account</span>
          <span className="settings-row-sub">Permanently erase your account and all your data.</span>
        </div>
        <button
          className="tonal"
          style={{ color: "var(--md-sys-color-error)" }}
          onClick={() => setConfirming(true)}
        >
          Delete…
        </button>
      </div>
    );
  }
  return (
    <div className="settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
      <span className="settings-row-sub">
        This permanently deletes your account, posts, comments, follows and practice history —
        and, in any class you are a member of, the work you turned in. It can&apos;t be undone.
        Type{" "}
        {/* The token is compared literally below, so it must NOT be translated — a
            translated prompt asked for 削除 while the gate still wanted DELETE, and
            account deletion was impossible in all eight non-English locales. The
            dictionary no longer carries the key (it is in KEEP_ENGLISH); these
            markers make sure re-adding it cannot break the gate again. */}
        <strong translate="no" className="notranslate">
          DELETE
        </strong>{" "}
        to confirm.
      </span>
      <input
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        translate="no"
        className="notranslate"
        placeholder="DELETE"
        autoCapitalize="characters"
        autoCorrect="off"
        aria-label="Type DELETE to confirm account deletion"
      />
      {err && (
        <span className="settings-row-sub" style={{ color: "var(--md-sys-color-error)" }}>
          {err}
        </span>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <button
          className="tonal"
          onClick={() => {
            setConfirming(false);
            setText("");
            setErr(null);
          }}
          disabled={busy}
        >
          Cancel
        </button>
        <button
          className="primary"
          style={{ background: "var(--md-sys-color-error)" }}
          onClick={remove}
          disabled={busy || text.trim().toUpperCase() !== "DELETE"}
        >
          {busy ? "Deleting…" : "Delete my account"}
        </button>
      </div>
    </div>
  );
}

/** Reset practice progress — wipes XP, badges and history on this device AND
 *  overwrites the account's server backup with empty, so nothing is restored on
 *  the next sign-in (the backup, not just the device copy, is the reason a
 *  linked account keeps its old progress). Keeps the account itself — username,
 *  posts, follows. Irreversible, so it's a two-step confirm like deletion. */
function ResetProgress({ token }: { token: string }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const reset = async () => {
    setBusy(true);
    setErr(null);
    try {
      const empty = normalizePersisted(undefined);
      // Land the server half FIRST: overwrite the backup so a later pull/merge
      // can't bring it back, then clear the mirrored profile stats (XP, badges,
      // featured badges). The device half below is irreversible the instant it
      // runs — useHistory.clear() also empties the IndexedDB archive, which is
      // the only UNCAPPED copy of the history (both the localStorage cache and
      // the account backup stop at MAX_RUNS). Wiping first meant a failed call
      // destroyed months of practice and then said nothing had happened, which
      // is not an edge case: every one of these 403s for an under-13 account
      // still waiting on parental consent.
      await community.putState(token, { v: 1, runs: [], sheets: {}, gamify: empty });
      await community.syncStats(token, 0, []);
      await community.editProfile(token, { featured_badges: [] });
      // …and only now the device stores (persisted empty under the scoped keys).
      useHistory.getState().clear();
      useGamification.getState().hydrate(empty);
      setDone(true);
      setConfirming(false);
    } catch (e) {
      setErr(
        e instanceof ApiError && e.consentRequired === "parental_consent_required"
          ? "A parent needs to approve this account before it can be reset. Nothing on this device was cleared."
          : "Couldn't reset — check your connection and try again. Nothing on this device was cleared.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="settings-row-title">Reset progress</span>
          <span className="settings-row-sub">Done — your XP, badges and history are cleared.</span>
        </div>
      </div>
    );
  }

  if (!confirming) {
    return (
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="settings-row-title">Reset progress</span>
          <span className="settings-row-sub">
            Clear your XP, badges and practice history — on this device and your account backup.
            Keeps your profile, posts and follows.
          </span>
        </div>
        <button
          className="tonal"
          style={{ color: "var(--md-sys-color-error)" }}
          onClick={() => setConfirming(true)}
        >
          Reset…
        </button>
      </div>
    );
  }
  return (
    <div className="settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
      <span className="settings-row-sub">
        This clears your XP, badges and practice history on every device and on the server backup.
        It can&apos;t be undone. Your account, posts and follows stay.
      </span>
      {err && (
        <span className="settings-row-sub" style={{ color: "var(--md-sys-color-error)" }}>
          {err}
        </span>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <button
          className="tonal"
          onClick={() => {
            setConfirming(false);
            setErr(null);
          }}
          disabled={busy}
        >
          Cancel
        </button>
        <button
          className="primary"
          style={{ background: "var(--md-sys-color-error)" }}
          onClick={reset}
          disabled={busy}
        >
          {busy ? "Resetting…" : "Reset everything"}
        </button>
      </div>
    </div>
  );
}

function AccountRow({ onSignedOut }: { onSignedOut?: () => void }) {
  const token = useCommunityAuth((s) => s.token);
  const user = useCommunityAuth((s) => s.user);
  const signOut = useCommunityAuth((s) => s.signOut);
  const [busy, setBusy] = useState(false);
  // The sign-out confirm, when a lesson recording would go with the session. It
  // is the same shape as the Delete/Reset confirms below — the row opens into the
  // question and two buttons — rather than a modal: Settings confirms in place,
  // and a portalled dialog from inside a tab has to fight the tab's own stacking.
  // Focus follows the swap by hand, since the button that had it unmounts: in to
  // "Finish it first" (the safe answer, never the destructive one) when the
  // question opens, and back to Sign out when it is dismissed, so a keyboard or
  // VoiceOver user is never dropped at the top of the document mid-flow.
  const [confirming, setConfirming] = useState(false);
  const signOutBtn = useRef<HTMLButtonElement>(null);
  const finishFirstBtn = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  const questionId = useId();
  useEffect(() => {
    if (confirming) finishFirstBtn.current?.focus();
    else if (wasConfirming.current) signOutBtn.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);
  const t = useT();

  if (token == null || user == null) return null;

  const requestSignOut = () => {
    // An untranscribed lesson recording is the one copy of that lesson, and
    // sign-out deletes it (state/lessons.ts). Ask — synchronously, before any
    // await, so the answer is about what is on the device right now.
    if (signOutNeedsLessonConfirm()) {
      setConfirming(true);
      return;
    }
    void handleSignOut();
  };

  const handleSignOut = async () => {
    setBusy(true);
    // First, while there is still a session to attribute it to: the sign-out event
    // has to be on the wire before either of the next two lines runs. logout()
    // revokes the token the batch needs, and signOut() empties the analytics queue
    // on the spot, so an event queued here and sent later is an event nobody ever
    // receives. trackSignOut() does both halves and is awaited for that reason.
    await trackSignOut();
    // The device's push registration goes WITH the session, in the same call.
    // Un-registering afterwards could never work: that request authenticates with
    // the session this one just revoked, so it 401'd, the client swallowed it, and
    // the token stayed enabled — the signed-out account's homework, comments and
    // announcements kept arriving on the phone, which on a shared iPad or a resold
    // device is someone else's phone. It is handed to signOut rather than called
    // here because signOut uploads the unsynced practice FIRST, and it needs the
    // session alive to do it: revoking beforehand turned every one of those uploads
    // into a 401 and a hold.
    await signOut({ revoke: () => community.logout(token, currentDeviceToken()) });
    onSignedOut?.();
  };

  return (
    <div className="panel">
      <div className="row">
        <strong>{t("settings.account")}</strong>
      </div>
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="settings-row-title">{user.display_name}</span>
          <span className="settings-row-sub">@{user.username}</span>
        </div>
        {!confirming && (
          <button ref={signOutBtn} className="tonal" onClick={requestSignOut} disabled={busy}>
            {busy ? "Signing out…" : "Sign out"}
          </button>
        )}
      </div>
      {confirming && (
        <div
          className="settings-row"
          style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}
          role="group"
          aria-labelledby={questionId}
        >
          <span id={questionId} className="settings-row-sub">
            An unfinished lesson recording will be deleted — finish it first?
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              ref={finishFirstBtn}
              className="tonal"
              aria-describedby={questionId}
              onClick={() => setConfirming(false)}
              disabled={busy}
            >
              Finish it first
            </button>
            <button
              className="primary"
              style={{ background: "var(--md-sys-color-error)" }}
              aria-describedby={questionId}
              onClick={handleSignOut}
              disabled={busy}
            >
              {busy ? "Signing out…" : "Sign out anyway"}
            </button>
          </div>
        </div>
      )}
      {/* First, for the one account that has something to wait for: an under-13's
          parent code goes here (the sign-up and the age prompt both say so), and
          the panel renders nothing for anyone else. */}
      <ParentConsentPanel token={token} user={user} />
      <ChangePassword token={token} />
      <DownloadData token={token} />
      <ResetProgress token={token} />
      <DeleteAccount token={token} onDeleted={() => onSignedOut?.()} />
    </div>
  );
}

/**
 * Start the cold-start skill check from Settings, any time.
 *
 * The always-on banner (onboarding/Diagnostic) only nudges until the check is
 * done, and it can be swiped away — so without a permanent entry point a user
 * who dismissed it can't get back to it. This row launches the same guided
 * runner on demand, and once complete offers a re-take to refresh the skill
 * map. Rendered only when the server actually offers a diagnostic (signed in,
 * supported build); the runner is its own full-screen overlay.
 */
function SkillCheckRow() {
  const info = useDiagnostic((s) => s.info);
  const refresh = useDiagnostic((s) => s.refresh);
  const [running, setRunning] = useState(false);

  // The banner fetches at app root / on auth change; pull fresh status when the
  // user lands on Settings so the label and "complete" state match the server.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!info || info.probes.length === 0) return null;
  const done = info.is_complete;

  return (
    <>
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="settings-row-title">Skill check</span>
          <span className="settings-row-sub">
            {done
              ? "You've done it. Re-take the ~3-minute check to refresh your skill map."
              : "A ~3-minute check so practice targets your real weak spots."}
          </span>
        </div>
        <button className="tonal" onClick={() => setRunning(true)}>
          {done ? "Re-take" : "Start"}
        </button>
      </div>
      {running && (
        <DiagnosticRunner probes={info.probes} onClose={() => setRunning(false)} />
      )}
    </>
  );
}

/**
 * The testing dials, and every one of them is DEV-ONLY.
 *
 * They mint the economy the whole practice loop pays into — a forced purse, a
 * forced streak, and a two-tap wipe of the Hatchery — so a release build must
 * not render them, and usePreviewStats/useStreakOverride refuse to load an
 * override outside DEV for the same reason. Its own component so the release
 * build drops the block, the stores it subscribes to, and the imports with it.
 */
function TestingSection() {
  const streakOverride = useStreakOverride((s) => s.value);
  const previewOn = usePreviewStats((s) => s.on);
  const walletOn = usePreviewStats((s) => s.walletOn);
  const glimmers = usePreviewStats((s) => s.glimmers);
  const [resetArmed, setResetArmed] = useState(false);
  const setPreview = usePreviewStats((s) => s.set);
  const setStreakOverride = useStreakOverride((s) => s.setValue);

  return (
    <>
      <div className="row" style={{ marginTop: 18 }}>
        <strong>Testing</strong>
      </div>
      <div className="settings-row">
        <div className="settings-row-text">
          <span className="settings-row-title">Preview panel</span>
          <span className="settings-row-sub">
            A draggable set of sliders for lifetime hours, streak, today's minutes and glimmers — so
            every state of a skin can be seen without practising for it. Display only: your real
            record is untouched and comes straight back when you switch this off.
          </span>
        </div>
        <Toggle checked={previewOn} onChange={(on) => setPreview({ on })} label="Preview panel" />
      </div>
      <div className="settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
        <div className="row" style={{ gap: 12, alignItems: "flex-start" }}>
          <div className="settings-row-text">
            <span className="settings-row-title">Force glimmers</span>
            <span className="settings-row-sub">
              Set the purse by hand so Inky's shop can be tried without practising for it. Your record
              is untouched — switch it off and the real balance comes straight back. Spending still
              comes off the amount you set.
            </span>
          </div>
          <Toggle checked={walletOn} onChange={(walletOn) => setPreview({ walletOn })} label="Force glimmers" />
        </div>
        {/* the amount gets its own line and the four shortcuts theirs: side by
            side they do not fit a 390px phone, and one wrapped button reads
            like a primary action rather than a shortcut */}
        {walletOn && (
          <>
            <div className="row" style={{ gap: 10, alignItems: "center" }}>
              {/* px on purpose: this is a glyph standing in for an icon, not
                  text, and icons keep a fixed px size (ui/icons.tsx takes px
                  too) so the text-size setting changes what is read, not the
                  pictures. (The inputs in this file take their font-size from
                  the stylesheet, so there is no inline 16px iOS-zoom guard to
                  keep here.) */}
              <span aria-hidden="true" style={{ fontSize: 18 }}>
                ✦
              </span>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                step={5}
                value={glimmers}
                // select on focus: the store clamps as you type, so replacing
                // the whole amount beats editing digits
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setPreview({ glimmers: e.target.value === "" ? 0 : Number(e.target.value) })}
                aria-label="Glimmers to hold"
                style={{ flex: 1, minWidth: 0 }}
              />
            </div>
            <div className="row" style={{ gap: 8 }}>
              {/* nothing, one draw, the bundle of five, forty draws — read from
                  the purse's own prices, so a repricing never strands the dial */}
              {GLIMMER_PRESETS.map((n) => (
                <button key={n} className="tonal" onClick={() => setPreview({ glimmers: n })} style={{ flex: 1 }}>
                  {n}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      {/* Testing: start the Hatchery over. Clears every draw, every worn day,
          the earned floor and the opened days, and undresses Inky so he is not
          wearing a ghost. The next sync pushes the empty state; a second device
          that still holds the old log would union it straight back, because the
          ledger is append-only by design.
          The DRAW log really does stay gone: reset() bumps `gen` and mergeGacha
          honours it. The shop's old purchases do NOT — `unlocked` carries no
          generation, and useGlimmers.hydrate and mergeDeepBackups both union
          it, so a signed-in account gets them handed straight back on the next
          pull. Said in the caption rather than papered over: they are the one
          thing here that was bought, and repossessing them on a reset is worse
          than keeping them. */}
      <div className="settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
        <div className="settings-row-text">
          <span className="settings-row-title">Reset the Hatchery</span>
          <span className="settings-row-sub">
            Forget every draw and put Inky back in his own look. Cannot be undone. Accessories bought
            back when the shop existed stay owned — a signed-in account syncs those back anyway.
          </span>
        </div>
        {/* Two taps, not window.confirm: WKWebView only shows a JS confirm
            when the host implements it, and a swallowed confirm returns false
            — which read as "the reset does nothing". */}
        <button
          className="tonal"
          onClick={() => {
            if (!resetArmed) {
              setResetArmed(true);
              window.setTimeout(() => setResetArmed(false), 4000);
              return;
            }
            setResetArmed(false);
            useGacha.getState().reset();
            useGlimmers.getState().reset(); // setState alone would not persist, and the purchases would be back on reload
            const look = useInkyLook.getState();
            look.resetFace();
            look.setColorway("ink");
            look.setPart("hat", null);
            look.setPart("cosmetic", null);
          }}
        >
          {resetArmed ? "Tap again to reset" : "Reset the Hatchery"}
        </button>
      </div>
      <div className="settings-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
        <div className="settings-row-text">
          <span className="settings-row-title">Force streak count</span>
          <span className="settings-row-sub">
            Preview the streak flame and Inky's fire-eyes at any value. "Auto" uses your real streak.
          </span>
        </div>
        <div className="row" style={{ gap: 12, alignItems: "center" }}>
          <input
            type="range"
            min={0}
            max={40}
            value={streakOverride ?? 0}
            onChange={(e) => setStreakOverride(Number(e.target.value))}
            aria-label="Force streak count"
            style={{ flex: 1 }}
          />
          <span className="mono" style={{ minWidth: 66, textAlign: "right" }}>
            {streakOverride == null ? "Auto" : `${streakOverride} day${streakOverride === 1 ? "" : "s"}`}
          </span>
        </div>
        <button className="tonal" onClick={() => setStreakOverride(null)} disabled={streakOverride == null}>
          Reset to Auto
        </button>
      </div>
    </>
  );
}

/**
 * App settings. Today: appearance (System/Light/Dark), the player's instrument,
 * Sound Check, the skill check, the per-device latency calibration, the
 * practice-server address, replaying the guided tour, notification opt-ins, and
 * the account (sign out).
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
  const skin = useTheme((s) => s.skin);
  const setSkin = useTheme((s) => s.setSkin);
  const widgetStyle = useTheme((s) => s.widgetStyle);
  const setWidgetStyle = useTheme((s) => s.setWidgetStyle);
  const studioLayout = useStudioLayout((s) => s.layout);
  const setStudioLayout = useStudioLayout((s) => s.setLayout);
  const shield = useSessionLock((s) => s.shield);
  const setShield = useSessionLock((s) => s.setShield);
  const autoSession = useStudioPrefs((s) => s.autoSession);
  const setAutoSession = useStudioPrefs((s) => s.setAutoSession);
  const colorblind = useTheme((s) => s.colorblind);
  const setColorblind = useTheme((s) => s.setColorblind);
  const textScale = useTheme((s) => s.textScale);
  const setTextScale = useTheme((s) => s.setTextScale);
  // The step closest to the current scale (so an odd stored value still highlights one).
  const activeSize = TEXT_SIZES.reduce((a, b) =>
    Math.abs(b.scale - textScale) < Math.abs(a.scale - textScale) ? b : a,
  );
  const t = useT();

  return (
    <>
      <div className="panel">
        <div className="row">
          <strong>{t("language.title")}</strong>
        </div>
        <LanguageRow />
      </div>

      <div className="panel">
        <div className="row">
          <strong>{t("settings.appearance")}</strong>
        </div>
        {/* Every pick-one group on this screen is the shared control: it owns the
            radiogroup, the roving tabindex and the arrow keys, which the
            hand-rolled strips never did — they announced "radio button, 1 of 3"
            and then Right arrow did nothing. The pill strips wear the default
            `segmented` group and let the control's own item spelling
            (`segmented-item` / `is-selected`) carry the look; styles.css styles
            the two spellings identically for exactly this move. The control has
            no `style` prop, so the strip's spacing sits on a plain wrapper. */}
        <div style={{ marginTop: 12 }}>
          <Segmented
            label={t("settings.appearance")}
            value={mode}
            onChange={setMode}
            options={MODES.map((m) => ({ key: m.id, label: t(m.key) }))}
          />
        </div>
        <p className="hint">{t("theme.hint")}</p>
        <div className="row" style={{ marginTop: 18 }}>
          <strong>{t("uistyle.title")}</strong>
        </div>
        {/* The cards keep their own CSS, keyed on `skin-option-active` rather than
            the control's `is-selected`, so the chosen one asks for that class by
            name (pickerOptions.ts). */}
        <Segmented<Skin>
          className="skin-picker"
          label={t("uistyle.title")}
          value={skin}
          onChange={setSkin}
          options={[
            {
              key: "classic",
              className: optionClass("skin-option", skin === "classic"),
              label: (
                <>
                  <span className="skin-swatch" data-skin-swatch="classic" aria-hidden="true" />
                  <span className="skin-option-name">{t("uistyle.classic")}</span>
                  <span className="skin-option-sub">{t("uistyle.classic.sub")}</span>
                </>
              ),
            },
            ...SKINS.map((s) => ({
              key: s.id,
              className: optionClass("skin-option", skin === s.id),
              label: (
                <>
                  <span className="skin-swatch" data-skin-swatch={s.id} aria-hidden="true" />
                  <span className="skin-option-name">{s.name}</span>
                  <span className="skin-option-sub">{s.tagline}</span>
                </>
              ),
            })),
          ]}
        />
        <p className="hint">{t("uistyle.hint")}</p>
        <div className="row" style={{ marginTop: 18 }}>
          <strong>{t("widgetstyle.title")}</strong>
        </div>
        <div style={{ marginTop: 12 }}>
          <Segmented
            label={t("widgetstyle.title")}
            value={widgetStyle}
            onChange={setWidgetStyle}
            options={WIDGET_STYLE_OPTIONS.map((w) => ({ key: w.id, label: t(w.key) }))}
          />
        </div>
        <p className="hint">{t("widgetstyle.hint")}</p>
        <div className="row" style={{ marginTop: 18 }}>
          <strong>{t("studiolayout.title")}</strong>
        </div>
        {/* A list, not a segmented strip: nine names squeezed into pills would
            tell you nothing about which to pick, and the difference between
            these rooms is WHY you'd want one — so each row leads with that,
            next to a wireframe you'll recognise on the real screen. Same shape
            as the skin picker above. */}
        <div style={{ marginTop: 12 }}>
          <Segmented
            className="lay-picker"
            label={t("studiolayout.title")}
            value={studioLayout}
            onChange={setStudioLayout}
            options={STUDIO_LAYOUT_META.map((l) => ({
              key: l.id,
              className: optionClass("lay-option", studioLayout === l.id),
              label: (
                <>
                  <LayoutThumb id={l.id} />
                  <span className="lay-option-text">
                    <span className="lay-option-name">{l.name}</span>
                    <span className="lay-option-sub">{l.blurb}</span>
                  </span>
                </>
              ),
            }))}
          />
        </div>
        <p className="hint">{t("studiolayout.hint")}</p>
        {import.meta.env.DEV && <TestingSection />}
        <div className="settings-row" style={{ marginTop: 12 }}>
          <div className="settings-row-text">
            <span className="settings-row-title">{t("colorblind.title")}</span>
            <span className="settings-row-sub">{t("colorblind.sub")}</span>
          </div>
          <Toggle checked={colorblind} onChange={setColorblind} label={t("colorblind.title")} />
        </div>
        <div className="settings-row-text" style={{ marginTop: 12 }}>
          <span className="settings-row-title">{t("textsize.title")}</span>
          <span className="settings-row-sub">{t("textsize.sub")}</span>
        </div>
        <div style={{ marginTop: 8 }}>
          <Segmented
            label={t("textsize.title")}
            value={activeSize.key}
            onChange={(key) => {
              const sz = TEXT_SIZES.find((s) => s.key === key);
              if (sz) setTextScale(sz.scale);
            }}
            options={TEXT_SIZES.map((sz) => ({ key: sz.key, label: t(sz.key) }))}
          />
        </div>
      </div>

      <div className="panel">
        <div className="row">
          <strong>{t("settings.practice")}</strong>
        </div>
        <InstrumentRow />
        <TuningReferenceRow />
        <StringChangeRow />
        <LevelRow />
        <SheetSizeRow />
        <PageDirectionRow />
        <PagePedalRow />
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
        <SkillCheckRow />
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-title">Audio latency</span>
            <span className="settings-row-sub">
              Measure this device's mic delay for tighter live timing (speakers on).
            </span>
          </div>
          <CalibrateLatencyButton />
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-title">Automatic practice sessions</span>
            <span className="settings-row-sub">
              Starting a graded activity — scales, a piece, an assignment — quietly opens a
              practice session in the background, so the time counts without opening the Studio
              first.
            </span>
          </div>
          <Toggle
            checked={autoSession}
            onChange={setAutoSession}
            label="Automatic practice sessions"
          />
        </div>
        <div className="settings-row-text" style={{ marginTop: 12 }}>
          <span className="settings-row-title">Studio shield</span>
          <span className="settings-row-sub">
            What happens when you leave Tentacle for another app during a session.
          </span>
        </div>
        <div style={{ marginTop: 8 }}>
          {/* Written out rather than mapped, and each label a JSX fragment rather
              than a string: a fragment's text is a JSX text node the dictionary
              test can see, so a new level can't ship untranslated. */}
          <Segmented
            label="Studio shield"
            value={shield}
            onChange={setShield}
            options={[
              { key: "off", label: <>Off</> },
              { key: "nudge", label: <>Nudge me back</> },
              { key: "lock", label: <>Lock the phone</> },
            ]}
          />
        </div>
        {shield === "off" ? (
          <p className="hint">
            Other apps behave as usual. The practice clock still pauses while you're away.
          </p>
        ) : (
          <p className="hint">
            Leaving Tentacle pauses the clock and sends a notification calling you back a minute
            later. When you come back, the studio says how long you were gone.
          </p>
        )}
        {/* The lock is additive — it does everything above, and this as well. */}
        {shield === "lock" && (
          <p className="hint">
            Locks the phone to Tentacle while you practise, so you're not interrupted. Automatic on
            a supervised device (or once Assessment Mode is approved); otherwise triple-click the
            side button to lock. Always keeps the screen awake.
          </p>
        )}
        {/* Screen Time's block screen, for players who want named apps stopped
            rather than only the clock paused. Invisible until the build can
            actually do it (ios/App/App/SCREENTIME.md). */}
        <AppShieldRow />
        {/* The one route that makes the icons themselves disappear — iOS's own,
            set up once in Focus and Shortcuts. Nothing the shield can do. */}
        <FocusSetup />
        <ServerRow />
      </div>

      {onReplayTour && (
        <div className="panel">
          <div className="row">
            <strong>{t("settings.help")}</strong>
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
      <PrivacyPanel />

      <AccountRow onSignedOut={onSignedOut} />
    </>
  );
}
