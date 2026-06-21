/**
 * Welcome — the very first screen a first-time player sees, before the boot
 * veil's home even gets a tour. It does the one thing every app makes you do up
 * front: set up an account. So it owns that, out loud — the whole screen is
 * deliberately meta about the ritual rather than pretending it's delightful: it
 * narrates its own boot in a little terminal, parodies the fine print, and
 * stamps the form "1 of 1".
 *
 * Mechanically it's a thin shell over the real community auth that already
 * exists: community.register / community.login persisted through
 * useCommunityAuth (the same session the Community section reads). Skipping is a
 * first-class choice — practice grading is fully local, so an account only buys
 * streaks-that-follow-you and sharing. Either way we set a "seen" flag (same
 * recipe as the tour's and Sound Check's) so this screen shows exactly once, and
 * the guided tour starts the moment it closes.
 *
 * Motion: entrance is CSS (staggered --i delays); the terminal line is a JS
 * typewriter. Everything degrades to static under prefers-reduced-motion.
 *
 * Full-screen and portaled to <body> for the same reason Tour is: the home
 * screen animates with transforms and a transformed ancestor would hijack a
 * fixed child.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { community } from "../api/community.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { Logo } from "../ui/Logo.tsx";

/* --- Seen flag (guarded localStorage, mirrors the tour's seen flag) --- */

const SEEN_KEY = "tentacle.welcome.v1";

/** New-password minimum, mirroring the server's NIST SP 800-63B-4 gate
 *  (community/password_policy.py). Here it's only a UX nudge — the server is the
 *  authority and also runs the breach/common-password blocklist. Login is NOT
 *  gated, so a returning user with a pre-policy short password can still sign in. */
const MIN_PASSWORD_LENGTH = 15;

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

export function isWelcomeSeen(): boolean {
  if (!canStore()) return true; // can't persist → don't trap them here every launch
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

export function markWelcomeSeen(): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    /* ignore */
  }
}

const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The self-aware "console" lines that type themselves out, on a loop. */
const TERMINAL_LINES = [
  "summoning the obligatory account screen…",
  "yes — this is the meta part…",
  "pretending paperwork is delightful…",
  "tuning the strings karaoke…",
];

/** A drifting backdrop of musical glyphs — count, glyph, and per-item offsets
 *  are fixed here so the layout is deterministic (CSS does the floating). */
const NOTES = ["♪", "♫", "♩", "♬", "𝄞", "♪", "♫", "♩"];

type Phase = "hello" | "account";

/** Splits a word into per-letter spans that rise in with a stagger. */
function Letters({ text, from = 0 }: { text: string; from?: number }) {
  return (
    <>
      {[...text].map((ch, i) => (
        <span key={i} className="wl" style={{ ["--i" as string]: from + i }}>
          {ch}
        </span>
      ))}
    </>
  );
}

export function Welcome({ onClose }: { onClose: () => void }) {
  const reduce = useRef(prefersReducedMotion()).current;
  const [phase, setPhase] = useState<Phase>("hello");
  const [mode, setMode] = useState<"join" | "login">("join");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signIn = useCommunityAuth((s) => s.signIn);

  // The typewriter: type a line, hold, delete, advance — forever. One timer
  // chain, fully torn down on unmount. Reduced motion shows the first line flat.
  const [typed, setTyped] = useState(reduce ? TERMINAL_LINES[0] : "");
  useEffect(() => {
    if (reduce) return;
    let line = 0;
    let ch = 0;
    let deleting = false;
    let timer: number;
    const tick = () => {
      const full = TERMINAL_LINES[line];
      if (!deleting) {
        ch += 1;
        setTyped(full.slice(0, ch));
        if (ch >= full.length) {
          deleting = true;
          timer = window.setTimeout(tick, 1500);
          return;
        }
        timer = window.setTimeout(tick, 42);
      } else {
        ch -= 1;
        setTyped(full.slice(0, Math.max(0, ch)));
        if (ch <= 0) {
          deleting = false;
          line = (line + 1) % TERMINAL_LINES.length;
          timer = window.setTimeout(tick, 280);
          return;
        }
        timer = window.setTimeout(tick, 22);
      }
    };
    timer = window.setTimeout(tick, 450);
    return () => window.clearTimeout(timer);
  }, [reduce]);

  // Done either way: account created/signed-in, or skipped. Flag it seen once
  // so the tour can take the stage.
  const finish = () => {
    markWelcomeSeen();
    onClose();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res =
        mode === "join"
          ? await community.register(username.trim(), password, displayName.trim() || undefined)
          : await community.login(username.trim(), password);
      signIn(res.token, res.user);
      finish();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className={["welcome-layer", reduce ? "no-motion" : ""].join(" ")}
      role="dialog"
      aria-modal="true"
      aria-label="Welcome to Tentacle"
    >
      {/* Ambient backdrop: drifting notes + two slow gradient blobs. */}
      <div className="welcome-bg" aria-hidden="true">
        <span className="wbg-blob wbg-blob-a" />
        <span className="wbg-blob wbg-blob-b" />
        {NOTES.map((n, i) => (
          <span key={i} className="wnote" style={{ ["--n" as string]: i }}>
            {n}
          </span>
        ))}
      </div>

      <div className="welcome-card" key={phase}>
        <header className="welcome-hero">
          <span className="welcome-logo-wrap" aria-hidden="true">
            <Logo size={62} className="welcome-logo" />
            <span className="welcome-ring" />
          </span>
          <h1 className="welcome-title" aria-label="Welcome.">
            <span aria-hidden="true">
              <Letters text="Welcome" />
              <span className="wl brand-dot" style={{ ["--i" as string]: 7 }}>
                .
              </span>
            </span>
          </h1>

          {/* The screen narrating its own existence. */}
          <div className="welcome-term" aria-hidden="true">
            <span className="wt-dot" />
            <span className="wt-dot" />
            <span className="wt-dot" />
            <code className="wt-text">
              {typed}
              <i className="wt-caret" />
            </code>
          </div>
        </header>

        {phase === "hello" && (
          <div className="welcome-body">
            <p className="welcome-lede reveal" style={{ ["--i" as string]: 8 }}>
              You came for strings karaoke. You found… an account screen. We're as surprised as
              you are.
            </p>
            <p className="hint reveal" style={{ ["--i" as string]: 9 }}>
              Here's the deal, out loud: a name, a password, the usual ceremony — about twenty
              seconds. Then your streaks, shared runs and history follow you everywhere instead
              of dying on one device. Grading works perfectly fine without any of it.
            </p>
            <div className="welcome-actions reveal" style={{ ["--i" as string]: 10 }}>
              <button className="primary welcome-cta" onClick={() => setPhase("account")}>
                <span>Fine — let's get this over with</span>
              </button>
              <button className="text-btn welcome-skip" onClick={finish}>
                Skip the ceremony →
              </button>
            </div>
            <p className="welcome-fine reveal" style={{ ["--i" as string]: 11 }}>
              By tapping above you agree to, eventually, practice your scales. The terms write
              themselves.
            </p>
          </div>
        )}

        {phase === "account" && (
          <div className="welcome-body">
            <div className="welcome-formhead reveal" style={{ ["--i" as string]: 8 }}>
              <span className="welcome-formhead-text">The paperwork. As promised.</span>
              <span className="welcome-stamp">Form 1 of 1</span>
            </div>

            <div className="segmented reveal" style={{ ["--i" as string]: 9, marginBottom: 14 }}>
              <button
                type="button"
                className={["segment", mode === "join" ? "segment-active" : ""].join(" ")}
                onClick={() => setMode("join")}
              >
                New here
              </button>
              <button
                type="button"
                className={["segment", mode === "login" ? "segment-active" : ""].join(" ")}
                onClick={() => setMode("login")}
              >
                Returning
              </button>
            </div>

            <form className="auth-form reveal" style={{ ["--i" as string]: 10 }} onSubmit={submit}>
              <label>
                Username <span className="hint-inline">(the name you'll mildly regret)</span>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. anna.violin"
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoFocus
                  required
                />
              </label>
              {mode === "join" && (
                <label>
                  Display name <span className="hint-inline">(what humans call you — optional)</span>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Anna K"
                    maxLength={40}
                  />
                </label>
              )}
              <label>
                Password{" "}
                <span className="hint-inline">
                  {mode === "join" ? "(a passphrase — a few random words)" : "(your password)"}
                </span>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === "join" ? "at least 15 — try a few random words" : ""}
                  minLength={mode === "join" ? MIN_PASSWORD_LENGTH : 1}
                  required
                />
              </label>
              {mode === "join" && password.length > 0 && password.length < MIN_PASSWORD_LENGTH && (
                <p className="hint-inline">
                  {MIN_PASSWORD_LENGTH - password.length} more character
                  {MIN_PASSWORD_LENGTH - password.length === 1 ? "" : "s"} — random words get
                  there fastest.
                </p>
              )}
              {error && <p className="form-error">{error}</p>}
              <button
                className="primary welcome-cta"
                disabled={
                  busy || !username || (mode === "join" && password.length < MIN_PASSWORD_LENGTH)
                }
              >
                <span>
                  {busy
                    ? "Filing it…"
                    : mode === "join"
                      ? "Stamp it & continue →"
                      : "Let me back in →"}
                </span>
              </button>
            </form>

            <div className="welcome-actions welcome-actions-row reveal" style={{ ["--i" as string]: 11 }}>
              <button className="text-btn" onClick={() => setPhase("hello")}>
                ← Actually, wait
              </button>
              <button className="text-btn welcome-skip" onClick={finish}>
                Skip for now
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
