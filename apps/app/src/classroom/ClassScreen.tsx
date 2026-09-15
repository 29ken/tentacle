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
 *
 * That one object carries the roster, the topics, the posts and the assignments,
 * which is why caching it durably (state/offlineCache) is most of what "the class
 * works offline" means: Stream, Classwork and People all come back from disk
 * together, and a mutation's returned detail is written straight back through.
 */
import { useEffect, useState } from "react";
import { community, type ClassroomDetail } from "../api/community.ts";
import { useTf } from "../i18n.ts";
import { markClassSeen, seenThrough } from "./classSeen.ts";
import type { LibraryScore } from "../api/client.ts";
import type { ScoreMode } from "../library/useActiveScore.ts";
import { isNoLongerYours } from "../community/apiFailure.ts";
import { dropCacheDeep, readCache, useCachedResource } from "../state/resourceCache.ts";
import { useConnectivity } from "../state/useConnectivity.ts";
import { StreamTab } from "./StreamTab.tsx";
import { ClassworkTab } from "./ClassworkTab.tsx";
import { PeopleTab } from "./PeopleTab.tsx";
import { GradesTab } from "./GradesTab.tsx";
import { MyGradesTab } from "./MyGradesTab.tsx";
import {
  BannerArt,
  OfflineEmptyNote,
  PencilIcon,
  SavedCopyNote,
  classKey,
  teacherCachesToDrop,
  useSavedCopy,
} from "./shared.tsx";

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
  // Which class the server has told us is no longer ours. Held by id rather than
  // as a bare flag so it cannot outlive the class it was said about.
  const [goneId, setGoneId] = useState<number | null>(null);
  const detail = useCachedResource<ClassroomDetail>(
    classKey(classId),
    async () => {
      try {
        const fresh = await community.getClassroom(token, classId);
        // Demoted from co-teacher: what the teacher role let this device cache —
        // the roster's practice, the gradebook, turn-in rosters, other students'
        // feedback threads — is not this account's to keep. See shared.tsx.
        const prev = readCache<ClassroomDetail>(classKey(classId))?.data;
        for (const root of teacherCachesToDrop(classId, prev?.role, fresh.role)) {
          dropCacheDeep(root);
        }
        return fresh;
      } catch (e) {
        // Removed from the class, denied, or the class deleted. The saved copy
        // carries the whole roster of children and the teacher's private
        // remarks, and painting it from disk while the server says we're out is
        // how a class "you were removed from on Friday" stayed readable for
        // ever — reachable from any stale notification about it.
        if (isNoLongerYours(e)) {
          dropCacheDeep(classKey(classId));
          setGoneId(classId);
        }
        throw e;
      }
    },
    { persist: true },
  );
  const cls = detail.data;
  const setCls = detail.setData;
  const gone = goneId === classId;
  const savedCopy = useSavedCopy(detail.error, cls !== undefined);

  // Opening the class is what "seen" means — the card's "new" count measures
  // from here. Stamped once the detail is in hand, so a load that never landed
  // doesn't count as having read anything, and stamped with the AGE OF THE COPY
  // shown: an offline open paints Sunday's class from disk, and claiming to have
  // read up to now hid every assignment posted since behind a badge that would
  // never count them again.
  const loaded = cls !== undefined && !gone;
  const readThrough = detail.updatedAt;
  useEffect(() => {
    if (loaded) markClassSeen(classId, seenThrough(readThrough));
  }, [classId, loaded, readThrough]);

  const [tab, setTab] = useState<ClassTab>("stream");
  const [renaming, setRenaming] = useState(false);
  const tf = useTf();
  // Set when the Stream's "New assignment" sent us to Classwork: the composer
  // opens itself there, then clears the flag so a later visit starts closed.
  const [composeWork, setComposeWork] = useState(false);

  // The server has answered that this class isn't ours: say so and offer the way
  // back, rather than the saved copy this screen would otherwise paint.
  if (gone) {
    return (
      <div className="panel">
        <div className="row studio-room-bar">
          <button className="text-btn" onClick={onBack}>
            ‹ Back
          </button>
          <strong>Class</strong>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          You&apos;re not in this class any more.
        </p>
      </div>
    );
  }

  // Only when there is genuinely nothing to show — a class opened before comes
  // back from disk, so a lost connection no longer empties the screen.
  if (!cls) {
    return (
      <div className="panel">
        <div className="row studio-room-bar">
          <button className="text-btn" onClick={onBack}>
            ‹ Back
          </button>
          <strong>Class</strong>
        </div>
        {detail.error ? (
          <OfflineEmptyNote what={tf("this class", {})} />
        ) : (
          <p className="hint" style={{ margin: 0 }}>
            Loading…
          </p>
        )}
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
        {/* Back alone: the hero right below IS the title. A second copy of the
            name up here only ever landed somewhere odd — flung to the far right
            by the row's space-between on a tablet, wrapped into a stranded
            two-line block beside "Back" on a phone. */}
        <div className="row studio-room-bar class-back-bar">
          <button className="text-btn" onClick={onBack}>
            ‹ Back
          </button>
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
              // translate="no": the teacher's own words for it, not app copy —
              // see community/UserText for what the translator does to them.
              <span className="class-hero-name" translate="no">
                {cls.name}
              </span>
            )}
            <span className="class-hero-sub">
              {isTeacher
                ? "You teach this class"
                : tf("Taught by {name}", { name: cls.owner.display_name })}{" "}
              ·{" "}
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
        <div className="segmented class-tabs" role="group" aria-label="Class section">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              aria-pressed={tab === id}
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
        {/* One note for the whole class: Stream, Classwork and People are all
            slices of this same fetched object, so their age is the same age. */}
        <SavedCopyNote updatedAt={detail.updatedAt} stale={savedCopy} />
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
  // A rename is the teacher's edit of shared state; there's no local-only version
  // of it, so offline the control says why rather than failing on Save.
  const online = useConnectivity((s) => s.online);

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
        <button
          className="primary"
          onClick={() => void save()}
          disabled={busy || !name.trim() || !online}
        >
          Save
        </button>
        <button className="text-btn" onClick={() => onDone(null)} disabled={busy}>
          Cancel
        </button>
      </span>
      {!online && <span className="hint">Renaming needs a connection.</span>}
      {error && <span className="status-bad">{error}</span>}
    </span>
  );
}
