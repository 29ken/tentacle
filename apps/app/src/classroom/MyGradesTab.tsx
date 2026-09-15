/**
 * The student's own record in a class — their half of the gradebook.
 *
 * The teacher's grid is theirs alone (a student has no business reading the
 * class's marks), but until this existed a student could see a chip on each card
 * and nothing else: no way to look at their term, spot the two things they never
 * turned in, or watch a score climb. That's the half of the feedback loop that
 * belongs to the person doing the work.
 *
 * Deliberately no class average and no ranking — this is an arc, not a standing.
 */
import { community, type MyGradeRow, type MyGrades } from "../api/community.ts";
import { useTf } from "../i18n.ts";
import { useCachedResource } from "../state/resourceCache.ts";
import { OfflineEmptyNote, SavedCopyNote, myGradesKey, useSavedCopy } from "./shared.tsx";

/** What the row's number means, in the one word the student needs. A turned-in
 *  take with no mark yet is NOT the same as work that was never handed in, and
 *  conflating them is what makes a gradebook feel like it's lying to you. The
 *  one label with a number in it is filled through the caller's tf: built here
 *  it would be a string the translator can never match. */
function standing(
  r: MyGradeRow,
  tf: ReturnType<typeof useTf>,
): { label: string; tone: "good" | "warn" | "bad" | "plain" } {
  if (r.score != null) return { label: String(Math.round(r.score)), tone: "good" };
  if (r.submitted) return { label: "Waiting to be marked", tone: "plain" };
  if (r.done) return { label: "Done", tone: "good" };
  if (r.due_state === "overdue") return { label: "Missing", tone: "bad" };
  if (r.attempts > 0) return { label: tf("Practised {n}×", { n: r.attempts }), tone: "warn" };
  return { label: "Not started", tone: "plain" };
}

export function MyGradesTab({ token, classId }: { token: string; classId: number }) {
  // Durable: this is the student's own record — what they owe and what they've
  // been marked. It's the page you'd most want in a practice room with no signal.
  const record = useCachedResource<MyGrades>(
    myGradesKey(classId),
    () => community.myGrades(token, classId),
    { persist: true },
  );
  const mine = record.data;
  const savedCopy = useSavedCopy(record.error, mine !== undefined);
  const tf = useTf();

  if (!mine) {
    return (
      <div className="panel">
        {record.error ? (
          <OfflineEmptyNote what={tf("your work in this class", {})} />
        ) : (
          <p className="hint" style={{ margin: 0 }}>
            Loading…
          </p>
        )}
      </div>
    );
  }
  if (mine.assignments.length === 0) {
    return (
      <div className="panel">
        <p className="hint" style={{ margin: 0 }}>
          No classwork yet — nothing to show here.
        </p>
      </div>
    );
  }

  const { counts } = mine;
  return (
    <>
      <div className="panel">
        <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
          <strong>Your work</strong>
          <span className="hint" style={{ margin: 0 }}>
            {tf("{n} of {total} turned in", { n: counts.turned_in, total: counts.assignments })}
            {mine.average != null && (
              <>
                {" · "}
                {tf("average {n}", { n: Math.round(mine.average) })}
              </>
            )}
          </span>
        </div>
        {(counts.overdue > 0 || counts.awaiting_mark > 0) && (
          <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: "wrap" }}>
            {counts.overdue > 0 && (
              <span className="chip chip-missing">
                {counts.overdue} overdue
              </span>
            )}
            {counts.awaiting_mark > 0 && (
              <span className="chip">{counts.awaiting_mark} waiting to be marked</span>
            )}
          </div>
        )}
      </div>

      <div className="panel">
        {mine.assignments.map((r) => {
          const s = standing(r, tf);
          return (
            <div
              key={r.id}
              className="row"
              style={{ gap: 8, alignItems: "center", padding: "6px 0" }}
            >
              <span className="post-names" style={{ flex: 1, minWidth: 0 }}>
                <span className="post-display" translate="no">
                  {r.title}
                </span>
                <span className="post-handle mono">
                  {/* Joined into one text node, so every part is translated here
                      rather than left for a matcher that only sees the whole. */}
                  {[
                    r.due_at ? tf("Due {date}", { date: r.due_at }) : null,
                    r.late ? tf("turned in late", {}) : null,
                    // Say when a mark was set by a person, and what the engine
                    // had given — a number that moved should never be a mystery.
                    r.overridden && r.engine_score != null
                      ? tf("marked by your teacher · engine gave {n}", { n: Math.round(r.engine_score) })
                      : null,
                    r.comments_from_others > 0 ? tf("new feedback", {}) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <span
                className={`chip${s.tone === "bad" ? " chip-missing" : ""}`}
                style={
                  s.tone === "good" && r.score != null
                    ? {
                        background: "var(--accent-community)",
                        color: "var(--on-accent-community)",
                        borderColor: "transparent",
                      }
                    : s.tone === "warn"
                      ? { background: "var(--grade-yellow-container)", borderColor: "transparent" }
                      : undefined
                }
              >
                {s.label}
              </span>
            </div>
          );
        })}
        <SavedCopyNote updatedAt={record.updatedAt} stale={savedCopy} />
      </div>
    </>
  );
}
