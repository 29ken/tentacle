/**
 * The Grades tab — the teacher's gradebook, like Google Classroom's: one row
 * per student, one column per assignment, the cell is the best TURNED-IN score
 * (a checkbox assignment's cell is its tick). Practice that was never turned in
 * shows as attempt counts, never as a grade. The matrix scrolls sideways inside
 * its panel; the student column stays put.
 */
import { community, type ClassGrades, type GradebookCell } from "../api/community.ts";
import { useLocale, useTf } from "../i18n.ts";
import { useCachedResource } from "../state/resourceCache.ts";
import { fileStem, shareOrSaveFile } from "../ui/share.ts";
import { gradebookCsv } from "./gradebookCsv.ts";
import {
  ClassAvatar,
  OfflineEmptyNote,
  SavedCopyNote,
  classGradesKey,
  useSavedCopy,
} from "./shared.tsx";

export function GradesTab({
  token,
  classId,
  className,
}: {
  token: string;
  classId: number;
  /** For the export's filename; the tab itself never shows it. */
  className?: string;
}) {
  // Durable: a teacher looking up where a student stands, in a rehearsal room with
  // no signal, should get the marks they had rather than an error.
  const grades = useCachedResource<ClassGrades>(
    classGradesKey(classId),
    () => community.classGrades(token, classId),
    { persist: true },
  );
  const book = grades.data;
  const savedCopy = useSavedCopy(grades.error, book !== undefined);
  const tf = useTf();
  const locale = useLocale((s) => s.locale);

  if (!book) {
    return (
      <div className="panel">
        {grades.error ? (
          <OfflineEmptyNote what={tf("this gradebook", {})} />
        ) : (
          <p className="hint" style={{ margin: 0 }}>
            Loading…
          </p>
        )}
      </div>
    );
  }
  if (book.students.length === 0 || book.assignments.length === 0) {
    return (
      <div className="panel">
        <p className="hint" style={{ margin: 0 }}>
          {book.students.length === 0
            ? "No students yet — the gradebook fills in as they join."
            : "No classwork yet — grades appear once you post an assignment."}
        </p>
      </div>
    );
  }

  // In a matrix header the date is what sets the column's width, so it goes in
  // short ("Aug 4") and the full one stays on the header's tooltip. Elsewhere in
  // the class there's room to print the ISO date in full. Spelled by the locale,
  // not an English month table: a string built here is final text the translator
  // never sees, so "Aug 4" stayed "Aug 4" in a Korean gradebook.
  const shortDue = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    if (!y || !m || !d) return iso;
    return new Date(y, m - 1, d).toLocaleDateString(locale, { month: "short", day: "numeric" });
  };

  const cellText = (cell: GradebookCell, requiresRecording: boolean) => {
    if (cell.score != null) return String(Math.round(cell.score));
    // Turned in, not yet marked. Without this the cell fell through to the
    // attempts branch and read "1×", which the legend below defines as a practice
    // run that was NOT handed in — so a student who turned their recital piece in
    // and was waiting on a grade appeared, to their teacher and in the CSV that
    // goes to the district gradebook, not to have handed anything in at all.
    if (cell.submitted) return requiresRecording ? "⤴" : "✓";
    if (!requiresRecording) return cell.done ? "✓" : "—";
    // Practising but nothing turned in: show the tries, not a grade.
    return cell.attempts > 0 ? `${cell.attempts}×` : "—";
  };

  const exportCsv = () => {
    const today = new Date().toISOString().slice(0, 10);
    void shareOrSaveFile(
      new File([gradebookCsv(book)], `${fileStem(className, "class")}_grades_${today}.csv`, {
        type: "text/csv",
      }),
    );
  };

  return (
    <div className="panel">
      {/* The way out to the district gradebook — teachers otherwise re-type
          every number by hand. */}
      <div className="row">
        <strong>Gradebook</strong>
        <button className="text-btn" onClick={exportCsv}>
          Export CSV
        </button>
      </div>
      {/* Only a column or two fit on a phone, and a touch scroller shows no bar
          until it moves — so say that the rest is off to the right. */}
      {book.assignments.length > 1 && (
        <p className="hint gradebook-swipe">Swipe the table sideways for the rest of the classwork.</p>
      )}
      <div className="gradebook-scroll">
        <table className="gradebook">
          <thead>
            <tr>
              <th className="gradebook-student" scope="col">
                Student
              </th>
              {book.assignments.map((a) => (
                <th
                  key={a.id}
                  scope="col"
                  translate="no"
                  title={a.due_at ? tf("{title} · due {date}", { title: a.title, date: a.due_at }) : a.title}
                >
                  <span className="gradebook-assignment" translate="no">
                    {a.title}
                  </span>
                  {a.due_at && <span className="hint gradebook-due">Due {shortDue(a.due_at)}</span>}
                </th>
              ))}
            </tr>
            <tr className="gradebook-averages">
              <th className="gradebook-student" scope="row">
                Class average
              </th>
              {book.assignments.map((a) => (
                <td key={a.id} className="mono">
                  {a.average != null ? Math.round(a.average) : "—"}
                </td>
              ))}
            </tr>
          </thead>
          <tbody>
            {book.students.map((s) => (
              <tr key={s.user.username}>
                <th
                  className="gradebook-student"
                  scope="row"
                  translate="no"
                  title={s.user.display_name}
                >
                  <span className="gradebook-name">
                    <ClassAvatar name={s.user.display_name} size={24} url={s.user.avatar} />
                    <span className="gradebook-name-text">
                      {/* Held inside the pinned column — a long name used to run
                          straight across the grades beside it, and floated on
                          top of them once the matrix was scrolled. */}
                      <span className="post-display gradebook-name-line" translate="no">
                        {s.user.display_name}
                      </span>
                      {s.average != null && (
                        <span className="hint gradebook-due">avg {Math.round(s.average)}</span>
                      )}
                    </span>
                  </span>
                </th>
                {s.cells.map((cell, i) => {
                  const col = book.assignments[i];
                  return (
                    <td
                      key={cell.assignment_id}
                      className={["mono", cell.score != null ? "gradebook-graded" : ""].join(" ")}
                      // Spelled out for a screen reader, since the marks the
                      // glyphs carry (hand-marked, late) are the ones that most
                      // need explaining.
                      title={[
                        cell.overridden && cell.engine_score != null
                          ? tf("Marked by hand — the engine gave {n}", { n: Math.round(cell.engine_score) })
                          : null,
                        cell.late ? tf("Turned in late", {}) : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    >
                      {cellText(cell, col?.requires_recording ?? true)}
                      {/* A hand-marked grade never passes itself off as the
                          engine's, and late work is visible in the book. */}
                      {cell.overridden && (
                        <span className="gradebook-mark" aria-label="Marked by hand">
                          ✎
                        </span>
                      )}
                      {cell.late && (
                        <span className="gradebook-mark" aria-label="Late">
                          !
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint" style={{ margin: "8px 0 0" }}>
        A number is the student's best turned-in take. ⤴ means turned in and
        waiting on your grade. “n×” counts practice runs that weren't turned in; ✓
        is a ticked-off checklist assignment. ✎ marks a grade you set by hand, !
        one turned in after the due date.
      </p>
      <SavedCopyNote updatedAt={grades.updatedAt} stale={savedCopy} />
    </div>
  );
}
