/**
 * Full-screen view of one class, organised like a Google Classroom class:
 *
 *   Stream    — announcements + what's been posted, with upcoming work on top
 *   Classwork — the assignments, grouped under the teacher's topics
 *   People    — teachers, students, and (for the teacher) join requests
 *   Grades    — the teacher's gradebook (students × assignments)
 *
 * The screen fetches the class ONCE and every mutation swaps the whole detail
 * object (the server returns the fresh `ClassroomDetail` from each write), so
 * the tabs all read from one source of truth.
 */
import { useEffect, useState } from "react";
import { community, type ClassroomDetail } from "../api/community.ts";
import type { LibraryScore } from "../api/client.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { StreamTab } from "./StreamTab.tsx";
import { ClassworkTab } from "./ClassworkTab.tsx";
import { PeopleTab } from "./PeopleTab.tsx";
import { GradesTab } from "./GradesTab.tsx";

type ClassTab = "stream" | "classwork" | "people" | "grades";

export function ClassroomScreen({
  token,
  classId,
  onBack,
  onOpenUser,
  onPlayScore,
}: {
  token: string;
  classId: number;
  onBack: () => void;
  onOpenUser: (username: string) => void;
  /** Open an attached piece's sheet music in the play view. */
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
}) {
  const [cls, setCls] = useState<ClassroomDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<ClassTab>("stream");

  useEffect(() => {
    let cancelled = false;
    community
      .getClassroom(token, classId)
      .then((c) => !cancelled && setCls(c))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [token, classId]);

  if (error || !cls) {
    return (
      <div className="panel">
        <div className="row studio-room-bar">
          <button className="text-btn" onClick={onBack}>
            ‹ Back
          </button>
          <strong>Class</strong>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          {error ?? "Loading…"}
        </p>
      </div>
    );
  }

  const isTeacher = cls.role === "teacher";
  const tabs: [ClassTab, string][] = [
    ["stream", "Stream"],
    ["classwork", "Classwork"],
    ["people", "People"],
  ];
  // The gradebook is the teacher's — a student's grades live on their own cards.
  if (isTeacher) tabs.push(["grades", "Grades"]);

  return (
    <>
      <div className="panel">
        <div className="row studio-room-bar">
          <button className="text-btn" onClick={onBack}>
            ‹ Back
          </button>
          <strong>{cls.name}</strong>
        </div>
        <div className="class-banner">
          <span className="class-banner-name">{cls.name}</span>
          <span className="class-banner-sub">
            {isTeacher ? "You teach this class" : `Taught by ${cls.owner.display_name}`} ·{" "}
            {cls.member_count} {cls.member_count === 1 ? "member" : "members"}
          </span>
        </div>
        <div className="segmented class-tabs" role="tablist">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              className={["segment", tab === id ? "segment-active" : ""].join(" ")}
              onClick={() => setTab(id)}
            >
              {label}
              {/* Surface waiting join requests where the teacher will find them. */}
              {id === "people" && isTeacher && cls.pending.length > 0 && (
                <span className="class-tab-badge">{cls.pending.length}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {tab === "stream" && (
        <StreamTab
          token={token}
          cls={cls}
          isTeacher={isTeacher}
          onChanged={setCls}
          onOpenClasswork={() => setTab("classwork")}
        />
      )}
      {tab === "classwork" && (
        <ClassworkTab
          token={token}
          cls={cls}
          isTeacher={isTeacher}
          onChanged={setCls}
          onPlayScore={onPlayScore}
        />
      )}
      {tab === "people" && (
        <PeopleTab
          token={token}
          cls={cls}
          isTeacher={isTeacher}
          onChanged={setCls}
          onOpenUser={onOpenUser}
          onLeft={onBack}
        />
      )}
      {tab === "grades" && isTeacher && <GradesTab token={token} classId={cls.id} />}
    </>
  );
}
