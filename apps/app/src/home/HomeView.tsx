import { useEffect, useState, type ReactNode } from "react";
import { type LibraryScore } from "../api/client.ts";
import { stepTitle, usePracticeSet, type StepKind } from "../state/usePracticeSet.ts";
import { useDailyProgress } from "../state/useDailyProgress.ts";
import { community, type Post } from "../api/community.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { groupByPiece, type PieceGroup, type SheetMap } from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { HomeWidgets } from "../quests/QuestsView.tsx";
import { Logo } from "../ui/Logo.tsx";
import { scoreBand } from "../community/share.ts";
import { timeAgo } from "../community/timeago.ts";
import {
  BellIcon,
  CheckIcon,
  GearIcon,
  MetronomeIcon,
  PlayIcon,
  TargetIcon,
  TuneIcon,
  TuningForkIcon,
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
  /** Resume an own-upload piece from its client-stored MusicXML. */
  onResumePiece: (xml: string, title: string) => void;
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

/** MusicXML kept client-side for this piece (own uploads), so it can be reopened
 *  directly in the play session. Returns null when the sheet was never stored or
 *  has been evicted from the bounded sheet store. */
function storedSheetXml(group: PieceGroup, sheets: SheetMap): string | null {
  for (const r of group.runs) {
    const key = r.detail?.sheetKey;
    const xml = key ? sheets[key]?.xml : undefined;
    if (xml) return xml;
  }
  return null;
}

/**
 * Home — the app's landing feed (Instagram / Tonic style): a streak + quests
 * hero, a daily-scales prompt, a peek at the community, and a "resume a piece"
 * rail (or, for new players with no history, a prompt to play something).
 * Tuner / Metronome / Settings live as small buttons in the top-right corner,
 * persistent across the app.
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
  onResumePiece,
  onOpenPracticeSet,
}: HomeViewProps) {
  const runs = useHistory((s) => s.runs);
  const sheets = useHistory((s) => s.sheets);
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

      <CommunityPeek onOpenCommunity={onOpenCommunity} />

      <ResumePiece
        groups={recent}
        onOpenKaraoke={onOpenKaraoke}
        onResume={(g) => {
          const score = libraryScoreFromGroup(g);
          if (score) return onPlayScore(score, "live");
          if (g.key.startsWith("scale:")) return onOpenScales();
          const xml = storedSheetXml(g, sheets);
          if (xml) return onResumePiece(xml, g.title);
          return onOpenKaraoke();
        }}
      />
    </div>
  );
}

const STEP_ICON: Record<StepKind, ReactNode> = {
  tuning: <TuningForkIcon />,
  warmup: <TuneIcon />,
  scales: <TargetIcon />,
  piece: <PlayIcon />,
};
const STEP_HUE: Record<StepKind, string> = {
  tuning: "violet",
  warmup: "green",
  scales: "pink",
  piece: "blue",
};

/**
 * Home preview of the daily routine. Mirrors the other feed sections (Community,
 * Resume a piece): an <h2> + text action sit above in a .feed-section-head, and
 * the activities live in one bordered box below that is a single tap target —
 * pressing the box (or "Open") opens the full practice-set screen. A reminder
 * line nudges the player to finish the set, and each step shows a check once
 * it's done for the day.
 */
function DailyPracticeSetPreview({ onOpen }: { onOpen: () => void }) {
  const steps = usePracticeSet((s) => s.steps);
  const done = useDailyProgress((s) => s.done);
  const refresh = useDailyProgress((s) => s.refresh);
  // Re-sync today's checks whenever the home feed mounts (catches an overnight
  // roll-over so yesterday's completions don't linger).
  useEffect(() => refresh(), [refresh]);

  const completed = steps.filter((s) => done.includes(s.id)).length;
  const allDone = steps.length > 0 && completed >= steps.length;
  const reminder = allDone
    ? "All done for today — nice work! 🎉"
    : completed === 0
      ? "Take a few minutes to finish today's practice set 💪"
      : `${completed} of ${steps.length} done — finish today's set 💪`;

  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Daily practice set</h2>
        <button className="text-btn" onClick={onOpen}>
          Open
        </button>
      </div>
      <p className={`practice-reminder${allDone ? " all-done" : ""}`}>{reminder}</p>
      <button className="practice-box" onClick={onOpen} aria-label="Open daily practice set">
        <ol className="practice-list">
          {steps.map((step, i) => {
            const isDone = done.includes(step.id);
            return (
              <li key={step.id} className={isDone ? "done" : ""}>
                <span className="practice-row preview">
                  <span className="practice-row-no mono">{i + 1}</span>
                  <span className={`practice-row-icon hue-${STEP_HUE[step.kind]}`} aria-hidden="true">
                    {STEP_ICON[step.kind]}
                  </span>
                  <span className="practice-row-text">
                    <span className="practice-row-title">{stepTitle(step)}</span>
                    {step.kind === "piece" && step.pieceTitle && stepTitle(step) !== step.pieceTitle && (
                      <span className="practice-row-sub">{step.pieceTitle}</span>
                    )}
                  </span>
                  <span className="practice-row-check" aria-label={isDone ? "Completed today" : undefined}>
                    {isDone && <CheckIcon />}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      </button>
    </section>
  );
}

/**
 * "Resume a piece" — a rail of the player's recent pieces, tapped to jump back
 * into them. New players with no history instead see a prompt to start playing,
 * which sends them to the Karaoke screen ("Let's play something").
 */
function ResumePiece({
  groups,
  onResume,
  onOpenKaraoke,
}: {
  groups: PieceGroup[];
  onResume: (group: PieceGroup) => void;
  onOpenKaraoke: () => void;
}) {
  return (
    <section className="feed-section">
      <div className="feed-section-head">
        <h2>Resume a piece</h2>
        {groups.length > 0 && (
          <button className="text-btn" onClick={onOpenKaraoke}>
            Find more
          </button>
        )}
      </div>
      {groups.length === 0 ? (
        <div className="panel feed-empty">
          <p className="hint" style={{ margin: 0 }}>
            Nothing to resume yet — start by playing something.
          </p>
          <button className="primary" onClick={onOpenKaraoke}>
            Let's play something
          </button>
        </div>
      ) : (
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
      )}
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
                {p.author.avatar ? (
                  <img src={p.author.avatar} alt="" className="avatar-img" />
                ) : (
                  (p.author.display_name.trim()[0] ?? "?").toUpperCase()
                )}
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
