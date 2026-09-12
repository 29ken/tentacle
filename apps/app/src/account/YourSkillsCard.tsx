import { useEffect, useState } from "react";
import { deleteStudentData, fetchStudentModel, type StudentModelOut } from "../api/student.ts";
import { scoreBand } from "../community/share.ts";
import { SkillRadar, type RadarSkill } from "./SkillRadar.tsx";
import { useTf } from "../i18n.ts";

/** Prettify a skill id ("bow_control" → "Bow control"). Mirrors the local helper
 *  the Home card and the profile screen each keep. */
function skillLabel(id: string): string {
  const words = id.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The Account tab's "Your skills" card — the skill profile moved here from Home.
 * Reads the server-side student model and draws it as a radar (a glance at the
 * whole shape beats a column of numbers), with a link into the full "Your
 * playing" breakdown. It also carries a dev/testing control to wipe the skill
 * stats: estimates live only on the server, so a clean cold-start would otherwise
 * mean waiting out real practice — this re-tests the empty state on demand.
 *
 * Renders nothing when signed out or the server is unreachable (model is null),
 * matching the card's old behaviour on Home.
 */
export function YourSkillsCard({
  token,
  onOpenSkills,
}: {
  token: string;
  onOpenSkills?: () => void;
}) {
  // undefined = loading, null = signed out / unreachable (render nothing).
  const [model, setModel] = useState<StudentModelOut | null | undefined>(undefined);
  // Bumped after a wipe to refetch; the previous model stays on screen until the
  // new one resolves (no blank flash).
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let live = true;
    fetchStudentModel().then((m) => live && setModel(m));
    return () => {
      live = false;
    };
  }, [nonce]);

  if (!model) return null;

  const skills: RadarSkill[] = Object.values(model.technical.skills)
    .filter((s) => s.level != null)
    .sort((a, b) => a.level! - b.level!)
    .map((s) => ({
      id: s.skill_id,
      label: skillLabel(s.skill_id),
      level: s.level!,
      confidence: s.confidence,
      observations: s.observations,
    }));

  const rec = model.recommendations.find((r) => r.status === "open");
  // One insight, rotating daily through the model's beliefs (most confident first).
  const hyps = (model.hypotheses ?? []).slice().sort((a, b) => b.confidence - a.confidence);
  const dayIndex = Math.floor(Date.now() / 86_400_000);
  const insight = hyps.length > 0 ? hyps[dayIndex % hyps.length] : null;

  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Your skills</h2>
        {onOpenSkills && (
          <button className="text-btn" onClick={onOpenSkills}>
            Your playing
          </button>
        )}
      </div>

      {skills.length === 0 ? (
        <p className="hint" style={{ margin: 0 }}>
          Play a graded take (karaoke, a piece, or a scale) to start your skill map.
        </p>
      ) : skills.length < 3 ? (
        // A radar needs ≥3 axes to be a shape rather than a line — until then show
        // the dials so a fresh account isn't a lonely triangle.
        <SkillDials skills={skills} />
      ) : (
        <SkillRadar skills={skills} />
      )}

      {insight && (
        <p className="hint" style={{ margin: "8px 0 0" }}>
          Noticed: {insight.statement} ({Math.round(insight.confidence * 100)}% sure)
        </p>
      )}
      {rec && (
        <p className="hint" style={{ margin: "4px 0 0" }}>
          Try: <strong>{rec.title}</strong> — {rec.reason}
        </p>
      )}

      <WipeSkills token={token} onWiped={() => setNonce((n) => n + 1)} />
    </section>
  );
}

/** Cold-start fallback (1–2 skills): the radial dials the card used to show — fill
 *  = level, colour = grade band, opacity = confidence. */
function SkillDials({ skills }: { skills: RadarSkill[] }) {
  const tf = useTf();
  return (
    <div
      style={{ display: "flex", flexWrap: "wrap", gap: 14, justifyContent: "center", padding: "2px 0 4px" }}
    >
      {skills.map((s) => (
        <div
          key={s.id}
          title={tf(
            s.observations === 1 ? "1 observation · confidence {confidence}%" : "{n} observations · confidence {confidence}%",
            { n: s.observations, confidence: Math.round(s.confidence * 100) },
          )}
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 5,
            width: 74,
            opacity: 0.45 + 0.55 * s.confidence,
          }}
        >
          <span
            style={{
              position: "relative",
              width: 54,
              height: 54,
              borderRadius: "50%",
              display: "grid",
              placeItems: "center",
              background: `conic-gradient(var(--grade-${scoreBand(s.level)}) ${Math.max(3, s.level)}%, var(--md-outline-variant) 0)`,
            }}
          >
            <span
              style={{ position: "absolute", inset: 4, borderRadius: "50%", background: "var(--md-surface-container-high)" }}
            />
            <span className="mono" style={{ position: "relative", fontWeight: 800, fontSize: "0.92rem" }}>
              {Math.round(s.level)}
            </span>
          </span>
          <span style={{ fontSize: "0.66rem", fontWeight: 600, textAlign: "center", lineHeight: 1.15 }}>
            {s.label}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * The word that arms the wipe. Compared literally, so — like Settings' account
 * deletion, which learned this the hard way — it must never be translated: a
 * translated prompt asking for 削除 while the gate still wanted the English word
 * made the control impossible to use in every non-English locale.
 */
const WIPE_WORD = "RESET";

/** Whether the typed confirmation arms the wipe. Case- and whitespace-forgiving:
 *  the gate is there to make the tap deliberate, not to test typing. */
export function wipeArmed(typed: string): boolean {
  return typed.trim().toUpperCase() === WIPE_WORD;
}

/** Dev/testing control: wipe the caller's server-side student model via
 *  DELETE /student/data. Labelled "(testing)" (not gated behind import.meta.env.DEV,
 *  which is false in the production build we deploy to devices — the one place we
 *  actually test).
 *
 *  Which is exactly why it needs the typed confirmation Settings' account deletion
 *  uses. It ships to every signed-in player, it sits in the Account tab they land
 *  on, and it destroys the whole server-side student model — skill estimates, the
 *  hypotheses, the recommendations and the append-only session log — with no undo
 *  and no local copy to rebuild from (the on-device cache holds 200 runs, not the
 *  model). Behind two taps, a curious ten-year-old can lose months of it; behind a
 *  typed word, nobody reaches it without meaning to. */
function WipeSkills({ token, onWiped }: { token: string; onWiped: () => void }) {
  const tf = useTf();
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const wipe = async () => {
    if (!wipeArmed(typed)) return; // belt and braces: the button below is disabled too
    setBusy(true);
    setErr(null);
    try {
      await deleteStudentData(token);
      setDone(true);
      setConfirming(false);
      setTyped("");
      onWiped();
    } catch {
      setErr("Couldn't reset — check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--md-outline-variant)" }}>
      {done ? (
        <p className="hint" style={{ margin: 0 }}>
          Skill stats cleared. Play a take to rebuild them.
        </p>
      ) : !confirming ? (
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <span className="hint" style={{ margin: 0 }}>
            Reset skill stats (testing)
          </span>
          <button
            className="tonal"
            style={{ color: "var(--md-sys-color-error)" }}
            onClick={() => setConfirming(true)}
          >
            Reset…
          </button>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span className="hint" style={{ margin: 0 }}>
            Erases your entire server-side student model — skill estimates, the session log and
            history. Dev/testing only; it can&apos;t be undone.
          </span>
          <span className="hint" style={{ margin: 0 }}>
            {/* The word is compared literally, so it is marked untranslatable — the
                same lesson Settings' account deletion learned when a translated
                prompt asked for 削除 while the gate still wanted DELETE. Keeping it
                in its own element also leaves the sentence above byte-identical to
                the key the dictionaries already carry for it. */}
            <strong translate="no" className="notranslate">
              {WIPE_WORD}
            </strong>{" "}
            to confirm.
          </span>
          <input
            type="text"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            translate="no"
            className="notranslate"
            placeholder={WIPE_WORD}
            autoCapitalize="characters"
            autoCorrect="off"
            aria-label={tf("Type {word} to confirm wiping your skill stats", { word: WIPE_WORD })}
          />
          {err && (
            <span className="hint" style={{ margin: 0, color: "var(--md-sys-color-error)" }}>
              {err}
            </span>
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <button
              className="tonal"
              onClick={() => {
                setConfirming(false);
                setTyped("");
                setErr(null);
              }}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              className="primary"
              style={{ background: "var(--md-sys-color-error)" }}
              onClick={wipe}
              disabled={busy || !wipeArmed(typed)}
            >
              {busy ? "Resetting…" : "Wipe skill stats"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
