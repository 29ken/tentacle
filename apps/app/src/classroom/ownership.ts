/**
 * Who a class can be handed to.
 *
 * The owner is the one member who cannot leave or delete their account while the
 * class exists, so a teacher who is moving on hands the class over first. The
 * server only accepts an active co-teacher whose account is a consented teacher's;
 * the roster carries no account-level fields, so this filter narrows the picker
 * to what it CAN see (the class role, and who already owns it) and the server's
 * refusal is surfaced verbatim for the rest.
 */
import type { ClassroomDetail, CommunityUser } from "../api/community.ts";

/** The co-teachers the owner may hand the class to, in roster order. `members`
 *  holds active members only (a pending join sits in `pending`), so "in the
 *  roster with the teacher role" is exactly "an active co-teacher". */
export function eligibleNewOwners(cls: Pick<ClassroomDetail, "members" | "owner">): CommunityUser[] {
  return cls.members
    .filter((m) => m.role === "teacher" && m.user.username !== cls.owner.username)
    .map((m) => m.user);
}
