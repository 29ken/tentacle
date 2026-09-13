/**
 * A co-teacher is a promoted student, and the owner can demote them again. The
 * roster's practice stats, the gradebook, every turn-in roster and the feedback
 * threads addressed to students by name are durable entries under the class,
 * and a demotion used to refetch the class detail and nothing else — so the
 * demoted account kept every classmate's marks on disk for as long as it stayed
 * signed in.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { dropCacheDeep, readCache, writeCache } from "../state/resourceCache.ts";
import {
  assignmentCommentsKey,
  assignmentProgressKey,
  classGradesKey,
  classKey,
  classStudentsKey,
  myGradesKey,
  teacherCachesToDrop,
} from "./shared.tsx";

describe("teacherCachesToDrop", () => {
  it("names every teacher-only root once the role is no longer teacher", () => {
    const roots = teacherCachesToDrop(7, "teacher", "student");
    for (const k of [classStudentsKey(7), classGradesKey(7)]) writeCache(k, 1);
    writeCache(assignmentProgressKey(7, 3), 1);
    writeCache(assignmentCommentsKey(7, 3, "amy"), 1);
    writeCache(classKey(7), { role: "student" });
    writeCache(myGradesKey(7), 1);
    for (const r of roots) dropCacheDeep(r);
    expect(readCache(classStudentsKey(7))).toBeUndefined();
    expect(readCache(classGradesKey(7))).toBeUndefined();
    expect(readCache(assignmentProgressKey(7, 3))).toBeUndefined();
    expect(readCache(assignmentCommentsKey(7, 3, "amy"))).toBeUndefined();
    // The class detail itself is being rewritten by the caller, and the
    // student's own record is theirs — both stay.
    expect(readCache(classKey(7))).toBeDefined();
    expect(readCache(myGradesKey(7))).toBeDefined();
    dropCacheDeep(classKey(7));
  });

  it("drops nothing on a refresh under the same role, or a promotion", () => {
    expect(teacherCachesToDrop(7, "teacher", "teacher")).toEqual([]);
    expect(teacherCachesToDrop(7, "student", "student")).toEqual([]);
    expect(teacherCachesToDrop(7, "student", "teacher")).toEqual([]);
    expect(teacherCachesToDrop(7, undefined, "student")).toEqual([]);
  });

  it("is consulted by the class screen when the detail comes back", () => {
    // No component harness: the fetcher is read off the source.
    const src = readFileSync(fileURLToPath(new URL("./ClassScreen.tsx", import.meta.url)), "utf8")
      .replace(/\s*\n\s*/g, " ");
    const fetcher = /await community\.getClassroom\(token, classId\);(.*?)return fresh;/.exec(src);
    expect(fetcher?.[1]).toMatch(/teacherCachesToDrop\(classId, prev\?\.role, fresh\.role\)/);
  });
});
