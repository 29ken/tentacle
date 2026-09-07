/**
 * The gradebook as a CSV a teacher can open in Sheets/Excel or re-type from
 * into a district gradebook. Cells mirror the on-screen matrix: a plain score
 * stays a bare number a spreadsheet can sum, while a hand-set or late mark
 * carries its qualifier as text — those cells SHOULD stand out in the export
 * too, rather than passing themselves off as ordinary engine grades.
 */
import type { ClassGrades, GradebookCell } from "../api/community.ts";

/**
 * RFC-4180 field: quoted only when the text needs it, and never a formula.
 *
 * Names and assignment titles are typed by people in the class — a student who
 * calls themselves `=HYPERLINK("https://…"&A2,"grades")` would otherwise have
 * that cell EXECUTE when the teacher opens the export, with every other child's
 * marks in reach. The leading apostrophe is the convention Excel, Numbers and
 * Sheets all read as "this cell is text".
 */
function field(text: string): string {
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function cellText(cell: GradebookCell, requiresRecording: boolean): string {
  if (cell.score != null) {
    const marks = [cell.overridden ? "by hand" : null, cell.late ? "late" : null].filter(Boolean);
    const n = String(Math.round(cell.score));
    return marks.length ? `${n} (${marks.join(", ")})` : n;
  }
  // Turned in, not yet marked — see GradesTab. Spelled out rather than glyphed:
  // this column is read in a spreadsheet, and "1x" there said the student had not
  // handed the work in when they had.
  if (cell.submitted) return "turned in";
  if (!requiresRecording) return cell.done ? "done" : "";
  // Practising but nothing turned in: the tries, never a grade.
  return cell.attempts > 0 ? `${cell.attempts}x` : "";
}

export function gradebookCsv(book: ClassGrades): string {
  const head = [
    "Student",
    // Two students can share a display name; the handle can't collide.
    "Username",
    "Average",
    ...book.assignments.map((a) => (a.due_at ? `${a.title} (due ${a.due_at})` : a.title)),
  ];
  const averages = [
    "Class average",
    "",
    "",
    ...book.assignments.map((a) => (a.average != null ? String(Math.round(a.average)) : "")),
  ];
  const rows = book.students.map((s) => [
    s.user.display_name,
    s.user.username,
    s.average != null ? String(Math.round(s.average)) : "",
    ...s.cells.map((cell, i) => cellText(cell, book.assignments[i]?.requires_recording ?? true)),
  ]);
  // BOM so Excel decodes accented names as UTF-8 instead of mojibake.
  return "﻿" + [head, averages, ...rows].map((r) => r.map(field).join(",")).join("\r\n") + "\r\n";
}
