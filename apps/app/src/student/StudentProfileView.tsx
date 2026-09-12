/**
 * Your playing — the Student Model's full face, opened from the Home skills
 * card. Four sections, all read from GET /student/model:
 *
 *   • Skills as honest BANDS (level_low–level_high from the server, opacity
 *     from staleness-decayed confidence_now), tap → observation history.
 *   • "What Tentacle has noticed" — behavioral hypotheses with their
 *     confidence stated plainly. Statements, not scores.
 *   • "What I can't see yet" — the model's declared blind spots and which
 *     sense (camera, teacher notes…) would fill each.
 *   • "Your experiments" — the n-of-1 trial enrolling now plus any that have
 *     retired, each showing enrolled days per arm and never an interim result
 *     (that invites expectation effects).
 *
 * Renders a sign-in hint when the model is unreachable (signed out / offline):
 * unlike the Home cards this is a destination screen, so silence would read
 * as breakage rather than tact.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { GraduationCapIcon, MoonIcon, TargetIcon } from "../ui/icons.tsx";
import {
  fetchDiagnosis,
  fetchSkillHistory,
  fetchStudentModel,
  createStudentEvent,
  setRecommendationStatus,
  setSkillFocusGoal,
  setStudentEventStatus,
  type SkillHistoryPoint,
  type StudentDiagnosis,
  type StudentEvent,
  type StudentModelOut,
  type StudentSkillEstimate,
} from "../api/student.ts";
import { scoreBand } from "../community/share.ts";
import { todayISO, WEEKDAYS, whenLabel } from "./eventDates.ts";
import {
  EXPERIMENT_CADENCE_NOTE,
  experimentProgress,
  experimentQuestion,
  experimentsToShow,
} from "./experiments.ts";
import { canLaunchRef } from "./launchRef.ts";
import { appLocale } from "../i18n.ts";
import { useTf } from "../i18n.ts";

const KIND_TITLES: Record<string, string> = {
  habit: "Practice habits",
  learning: "How you learn",
  technique: "Technique watch",
};

const NEED_LABELS: Record<string, string> = {
  vision: "a camera",
  teacher: "teacher notes",
  audio: "passive listening",
  graded_take: "graded takes",
};

function skillLabel(id: string): string {
  const words = id.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const KIND_ICONS: Record<string, ReactNode> = {
  commitment: <GraduationCapIcon size={14} />,
  milestone: <TargetIcon size={14} />,
  blackout: <MoonIcon size={14} />,
};

/** The band meter: the level range drawn as a translucent span, with a solid
 *  marker at the point estimate. Fades with confidence_now — a stale skill
 *  visibly dims instead of asserting yesterday's certainty. */
function BandMeter({ s }: { s: StudentSkillEstimate }) {
  const low = s.level_low ?? s.level ?? 0;
  const high = s.level_high ?? s.level ?? 0;
  const conf = s.confidence_now ?? s.confidence;
  return (
    <span className="meter" style={{ position: "relative", opacity: 0.35 + 0.65 * conf }}>
      <span
        style={{
          position: "absolute",
          left: `${low}%`,
          width: `${Math.max(2, high - low)}%`,
          height: "100%",
          opacity: 0.35,
        }}
      />
      <span
        style={{
          position: "absolute",
          left: `calc(${Math.max(1, Math.min(99, s.level ?? 0))}% - 2px)`,
          width: 4,
          height: "100%",
        }}
      />
    </span>
  );
}

/** Tiny inline SVG sparkline of a skill's observation history. */
function Sparkline({ points }: { points: SkillHistoryPoint[] }) {
  const levels = points.map((p) => p.level).filter((l): l is number => l != null);
  if (levels.length < 2) {
    return <p className="hint" style={{ margin: "4px 0 0" }}>Not enough history for a trend yet.</p>;
  }
  const w = 220;
  const h = 44;
  const xs = levels.map((_, i) => (i / (levels.length - 1)) * (w - 4) + 2);
  const ys = levels.map((l) => h - 4 - (l / 100) * (h - 8));
  const d = xs.map((x, i) => `${x.toFixed(1)},${ys[i].toFixed(1)}`).join(" ");
  return (
    <svg width={w} height={h} style={{ display: "block", margin: "6px 0 2px" }} aria-hidden="true">
      <polyline points={d} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

function fmtWhen(iso: string | null): string {
  if (!iso) return "never";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const days = Math.floor((Date.now() - t) / 86_400_000);
  const rel = days <= 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
  return `${rel} · ${new Date(iso).toLocaleDateString(appLocale())}`;
}

function EvRow({ label, value }: { label: string; value: string | number }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: "0.76rem" }}>
      <span className="hint" style={{ margin: 0 }}>{label}</span>
      <span className="mono" style={{ margin: 0, textAlign: "right", wordBreak: "break-word" }}>{value}</span>
    </div>
  );
}

/**
 * Evidence — the raw inputs behind a skill's number, for testing: the actual
 * per-take values that were averaged into the level, the observation count and
 * where they came from, and how confident/consistent/fresh the estimate is.
 * Everything here is already in GET /student/model; this just surfaces it.
 */
function Evidence({ s }: { s: StudentSkillEstimate }) {
  const conf = s.confidence_now ?? s.confidence;
  const sources = s.extras?.source_counts;
  const recent = s.recent_observations ?? [];
  return (
    <div
      style={{
        display: "grid",
        gap: 3,
        margin: "6px 0 2px",
        padding: "8px 10px",
        background: "var(--surface-2, rgba(127,127,127,0.09))",
        borderRadius: 8,
      }}
    >
      <span className="hint" style={{ margin: "0 0 2px", fontWeight: 600 }}>Evidence (test view)</span>
      <EvRow
        label="Point · band"
        value={s.level == null ? "—" : `${Math.round(s.level)} · ${Math.round(s.level_low ?? s.level)}–${Math.round(s.level_high ?? s.level)}`}
      />
      <EvRow
        label="Confidence stored → now"
        value={`${Math.round(s.confidence * 100)}% → ${Math.round(conf * 100)}%`}
      />
      <EvRow label="Observations" value={s.observations} />
      {sources && Object.keys(sources).length > 0 && (
        <EvRow label="Sources" value={Object.entries(sources).map(([k, n]) => `${k} ×${n}`).join(", ")} />
      )}
      {s.consistency != null && <EvRow label="Consistency" value={`${Math.round(s.consistency)} / 100`} />}
      {s.trend != null && <EvRow label="Trend" value={`${s.trend >= 0 ? "+" : ""}${s.trend.toFixed(1)} /wk`} />}
      <EvRow label="Last observed" value={fmtWhen(s.last_observed_at)} />
      {s.engine && <EvRow label="Engine" value={s.engine} />}
      {recent.length > 0 && (
        <EvRow label={`Recent takes (${recent.length})`} value={recent.map((v) => Math.round(v)).join(", ")} />
      )}
    </div>
  );
}

function SkillRow({ s }: { s: StudentSkillEstimate }) {
  const tf = useTf();
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<SkillHistoryPoint[] | null | undefined>(undefined);

  useEffect(() => {
    if (!open || history !== undefined) return;
    let live = true;
    fetchSkillHistory(s.skill_id).then((pts) => live && setHistory(pts));
    return () => {
      live = false;
    };
  }, [open, history, s.skill_id]);

  const conf = s.confidence_now ?? s.confidence;
  return (
    <div>
      <button
        onClick={() => setOpen((o) => !o)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          width: "100%",
          background: "none",
          border: "none",
          padding: 0,
          cursor: "pointer",
          color: "inherit",
          font: "inherit",
          textAlign: "left",
        }}
        title={tf(
          s.observations === 1 ? "1 observation · {confidence}% confidence now" : "{n} observations · {confidence}% confidence now",
          { n: s.observations, confidence: Math.round(conf * 100) },
        )}
      >
        <span style={{ width: 110, flexShrink: 0, fontSize: "0.85rem" }}>{skillLabel(s.skill_id)}</span>
        <BandMeter s={s} />
        <span className={`chip grade-${scoreBand(s.level!)}`}>
          {Math.round(s.level_low ?? s.level!)}–{Math.round(s.level_high ?? s.level!)}
        </span>
      </button>
      {open && (
        <>
          <Evidence s={s} />
          {history === undefined ? (
            <p className="hint" style={{ margin: "4px 0 0" }}>Loading history…</p>
          ) : (
            <Sparkline points={history ?? []} />
          )}
        </>
      )}
    </div>
  );
}

/**
 * "Coming up" — the dated facts the practice plan bends around: a weekly
 * lesson, a date being worked toward, a week away from the instrument.
 *
 * Kept deliberately small. This is a planning input, not a calendar: if an
 * entry wouldn't change what Tentacle recommends, it doesn't belong here.
 */
function ComingUp({
  events,
  busy,
  onAdd,
  onDrop,
}: {
  events: StudentEvent[];
  busy: boolean;
  onAdd: (input: Parameters<typeof createStudentEvent>[0]) => void | Promise<void>;
  onDrop: (id: string) => void | Promise<void>;
}) {
  const tf = useTf();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"commitment" | "milestone" | "blackout">("commitment");
  const [title, setTitle] = useState("");
  const [startsOn, setStartsOn] = useState(todayISO());
  const [endsOn, setEndsOn] = useState("");
  const [weekday, setWeekday] = useState(1); // Tuesday: the archetypal lesson day

  const canSave = title.trim().length > 0 && !busy;

  const save = () => {
    if (!canSave) return;
    void onAdd({
      kind,
      title: title.trim(),
      startsOn,
      endsOn: kind === "blackout" && endsOn ? endsOn : undefined,
      weekday: kind === "commitment" ? weekday : undefined,
    });
    setTitle("");
    setEndsOn("");
    setOpen(false);
  };

  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Coming up</h2>
        <span className="hint">dates your practice plan bends around</span>
      </div>

      {events.length === 0 ? (
        <p className="hint" style={{ margin: 0 }}>
          Add your lesson day or the date you're working toward — Tentacle shifts from
          technique to play-throughs as it gets closer.
        </p>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {events.map((ev) => (
            <div
              key={ev.id}
              style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
            >
              <span className="chip">{KIND_ICONS[ev.kind] ?? "•"}</span>
              <strong style={{ flex: 1, minWidth: 120 }}>{ev.title}</strong>
              <span className="hint">{whenLabel(ev)}</span>
              <button
                type="button"
                className="chip"
                disabled={busy}
                aria-label={tf("Remove {title}", { title: ev.title })}
                onClick={() => void onDrop(ev.id)}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      {open ? (
        <div style={{ marginTop: 10, display: "grid", gap: 8 }}>
          {/* Every control here is labelled explicitly. The form is a bare grid of
              chips with no <label> anywhere, so with nothing else to go on a screen
              reader announces "pop-up button", "text field", "date picker", "date
              picker" — and for a blackout the two date pickers are genuinely
              indistinguishable, while entering them the wrong way round silently
              produces an invalid range. */}
          <select
            className="chip"
            aria-label="What kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
          >
            <option value="commitment">Weekly — lesson, rehearsal</option>
            <option value="milestone">A date I'm working toward</option>
            <option value="blackout">Time away from the instrument</option>
          </select>
          <input
            className="chip"
            aria-label="Name"
            placeholder={
              kind === "commitment"
                ? "Tuesday lesson"
                : kind === "milestone"
                  ? "Conservatoire audition"
                  : "Family holiday"
            }
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          {kind === "commitment" ? (
            <select
              className="chip"
              aria-label="Day of the week"
              value={weekday}
              onChange={(e) => setWeekday(Number(e.target.value))}
            >
              {WEEKDAYS.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="chip"
              type="date"
              aria-label="Starts on"
              value={startsOn}
              onChange={(e) => setStartsOn(e.target.value)}
            />
          )}
          {kind === "blackout" && (
            <input
              className="chip"
              type="date"
              aria-label="Ends on"
              value={endsOn}
              min={startsOn}
              onChange={(e) => setEndsOn(e.target.value)}
            />
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="chip" disabled={!canSave} onClick={save}>
              Save
            </button>
            <button type="button" className="chip" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="chip"
          style={{ marginTop: 10 }}
          disabled={busy}
          onClick={() => setOpen(true)}
        >
          + Add a date
        </button>
      )}
    </section>
  );
}

export function StudentProfileView({
  onLaunchRef,
}: {
  /** Open what a recommendation recommends (its server-minted `ref`). */
  onLaunchRef?: (ref: string, title?: string) => void;
} = {}) {
  const [model, setModel] = useState<StudentModelOut | null | undefined>(undefined);
  const [diagnosis, setDiagnosis] = useState<StudentDiagnosis | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    fetchStudentModel().then(setModel);
    fetchDiagnosis().then(setDiagnosis);
  }, []);

  useEffect(() => {
    let live = true;
    fetchStudentModel().then((m) => live && setModel(m));
    fetchDiagnosis().then((d) => live && setDiagnosis(d));
    return () => {
      live = false;
    };
  }, []);

  const actOnRec = useCallback(
    async (id: string, status: "done" | "dismissed") => {
      setBusy(true);
      await setRecommendationStatus(id, status);
      reload();
      setBusy(false);
    },
    [reload],
  );

  const setFocus = useCallback(
    async (skillId: string, label: string) => {
      setBusy(true);
      await setSkillFocusGoal(skillId, label);
      reload();
      setBusy(false);
    },
    [reload],
  );

  const addEvent = useCallback(
    async (input: Parameters<typeof createStudentEvent>[0]) => {
      setBusy(true);
      await createStudentEvent(input);
      reload();
      setBusy(false);
    },
    [reload],
  );

  const dropEvent = useCallback(
    async (id: string) => {
      setBusy(true);
      await setStudentEventStatus(id, "abandoned");
      reload();
      setBusy(false);
    },
    [reload],
  );

  if (model === undefined) return <p className="hint">Loading your profile…</p>;
  if (model === null) {
    return (
      <p className="hint">
        Sign in (and be online) to build your playing profile — every graded take and studio
        session teaches Tentacle a little more about how you play.
      </p>
    );
  }

  const skills = Object.values(model.technical.skills)
    .filter((s) => s.level != null)
    .sort((a, b) => a.level! - b.level!);
  const openRecs = model.recommendations.filter((r) => r.status === "open");
  const activeGoal = (model.goals ?? []).find((g) => g.status === "active");
  const hypotheses = model.hypotheses ?? [];
  const kinds = ["habit", "learning", "technique"].filter((k) =>
    hypotheses.some((h) => h.kind === k),
  );
  const unknowns = model.unknowns ?? [];
  const experiments = experimentsToShow(model);

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="feed-section">
        <div className="feed-section-head">
          <h2>Skills</h2>
          <span className="hint">shown as ranges — sure only where evidence is</span>
        </div>
        {skills.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>
            Play a graded take (karaoke, a piece, or a scale) to start your skill map.
          </p>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {skills.map((s) => (
              <SkillRow key={s.skill_id} s={s} />
            ))}
          </div>
        )}
        {skills.length > 0 && (
          <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className="hint">
              {activeGoal ? `Focus: ${skillLabel(String(activeGoal.target.skill_id ?? ""))}` : "Set a focus"}
            </span>
            <select
              className="chip"
              aria-label="Skill to focus on"
              disabled={busy}
              value={String(activeGoal?.target.skill_id ?? "")}
              onChange={(e) => {
                const sid = e.target.value;
                if (sid) void setFocus(sid, skillLabel(sid));
              }}
            >
              <option value="">Choose a skill…</option>
              {skills.map((s) => (
                <option key={s.skill_id} value={s.skill_id}>
                  {skillLabel(s.skill_id)}
                </option>
              ))}
            </select>
          </div>
        )}
      </section>

      {/* Dates that reshape the plan. Deliberately not a calendar view: only
          facts the planner acts on (see server baseline.plan_phase). */}
      <ComingUp events={model.events ?? []} busy={busy} onAdd={addEvent} onDrop={dropEvent} />

      {/* The "why": weak skills + the likely root cause the diagnosis engine
          inferred (computed server-side; this is the first surface to show it). */}
      {diagnosis && diagnosis.findings.length > 0 && (
        <section className="feed-section">
          <div className="feed-section-head">
            <h2>What to work on</h2>
            <span className="hint">likely reasons behind your weak spots</span>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {diagnosis.findings.map((f) => (
              <div key={f.id} className="panel" style={{ display: "grid", gap: 4 }}>
                <strong>{f.summary}</strong>
                {f.causes.length > 0 && (
                  <span className="hint">Likely cause: {f.causes[0].evidence}</span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {openRecs.length > 0 && (
        <section className="feed-section">
          <div className="feed-section-head">
            <h2>Suggested practice</h2>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {openRecs.map((r) => (
              <div key={r.id} style={{ display: "grid", gap: 4 }}>
                <span style={{ fontSize: "0.9rem", fontWeight: 600 }}>{r.title}</span>
                <span className="hint">{r.reason}</span>
                <div style={{ display: "flex", gap: 8 }}>
                  {/* The whole point of a recommendation: being able to start it.
                      Only offered when the ref actually resolves to a screen — a
                      button that did nothing would be worse than no button. */}
                  {onLaunchRef && canLaunchRef(r.ref) && (
                    <button
                      className="chip"
                      disabled={busy}
                      onClick={() => onLaunchRef(r.ref, r.title)}
                    >
                      Start
                    </button>
                  )}
                  <button className="chip" disabled={busy} onClick={() => void actOnRec(r.id, "done")}>
                    Done
                  </button>
                  <button
                    className="chip"
                    disabled={busy}
                    style={{ opacity: 0.7 }}
                    onClick={() => void actOnRec(r.id, "dismissed")}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {kinds.map((kind) => (
        <section className="feed-section" key={kind}>
          <div className="feed-section-head">
            <h2>{KIND_TITLES[kind]}</h2>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {hypotheses
              .filter((h) => h.kind === kind)
              .sort((a, b) => b.confidence - a.confidence)
              .map((h) => (
                <div key={h.id} style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
                  <span style={{ fontSize: "0.9rem", flex: 1 }}>{h.statement}</span>
                  <span className="chip" style={{ flexShrink: 0 }}>
                    {Math.round(h.confidence * 100)}%
                  </span>
                </div>
              ))}
          </div>
        </section>
      ))}

      {unknowns.length > 0 && (
        <section className="feed-section">
          <div className="feed-section-head">
            <h2>What I can&apos;t see yet</h2>
          </div>
          <div style={{ display: "grid", gap: 6 }}>
            {unknowns.map((u) => (
              <p key={u.skill_id} className="hint" style={{ margin: 0 }}>
                <strong>{u.name}</strong> — needs{" "}
                {u.needs.map((n) => NEED_LABELS[n] ?? n).join(" or ")}
              </p>
            ))}
          </div>
        </section>
      )}

      {/* One trial at a time, but the queue means a student who sticks with it
          accumulates a few answers about how THEY learn. Retired trials stay
          listed so that history is visible; none of these rows ever shows a
          result — see student/experiments.ts. */}
      {experiments.length > 0 && (
        <section className="feed-section">
          <div className="feed-section-head">
            <h2>Your experiments</h2>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {experiments.map((e) => (
              <p key={e.id} className="hint" style={{ margin: 0 }}>
                <strong>{e.running === false ? "Finished" : "Running"}</strong> — testing{" "}
                {experimentQuestion(e)}. {experimentProgress(e)}
              </p>
            ))}
            <p className="hint" style={{ margin: 0 }}>
              {EXPERIMENT_CADENCE_NOTE}
            </p>
          </div>
        </section>
      )}
    </div>
  );
}
