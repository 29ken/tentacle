/**
 * Repertoire — the room made of music instead of minutes.
 *
 * Every other layout here answers "how much have you practised". This one
 * answers "what are you playing", which is the question the player actually
 * has. Nobody took up the violin to accumulate minutes; they took it up to play
 * something. A practice room whose furniture is a clock and five tools quietly
 * argues the opposite every time it opens, and for a certain kind of player
 * that argument is why practice started feeling like admin.
 *
 * So the pieces ARE the page: what you're working on, when you last touched it,
 * how it's been going, and the one bar that keeps letting it down — each a card
 * you tap to pick the piece straight back up. The clock still runs, it just
 * isn't the point, and it says its number once at the bottom.
 */
import { ArrowLeftIcon, PauseIcon, PlayIcon, ScoreIcon, SearchIcon } from "../ui/icons.tsx";
import type { PieceGroup } from "../state/history.ts";
import { stepTitle } from "../state/usePracticeSet.ts";
import { formatSpan } from "../state/studioTime.ts";
import { EmptySet, type StudioLayoutProps } from "./studioParts.tsx";

/** Whole days from an ISO date to now, in the player's own calendar. */
function daysAgo(iso: string, now = new Date()): number {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return 0;
  const a = new Date(then.getFullYear(), then.getMonth(), then.getDate());
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86_400_000));
}

function lastPlayed(d: number): string {
  if (d === 0) return "today";
  if (d === 1) return "yesterday";
  if (d < 14) return `${d} days ago`;
  if (d < 60) return `${Math.round(d / 7)} weeks ago`;
  return `${Math.round(d / 30)} months ago`;
}

/**
 * The score trend as a sparkline — oldest → newest, drawn against this piece's
 * own range rather than 0–100, because the shape of the last few takes is the
 * readable thing at this size and a flat line near the top would hide it.
 */
function Spark({ trend }: { trend: number[] }) {
  if (trend.length < 2) return null;
  const lo = Math.min(...trend);
  const hi = Math.max(...trend);
  const span = hi - lo || 1;
  const pts = trend
    .map((v, i) => {
      const x = (i / (trend.length - 1)) * 100;
      const y = 20 - ((v - lo) / span) * 18 - 1;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const rising = trend[trend.length - 1] >= trend[0];
  return (
    <svg
      className={["rep-spark", rising ? "is-up" : "is-down"].join(" ")}
      viewBox="0 0 100 20"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polyline points={pts} />
    </svg>
  );
}

function PieceCard({ g, onOpen }: { g: PieceGroup; onOpen?: (g: PieceGroup) => void }) {
  const d = daysAgo(g.runs[0]?.date ?? "");
  const stale = d >= 12;
  return (
    <button
      className={["rep-card", stale ? "is-stale" : ""].join(" ")}
      onClick={() => onOpen?.(g)}
      disabled={!onOpen}
    >
      <span className="rep-art" aria-hidden="true">
        <ScoreIcon />
      </span>
      <span className="rep-body">
        <span className="rep-title">{g.title}</span>
        <span className="rep-meta">
          {lastPlayed(d)}
          {g.tempoLadder.length > 0 && ` · up to ${g.tempoLadder[g.tempoLadder.length - 1]} bpm`}
        </span>
        {/* The one honest criticism a piece card can carry, and the most useful
            thing on it: where to point the next ten minutes. */}
        {g.trouble && g.trouble.hits >= 3 && (
          <span className="rep-trouble">bar {g.trouble.measure} keeps slipping</span>
        )}
      </span>
      <span className="rep-right">
        <span className="rep-best">{g.best}</span>
        <Spark trend={g.trend.slice(-8)} />
      </span>
    </button>
  );
}

export function StudioRepertoire(p: StudioLayoutProps) {
  // The set's piece step is repertoire too, and it's the one with a claim on
  // today — so it sits above the shelf rather than being lost inside it.
  const setPiece = p.steps.find((s) => s.kind === "piece" && !p.done.includes(s.id));
  const find = p.tools.find((t) => t.onOpen === "onFindMusic");

  return (
    <div className="studio studio-rep">
      <header className="rep-head">
        <h1 className="rep-h1">Your music</h1>
        <div className="studio-head-actions">
          {!p.onBreak && (
            <button className="studio-break-btn" onClick={p.onBreakStart}>
              <PauseIcon />
              Break
            </button>
          )}
          <button className="studio-leave-btn" onClick={p.onLeave}>
            <ArrowLeftIcon />
            Leave
          </button>
        </div>
      </header>

      <div className="rep-scroll">
        {setPiece && (
          <section className="rep-today">
            <span className="rep-today-label">On today's set</span>
            <button className="rep-today-card" onClick={() => p.onStartStep(setPiece)}>
              <span className="rep-today-title">{stepTitle(setPiece)}</span>
              <span className="rep-today-go">
                <PlayIcon />
                Play
              </span>
            </button>
          </section>
        )}

        <section className="rep-shelf">
          <h2 className="rep-shelf-head">
            {p.pieces.length ? "Pieces you're working on" : "Nothing on the shelf yet"}
          </h2>
          {p.pieces.length ? (
            <div className="rep-grid">
              {p.pieces.map((g) => (
                <PieceCard key={g.key} g={g} onOpen={p.onResumePiece} />
              ))}
            </div>
          ) : (
            <p className="hint rep-empty">
              Play something and it lands here — with how it went, and what to fix next time.
            </p>
          )}
        </section>

        {/* Technique isn't repertoire, so it gets one quiet line rather than a
            shelf of its own competing with the music. */}
        {p.steps.length === 0 && (
          <section className="rep-set-empty">
            <EmptySet onEdit={p.onEditSet} />
          </section>
        )}

        <div className="rep-actions">
          {find && (
            <button className="rep-find" onClick={() => p.onLaunch(find)}>
              <SearchIcon />
              Find something new
            </button>
          )}
          <div className="rep-tools">
            {p.tools
              .filter((t) => t.onOpen !== "onFindMusic")
              .map((t) => (
                <button key={t.label} className="rep-tool" onClick={() => p.onLaunch(t)}>
                  {t.label}
                </button>
              ))}
          </div>
        </div>

        <p className="rep-foot">{formatSpan(p.todayMs)} practised today</p>
      </div>
    </div>
  );
}
