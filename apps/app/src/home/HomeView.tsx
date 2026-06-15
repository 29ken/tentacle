import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type LibraryScore } from "../api/client.ts";
import {
  STEP_PRESETS,
  usePracticeSet,
  type PracticeStep,
  type StepKind,
} from "../state/usePracticeSet.ts";
import { community, type Post } from "../api/community.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { groupByPiece, type PieceGroup } from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { HomeWidgets } from "../quests/QuestsView.tsx";
import { Logo } from "../ui/Logo.tsx";
import { scoreBand } from "../community/share.ts";
import { timeAgo } from "../community/timeago.ts";
import {
  ChevronRightIcon,
  GearIcon,
  MetronomeIcon,
  PlayIcon,
  TargetIcon,
  TuneIcon,
} from "../ui/icons.tsx";

interface HomeViewProps {
  onOpenTuner: () => void;
  onOpenMetronome: () => void;
  onOpenSettings: () => void;
  onOpenScales: () => void;
  onOpenAccount: () => void;
  onOpenCommunity: () => void;
  onOpenKaraoke: () => void;
  /** Resume / launch a library piece in the play-along session. */
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
  /** Start a step of the daily practice set (warm-up / scales / own piece). */
  onStartStep: (step: PracticeStep) => void;
}

/** Rebuild the minimal LibraryScore a play session needs from a history group.
 *  Returns null for own uploads / built-ins / scales (no resumable library id). */
function libraryScoreFromGroup(group: PieceGroup): LibraryScore | null {
  const idx = group.key.indexOf(":");
  if (idx < 0) return null;
  const source = group.key.slice(0, idx);
  const ext_id = group.key.slice(idx + 1);
  if (source === "own" || source === "builtin" || source === "scale") return null;
  const withSheet = group.runs.find((r) => r.detail?.sheetUrl);
  if (!withSheet?.detail?.sheetUrl) return null;
  return {
    uid: group.key,
    source,
    ext_id,
    title: group.title,
    musicxml_url: withSheet.detail.sheetUrl,
    kind: "musicxml",
  };
}

/**
 * Home — the app's landing feed (Instagram / Tonic style): a streak + quests
 * hero, a daily-scales prompt, a "continue practicing" rail, a peek at the
 * community, and a recommended-pieces spotlight. Tuner / Metronome / Settings
 * live as small buttons in the top-right corner, persistent across the app.
 */
export function HomeView({
  onOpenTuner,
  onOpenMetronome,
  onOpenSettings,
  onOpenScales,
  onOpenAccount,
  onOpenCommunity,
  onOpenKaraoke,
  onPlayScore,
  onStartStep,
}: HomeViewProps) {
  const runs = useHistory((s) => s.runs);
  const recent = groupByPiece(runs).slice(0, 8);

  return (
    <div className="home-feed">
      <div className="home-toolbar">
        <button className="corner-btn" data-tour="tuner" aria-label="Tuner" title="Tuner" onClick={onOpenTuner}>
          <TuneIcon />
        </button>
        <button
          className="corner-btn"
          data-tour="metronome"
          aria-label="Metronome"
          title="Metronome"
          onClick={onOpenMetronome}
        >
          <MetronomeIcon />
        </button>
        <button className="corner-btn" data-tour="settings" aria-label="Settings" onClick={onOpenSettings}>
          <GearIcon />
        </button>
      </div>

      <header className="home-hero">
        <Logo size={40} className="hero-logo" />
        <h1 className="brand">
          Tentacle<span className="brand-dot">.</span>
        </h1>
        <p className="brand-sub">Strings karaoke · your practice companion</p>
      </header>

      <div data-tour="widgets">
        <HomeWidgets onOpen={onOpenAccount} />
      </div>

      <DailyPracticeSet onStartStep={onStartStep} onOpenScales={onOpenScales} />

      {recent.length > 0 && (
        <ContinueRow
          groups={recent}
          onResume={(g) => {
            const score = libraryScoreFromGroup(g);
            if (score) return onPlayScore(score, "live");
            if (g.key.startsWith("scale:")) return onOpenScales();
            return onOpenKaraoke();
          }}
        />
      )}

      <CommunityPeek onOpenCommunity={onOpenCommunity} />

      <Spotlight onPlay={(s) => onPlayScore(s, "live")} onOpenKaraoke={onOpenKaraoke} />
    </div>
  );
}

const STEP_ICON: Record<StepKind, ReactNode> = {
  warmup: <TuneIcon />,
  scales: <TargetIcon />,
  piece: <PlayIcon />,
};
const STEP_HUE: Record<StepKind, string> = { warmup: "green", scales: "pink", piece: "blue" };

/**
 * The daily practice routine — an ordered, editable set of steps shown on the home
 * feed. Tap a step to start it; an "Edit" mode lets the player reorder/add/remove
 * steps and attach their own MusicXML to a piece step.
 */
function DailyPracticeSet({
  onStartStep,
  onOpenScales,
}: {
  onStartStep: (step: PracticeStep) => void;
  onOpenScales: () => void;
}) {
  const steps = usePracticeSet((s) => s.steps);
  const [editing, setEditing] = useState(false);

  return (
    <section className="feed-section practice-set">
      <div className="feed-section-head">
        <h2>Daily practice set</h2>
        <button className="text-btn" onClick={() => setEditing((e) => !e)}>
          {editing ? "Done" : "Edit"}
        </button>
      </div>
      <ol className="practice-steps">
        {steps.map((step, i) =>
          editing ? (
            <EditStepRow key={step.id} step={step} index={i} count={steps.length} />
          ) : (
            <StepRow
              key={step.id}
              step={step}
              index={i}
              onStart={() => (step.kind === "scales" ? onOpenScales() : onStartStep(step))}
            />
          ),
        )}
      </ol>
      {editing && <EditControls />}
    </section>
  );
}

function StepRow({ step, index, onStart }: { step: PracticeStep; index: number; onStart: () => void }) {
  const needsPiece = step.kind === "piece" && !step.pieceXml;
  const sub =
    step.kind === "warmup"
      ? "Clean, even tone on open strings"
      : step.kind === "scales"
        ? "Graded scales & arpeggios"
        : needsPiece
          ? "Tap Edit to add your MusicXML"
          : (step.pieceTitle ?? "Your piece");
  return (
    <li>
      <button
        className={`practice-step hue-${STEP_HUE[step.kind]}`}
        onClick={onStart}
        disabled={needsPiece}
      >
        <span className="practice-step-no mono">{index + 1}</span>
        <span className="card-icon" aria-hidden="true">
          {STEP_ICON[step.kind]}
        </span>
        <span className="card-titles">
          <span className="card-title">{step.label}</span>
          <span className="card-sub">{sub}</span>
        </span>
        {!needsPiece && (
          <span className="card-chevron" aria-hidden="true">
            <ChevronRightIcon />
          </span>
        )}
      </button>
    </li>
  );
}

function EditStepRow({ step, index, count }: { step: PracticeStep; index: number; count: number }) {
  const { moveStep, removeStep, renameStep, setPiece } = usePracticeSet.getState();
  const fileRef = useRef<HTMLInputElement>(null);

  const onFile = async (file: File) => {
    // Practice-set pieces store the raw MusicXML text (so they persist); use an
    // uncompressed .musicxml/.xml. The text is parsed/validated when you play it.
    const xml = await file.text();
    const title = file.name.replace(/\.[^.]+$/, "");
    setPiece(step.id, xml, title);
  };

  return (
    <li className="practice-step-edit">
      <input
        type="text"
        className="practice-step-name"
        value={step.label}
        onChange={(e) => renameStep(step.id, e.target.value)}
        aria-label="Step name"
      />
      <div className="practice-step-tools">
        <button className="zoom-btn" disabled={index === 0} onClick={() => moveStep(step.id, -1)} aria-label="Move up">
          ↑
        </button>
        <button
          className="zoom-btn"
          disabled={index === count - 1}
          onClick={() => moveStep(step.id, 1)}
          aria-label="Move down"
        >
          ↓
        </button>
        {step.kind === "piece" && (
          <>
            <input
              ref={fileRef}
              type="file"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onFile(f);
                e.target.value = "";
              }}
            />
            <button className="zoom-btn" onClick={() => fileRef.current?.click()} title="Add / replace MusicXML">
              {step.pieceXml ? "♪✓" : "♪+"}
            </button>
          </>
        )}
        <button className="zoom-btn" disabled={count <= 1} onClick={() => removeStep(step.id)} aria-label="Remove">
          ×
        </button>
      </div>
    </li>
  );
}

function EditControls() {
  const { addStep, resetToDefault } = usePracticeSet.getState();
  return (
    <div className="practice-add">
      <span className="hint">Add a step:</span>
      {STEP_PRESETS.map((p) => (
        <button key={p.kind} className="tonal" onClick={() => addStep(p.kind)}>
          + {p.label}
        </button>
      ))}
      <button className="text-btn" onClick={resetToDefault}>
        Reset to default
      </button>
    </div>
  );
}

function ContinueRow({
  groups,
  onResume,
}: {
  groups: PieceGroup[];
  onResume: (group: PieceGroup) => void;
}) {
  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Continue practicing</h2>
      </div>
      <div className="feed-rail">
        {groups.map((g) => (
          <button key={g.key} className="continue-card" onClick={() => onResume(g)}>
            <span className={`chip grade-${scoreBand(g.best)}`}>{Math.round(g.best)}</span>
            <span className="continue-title">{g.title}</span>
            <span className="continue-sub">
              {g.runs.length} run{g.runs.length === 1 ? "" : "s"}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function CommunityPeek({ onOpenCommunity }: { onOpenCommunity: () => void }) {
  const [posts, setPosts] = useState<Post[] | null>(null);

  useEffect(() => {
    let live = true;
    community
      .recentPosts(null)
      .then((r) => live && setPosts(r.posts.slice(0, 3)))
      .catch(() => live && setPosts([]));
    return () => {
      live = false;
    };
  }, []);

  if (posts && posts.length === 0) return null; // server down / nothing to show

  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Community activity</h2>
        <button className="text-btn" onClick={onOpenCommunity}>
          See all
        </button>
      </div>
      {posts == null ? (
        <p className="hint" style={{ margin: 0 }}>
          Loading…
        </p>
      ) : (
        <div className="panel feed-community">
          {posts.map((p) => (
            <button key={p.id} className="feed-post" onClick={onOpenCommunity}>
              <span className="avatar" aria-hidden="true">
                {(p.author.display_name.trim()[0] ?? "?").toUpperCase()}
              </span>
              <span className="feed-post-body">
                <span className="feed-post-top">
                  <strong>{p.author.display_name}</strong>
                  <span className="post-handle mono">· {timeAgo(p.created_at)}</span>
                </span>
                <span className="feed-post-text">
                  {p.caption || (p.piece_title ? `practiced ${p.piece_title}` : "shared a run")}
                </span>
              </span>
              {p.score != null && (
                <span className={`chip grade-${scoreBand(p.score)}`}>{Math.round(p.score)}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function Spotlight({
  onPlay,
  onOpenKaraoke,
}: {
  onPlay: (score: LibraryScore) => void;
  onOpenKaraoke: () => void;
}) {
  const [picks, setPicks] = useState<LibraryScore[] | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    api
      .searchLibrary("", 1, 6, undefined, "relevance", { instrument: "Violin", solo: true, format: "musicxml" }, ac.signal)
      .then((r) => setPicks(r.results.slice(0, 6)))
      .catch(() => {
        if (!ac.signal.aborted) setPicks([]);
      });
    return () => ac.abort();
  }, []);

  if (picks && picks.length === 0) return null;

  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Recommended for you</h2>
        <button className="text-btn" onClick={onOpenKaraoke}>
          Find more
        </button>
      </div>
      {picks == null ? (
        <p className="hint" style={{ margin: 0 }}>
          Loading…
        </p>
      ) : (
        <div className="feed-rail">
          {picks.map((s) => (
            <button key={s.uid} className="spotlight-card" onClick={() => onPlay(s)}>
              <span className="spotlight-art" aria-hidden="true">
                <PlayIcon />
              </span>
              <span className="spotlight-title">{s.title}</span>
              {s.composer && <span className="spotlight-sub">{s.composer}</span>}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
