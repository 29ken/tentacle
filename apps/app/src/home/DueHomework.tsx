/**
 * "Due for class" on Home's Today panel: homework falling due this week across
 * the player's classes, each row opening its class.
 *
 * Reads through the same durable cache the Community tab keeps (the class list
 * and each class's detail, `persist: true`), so it is usually free, works
 * offline, and a class it does fetch is then already warm for its card and
 * screen. One headless loader per class does the reading — useCachedResource is
 * a hook, and the number of classes isn't fixed — and reports up into one map.
 */
import { useCallback, useEffect, useState } from "react";
import { community, type ClassroomDetail, type ClassroomSummary } from "../api/community.ts";
import { useCachedResource } from "../state/resourceCache.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { CLASSES_KEY, classKey, localToday } from "../classroom/shared.tsx";
import { DUE_ROWS, dueHomework } from "./dueHomework.ts";

export function DueHomework({ onOpenClass }: { onOpenClass: (classId: number) => void }) {
  const token = useCommunityAuth((s) => s.token);
  const classes = useCachedResource<ClassroomSummary[]>(
    CLASSES_KEY,
    () => community.myClassrooms(token ?? "").then((r) => r.classrooms),
    { ttl: 20_000, persist: true, enabled: token != null },
  );
  const list = token != null ? (classes.data ?? []) : [];
  const mine = list.filter((c) => c.status !== "pending" && c.role === "student");

  const [details, setDetails] = useState<Record<number, ClassroomDetail | undefined>>({});
  const onDetail = useCallback((id: number, cls: ClassroomDetail | undefined) => {
    setDetails((d) => (d[id] === cls ? d : { ...d, [id]: cls }));
  }, []);

  const due = dueHomework(mine, details, localToday());
  const shown = due.slice(0, DUE_ROWS);

  return (
    <>
      {token != null &&
        mine.map((c) => (
          <ClassDetailLoader key={c.id} token={token} classId={c.id} onDetail={onDetail} />
        ))}
      {shown.length > 0 && (
        <div className="today-plan">
          <div className="today-plan-head">
            <span className="today-plan-label">Due for class</span>
            <span className="hint">
              {due.length} this week
            </span>
          </div>
          {shown.map((d) => (
            <button
              key={`${d.classId}:${d.assignment.id}`}
              className="upcoming-row"
              onClick={() => onOpenClass(d.classId)}
            >
              <span className="upcoming-due mono">{d.assignment.due_at}</span>
              <span className="upcoming-title">
                {d.assignment.title}
                {mine.length > 1 ? ` · ${d.className}` : ""}
              </span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** Renders nothing; reads one class's detail through the cache and reports it up. */
function ClassDetailLoader({
  token,
  classId,
  onDetail,
}: {
  token: string;
  classId: number;
  onDetail: (id: number, cls: ClassroomDetail | undefined) => void;
}) {
  const detail = useCachedResource<ClassroomDetail>(
    classKey(classId),
    () => community.getClassroom(token, classId),
    { persist: true },
  );
  useEffect(() => {
    onDetail(classId, detail.data);
  }, [classId, detail.data, onDetail]);
  return null;
}
