// What matters in an export a teacher hands onward: plain grades stay bare
// numbers a spreadsheet can sum, anything qualified (hand-set, late) says so in
// the cell, and practice that was never turned in never reads as a grade.
import { describe, expect, it } from "vitest";

import type { ClassGrades, GradebookCell } from "../api/community.ts";
import { gradebookCsv } from "./gradebookCsv.ts";

const cell = (over: Partial<GradebookCell> = {}): GradebookCell => ({
  assignment_id: 1,
  score: null,
  best_score: null,
  attempts: 0,
  submitted: false,
  done: false,
  ...over,
});

const user = (display_name: string, username: string) => ({
  username,
  display_name,
  instrument: "Violin",
  avatar: "",
});

const book: ClassGrades = {
  assignments: [
    { id: 1, title: "Minuet, mm. 1–8", due_at: "2026-09-04", topic_id: null, requires_recording: true, average: 81.4 },
    { id: 2, title: "Bring your shoulder rest", due_at: null, topic_id: null, requires_recording: false, average: null },
  ],
  students: [
    {
      user: user("Amy Ang", "amy"),
      average: 87.6,
      cells: [cell({ assignment_id: 1, score: 87.6 }), cell({ assignment_id: 2, done: true })],
    },
    {
      user: user('Bo "Bows", Jr', "bo"),
      average: 62,
      cells: [
        cell({ assignment_id: 1, score: 62, overridden: true, engine_score: 41, late: true }),
        cell({ assignment_id: 2 }),
      ],
    },
    {
      user: user("Cal Ng", "cal"),
      average: null,
      cells: [cell({ assignment_id: 1, attempts: 3 }), cell({ assignment_id: 2 })],
    },
  ],
};

describe("gradebookCsv", () => {
  const lines = gradebookCsv(book).split("\r\n");

  it("leads with a BOM so Excel decodes UTF-8 names", () => {
    expect(lines[0].startsWith("﻿")).toBe(true);
  });

  it("names the columns, due dates included", () => {
    expect(lines[0]).toBe("﻿Student,Username,Average,\"Minuet, mm. 1–8 (due 2026-09-04)\",Bring your shoulder rest");
  });

  it("keeps the class-average row, blank where nothing is turned in", () => {
    expect(lines[1]).toBe("Class average,,,81,");
  });

  it("writes a plain grade as a bare number", () => {
    expect(lines[2]).toBe("Amy Ang,amy,88,88,done");
  });

  it("qualifies hand-set and late marks in the cell, and escapes a quoted name", () => {
    expect(lines[3]).toBe('"Bo ""Bows"", Jr",bo,62,"62 (by hand, late)",');
  });

  it("shows practice-only work as tries, never a grade", () => {
    expect(lines[4]).toBe("Cal Ng,cal,,3x,");
  });

  it("ends with a final newline", () => {
    expect(lines[lines.length - 1]).toBe("");
  });

  // A display name is whatever a child in the class typed, and the export lands
  // on the adult holding every child's marks — so no cell may open as a formula.
  it("defuses a name or title that a spreadsheet would run", () => {
    const rows = gradebookCsv({
      assignments: [
        {
          id: 1,
          title: "@SUM(A1:A9)",
          due_at: null,
          topic_id: null,
          requires_recording: true,
          average: null,
        },
      ],
      students: [
        {
          user: user('=HYPERLINK("https://x.example","grades")', "-mallory"),
          average: null,
          cells: [cell({ assignment_id: 1 })],
        },
      ],
    }).split("\r\n");

    expect(rows[0]).toBe("﻿Student,Username,Average,'@SUM(A1:A9)");
    expect(rows[2]).toBe("\"'=HYPERLINK(\"\"https://x.example\"\",\"\"grades\"\")\",'-mallory,,");
  });

  it("says a turned-in take is turned in, not practised", () => {
    // `submitted` is on the wire and populated server-side, and neither renderer
    // read it: an ungraded turn-in fell through to the attempts branch and read
    // "1x", which this file's own header comment defines as practice that was
    // never turned in. A teacher reading the export — or the district gradebook
    // it is pasted into — saw a student who had handed their recital piece in as
    // having handed nothing over.
    const rows = gradebookCsv({
      assignments: [
        {
          id: 1,
          title: "Recital piece",
          due_at: null,
          topic_id: null,
          requires_recording: true,
          average: null,
        },
      ],
      students: [
        {
          user: user("Ben", "ben"),
          average: null,
          cells: [cell({ assignment_id: 1, attempts: 1, submitted: true })],
        },
      ],
    }).split("\r\n");
    expect(rows[2]).toBe("Ben,ben,,turned in");
  });
});
