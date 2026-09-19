/**
 * Profile setup — the short, social-media-style walkthrough a *brand-new* player
 * is dropped into the moment their account is created, before they ever reach
 * the home screen (see Welcome's "setup" phase). It's the "tell us about you"
 * step every social app makes you do after sign-up — except here every field is
 * one the app genuinely uses, not vanity:
 *
 *   1. What you play — instrument(s). The app is instrument-aware (library
 *      filtering, the public profile), so this is the highest-value thing to
 *      know up front.
 *   2. Make it yours — profile picture, display name, a one-line bio: the social
 *      identity the Community section shows.
 *   3. All set — a celebratory recap, then into the app.
 *
 * Everything is saved in a single community.editProfile call when the player
 * finishes OR skips (so an instrument picked then skipped still sticks). It's a
 * thin layer over the same profile fields the Community editor writes, and it
 * never traps a new account behind a flaky/old server — any save failure still
 * lets them in. Returning sign-ins never see this; only freshly-created accounts.
 *
 * Rendered inside Welcome's portaled card, so it inherits the welcome layer's
 * look (logo hero, reveal motion) and reads as one continuous flow.
 */
import { useEffect, useState } from "react";
import { ApiError, community, type Profile } from "../api/community.ts";
import { acquireImage, type ImageSource, isNativePlatform } from "../ui/pickImage.ts";
import { ImageCropper } from "../ui/ImageCropper.tsx";
import { useInstrument, type InstrumentId } from "../state/useInstrument.ts";
import { FormError } from "../ui/FormError.tsx";

/* Instruments offered as tappable chips, grouped by family so the grid stays
 * scannable. Mirrors the Community profile editor's list (PROFILE_INSTRUMENTS);
 * the label doubles as the stored value, which is what the profile keeps. */
const INSTRUMENT_GROUPS: { family: string; items: string[] }[] = [
  { family: "Strings", items: ["Violin", "Viola", "Cello", "Double bass", "Harp", "Guitar"] },
  { family: "Woodwinds", items: ["Flute", "Oboe", "Clarinet", "Bassoon", "Saxophone", "Recorder"] },
  { family: "Brass", items: ["Trumpet", "French horn", "Trombone", "Tuba"] },
  { family: "Keyboard", items: ["Piano", "Organ", "Harpsichord"] },
  { family: "Other", items: ["Percussion", "Drums", "Voice"] },
];

/* Profile labels that are also one of the app's bowed-string instruments. A pick
 * here doubles as the app-wide instrument setting (state/useInstrument), so a
 * cellist's scales, drills, tuner and sheet-reading come out cello-shaped from
 * the first session instead of defaulting to violin until they find Settings. */
const BOWED_STRINGS: Record<string, InstrumentId> = {
  Violin: "violin",
  Viola: "viola",
  Cello: "cello",
  "Double bass": "bass",
};

/** Up to two initials from a name (or "?"), for the fallback avatar. */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.slice(0, 2).map((w) => w[0]).join("");
  return letters.toUpperCase() || "?";
}

type Step = 0 | 1 | 2;

export function ProfileSetup({
  token,
  profile,
  onDone,
}: {
  token: string;
  profile: Profile;
  /** Called when the player finishes or skips. Passes the refreshed profile when
   *  a save succeeded, so the caller can update the cached session. */
  onDone: (updated?: Profile) => void;
}) {
  const [step, setStep] = useState<Step>(0);
  const [instruments, setInstruments] = useState<string[]>(
    profile.instrument ? profile.instrument.split(",").map((s) => s.trim()).filter(Boolean) : [],
  );
  const [displayName, setDisplayName] = useState(profile.display_name || "");
  const [bio, setBio] = useState(profile.bio || "");
  const [avatar, setAvatar] = useState(profile.avatar || "");
  const [saving, setSaving] = useState(false);
  // An under-13 account sits on consent_status "pending" until a parent approves
  // it, and PATCH /community/me is Depends(consented_user) — so every field on
  // this walkthrough 403s. Known up front from the profile; also set from the
  // save itself, for a server old enough not to send consent_status at all.
  const [parentNeeded, setParentNeeded] = useState(profile.consent_status === "pending");

  const name = displayName.trim() || profile.display_name || profile.username;

  const toggleInstrument = (value: string) =>
    setInstruments((cur) =>
      cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value],
    );

  // Persist everything entered, in one PATCH, then hand control back. Skipping
  // routes here too, so partial answers still save. A new account must never be
  // stranded by a save error (old/offline server) — fall through and let them in.
  const done = async () => {
    // First bowed-string pick (in the order they tapped) → the app-wide
    // instrument. Local state, so it applies even when the profile save fails.
    const bowed = instruments.find((i) => BOWED_STRINGS[i]);
    if (bowed) useInstrument.getState().setInstrument(BOWED_STRINGS[bowed]);

    const edits: {
      display_name?: string;
      bio?: string;
      instrument?: string;
      avatar?: string;
    } = {};
    const inst = instruments.join(", ");
    if (inst) edits.instrument = inst;
    const dn = displayName.trim();
    if (dn && dn !== profile.display_name) edits.display_name = dn;
    const b = bio.trim();
    if (b && b !== profile.bio) edits.bio = b;
    if (avatar && avatar !== profile.avatar) edits.avatar = avatar;

    // Nothing to send, or nothing that COULD be sent: don't ask the server for a
    // refusal we already know the answer to. The instrument still applies — that
    // one is device state, and works with or without an approved account.
    if (parentNeeded || Object.keys(edits).length === 0) {
      onDone();
      return;
    }
    setSaving(true);
    try {
      const updated = await community.editProfile(token, edits);
      onDone(updated);
    } catch (err) {
      // A parent's approval is not a transient failure, and it is the one thing
      // the recap must not be shown after: back to step 2, which now says so.
      if (err instanceof ApiError && err.consentRequired === "parental_consent_required") {
        setParentNeeded(true);
        setStep(2);
        setSaving(false);
        return;
      }
      onDone();
    }
  };

  return (
    <div className="welcome-body">
      <div className="welcome-formhead reveal" style={{ ["--i" as string]: 8 }}>
        <span className="welcome-formhead-text">
          {step === 0
            ? "What do you play?"
            : step === 1
              ? "Make it yours"
              : parentNeeded
                ? "Almost — one thing first"
                : "You're all set"}
        </span>
        <span className="setup-step-pill">Step {step + 1} of 3</span>
      </div>

      <div className="setup-dots reveal" aria-hidden="true" style={{ ["--i" as string]: 8 }}>
        {[0, 1, 2].map((d) => (
          <span key={d} className={["setup-dot", d <= step ? "setup-dot-on" : ""].join(" ")} />
        ))}
      </div>

      {step === 0 && (
        <>
          <p className="hint reveal" style={{ ["--i" as string]: 9, marginTop: 4 }}>
            Pick anything you play — it tailors your library and shows on your profile. You can
            change it later.
          </p>
          <div className="setup-chips reveal" style={{ ["--i" as string]: 10 }}>
            {INSTRUMENT_GROUPS.map((g) => (
              <div key={g.family} className="setup-group">
                <span className="setup-group-label">{g.family}</span>
                <div className="setup-group-chips">
                  {g.items.map((item) => {
                    const on = instruments.includes(item);
                    return (
                      <button
                        key={item}
                        type="button"
                        className={["chip", on ? "chip-active" : ""].join(" ")}
                        aria-pressed={on}
                        onClick={() => toggleInstrument(item)}
                      >
                        {item}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          <SetupActions
            onSkip={done}
            onNext={() => setStep(1)}
            nextLabel="Continue →"
            nextDisabled={instruments.length === 0}
          />
        </>
      )}

      {step === 1 && (
        <>
          <p className="hint reveal" style={{ ["--i" as string]: 9, marginTop: 4 }}>
            This is how other players will see you. All optional — make it as much, or as little,
            as you like.
          </p>
          <div className="reveal" style={{ ["--i" as string]: 10 }}>
            <AvatarStep name={name} avatar={avatar} onChange={setAvatar} />
            <div className="auth-form" style={{ marginTop: 14 }}>
              <label>
                Display name <span className="hint-inline">(what humans call you)</span>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder={profile.username}
                  maxLength={40}
                  autoComplete="name"
                />
              </label>
              <label>
                Bio <span className="hint-inline">(one line — optional)</span>
                <textarea
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  rows={2}
                  maxLength={240}
                  placeholder="Cellist since 2019 · slowly conquering Bach"
                />
              </label>
            </div>
          </div>
          <SetupActions
            onBack={() => setStep(0)}
            onSkip={done}
            onNext={() => setStep(2)}
            nextLabel="Continue →"
          />
        </>
      )}

      {step === 2 && parentNeeded && (
        <>
          {/* No recap here. The picture, name and bio were never saved and cannot
              be until a parent approves the account, so showing them under
              "You're all set" would be telling a child something untrue. */}
          <p className="hint reveal" style={{ ["--i" as string]: 9, textAlign: "center" }}>
            Because you&rsquo;re under 13, a parent or guardian has to approve this account
            before it can have a profile, posts or a cloud backup — so your picture, name
            and bio aren&rsquo;t saved yet.
          </p>
          <p className="hint reveal" style={{ ["--i" as string]: 10, textAlign: "center" }}>
            Everything you practise on this device works now and keeps working. Your parent
            gets an email with a code — enter it in Settings → Account and you can fill this
            in there.
          </p>
          <SetupActions onNext={done} nextLabel="Start practising →" />
        </>
      )}

      {step === 2 && !parentNeeded && (
        <>
          <div className="setup-recap reveal" style={{ ["--i" as string]: 9 }}>
            <span className="setup-recap-avatar" aria-hidden="true">
              {avatar ? (
                <img src={avatar} alt="" />
              ) : (
                <span className="setup-recap-initials">{initialsOf(name)}</span>
              )}
            </span>
            <strong className="setup-recap-name">{name}</strong>
            {instruments.length > 0 && (
              <div className="setup-recap-chips">
                {instruments.map((i) => (
                  <span key={i} className="chip">
                    {i}
                  </span>
                ))}
              </div>
            )}
          </div>
          <p className="hint reveal" style={{ ["--i" as string]: 10, textAlign: "center" }}>
            That's everything we need. Your streaks, shared runs and history now follow you
            everywhere. Time to play.
          </p>
          <SetupActions
            onBack={() => setStep(1)}
            onNext={done}
            nextLabel={saving ? "Saving…" : "Start practising →"}
            nextDisabled={saving}
          />
        </>
      )}
    </div>
  );
}

/** Footer row shared by every step: optional Back, optional Skip, primary Next. */
function SetupActions({
  onBack,
  onSkip,
  onNext,
  nextLabel,
  nextDisabled,
}: {
  onBack?: () => void;
  onSkip?: () => void;
  onNext: () => void;
  nextLabel: string;
  nextDisabled?: boolean;
}) {
  return (
    <div className="welcome-actions reveal" style={{ ["--i" as string]: 11 }}>
      <button className="primary welcome-cta" onClick={onNext} disabled={nextDisabled}>
        <span>{nextLabel}</span>
      </button>
      <div className="setup-subactions">
        {onBack ? (
          <button className="text-btn" onClick={onBack}>
            ← Back
          </button>
        ) : (
          <span />
        )}
        {onSkip && (
          <button className="text-btn welcome-skip" onClick={onSkip}>
            Skip for now
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * The profile-picture step: a round avatar (image or initials) with a small menu
 * to set one — camera / photo library on a native shell, a file upload on the
 * web — then the shared circular cropper. Mirrors the Community editor's picker,
 * kept self-contained here so onboarding owns its own surface.
 */
function AvatarStep({
  name,
  avatar,
  onChange,
}: {
  name: string;
  avatar: string;
  onChange: (dataUrl: string) => void;
}) {
  const [native, setNative] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cropSrc, setCropSrc] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    isNativePlatform().then((n) => alive && setNative(n));
    return () => {
      alive = false;
    };
  }, []);

  const choose = async (source: ImageSource) => {
    setOpen(false);
    setBusy(true);
    setError(null);
    try {
      const raw = await acquireImage(source);
      if (raw) setCropSrc(raw); // hand off to the cropper
    } catch (err) {
      setError((err as Error).message || "Couldn't open that source.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="setup-avatar">
      <span className="setup-avatar-holder" aria-hidden="true">
        {avatar ? <img src={avatar} alt="" /> : <span className="setup-avatar-initials">{initialsOf(name)}</span>}
      </span>
      <div className="setup-avatar-actions">
        <button type="button" className="tonal" onClick={() => setOpen((o) => !o)} disabled={busy}>
          {busy ? "Loading…" : avatar ? "Change photo" : "Add a photo"}
        </button>
        {avatar && (
          <button type="button" className="text-btn" onClick={() => onChange("")}>
            Remove
          </button>
        )}
        {open && (
          <div className="setup-avatar-menu" role="menu">
            {native ? (
              <>
                <button type="button" role="menuitem" onClick={() => choose("camera")}>
                  Take a photo
                </button>
                <button type="button" role="menuitem" onClick={() => choose("photos")}>
                  Photo library
                </button>
              </>
            ) : (
              <button type="button" role="menuitem" onClick={() => choose("file")}>
                Upload a photo
              </button>
            )}
          </div>
        )}
      </div>
      {error && <FormError style={{ width: "100%" }}>{error}</FormError>}
      {cropSrc && (
        <ImageCropper
          src={cropSrc}
          onCancel={() => setCropSrc(null)}
          onConfirm={(dataUrl) => {
            onChange(dataUrl);
            setCropSrc(null);
          }}
        />
      )}
    </div>
  );
}
