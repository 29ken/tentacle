import { useEffect, useState } from "react";
import { api, type LibraryScore } from "../api/client.ts";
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

      <DailyScalesCard onOpen={onOpenScales} />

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

function DailyScalesCard({ onOpen }: { onOpen: () => void }) {
  return (
    <button className="feed-banner hue-pink" onClick={onOpen}>
      <span className="card-icon" aria-hidden="true">
        <TargetIcon />
      </span>
      <span className="card-titles">
        <span className="card-title">Daily scales</span>
        <span className="card-sub">Warm up with a graded scale — the daily ritual.</span>
      </span>
      <span className="card-chevron" aria-hidden="true">
        <ChevronRightIcon />
      </span>
    </button>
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
