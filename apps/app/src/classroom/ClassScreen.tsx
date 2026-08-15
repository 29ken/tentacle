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
import { MyGradesTab } from "./MyGradesTab.tsx";
import { BannerArt, PencilIcon } from "./shared.tsx";

type ClassTab = "stream" | "classwork" | "people" | "grades";

export function ClassroomScreen({
  token,
  classId,
  onBack,
  onOpenUser,
  onPlayScore,
  onOpenScales,
}: {
  token: string;
  classId: number;
  onBack: () => void;
  onOpenUser: (username: string) => void;
  /** Open an attached piece's sheet music in the play view. */
  onPlayScore: (score: LibraryScore, mode: ScoreMode) => void;
  /** Open the Scales tool — where an assigned scale is played and graded. */
  onOpenScales?: () => void;
}) {
  const [cls, setCls] = useState<ClassroomDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<ClassTab>("stream");
  const [renaming, setRenaming] = useState(false);
  // Set when the Stream's "New assignment" sent us to Classwork: the composer
  // opens itself there, then clears the flag so a later visit starts closed.
  const [composeWork, setComposeWork] = useState(false);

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
  // Both roles get a Grades tab, but they are different things: the teacher's is
  // the class grid, the student's is their own record. The class's marks stay
  // teacher-only either way.
  tabs.push(["grades", isTeacher ? "Grades" : "Your work"]);

  return (
    <>
      <div className="panel">
        <div className="row studio-room-bar">
          <button className="text-btn" onClick={onBack}>
            ‹ Back
          </button>
          <strong>{cls.name}</strong>
        </div>
        {/* Google Classroom's hero: the class name large on a colour band, with
            the one thing you can change about it parked in the far corner. */}
        <div className="class-hero">
          <BannerArt />
          <div className="class-hero-text">
            {renaming ? (
              <ClassRename
                token={token}
                classId={cls.id}
                current={cls.name}
                onDone={(updated) => {
                  if (updated) setCls(updated);
                  setRenaming(false);
                }}
              />
            ) : (
              <span className="class-hero-name">{cls.name}</span>
            )}
            <span className="class-hero-sub">
              {isTeacher ? "You teach this class" : `Taught by ${cls.owner.display_name}`} ·{" "}
              {cls.member_count} {cls.member_count === 1 ? "member" : "members"}
            </span>
          </div>
          {/* A class named in a hurry on day one shouldn't have to be rebuilt
              to get a better name. */}
          {isTeacher && !renaming && (
            <button className="class-hero-btn" onClick={() => setRenaming(true)} aria-label="Rename">
              <PencilIcon />
              {/* On a phone the pill drops to the pencil alone — a labelled one
                  squeezes the class name into three lines. */}
              <span className="class-hero-btn-label">Rename</span>
            </button>
          )}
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
          onCreateAssignment={
            isTeacher
              ? () => {
                  setComposeWork(true);
                  setTab("classwork");
                }
              : undefined
          }
        />
      )}
      {tab === "classwork" && (
        <ClassworkTab
          token={token}
          cls={cls}
          isTeacher={isTeacher}
          onChanged={setCls}
          onPlayScore={onPlayScore}
          onOpenScales={onOpenScales}
          startComposing={composeWork}
          onComposeOpened={() => setComposeWork(false)}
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
      {tab === "grades" &&
        (isTeacher ? (
          <GradesTab token={token} classId={cls.id} className={cls.name} />
        ) : (
          <MyGradesTab token={token} classId={cls.id} />
        ))}
    </>
  );
}

/** Rename the class in place (teacher only). The code, roster and every
 *  assignment are untouched — only the name moves. */
function ClassRename({
  token,
  classId,
  current,
  onDone,
}: {
  token: string;
  classId: number;
  current: string;
  onDone: (updated: ClassroomDetail | null) => void;
}) {
  const [name, setName] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const next = name.trim();
    if (!next || busy) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await community.renameClassroom(token, classId, next));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <span style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span className="row" style={{ gap: 6 }}>
        <input
          type="text"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void save();
            if (e.key === "Escape") onDone(null);
          }}
          style={{ flex: 1, minWidth: 0 }}
          aria-label="Class name"
          autoFocus
        />
        <button className="primary" onClick={() => void save()} disabled={busy || !name.trim()}>
          Save
        </button>
        <button className="text-btn" onClick={() => onDone(null)} disabled={busy}>
          Cancel
        </button>
      </span>
      {error && <span className="status-bad">{error}</span>}
    </span>
  );
}
