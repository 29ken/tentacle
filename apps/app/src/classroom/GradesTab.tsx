/**
 * The Grades tab — the teacher's gradebook, like Google Classroom's: one row
 * per student, one column per assignment, the cell is the best TURNED-IN score
 * (a checkbox assignment's cell is its tick). Practice that was never turned in
 * shows as attempt counts, never as a grade. The matrix scrolls sideways inside
 * its panel; the student column stays put.
 */
import { useEffect, useState } from "react";
import { community, type ClassGrades, type GradebookCell } from "../api/community.ts";
import { ClassAvatar } from "./shared.tsx";

export function GradesTab({ token, classId }: { token: string; classId: number }) {
  const [book, setBook] = useState<ClassGrades | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    community
      .classGrades(token, classId)
      .then((b) => !cancelled && setBook(b))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [token, classId]);

  if (error || !book) {
    return (
      <div className="panel">
        <p className="hint" style={{ margin: 0 }}>
          {error ?? "Loading…"}
        </p>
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

  const cellText = (cell: GradebookCell, requiresRecording: boolean) => {
    if (cell.score != null) return String(Math.round(cell.score));
    if (!requiresRecording) return cell.done ? "✓" : "—";
    // Practising but nothing turned in: show the tries, not a grade.
    return cell.attempts > 0 ? `${cell.attempts}×` : "—";
  };

  return (
    <div className="panel">
      <div className="gradebook-scroll">
        <table className="gradebook">
          <thead>
            <tr>
              <th className="gradebook-student" scope="col" aria-label="Student" />
              {book.assignments.map((a) => (
                <th key={a.id} scope="col">
                  <span className="gradebook-assignment">{a.title}</span>
                  {a.due_at && <span className="hint gradebook-due">Due {a.due_at}</span>}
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
                <th className="gradebook-student" scope="row">
                  <span className="gradebook-name">
                    <ClassAvatar name={s.user.display_name} size={24} url={s.user.avatar} />
                    <span className="gradebook-name-text">
                      <span className="post-display">{s.user.display_name}</span>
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
                    >
                      {cellText(cell, col?.requires_recording ?? true)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint" style={{ margin: "8px 0 0" }}>
        A number is the student's best turned-in take. “n×” counts practice runs
        that weren't turned in; ✓ is a ticked-off checklist assignment.
      </p>
    </div>
  );
}
