import { useEffect, useState, type ReactNode } from "react";
import { api, type LibraryScore } from "../api/client.ts";
import { usePracticeSet, type StepKind } from "../state/usePracticeSet.ts";
import { community, type Post } from "../api/community.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { groupByPiece, type PieceGroup } from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { HomeWidgets } from "../quests/QuestsView.tsx";
import { Logo } from "../ui/Logo.tsx";
import { scoreBand } from "../community/share.ts";
import { timeAgo } from "../community/timeago.ts";
import {
  BellIcon,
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
  onOpenNotifications: () => void;
  onOpenSettings: () => void;
  onOpenScales: () => void;
  onOpenAccount: () => void;
  /** Open the Welcome (join/sign-in) screen from the signed-out widget CTA. */
  onSignIn: () => void;
  onOpenCommunity: () => void;
  onOpenKaraoke: () => void;
  /** Resume / launch a library piece in the play-along session. */
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
  /** Open the full daily practice-set screen (start / edit / record). */
  onOpenPracticeSet: () => void;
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
  onOpenNotifications,
  onOpenSettings,
  onOpenScales,
  onOpenAccount,
  onSignIn,
  onOpenCommunity,
  onOpenKaraoke,
  onPlayScore,
  onOpenPracticeSet,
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
        <button
          className="corner-btn"
          data-tour="notifications"
          aria-label="Notifications"
          title="Notifications"
          onClick={onOpenNotifications}
        >
          <BellIcon />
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
        <HomeWidgets onOpen={onOpenAccount} onSignIn={onSignIn} />
      </div>

      <DailyPracticeSetPreview onOpen={onOpenPracticeSet} />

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
 * Home preview of the daily routine: one bordered box whose heading row lives
 * inside the button so the whole preview is a single tap target. Lists the
 * activities as divided rows; pressing it opens the full practice-set screen.
 */
function DailyPracticeSetPreview({ onOpen }: { onOpen: () => void }) {
  const steps = usePracticeSet((s) => s.steps);
  return (
    <section className="feed-section">
      <button className="practice-box" onClick={onOpen} aria-label="Open daily practice set">
        <div className="practice-box-head">
          <h2>Daily practice set</h2>
          <span className="practice-open-hint" aria-hidden="true">
            <ChevronRightIcon />
          </span>
        </div>
        <ol className="practice-list">
          {steps.map((step, i) => (
            <li key={step.id}>
              <span className="practice-row preview">
                <span className="practice-row-no mono">{i + 1}</span>
                <span className={`practice-row-icon hue-${STEP_HUE[step.kind]}`} aria-hidden="true">
                  {STEP_ICON[step.kind]}
                </span>
                <span className="practice-row-text">
                  <span className="practice-row-title">{step.label}</span>
                  {step.kind === "piece" && step.pieceTitle && (
                    <span className="practice-row-sub">{step.pieceTitle}</span>
                  )}
                </span>
                <span className="practice-row-go" aria-hidden="true">
                  <ChevronRightIcon />
                </span>
              </span>
            </li>
          ))}
        </ol>
      </button>
    </section>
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
