// The picker must never offer someone the server will refuse for a reason the
// client can see: a student, or the owner themselves. What it cannot see (the
// account's role and consent) the server answers, and that answer is shown.
import { describe, expect, it } from "vitest";

import type { ClassroomMember, CommunityUser } from "../api/community.ts";
import { eligibleNewOwners } from "./ownership.ts";

const user = (username: string): CommunityUser => ({
  username,
  display_name: username,
  instrument: "",
  avatar: "",
});
const member = (username: string, role: ClassroomMember["role"]): ClassroomMember => ({
  user: user(username),
  role,
});

describe("eligibleNewOwners", () => {
  it("offers the co-teachers, not the owner and not the students", () => {
    const cls = {
      owner: user("ms_lee"),
      members: [
        member("ms_lee", "teacher"),
        member("amy", "student"),
        member("mr_park", "teacher"),
        member("ben", "student"),
        member("dr_cho", "teacher"),
      ],
    };
    expect(eligibleNewOwners(cls).map((u) => u.username)).toEqual(["mr_park", "dr_cho"]);
  });

  it("is empty when the owner is the only teacher — there is nobody to hand to", () => {
    const cls = {
      owner: user("ms_lee"),
      members: [member("ms_lee", "teacher"), member("amy", "student")],
    };
    expect(eligibleNewOwners(cls)).toEqual([]);
  });
});
