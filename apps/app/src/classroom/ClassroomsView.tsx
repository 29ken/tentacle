/**
 * Classrooms: a teacher creates a class and shares its join code; students join
 * with the code and see the classwork the teacher posts.
 *
 * This file is the LIST surface inside the Community tab — a grid of class
 * cards (mirroring Google Classroom's home). Your classes lead; the ways INTO a
 * new one live behind a floating + in the bottom-right corner, which opens the
 * join/create sheet. One class opens full-screen as `ClassroomScreen`
 * (ClassScreen.tsx), which is organised like a Google Classroom class:
 * Stream / Classwork / People / Grades tabs.
 */
import { useState } from "react";
import { createPortal } from "react-dom";
import { community, type ClassroomSummary } from "../api/community.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useCachedResource } from "../state/resourceCache.ts";
import { useConnectivity } from "../state/useConnectivity.ts";
import { PullToRefresh } from "../ui/PullToRefresh.tsx";
import {
  CLASSES_KEY,
  ClassAvatar,
  OfflineEmptyNote,
  SavedCopyNote,
  useSavedCopy,
} from "./shared.tsx";

export { ClassroomScreen } from "./ClassScreen.tsx";

// --- The Community "Classes" tab: your classes + create / join ----------------

export function ClassroomsTab({
  token,
  onOpen,
}: {
  token: string;
  onOpen: (id: number) => void;
}) {
  // Durable: the class list is the door to everything else, so it has to be there
  // on a cold start with no connection — an empty grid reads as "you have no
  // classes", which is a lie the app used to tell on the bus.
  const classes = useCachedResource<ClassroomSummary[]>(
    CLASSES_KEY,
    () => community.myClassrooms(token).then((r) => r.classrooms),
    { ttl: 20_000, persist: true },
  );
  const list = classes.data ?? [];
  const savedCopy = useSavedCopy(classes.error, classes.data !== undefined);

  // A student account can't create classes — only teachers. (An account cached by
  // an older client has no role; the server enforces the gate regardless, so we
  // let it see Create rather than hide a control it may be entitled to.)
  const role = useCommunityAuth((s) => s.user?.role);
  const canCreate = role !== "student";

  const [adding, setAdding] = useState(false);

  return (
    <>
      <PullToRefresh onRefresh={classes.refresh}>
        {/* Nothing to show AND nothing to show it from: the only case where a
            message replaces the grid. A failed refresh with classes cached keeps
            the classes — see the saved-copy note under them. */}
        {classes.data === undefined && (
          <div className="panel">
            {classes.error ? (
              <OfflineEmptyNote what="your classes" />
            ) : (
              <p className="hint" style={{ margin: 0 }}>
                Loading…
              </p>
            )}
          </div>
        )}
        {/* "You're not in any class" must be a FACT, not a guess: it's only true
            once a load has actually answered with an empty list. */}
        {classes.data !== undefined && list.length === 0 && (
          <div className="panel">
            <p className="hint" style={{ margin: 0 }}>
              You're not in any class yet. Tap + to{" "}
              {canCreate
                ? "create one to teach, or join with a code from your teacher."
                : "join with the code from your teacher."}
            </p>
          </div>
        )}
        <div className="class-cards">
          {list.map((c) =>
            c.status === "pending" ? (
              <PendingClassCard key={c.id} token={token} cls={c} onChanged={classes.refresh} />
            ) : (
              <button key={c.id} className="class-card" onClick={() => onOpen(c.id)}>
                <span className="class-card-banner">
                  <span className="class-card-name">{c.name}</span>
                  <span className="class-card-owner">
                    {c.role === "teacher" ? "You teach this class" : c.owner.display_name}
                  </span>
                </span>
                <span className="class-card-avatar" aria-hidden="true">
                  <ClassAvatar name={c.name} size={64} />
                </span>
                <span className="class-card-body">
                  {c.role === "teacher" && (c.pending_count ?? 0) > 0 && (
                    <span
                      className="chip"
                      style={{ background: "var(--accent-community)", color: "#fff", borderColor: "transparent" }}
                    >
                      {c.pending_count} {c.pending_count === 1 ? "request" : "requests"}
                    </span>
                  )}
                </span>
                <span className="class-card-footer">
                  <span className="hint" style={{ margin: 0 }}>
                    {c.member_count} {c.member_count === 1 ? "member" : "members"} ·{" "}
                    {c.assignment_count} {c.assignment_count === 1 ? "assignment" : "assignments"}
                  </span>
                </span>
              </button>
            ),
          )}
        </div>
        {list.length > 0 && (
          <SavedCopyNote updatedAt={classes.updatedAt} stale={savedCopy} />
        )}
      </PullToRefresh>

      {/* Outside PullToRefresh on purpose — see `.class-fab` in styles.css. */}
      <button
        className="class-fab"
        onClick={() => setAdding(true)}
        aria-label={canCreate ? "Join or create a class" : "Join a class"}
      >
        <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 5v14M5 12h14"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            fill="none"
          />
        </svg>
      </button>

      {adding && (
        <JoinOrCreate
          token={token}
          canCreate={canCreate}
          onClose={() => setAdding(false)}
          onChanged={classes.refresh}
          onOpen={(id) => {
            setAdding(false);
            onOpen(id);
          }}
        />
      )}
    </>
  );
}

/** A class you've asked to join but the teacher hasn't approved yet: it isn't
 *  openable, so its card shows a waiting state with a way to withdraw. */
function PendingClassCard({
  token,
  cls,
  onChanged,
}: {
  token: string;
  cls: ClassroomSummary;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  // Withdrawing the request fails silently offline (the catch just re-enables the
  // button), which reads as the app ignoring the tap.
  const online = useConnectivity((s) => s.online);
  const cancel = async () => {
    setBusy(true);
    try {
      await community.leaveClassroom(token, cls.id);
      onChanged();
    } catch {
      setBusy(false);
    }
  };
  return (
    <div className="class-card class-card-pending">
      <span className="class-card-banner">
        <span className="class-card-name">{cls.name}</span>
        <span className="class-card-owner">{cls.owner.display_name}</span>
      </span>
      <span className="class-card-avatar" aria-hidden="true">
        <ClassAvatar name={cls.name} size={64} />
      </span>
      <span className="class-card-body">
        <span className="hint" style={{ margin: 0 }}>
          Waiting for {cls.owner.display_name} to approve you
        </span>
      </span>
      <span className="class-card-footer">
        <button className="text-btn danger" onClick={cancel} disabled={busy || !online}>
          {busy ? "…" : "Cancel"}
        </button>
      </span>
    </div>
  );
}

/** The ways into a class, as the bottom sheet the + opens. Teachers can type a
 *  code to join OR name a new class to create; students can only join by code
 *  (and then wait for the teacher's OK). A fresh join is a REQUEST, so it doesn't
 *  open the class — it shows a "waiting for approval" note in the sheet and the
 *  class then lives in the list behind it as a pending card. */
function JoinOrCreate({
  token,
  canCreate,
  onClose,
  onChanged,
  onOpen,
}: {
  token: string;
  canCreate: boolean;
  onClose: () => void;
  onChanged: () => void;
  onOpen: (id: number) => void;
}) {
  const [mode, setMode] = useState<"join" | "create">("join");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set after a join request is filed, so we can confirm "waiting for approval"
  // instead of opening a class the student isn't in yet.
  const [requested, setRequested] = useState<string | null>(null);

  const effectiveMode = canCreate ? mode : "join";
  // Joining and creating are server acts — there's no offline version of "give me
  // a class code". Say so up front rather than letting Submit fail into a red
  // "can't reach the practice server".
  const online = useConnectivity((s) => s.online);

  const submit = async () => {
    setBusy(true);
    setError(null);
    setRequested(null);
    try {
      if (effectiveMode === "join") {
        const cls = await community.joinClassroom(token, code.trim());
        setCode("");
        onChanged();
        // Already approved (a re-join) → jump in. Otherwise it's pending: confirm
        // it and leave them on the list, where the pending card now shows.
        if (cls.status === "active") onOpen(cls.id);
        else setRequested(cls.owner.display_name);
      } else {
        const cls = await community.createClassroom(token, name.trim());
        setName("");
        onChanged();
        onOpen(cls.id);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = effectiveMode === "join" ? code.trim().length > 0 : name.trim().length > 0;

  // Portalled to <body>: the tab's <main> is `position: relative; z-index: 1`, a
  // stacking context that would cap the scrim's z-index below the tab bar's — the
  // sheet's submit button rendered UNDER the nav and couldn't be tapped.
  return createPortal(
    <div
      className="picker-scrim"
      role="dialog"
      aria-modal="true"
      aria-label={canCreate ? "Join or create a class" : "Join a class"}
      onClick={onClose}
    >
      <div className="picker-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <strong>{canCreate ? "Add a class" : "Join a class"}</strong>
          <button className="text-btn" onClick={onClose}>
            Close
          </button>
        </div>

        {canCreate && (
          <div className="segmented" role="tablist" style={{ marginTop: 8 }}>
            {(
              [
                ["join", "Join a class"],
                ["create", "Create a class"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={mode === id}
                className={["segment", mode === id ? "segment-active" : ""].join(" ")}
                onClick={() => {
                  setMode(id);
                  setError(null);
                  setRequested(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {effectiveMode === "join" ? (
          <>
            <input
              type="text"
              value={code}
              onChange={(e) => {
                setCode(e.target.value.toUpperCase());
                setRequested(null);
              }}
              placeholder="Class code (e.g. 7KQ4MP)"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              maxLength={12}
              className="mono"
              style={{ marginTop: 10, letterSpacing: "0.12em" }}
            />
            {requested ? (
              <p className="hint" style={{ marginTop: 6 }}>
                ✓ Request sent — you'll join once {requested} approves you.
              </p>
            ) : (
              <p className="hint" style={{ marginTop: 6 }}>
                Ask your teacher for the class code, then enter it here to ask to join.
              </p>
            )}
          </>
        ) : (
          <>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Class name (e.g. Tuesday Violin Studio)"
              maxLength={60}
              style={{ marginTop: 10 }}
            />
            <p className="hint" style={{ marginTop: 6 }}>
              You'll get a code to share so your students can ask to join.
            </p>
          </>
        )}

        {!online && (
          <p className="hint" style={{ marginTop: 6 }}>
            You're offline — {effectiveMode === "join" ? "joining" : "creating"} a class needs a
            connection. Your existing classes are still readable.
          </p>
        )}
        {error && <p className="form-error">{error}</p>}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button className="primary" disabled={busy || !canSubmit || !online} onClick={submit}>
            {busy ? "…" : effectiveMode === "join" ? "Ask to join" : "Create"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
