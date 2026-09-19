/**
 * Client for the community API (`/community/*` on the practice server):
 * accounts, profiles, follows, the practice feed, likes, comments.
 *
 * Mirrors client.ts's error shaping, plus the bearer token of the signed-in
 * session (kept by state/useCommunityAuth).
 */

import {
  apiBaseUrl,
  guardCleartext,
  requestDeadline,
  REQUEST_TIMEOUT_MS,
  UPLOAD_TIMEOUT_MS,
} from "./client.ts";
import { useConnectivity } from "../state/useConnectivity.ts";

/** Consecutive fetch rejections — see the two-strike debounce in requestOnce. */
let consecutiveFailures = 0;

export interface CommunityUser {
  username: string;
  display_name: string;
  instrument: string;
  /** Profile picture as a data URL (empty string = no picture, show initials). */
  avatar: string;
}

export interface Profile extends CommunityUser {
  bio: string;
  created_at: string;
  followers: number;
  following: number;
  posts: number;
  /** Lifetime XP, mirrored from the device — feeds the level shown on the profile. */
  xp: number;
  /** Unlocked achievement ids, mirrored from the device (mapped to defs client-side). */
  badges: string[];
  /** The (≤3) badges the player chose to feature — an ordered subset of `badges`.
   *  Empty when they haven't picked any yet (the profile then auto-shows a default). */
  featured_badges: string[];
  /** Lifetime Studio practice time in minutes (summed server-side). Optional so
   *  an older server that predates the leaderboard degrades gracefully. */
  total_minutes?: number;
  /** Whether the signed-in viewer follows this user (null = it's you / signed out). */
  is_following: boolean | null;
  /** The reverse edge — whether this user follows the viewer back. Pairs with
   *  `is_following` to pick the button label (Follow / Following / Follow back /
   *  Friends). Optional: a server that predates it just never offers "Follow back". */
  follows_you?: boolean | null;
  is_me: boolean;
  /** The account's email — PRIVATE, only ever returned to the owner (is_me). */
  email?: string;
  /** Whether the owner has confirmed their email. Only present on your own profile;
   *  false means the app should route you through the code-entry step. */
  email_verified?: boolean;
  /** Account-wide role chosen at sign-up. 'teacher' accounts can create classes;
   *  'student' accounts can only join by code. Optional so a profile cached by an
   *  older client (before roles existed) degrades gracefully. */
  role?: ClassRole;
  /** Is the account holder an adult? PRIVATE — derived from the birth year the age
   *  gate collected and only ever returned to the owner, so it says nothing about
   *  anyone else and never carries the year itself. Absent on an older server and
   *  on an account that was never age-gated: read it as "not known to be an adult"
   *  and fail closed, which is what the support note does. */
  is_adult?: boolean;
  /** The age gate's verdict — PRIVATE, own profile only. "pending" is an under-13
   *  a school admitted to classwork (see the server's classroom_user) but to
   *  nothing social: the app hides Follow and the public boards for them, since
   *  the server would refuse the one and leave them off the other. Absent on an
   *  older server → read as granted. */
  consent_status?: "granted" | "pending" | "none";
  /** Where an under-13's parent-consent code went — PRIVATE, own profile only, and
   *  MASKED (`m**@example.com`): the owner is the child, and a classroom is full
   *  of shoulders. `null` on a pending account that never gave one (a provider
   *  sign-up), which is the cue for Settings to ask for an address. Absent on an
   *  older server. */
  parent_email?: string | null;
}

/** Everything the inbox knows how to render. The server stores the FACTS, not a
 *  sentence — the app writes the words (see notifications/render.ts) so they can
 *  be localized and deep-linked. An unrecognised kind is dropped rather than shown
 *  blank, which is what lets the server add kinds an older app hasn't learned. */
export type NotificationKind =
  | "follow"
  | "like"
  | "comment"
  | "assignment"
  | "announcement"
  | "submission"
  | "join_request"
  | "join_approved"
  | "report";

/** One line of the inbox. `ref` is what tapping it should open — "" (the actor's
 *  profile), "post:<id>", "class:<id>", "class:<id>:assignment:<id>" or
 *  "class:<id>:post:<id>". `meta` carries the extra words a kind needs (class
 *  name, assignment title, the comment itself). */
export interface AppNotification {
  id: number;
  kind: NotificationKind;
  /** Who did it — null for anything the system raised on its own. */
  actor: CommunityUser | null;
  ref: string;
  meta: Record<string, string | number>;
  created_at: string;
  read: boolean;
}

export interface NotificationPage {
  notifications: AppNotification[];
  unread: number;
}

/** One row of the practice-time leaderboard. */
export interface LeaderboardEntry extends CommunityUser {
  /** Practised minutes in the requested window. */
  minutes: number;
  is_me: boolean;
}

export type StudioVisibility = "public" | "friends" | "private";

/** A live studio in the browse/join list. */
export interface LiveStudio {
  owner: CommunityUser;
  name: string;
  visibility: StudioVisibility;
  /** What the owner is practising right now ("" when between activities). */
  current_tool: string;
  on_break: boolean;
  /** How many people are in the room (owner + visitors). */
  occupants: number;
}

/** One person currently in a studio room. */
export interface StudioOccupant {
  user: CommunityUser;
  role: "owner" | "visitor";
  current_tool: string;
  on_break: boolean;
}

export interface StudioComment {
  id: number;
  author: CommunityUser;
  text: string;
  created_at: string;
}

/** The full state of a studio room (returned by open/heartbeat/join/comment). */
export interface StudioRoomState {
  owner: CommunityUser;
  name: string;
  visibility: StudioVisibility;
  live: boolean;
  occupants: StudioOccupant[];
  comments: StudioComment[];
}

export type ClassRole = "teacher" | "student";

/** Your standing in a class: an approved member, or a join request still awaiting
 *  the teacher's decision. */
export type MembershipStatus = "active" | "pending";

/** A class in your list — the summary shown before you open it. */
export interface ClassroomSummary {
  id: number;
  name: string;
  /** The shareable join code — teacher-only; "" for a student. */
  code: string;
  /** Your role in this class. */
  role: ClassRole;
  /** Your own membership status — 'pending' while you wait for the teacher to
   *  approve your join request, then 'active'. (Older servers omit it → treat as
   *  active.) */
  status?: MembershipStatus;
  owner: CommunityUser;
  member_count: number;
  assignment_count: number;
  /** For a teacher's own class card: how many join requests are waiting. */
  pending_count?: number;
  /** Whether classmates can see the class practice board (the teacher's switch).
   *  Absent from an older server → on. */
  show_leaderboard?: boolean;
}

export interface ClassroomMember {
  user: CommunityUser;
  role: ClassRole;
}

/** A pending join request the teacher can accept or deny (teacher-only data). */
export interface PendingRequest {
  user: CommunityUser;
  /** When the student asked to join (ISO-UTC). */
  requested_at: string;
}

/** A Library piece attached to an assignment — enough to rebuild a LibraryScore
 *  so a student can open its sheet music and play along. */
export interface AssignmentPiece {
  source: string;
  ext_id: string;
  title: string;
  composer: string | null;
  instrument: string | null;
  /** "musicxml" = playable here, "external" = links out (PDF). */
  kind: string | null;
  musicxml_url: string;
  /** The passage, when the teacher assigned a slice: printed bar numbers
   *  (1-based, inclusive) and an optional starting tempo. Null/absent = the
   *  whole piece (and older servers never send them). */
  bars_from?: number | null;
  bars_to?: number | null;
  start_bpm?: number | null;
}

/** A Classwork topic — the heading assignments group under on the Classwork
 *  tab ("Scales", "Week 3"), mirroring Google Classroom. */
export interface ClassTopic {
  id: number;
  name: string;
  position: number;
}

/** One announcement on the class Stream (teacher-only to write). */
export interface StreamPost {
  id: number;
  body: string;
  created_at: string;
  author: CommunityUser;
}

/** One assignment the teacher posted to a class. */
export interface Assignment {
  id: number;
  title: string;
  body: string;
  /** Display name of the FIRST attached piece (also set from `piece.title`), or null. */
  piece_title: string | null;
  /** Every attached Library piece, in the order the teacher attached them — tap
   *  one to open its sheet music. Empty when the assignment has no piece, or
   *  carries only a legacy free-text `piece_title`. Absent (undefined) from a
   *  server that predates multi-piece — read it through `assignmentPieces`. */
  pieces?: AssignmentPiece[];
  /** The first attached piece. Kept for the pre-multi-piece shape; prefer
   *  `assignmentPieces(assignment)`, which handles both. */
  piece: AssignmentPiece | null;
  /** Optional due date "YYYY-MM-DD", or null. */
  due_at: string | null;
  /** The Classwork topic this files under, or null/absent for no topic. */
  topic_id?: number | null;
  created_at: string;
  author: CommunityUser;
  /** Whether you (the viewer) have turned this in. */
  done: boolean;
  /** How many members have turned it in (the teacher's turn-in count). */
  done_count: number;
  /** Whether YOU have at least one graded play-through of the attached piece.
   *  That's PRACTICE, not a turn-in — see `submitted`. */
  verified: boolean;
  /** How many graded play-throughs you've recorded on it. */
  attempts: number;
  /** Your best graded score (0–100) across those runs, or null before any. */
  best_score: number | null;
  /** How many members have a graded run (the teacher's verified count). */
  verified_count: number;
  /** `"source:ext_id"` of each attached piece YOU have a graded run of, so a
   *  multi-piece assignment ticks off one piece at a time. Absent from a server
   *  that predates multi-piece — read it through `playedPieceKeys`. */
  played_pieces?: string[];
  /** True when this assignment is turned in by submitting a take rather than
   *  ticking a box — either because it sets a piece (engine-graded) or because
   *  the teacher asked for a recording of something not in the Library. Absent
   *  from a server that predates submissions; read via `requiresRecording`. */
  requires_recording?: boolean;
  /** The teacher asked for a recorded take of something the Library doesn't
   *  have (the recital piece, a school part). Set only on a piece-less
   *  assignment. */
  needs_recording?: boolean;
  /** The teacher's own PDF part, when they attached one — the case the Library
   *  can't serve (a scan or a publisher part, not a catalogue score). Null when
   *  there is none; absent from a server that predates attachments.
   *
   *  A PDF has no notes the scorer can read, so an assignment carrying one is
   *  practised, recorded and turned in as a take that the teacher marks by ear.
   *  Fetch the bytes with `community.assignmentAttachment`. */
  attachment?: { filename: string; size_bytes: number } | null;
  /** Nothing can grade this automatically — the take is evidence and the
   *  teacher's hand mark is the only score it will get. */
  ungraded?: boolean;
  /** Whether YOU have turned in a take (recording + grade) on this. */
  submitted?: boolean;
  /** How many students have turned in a take (the teacher's count). */
  submitted_count?: number;
  /** Your best score across the takes you turned in, or null before any. This is
   *  the EFFECTIVE mark: the teacher's override where they set one. */
  submitted_best?: number | null;
  /** What the grading engine itself scored, kept beside `submitted_best` so an
   *  overridden grade shows both numbers instead of quietly changing. */
  engine_best?: number | null;
  /** Whether a teacher has hand-marked any of your takes on this. */
  overridden?: boolean;
  /** When you last turned one in (ISO), or null. */
  submitted_at?: string | null;
  /** Where this assignment stands against its deadline, for you. Computed
   *  server-side so every surface agrees on what "soon" means. */
  due_state?: DueState;
  /** Whether your FIRST turn-in landed after the due day. */
  late?: boolean;
  /** Lines in the private feedback thread on YOUR work (a teacher sees their
   *  own, which is nobody's — they read `comment_total` instead). */
  comment_count?: number;
  /** When the last line in your thread arrived (ISO), or null. */
  comment_last_at?: string | null;
  /** How many of those someone else wrote — i.e. a reply waiting for you. */
  comments_from_others?: number;
  /** Every feedback line on this assignment across the class (teacher's view). */
  comment_total?: number;
}

/** How an assignment stands against its due date. `none` = no deadline set,
 *  `done` = already turned in so the deadline no longer matters. */
export type DueState = "none" | "done" | "overdue" | "today" | "soon" | "later";

/** The `source` marking an attached item as a scale rather than a Library score.
 *  A scale has no sheet-music URL — it's generated on the device — so the client
 *  opens the Scales tool for it instead of the reader. */
export const SCALE_SOURCE = "scale";

/** Whether an attached item is a scale rather than a Library score. */
export function isScalePiece(piece: AssignmentPiece): boolean {
  return piece.source === SCALE_SOURCE;
}

/** One line in the private feedback thread on a student's work. */
export interface AssignmentComment {
  id: number;
  body: string;
  created_at: string;
  author: CommunityUser;
  /** Whether the teacher wrote it (vs the student whose thread this is). */
  from_teacher: boolean;
}

/** A private feedback thread: whose work it's about, and what's been said. */
export interface CommentThread {
  student: CommunityUser;
  comments: AssignmentComment[];
}

/** The Library identity of an attached piece — the key runs are matched on. */
export function pieceKey(piece: AssignmentPiece): string {
  return `${piece.source}:${piece.ext_id}`;
}

/** The slice a piece asks for, shaped for the play session's section bracket
 *  (usePendingPassage), or null when it's the whole piece at the player's own
 *  tempo. A lone start_bpm still counts — "whole piece, but start it slow". */
export function piecePassage(
  piece: AssignmentPiece,
): { from?: number; to?: number; bpm?: number } | null {
  const out: { from?: number; to?: number; bpm?: number } = {};
  if (piece.bars_from != null && piece.bars_to != null) {
    out.from = piece.bars_from;
    out.to = piece.bars_to;
  }
  if (piece.start_bpm != null) out.bpm = piece.start_bpm;
  return out.from != null || out.bpm != null ? out : null;
}

/** "Bars 12–24 · start at ♩=60", for the assignment card and the homework step
 *  — so the student knows the slice before the sheet opens on it. */
export function passageLabel(piece: AssignmentPiece): string | null {
  const parts: string[] = [];
  if (piece.bars_from != null && piece.bars_to != null) {
    parts.push(
      piece.bars_from === piece.bars_to
        ? `Bar ${piece.bars_from}`
        : `Bars ${piece.bars_from}–${piece.bars_to}`,
    );
  }
  if (piece.start_bpm != null) parts.push(`start at ♩=${piece.start_bpm}`);
  return parts.length ? parts.join(" · ") : null;
}

/** Every piece attached to an assignment. Falls back to the single-piece field a
 *  server that predates multi-piece sends, so callers only handle one shape. */
export function assignmentPieces(assignment: Assignment): AssignmentPiece[] {
  if (assignment.pieces) return assignment.pieces;
  return assignment.piece ? [assignment.piece] : [];
}

/** Which of an assignment's pieces you've already played (as `pieceKey`s). An
 *  older server sends no per-piece detail, so a verified single-piece assignment
 *  counts its one piece. */
export function playedPieceKeys(assignment: Assignment): Set<string> {
  if (assignment.played_pieces) return new Set(assignment.played_pieces);
  const pieces = assignmentPieces(assignment);
  return assignment.verified && pieces.length === 1
    ? new Set([pieceKey(pieces[0])])
    : new Set();
}

/** Whether this assignment is turned in by submitting a graded take rather than
 *  by ticking a box — true whenever the teacher attached something to play. A
 *  server that predates submissions doesn't say, so infer it from the pieces. */
export function requiresRecording(assignment: Assignment): boolean {
  return assignment.requires_recording ?? assignmentPieces(assignment).length > 0;
}

/** One take a student turned in: the grade, and the id to play the recording
 *  back with `submissionAudio`. */
export interface AssignmentSubmission {
  id: number;
  /** The mark that counts — the teacher's override where they set one. */
  score: number;
  /** What the grading engine scored, always. Differs from `score` only on an
   *  overridden take, and is shown beside it rather than replaced. */
  engine_score?: number;
  /** The teacher's own mark, or null when they haven't set one. */
  override_score?: number | null;
  /** Why they moved it. */
  override_note?: string | null;
  override_at?: string | null;
  /** Whether this take landed after the assignment's due day. */
  late?: boolean;
  notes_hit: number | null;
  notes_total: number | null;
  duration_s: number | null;
  submitted_at: string;
  /** Which of the assignment's pieces it was, when the run named one. */
  piece_title: string | null;
  /** False once the recording has aged out; the score stays on the record. */
  has_audio: boolean;
  mime: string | null;
  size_bytes: number | null;
}

/** One student's standing on an assignment (a row of the teacher's progress roster). */
export interface AssignmentProgressRow {
  user: CommunityUser;
  done: boolean;
  done_at: string | null;
  verified: boolean;
  attempts: number;
  best_score: number | null;
  last_played_at: string | null;
  /** How many of the assignment's pieces they've played (of `pieces_total`). */
  pieces_played?: number;
  /** Whether they've turned in a take. */
  submitted?: boolean;
  /** The takes they turned in, newest first. Absent from an older server. */
  submissions?: AssignmentSubmission[];
  /** Best score across those takes. */
  submitted_best?: number | null;
  submitted_at?: string | null;
  /** Whether their FIRST turn-in was after the due day. */
  late?: boolean;
  /** Whether a teacher hand-marked any of their takes. */
  overridden?: boolean;
  /** Seconds they've actually PLAYED on this assignment — mic-verified, so a
   *  part left open on a stand doesn't count. For a PDF part it's the only sign
   *  of work before the take arrives. Absent from an older server. */
  practice_seconds?: number;
  /** Lines in the private feedback thread with this student. */
  comment_count?: number;
  comment_last_at?: string | null;
  /** False when they've turned something in and you haven't written back —
   *  the roster's "still owes a reply" signal. */
  replied?: boolean;
}

/** The teacher's per-student view of one assignment: students who turned in a
 *  take first (best score high to low), then those only practising it, then
 *  everyone who hasn't started. */
export interface AssignmentProgress {
  assignment: {
    id: number;
    title: string;
    piece_title: string | null;
    /** Titles of every attached piece; absent from a pre-multi-piece server. */
    piece_titles?: string[];
    pieces_total?: number;
    due_at: string | null;
    due_state?: DueState;
    requires_recording?: boolean;
  };
  students: AssignmentProgressRow[];
  counts: {
    students: number;
    verified: number;
    done: number;
    submitted?: number;
    late?: number;
    /** Turned something in but not yet replied to — the teacher's to-do list. */
    awaiting_reply?: number;
  };
}

/** The full view of a class — roster + assignments (create/join/get all return this). */
export interface ClassroomDetail {
  id: number;
  name: string;
  /** The shareable join code — teacher-only; "" for a student. */
  code: string;
  created_at: string;
  owner: CommunityUser;
  role: ClassRole;
  is_owner: boolean;
  member_count: number;
  members: ClassroomMember[];
  /** Join requests awaiting the teacher's decision. Always [] for a student
   *  (it's teacher-only data). */
  pending: PendingRequest[];
  /** Classwork topic headings, in the teacher's order. Absent from an older server. */
  topics?: ClassTopic[];
  /** Stream announcements, newest first. Absent from an older server. */
  posts?: StreamPost[];
  assignments: Assignment[];
  /** Whether classmates can see the class practice board (the teacher's switch).
   *  Absent from an older server → on. */
  show_leaderboard?: boolean;
}

/**
 * One student on the teacher's roster, with their practice.
 *
 * Aggregate by design: minutes and dates, never what they played and never a
 * recording. The server keeps it that way (classroom.py class_students); this
 * type is the record of what the teacher is entitled to see.
 */
export interface ClassStudent {
  user: CommunityUser;
  /** Minutes practised in the last 7 days. */
  minutes_7d: number;
  /** Lifetime minutes, which may include practice older than the window. */
  minutes_total: number;
  /** "YYYY-MM-DD" of their last practice, or null if they never have. */
  last_practised: string | null;
  /** Whole days since that. **null means never practised at all**, which is a
   *  different thing from a large number and reads differently. */
  days_since: number | null;
  /** Oldest → newest, one entry per day of the window, silent days as 0. */
  minutes_by_day: number[];
  /** Assignments in this class they've turned something in for. */
  turned_in: number;
  /** Graded play-throughs logged in this class (practice, not turn-ins). */
  attempts: number;
  best_score: number | null;
}

export interface ClassStudents {
  students: ClassStudent[];
  assignment_count: number;
  /** How many days `minutes_by_day` covers. */
  window_days: number;
  /** The server's today, so the client dates the sparkline without drifting
   *  across a timezone boundary. */
  today: string;
}

/** One student's row of the gradebook — cells in the same order as
 *  `ClassGrades.assignments`. */
export interface GradebookCell {
  assignment_id: number;
  /** The grade in the book: their best turned-in score, or null. Effective —
   *  the teacher's override where they set one. */
  score: number | null;
  /** The engine's own best, so an overridden cell can show it was moved. */
  engine_score?: number | null;
  overridden?: boolean;
  /** Whether their first turn-in was after the due day. */
  late?: boolean;
  /** Best practice-run score (context for a not-yet-turned-in piece). */
  best_score: number | null;
  attempts: number;
  submitted: boolean;
  done: boolean;
}

export interface GradebookRow {
  user: CommunityUser;
  /** Mean of this student's turned-in scores, or null before any. */
  average: number | null;
  cells: GradebookCell[];
}

/** One assignment on the student's own record (their half of the gradebook). */
export interface MyGradeRow {
  id: number;
  title: string;
  due_at: string | null;
  due_state: DueState;
  topic_id: number | null;
  created_at: string;
  requires_recording: boolean;
  /** Handed in as a take that nothing can grade automatically — waiting on the
   *  teacher's mark, which is NOT the same as not having handed it in. */
  ungraded: boolean;
  /** The effective mark: the teacher's where they set one, else the engine's. */
  score: number | null;
  engine_score: number | null;
  overridden: boolean;
  best_score: number | null;
  attempts: number;
  submitted: boolean;
  late: boolean;
  done: boolean;
  comment_count: number;
  comments_from_others: number;
}

/** A student's own arc through the class. Deliberately carries no class average
 *  and no ranking — it's their record, not their standing against classmates. */
export interface MyGrades {
  assignments: MyGradeRow[];
  average: number | null;
  counts: {
    assignments: number;
    turned_in: number;
    overdue: number;
    graded: number;
    /** Handed in and waiting on the teacher to mark it. */
    awaiting_mark: number;
  };
}

/** The teacher's Grades tab: every active student × every assignment. */
export interface ClassGrades {
  assignments: {
    id: number;
    title: string;
    due_at: string | null;
    due_state?: DueState;
    topic_id: number | null;
    requires_recording: boolean;
    /** Class average of turned-in scores on this assignment, or null. */
    average: number | null;
  }[];
  students: GradebookRow[];
}

/** The optional extras on a new assignment (title is required separately). */
export interface NewAssignment {
  title: string;
  body?: string;
  /** The Library pieces to attach — the first one's title becomes the
   *  assignment's piece_title. */
  pieces?: AssignmentPiece[];
  /** Legacy free-text piece name; ignored by newer composers in favour of `piece`. */
  piece_title?: string | null;
  due_at?: string | null;
  /** The Classwork topic to file it under (one of the class's topic ids). */
  topic_id?: number | null;
  /** Ask for a recorded take of something the Library doesn't have. Only
   *  meaningful with no pieces attached. */
  needs_recording?: boolean;
}

/** The fields of a posted assignment a teacher can change. Presence is the
 *  signal — a key that isn't here is left alone, and `due_at: null` /
 *  `topic_id: null` clear those fields rather than meaning "unchanged". */
export interface AssignmentEdit {
  title?: string;
  body?: string;
  due_at?: string | null;
  topic_id?: number | null;
  /** Replaces the whole attached set; `[]` detaches everything. */
  pieces?: AssignmentPiece[];
  needs_recording?: boolean;
}

/** A piece saved to a player's repertoire (a reference into the sheet-music library). */
export interface RepertoireItem {
  id: number;
  source: string;
  ext_id: string;
  title: string;
  composer: string | null;
  instrument: string | null;
  kind: string | null;
  /** Server path to the MusicXML — resolved against the API base when fetched. */
  musicxml_url: string;
  created_at: string;
}

/** Fields needed to save a library score to the repertoire (see addRepertoire). */
export interface NewRepertoireItem {
  source: string;
  ext_id: string;
  title: string;
  composer?: string | null;
  instrument?: string | null;
  kind?: string | null;
  musicxml_url: string;
}

/** Same-passage progress on a shared take — see community/progress.ts, which builds
 *  it from the device's own history (the server can only range-check it). */
export interface PostProgress {
  prev_score: number;
  /** Local calendar day of the earlier take, 'YYYY-MM-DD'. */
  prev_at: string;
  takes: number;
  measure?: number;
  measure_from?: number;
  measure_to?: number;
}

export interface Post {
  id: number;
  author: CommunityUser;
  caption: string;
  /** Practice-run attachment (all null for a plain text post). */
  piece_title: string | null;
  score: number | null;
  kind: "live" | "upload" | null;
  /** Note-grade breakdown of the shared take, null when it wasn't sent. */
  grades: { green: number; yellow: number; red: number } | null;
  /** Metronome tempo the take was played at, when there was one. */
  bpm: number | null;
  /** How the take compares with an earlier one of the same piece, null when there
   *  is no take old enough to compare against (see PROGRESS_MIN_SPAN_DAYS). */
  progress: PostProgress | null;
  created_at: string;
  like_count: number;
  comment_count: number;
  liked_by_me: boolean;
  is_mine: boolean;
}

export interface PostComment {
  id: number;
  author: CommunityUser;
  text: string;
  created_at: string;
}

/** How many comments one page of a thread holds — the server's cap, asked for
 *  explicitly so a full page is a reliable sign that older ones exist. */
export const COMMENT_PAGE = 50;

/** The optional practice-run fields of a new post (see community/share.ts). */
export interface PostAttachment {
  piece_title: string;
  score: number;
  kind: "live" | "upload";
  /** The take's note-grade breakdown — what the score is actually made of. */
  greens?: number;
  yellows?: number;
  reds?: number;
  bpm?: number;
  progress?: PostProgress;
}

export interface AuthResponse {
  token: string;
  user: Profile;
}

/** register() no longer signs you in directly: a code is emailed to the address and
 *  the account stays unverified (no session) until it's entered. `verifyEmail` then
 *  returns the real AuthResponse. `dev_code` is only present on a dev server with
 *  TENTACLE_EMAIL_DEV_ECHO set (no mail server) — used to test the flow locally. */
export interface RegisterResponse {
  email_verification_required: true;
  email: string;
  dev_code?: string;
}

/** registerChild() signs the child in at once — there is no email of theirs to
 *  confirm — and the account waits, `pending`, for the code the PARENT was
 *  emailed to be entered in Settings. `dev_code` as on RegisterResponse. */
export interface ChildRegisterResponse extends AuthResponse {
  parent_consent_required: true;
  dev_code?: string;
}

/** The one path that ANSWERS the age gate — never intercepted, or a 403 on the
 *  answer itself would ask again forever. */
const AGE_GATE_PATH = "/community/me/age-gate";

/**
 * Shows the birth-year prompt and resolves once the account has answered:
 * true when it came back `granted` (the caller's request is worth retrying),
 * false when the player dismissed it or answered under-13 (`pending`, which
 * would only 403 again — see AgeGatePrompt).
 */
export type AgeGateHandler = () => Promise<boolean>;

let ageGateHandler: AgeGateHandler | null = null;
/** One prompt for N concurrent 403s: the pollers and syncs all fail at once, and
 *  stacking a modal per failure would be unusable. Every waiter shares this. */
let ageGateInFlight: Promise<boolean> | null = null;

/** Registered by the app root (AgeGatePrompt) — null unregisters. */
export function setAgeGateHandler(fn: AgeGateHandler | null): void {
  ageGateHandler = fn;
}

function runAgeGate(): Promise<boolean> {
  if (!ageGateHandler) return Promise.resolve(false);
  if (ageGateInFlight == null) {
    ageGateInFlight = ageGateHandler().finally(() => {
      ageGateInFlight = null;
    });
  }
  return ageGateInFlight;
}

/**
 * The same gate, for the API modules that do not go through `request` above.
 *
 * The interceptor was written into this module's own request helper, so it covers
 * exactly the paths that use it — and the server gates more than that. Anything
 * routed through the student model or the lesson uploader talks to the same
 * `_require_consent` dependency and gets the same 403, but reaches it on a raw
 * fetch: no prompt, no replay, and (for ingest) a `catch { return false }` that
 * drops the take without a word. So the two halves of the gate are exported here
 * — "is this that 403?" and "ask, once, shared with every other waiter" — rather
 * than copied, because a second copy of the prompt would stack two modals on the
 * concurrent 403s the pollers and syncs produce.
 */
export function isAgeGateResponse(res: Response, token: string | null, path: string): boolean {
  return (
    token != null && // a 403 with no session isn't an account we can gate
    path !== AGE_GATE_PATH &&
    res.status === 403 &&
    res.headers.get("X-Consent-Required") === "age_unknown"
  );
}

/** Show the birth-year prompt (or join the one already up); true when the answer
 *  was `granted`, i.e. the blocked request is worth sending again. */
export function askAgeGate(): Promise<boolean> {
  return runAgeGate();
}

/**
 * Whether this failure is the *legacy-account* age gate — the one case the app
 * can fix in place by asking.
 *
 * Deliberately 403-only. The server sends `age_unknown` on BOTH a 400 (a provider
 * SIGN-UP that skipped the gate) and a 403 (a write from an already-signed-in
 * account that never answered it). The 400 belongs to the sign-in flow, which
 * already holds the verified provider token and re-exchanges it with the answers
 * (Welcome.tsx `submitAgeGate`) — intercepting it here would race that.
 */
export function isLegacyAgeGate(err: unknown, token: string | null, path: string): boolean {
  return (
    token != null && // a 403 with no session isn't an account we can gate
    path !== AGE_GATE_PATH &&
    err instanceof ApiError &&
    err.status === 403 &&
    err.consentRequired === "age_unknown"
  );
}

/**
 * One request, with the legacy age gate resolved in place.
 *
 * An account created before the gate became mandatory (every pre-gate Google /
 * Apple sign-in) sits on `consent_status='none'`, which the server fails closed:
 * every social write, studio, lesson upload and student-model ingest 403s. Those
 * accounts hold a valid session and so never re-run sign-in — nothing would ever
 * ask them. Here we ask, then replay the request that provoked it.
 *
 * Retried exactly once: only a `granted` answer resolves true, so a dismissal or
 * an under-13 `pending` falls through to the original error and the caller's
 * existing `catch` behaves as it always did.
 */
async function request<T>(
  path: string,
  token: string | null,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  try {
    return await requestOnce<T>(path, token, init);
  } catch (err) {
    if (!isLegacyAgeGate(err, token, path)) throw err;
    if (!(await runAgeGate())) throw err;
    return requestOnce<T>(path, token, init);
  }
}

async function requestOnce<T>(
  path: string,
  token: string | null,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  // A token, or a body: the tokenless POSTs are the sign-in family (login, register,
  // OAuth exchange, verification codes) — a password in the clear is worse than a
  // bearer token in the clear. Tokenless GETs are public reads and stay unguarded.
  if (token != null || init?.body !== undefined) guardCleartext();
  // Same deadline as api/client's request, and for the same reason: a captive
  // portal accepts the connection and never answers, so with nothing to abort it
  // the request would not reject, the OfflineBar would stay down, and the studio
  // heartbeat's bare 12s interval would stack one dead socket on another. Every
  // body here is JSON, so there is no upload ceiling to pick between.
  const deadline = requestDeadline(REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${apiBaseUrl()}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: deadline.signal,
    });
    consecutiveFailures = 0;
    useConnectivity.getState().setOnline(true); // the server answered — we're online
  } catch {
    // Same two-strike debounce as api/client's request, and for the same reason:
    // one blip shouldn't flash the OfflineBar. This used to be missing entirely, so
    // a whole class screen could say "Can't reach the practice server" while the app
    // still believed it was online and showed no offline banner at all.
    if (++consecutiveFailures >= 2) useConnectivity.getState().setOnline(false);
    throw new Error(
      "Can't reach the practice server. Check that it's running, and the server address in Settings.",
    );
  } finally {
    deadline.cancel();
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    let detail = body;
    try {
      detail = (JSON.parse(body) as { detail?: string }).detail ?? body;
    } catch {
      /* not JSON */
    }
    if (typeof detail !== "string") detail = "request failed";
    if (detail.length > 300) detail = `${detail.slice(0, 300)}…`;
    throw new ApiError(detail || `API ${res.status} ${res.statusText}`, res);
  }
  return res.json() as Promise<T>;
}

/**
 * The bare fetch the multipart uploads and the blob downloads use, with the same
 * deadline and offline accounting as requestOnce.
 *
 * Four classroom calls bypass requestOnce because their bodies are not JSON (a
 * part or a take goes up as multipart, and comes back down as a blob), and they
 * were left with a bare fetch: no deadline, so on a captive portal — which
 * accepts the connection and never answers — "Turn in" sat on its spinner until
 * the WebView's own idle timeout, and no strike against the connectivity
 * store, so the OfflineBar never came up to explain it. `ms` is the upload
 * ceiling for a body going up and the ordinary one for a read.
 */
export async function fetchWithDeadline(
  url: string,
  init: RequestInit,
  ms: number,
): Promise<Response> {
  const deadline = requestDeadline(ms);
  try {
    const res = await fetch(url, { ...init, signal: deadline.signal });
    consecutiveFailures = 0;
    useConnectivity.getState().setOnline(true);
    return res;
  } catch (err) {
    if (++consecutiveFailures >= 2) useConnectivity.getState().setOnline(false);
    throw err;
  } finally {
    deadline.cancel();
  }
}

/** What the server wants before it will accept this account's data.
 *  `age_unknown`               — nobody ever asked this account's age; ask and retry.
 *  `parental_consent_required` — under-13, waiting on verifiable parental consent.
 *  `parent_signup_required`    — a provider sign-up answered under-13: no account
 *                                is made from a provider identity (it is an email of
 *                                the child's); sign up with a username and a parent's
 *                                email instead. Sent on the 400 only. */
export type ConsentRequirement =
  | "age_unknown"
  | "parental_consent_required"
  | "parent_signup_required";

/** An Error that keeps the bits of the response callers need to branch on.
 *  Still a plain Error to anyone who only reads `.message`, so existing
 *  `catch (err) { setError((err as Error).message) }` sites are unaffected. */
export class ApiError extends Error {
  readonly status: number;
  /** The X-Consent-Required header, when the server sent one. */
  readonly consentRequired: ConsentRequirement | null;
  /** Whether the API itself answered, as opposed to something in front of it.
   *  Every refusal the server writes is JSON (FastAPI's `{"detail": …}`, and the
   *  500 middleware's too); an edge or proxy page is HTML. A caller that acts
   *  destructively on a status — dropping a class's offline copy on a 403 — has
   *  to know which it is looking at. */
  readonly fromApi: boolean;

  constructor(message: string, res: Response) {
    super(message);
    this.name = "ApiError";
    this.status = res.status;
    const h = res.headers.get("X-Consent-Required");
    this.consentRequired =
      h === "age_unknown" || h === "parental_consent_required" || h === "parent_signup_required"
        ? h
        : null;
    this.fromApi = /\bjson\b/i.test(res.headers.get("Content-Type") ?? "");
  }
}

/** True when the server is saying "we never established this account's age".
 *  It comes back two ways — 400 on a provider sign-up that skipped the gate, and
 *  403 on a write from a legacy account that never answered it — and the client
 *  answers both the same way: ask for a birth year, then retry. */
export function needsAgeGate(err: unknown): boolean {
  return err instanceof ApiError && err.consentRequired === "age_unknown";
}

/** True when a provider sign-up was refused because its age answer was under-13.
 *  The held Google/Firebase identity is an email of the child's, which the parent
 *  path never collects, so the server makes no account from it — and the client
 *  must not retry the token: the way forward is the username sign-up, which asks
 *  for a parent's email (community/parentConsent.ts providerAgeGateRoute decides
 *  the same thing before the token goes out; this is for when the server answers
 *  first, e.g. an old build that still sent the token). */
export function isChildProviderRefusal(err: unknown): boolean {
  return err instanceof ApiError && err.consentRequired === "parent_signup_required";
}

export const community = {
  register(
    username: string,
    email: string,
    password: string,
    displayName: string | undefined,
    birthYear: number,
    acceptedTerms: boolean,
    // Optional so an older caller (before the sign-up role picker) still compiles;
    // the sign-up form always passes it, and the server defaults a missing value to
    // 'student' anyway.
    role: ClassRole = "student",
    // 1–12. The sign-up form always passes it; the server judges a missing month
    // on the year alone, which is the December-born 12-year-old the month exists
    // to catch — so a caller that can ask for it must.
    birthMonth?: number,
  ): Promise<RegisterResponse> {
    return request<RegisterResponse>("/community/register", null, {
      method: "POST",
      body: {
        username,
        email,
        password,
        display_name: displayName || null,
        birth_year: birthYear,
        birth_month: birthMonth ?? null,
        accepted_terms: acceptedTerms,
        role,
      },
    });
  },

  /** An under-13's sign-up: a username, a password and a PARENT's email — never
   *  the child's own. Server-native even when Firebase owns every other
   *  credential (Firebase allows one account per address, and the parent's is
   *  shared by their own account and every child of theirs). The server judges
   *  the path on the birth date, so the caller must have decided "child" by the
   *  same rule (community/parentConsent.ts signupPath) or the server answers 400. */
  registerChild(
    username: string,
    password: string,
    displayName: string | undefined,
    birthYear: number,
    birthMonth: number,
    acceptedTerms: boolean,
    parentEmail: string,
    role: ClassRole = "student",
  ): Promise<ChildRegisterResponse> {
    return request<ChildRegisterResponse>("/community/register", null, {
      method: "POST",
      body: {
        username,
        password,
        display_name: displayName || null,
        birth_year: birthYear,
        birth_month: birthMonth,
        accepted_terms: acceptedTerms,
        parent_email: parentEmail,
        role,
      },
    });
  },

  /** Ask the server to (re)send the parent's consent code for the signed-in
   *  pending account. `parentEmail` is required when none is on file, optional
   *  to re-send to the stored one, or given to replace it. Answers the masked
   *  address it went to. */
  requestParentConsent(
    token: string,
    parentEmail?: string,
  ): Promise<{ ok: boolean; parent_email: string; dev_code?: string }> {
    return request<{ ok: boolean; parent_email: string; dev_code?: string }>(
      "/community/consent/parent/request",
      token,
      { method: "POST", body: { parent_email: parentEmail ?? null } },
    );
  },

  /** Enter the code the parent was emailed. On the right code the account's
   *  consent_status becomes "granted"; the caller refreshes the profile. */
  submitParentConsent(
    token: string,
    code: string,
  ): Promise<{ consent_status: string; changed: boolean }> {
    return request<{ consent_status: string; changed: boolean }>(
      "/community/consent/parent",
      token,
      { method: "POST", body: { code } },
    );
  },

  /** Confirm a just-registered account with the emailed code; returns the first
   *  real session (token + profile). */
  verifyEmail(username: string, code: string): Promise<AuthResponse> {
    return request<AuthResponse>("/community/verify-email", null, {
      method: "POST",
      body: { username, code },
    });
  },

  /** Re-send the verification code for a pending account. Always resolves ok (the
   *  server never reveals whether the username exists / is already verified). */
  resendVerification(username: string): Promise<{ ok: boolean; dev_code?: string }> {
    return request<{ ok: boolean; dev_code?: string }>("/community/resend-verification", null, {
      method: "POST",
      body: { username },
    });
  },

  login(username: string, password: string): Promise<AuthResponse> {
    return request<AuthResponse>("/community/login", null, {
      method: "POST",
      body: { username, password },
    });
  },

  /** Sign in (or sign up) with a Google ID token from the native Google SDK; the
   *  server verifies it and find-or-creates the account. Same shape as login. */
  /** Exchange a Google ID token for a session. `gate` is only read when the
   *  identity has no account yet — creating one always runs the age gate, and the
   *  server 400s (X-Consent-Required: age_unknown) without it. A returning user
   *  passes nothing and is never re-asked. */
  loginWithGoogle(
    idToken: string,
    gate?: { birthYear?: number; birthMonth?: number; acceptedTerms?: boolean },
  ): Promise<AuthResponse> {
    return request<AuthResponse>("/community/oauth/google", null, {
      method: "POST",
      body: {
        id_token: idToken,
        birth_year: gate?.birthYear ?? null,
        birth_month: gate?.birthMonth ?? null,
        accepted_terms: gate?.acceptedTerms ?? false,
      },
    });
  },

  /** Answer the age gate for an existing account that was never asked — i.e. any
   *  account created before the gate became mandatory (every Google/Apple one).
   *  Those now fail writes with 403 age_unknown until this is called once. */
  resolveAgeGate(
    token: string,
    birthYear: number,
    acceptedTerms: boolean,
    birthMonth?: number,
  ): Promise<{ consent_status: string; changed: boolean }> {
    return request<{ consent_status: string; changed: boolean }>(
      // The constant the interceptor exempts — same string, so they can't drift.
      AGE_GATE_PATH,
      token,
      {
        method: "POST",
        body: {
          birth_year: birthYear,
          birth_month: birthMonth ?? null,
          accepted_terms: acceptedTerms,
        },
      },
    );
  },

  /** Exchange a Firebase ID token (any provider) for a Tentacle session; the
   *  server verifies it and find-or-creates the account. The optional fields are
   *  only read when the account doesn't exist yet — the handle chosen on the
   *  sign-up form plus the age/Terms answers; omitted (e.g. on plain sign-in or
   *  Google-through-Firebase) a new account gets a handle derived from the email. */
  loginWithFirebase(
    idToken: string,
    opts?: {
      username?: string;
      displayName?: string;
      birthYear?: number;
      birthMonth?: number;
      acceptedTerms?: boolean;
      /** Student vs teacher, for a brand-new account (ignored when the identity
       *  already has one). */
      role?: ClassRole;
    },
  ): Promise<AuthResponse> {
    return request<AuthResponse>("/community/oauth/firebase", null, {
      method: "POST",
      body: {
        id_token: idToken,
        username: opts?.username || null,
        display_name: opts?.displayName || null,
        birth_year: opts?.birthYear ?? null,
        birth_month: opts?.birthMonth ?? null,
        accepted_terms: opts?.acceptedTerms ?? false,
        role: opts?.role ?? null,
      },
    });
  },

  /**
   * Revoke this session. Pass the device's push token (notifications/push
   * `currentDeviceToken()`) so the server silences THIS device in the same call:
   * un-registering afterwards is too late — the session it would authenticate with
   * is already gone, so the 401 leaves the phone still buzzing for the account that
   * just signed out.
   */
  logout(token: string, deviceToken?: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>("/community/logout", token, {
      method: "POST",
      body: { device_token: deviceToken ?? "" },
    });
  },

  /** Permanently delete the signed-in account and all data it owns (irreversible). */
  deleteAccount(token: string): Promise<{ deleted: boolean }> {
    return request<{ deleted: boolean }>("/community/me", token, { method: "DELETE" });
  },

  /** Report a post / comment / user to the moderation queue. */
  report(
    token: string,
    targetType: "post" | "comment" | "user",
    targetId: number,
    reason: string,
  ): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>("/community/reports", token, {
      method: "POST",
      body: { target_type: targetType, target_id: targetId, reason },
    });
  },

  /** Block a user — hides each other's posts/comments and severs any follow. */
  blockUser(token: string, username: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(
      `/community/users/${encodeURIComponent(username)}/block`,
      token,
      { method: "PUT" },
    );
  },

  unblockUser(token: string, username: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(
      `/community/users/${encodeURIComponent(username)}/block`,
      token,
      { method: "DELETE" },
    );
  },

  /** Full export of the account's data as a JSON bundle (GDPR/CCPA). */
  exportData(token: string): Promise<unknown> {
    return request<unknown>("/community/me/export", token);
  },

  /** Is a username free to claim? Drives the live availability check in the
   *  profile editor (and sign-up). Returns a human `reason` when not available. */
  checkUsername(
    username: string,
    token: string | null,
  ): Promise<{ available: boolean; reason: string | null }> {
    return request<{ available: boolean; reason: string | null }>(
      `/community/username-available?username=${encodeURIComponent(username)}`,
      token,
    );
  },

  /** Change the signed-in account's username; returns the refreshed profile. */
  changeUsername(token: string, username: string): Promise<Profile> {
    return request<Profile>("/community/username", token, {
      method: "POST",
      body: { username },
    });
  },

  /** Change the password. Revokes every OTHER session server-side; the caller's
   *  current session stays signed in. */
  changePassword(
    token: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>("/community/password", token, {
      method: "POST",
      body: { current_password: currentPassword, new_password: newPassword },
    });
  },

  me(token: string): Promise<Profile> {
    return request<Profile>("/community/me", token);
  },

  editProfile(
    token: string,
    edits: {
      display_name?: string;
      bio?: string;
      instrument?: string;
      avatar?: string;
      /** Up to 3 badge ids to feature; `[]` clears the selection. */
      featured_badges?: string[];
    },
  ): Promise<Profile> {
    return request<Profile>("/community/me", token, { method: "PATCH", body: edits });
  },

  /** Mirror the device's XP + unlocked badges so they show on the public profile. */
  syncStats(token: string, xp: number, badges: string[]): Promise<Profile> {
    return request<Profile>("/community/me/stats", token, {
      method: "PUT",
      body: { xp, badges },
    });
  },

  /** Mirror the Studio's recent per-day practised minutes (keyed by local
   *  "YYYY-MM-DD"); returns the fresh lifetime total. Feeds the leaderboard. */
  syncPracticeMinutes(
    token: string,
    minutes: Record<string, number>,
  ): Promise<{ total_minutes: number }> {
    return request<{ total_minutes: number }>("/community/me/practice-minutes", token, {
      method: "PUT",
      body: { minutes },
    });
  },

  /** The account's own practised minutes — the recent per-day tail plus the
   *  lifetime total, so a fresh device can restore practice time instead of
   *  starting the hours clock at zero. */
  practiceMinutes(token: string): Promise<{
    minutes: Record<string, number>;
    total_minutes: number;
  }> {
    return request<{ minutes: Record<string, number>; total_minutes: number }>(
      "/community/me/practice-minutes",
      token,
    );
  },

  /** The practice-time leaderboard. `scope` "friends" ranks you + who you follow;
   *  `window` "week" sums the calendar week so far, from Monday — the same days the
   *  home screen's "This week" counts, rather than a rolling 7. Day keys are the
   *  device's LOCAL days, so `weekStart` carries the viewer's own Monday (without it
   *  the server falls back to a UTC one, which is a day out far from UTC).
   *  Signed-in only, and only accounts past the age gate are ranked. */
  leaderboard(
    token: string | null,
    scope: "global" | "friends" = "global",
    window: "week" | "all" = "week",
    weekStart?: string,
  ): Promise<{ scope: string; window: string; entries: LeaderboardEntry[] }> {
    const start = window === "week" && weekStart ? `&start=${encodeURIComponent(weekStart)}` : "";
    return request<{ scope: string; window: string; entries: LeaderboardEntry[] }>(
      `/community/leaderboard?scope=${scope}&window=${window}${start}`,
      token,
    );
  },

  /** This week's practice board for ONE class — its students ranked by minutes
   *  since Monday, readable by every member. `enabled` is false when the teacher
   *  has switched the board off (entries then come back empty, not an error). */
  classLeaderboard(
    token: string,
    id: number,
    weekStart?: string,
  ): Promise<{ enabled: boolean; week_start: string; entries: LeaderboardEntry[] }> {
    const start = weekStart ? `?start=${encodeURIComponent(weekStart)}` : "";
    return request<{ enabled: boolean; week_start: string; entries: LeaderboardEntry[] }>(
      `/community/classrooms/${id}/leaderboard${start}`,
      token,
    );
  },

  // --- Studio rooms (presence + comments) ---

  /** Your studio's saved name + last visibility, to pre-fill the open dialog. */
  myStudio(token: string): Promise<{ name: string; visibility: StudioVisibility }> {
    return request<{ name: string; visibility: StudioVisibility }>("/community/me/studio", token);
  },

  /** Open (or re-open) your studio at a visibility and go live. */
  openStudio(
    token: string,
    visibility: StudioVisibility,
    name = "",
  ): Promise<StudioRoomState> {
    return request<StudioRoomState>("/community/me/studio/open", token, {
      method: "POST",
      body: { visibility, name },
    });
  },

  /** Keep your studio live + report what you're doing; returns the room state. */
  studioHeartbeat(
    token: string,
    currentTool: string,
    onBreak: boolean,
  ): Promise<StudioRoomState> {
    return request<StudioRoomState>("/community/me/studio/heartbeat", token, {
      method: "POST",
      body: { current_tool: currentTool, on_break: onBreak },
    });
  },

  /** Close your studio (removes your presence — the room is no longer live). */
  closeStudio(token: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>("/community/me/studio/close", token, { method: "POST" });
  },

  /** Studios that are live right now and visible to you. */
  liveStudios(token: string | null): Promise<{ studios: LiveStudio[] }> {
    return request<{ studios: LiveStudio[] }>("/community/studios/live", token);
  },

  /** Drop into someone's live studio; returns the room state. */
  joinStudio(token: string, username: string): Promise<StudioRoomState> {
    return request<StudioRoomState>(
      `/community/studios/${encodeURIComponent(username)}/join`,
      token,
      { method: "POST" },
    );
  },

  /** Stay in the room + pull the latest roster/comments (visitor poll). */
  studioRoomHeartbeat(token: string, username: string): Promise<StudioRoomState> {
    return request<StudioRoomState>(
      `/community/studios/${encodeURIComponent(username)}/heartbeat`,
      token,
      { method: "POST" },
    );
  },

  leaveStudio(token: string, username: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(
      `/community/studios/${encodeURIComponent(username)}/leave`,
      token,
      { method: "POST" },
    );
  },

  /** Post a comment in a studio room; returns the fresh room state. */
  addStudioComment(token: string, username: string, text: string): Promise<StudioRoomState> {
    return request<StudioRoomState>(
      `/community/studios/${encodeURIComponent(username)}/comments`,
      token,
      { method: "POST", body: { text } },
    );
  },

  // --- Classrooms (teacher posts assignments, students join by code) ---

  /** Classes you're in (as teacher or student), most-recently-joined first. */
  myClassrooms(token: string): Promise<{ classrooms: ClassroomSummary[] }> {
    return request<{ classrooms: ClassroomSummary[] }>("/community/classrooms", token);
  },

  /** Create a class (you become its teacher); returns the class + its join code.
   *  Teacher accounts only — a student account gets a 403. */
  createClassroom(token: string, name: string): Promise<ClassroomDetail> {
    return request<ClassroomDetail>("/community/classrooms", token, {
      method: "POST",
      body: { name },
    });
  },

  /** Request to join a class by its code. Returns the class summary with your
   *  `status`: a new request is 'pending' until the teacher approves it (you're not
   *  in the class yet), an already-approved re-join comes back 'active'. */
  joinClassroom(token: string, code: string): Promise<ClassroomSummary> {
    return request<ClassroomSummary>("/community/classrooms/join", token, {
      method: "POST",
      body: { code },
    });
  },

  /** Approve a student's pending join request (teacher only); returns the fresh
   *  class view. `username` is the student's handle from the `pending` list. */
  approveMember(token: string, id: number, username: string): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(
      `/community/classrooms/${id}/members/${encodeURIComponent(username)}/approve`,
      token,
      { method: "POST" },
    );
  },

  /** Deny a pending request, or remove a member (teacher only); returns the fresh
   *  class view. */
  denyMember(token: string, id: number, username: string): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(
      `/community/classrooms/${id}/members/${encodeURIComponent(username)}/deny`,
      token,
      { method: "POST" },
    );
  },

  /** Full class view — roster + assignments (members only). */
  getClassroom(token: string, id: number): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(`/community/classrooms/${id}`, token);
  },

  /** The teacher's roster with practice attached — who is actually playing.
   *  Teacher-only; 403s for a student, so callers must gate on the role.
   *  `today` is the viewer's own day key: practice days are device-local, so
   *  windowed from the server's UTC date a Seoul teacher's Monday-morning roster
   *  was missing every pupil's 07:30 practice until the afternoon. */
  classStudents(token: string, id: number, today?: string): Promise<ClassStudents> {
    const q = today ? `?today=${encodeURIComponent(today)}` : "";
    return request<ClassStudents>(`/community/classrooms/${id}/students${q}`, token);
  },

  /** Mint a fresh join code (teacher only) — the old code stops working, so a
   *  code that leaked can be retired. Returns the fresh class view. */
  refreshClassCode(token: string, id: number): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(`/community/classrooms/${id}/code`, token, {
      method: "POST",
    });
  },

  /** Delete a class (teacher only) — removes its members + assignments. */
  deleteClassroom(token: string, id: number): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/community/classrooms/${id}`, token, { method: "DELETE" });
  },

  /** Leave a class (students only — the teacher deletes instead). */
  leaveClassroom(token: string, id: number): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/community/classrooms/${id}/leave`, token, { method: "POST" });
  },

  /** Post an assignment to a class (teacher only); returns the fresh class view,
   *  plus `assignment_id` — the row just created (absent from an older server). */
  addAssignment(
    token: string,
    id: number,
    a: NewAssignment,
  ): Promise<ClassroomDetail & { assignment_id?: number }> {
    return request<ClassroomDetail & { assignment_id?: number }>(
      `/community/classrooms/${id}/assignments`,
      token,
      {
        method: "POST",
        body: {
          title: a.title,
          body: a.body ?? "",
          pieces: a.pieces ?? [],
          // Also sent singly so a server that predates multi-piece still attaches
          // the first piece rather than posting bare homework. A current server
          // reads `pieces` and ignores this.
          piece: a.pieces?.[0] ?? null,
          piece_title: a.piece_title ?? null,
          due_at: a.due_at ?? null,
          topic_id: a.topic_id ?? null,
          needs_recording: a.needs_recording ?? false,
        },
      },
    );
  },

  /** Change a posted assignment (teacher only), keeping every attempt and
   *  turned-in take on it — the alternative used to be delete-and-repost, which
   *  cascaded all of that away.
   *
   *  Only the keys PRESENT in `edit` are written, so a due-date change can't
   *  clobber a body someone edited elsewhere. `due_at: null` and `topic_id: null`
   *  clear those fields, which is why this builds the body key by key rather than
   *  spreading a partial with undefineds in it. */
  editAssignment(
    token: string,
    id: number,
    assignmentId: number,
    edit: AssignmentEdit,
  ): Promise<ClassroomDetail> {
    const body: Record<string, unknown> = {};
    if ("title" in edit) body.title = edit.title;
    if ("body" in edit) body.body = edit.body;
    if ("due_at" in edit) body.due_at = edit.due_at;
    if ("topic_id" in edit) body.topic_id = edit.topic_id;
    if ("pieces" in edit) body.pieces = edit.pieces;
    if ("needs_recording" in edit) body.needs_recording = edit.needs_recording;
    return request<ClassroomDetail>(
      `/community/classrooms/${id}/assignments/${assignmentId}`,
      token,
      { method: "PATCH", body },
    );
  },

  /** Edit a class's settings (teacher only): its name, or whether classmates can
   *  see each other on the class practice board. Absent fields are left alone;
   *  code, roster and assignments are untouched either way. */
  editClassroom(
    token: string,
    id: number,
    patch: { name?: string; show_leaderboard?: boolean },
  ): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(`/community/classrooms/${id}`, token, {
      method: "PATCH",
      body: patch,
    });
  },

  /** Rename a class (teacher only) — code, roster and assignments untouched. */
  renameClassroom(token: string, id: number, name: string): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(`/community/classrooms/${id}`, token, {
      method: "PATCH",
      body: { name },
    });
  },

  /** Make a member a co-teacher of this class, or put them back to student.
   *  Owner only — scoped to this class, not the account-level role. */
  setMemberRole(
    token: string,
    id: number,
    username: string,
    role: ClassRole,
  ): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(
      `/community/classrooms/${id}/members/${encodeURIComponent(username)}/role`,
      token,
      { method: "POST", body: { role } },
    );
  },

  /** Hand the class to one of its co-teachers; the caller stays in it as a
   *  teacher. Owner only. The server refuses (409, with a reason) a target
   *  whose account is not a consented teacher's — the roster does not carry
   *  that, so the caller shows the detail rather than pre-empting it. */
  transferOwnership(token: string, id: number, username: string): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(`/community/classrooms/${id}/owner`, token, {
      method: "POST",
      body: { username },
    });
  },

  /** The private feedback thread on one student's work. A teacher names the
   *  student; a student omits it and gets their own (naming anyone else is a
   *  403 — that privacy is the whole point of the channel). */
  assignmentComments(
    token: string,
    id: number,
    assignmentId: number,
    student?: string,
  ): Promise<CommentThread> {
    const q = student ? `?student=${encodeURIComponent(student)}` : "";
    return request<CommentThread>(
      `/community/classrooms/${id}/assignments/${assignmentId}/comments${q}`,
      token,
    );
  },

  /** Say something in that thread — the teacher's reply, or the student's answer. */
  addAssignmentComment(
    token: string,
    id: number,
    assignmentId: number,
    body: string,
    student?: string,
  ): Promise<CommentThread> {
    return request<CommentThread>(
      `/community/classrooms/${id}/assignments/${assignmentId}/comments`,
      token,
      { method: "POST", body: { body, ...(student ? { student } : {}) } },
    );
  },

  /** Delete a line you wrote (a teacher may delete any in their class). */
  deleteAssignmentComment(
    token: string,
    id: number,
    assignmentId: number,
    commentId: number,
  ): Promise<{ ok: boolean; comments: AssignmentComment[] }> {
    return request<{ ok: boolean; comments: AssignmentComment[] }>(
      `/community/classrooms/${id}/assignments/${assignmentId}/comments/${commentId}`,
      token,
      { method: "DELETE" },
    );
  },

  /** Set the teacher's own mark on a turned-in take, with a note saying why.
   *  `score: null` clears it and the engine's grade stands again. The engine
   *  score is never overwritten — both numbers stay visible to the student. */
  overrideSubmissionGrade(
    token: string,
    id: number,
    assignmentId: number,
    runId: number,
    score: number | null,
    note?: string,
  ): Promise<{
    ok: boolean;
    run_id: number;
    score: number;
    override_score: number | null;
    override_note: string | null;
  }> {
    return request(
      `/community/classrooms/${id}/assignments/${assignmentId}/submissions/${runId}/grade`,
      token,
      { method: "POST", body: { score, note: note ?? null } },
    );
  },

  /** Add a Classwork topic heading (teacher only); returns the fresh class view. */
  addTopic(token: string, id: number, name: string): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(`/community/classrooms/${id}/topics`, token, {
      method: "POST",
      body: { name },
    });
  },

  /** Remove a topic (teacher only) — its assignments stay, just unfiled. */
  deleteTopic(token: string, id: number, topicId: number): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(`/community/classrooms/${id}/topics/${topicId}`, token, {
      method: "DELETE",
    });
  },

  /** Post an announcement to the class Stream (teacher only). */
  addClassPost(token: string, id: number, body: string): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(`/community/classrooms/${id}/posts`, token, {
      method: "POST",
      body: { body },
    });
  },

  /** Take an announcement off the Stream (teacher only). */
  deleteClassPost(token: string, id: number, postId: number): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(`/community/classrooms/${id}/posts/${postId}`, token, {
      method: "DELETE",
    });
  },

  /** The gradebook — every student × every assignment (teacher only). */
  classGrades(token: string, id: number): Promise<ClassGrades> {
    return request<ClassGrades>(`/community/classrooms/${id}/grades`, token);
  },

  /** YOUR own record in this class (any member) — every assignment, what you got,
   *  what's overdue, what's still waiting to be marked. The class gradebook stays
   *  teacher-only; this is the student's half of it. */
  myGrades(token: string, id: number): Promise<MyGrades> {
    return request<MyGrades>(`/community/classrooms/${id}/me/grades`, token);
  },

  /** Remove an assignment (teacher only); returns the fresh class view. */
  deleteAssignment(token: string, id: number, assignmentId: number): Promise<ClassroomDetail> {
    return request<ClassroomDetail>(
      `/community/classrooms/${id}/assignments/${assignmentId}`,
      token,
      { method: "DELETE" },
    );
  },

  /** Tick / un-tick an assignment done (any member).
   *
   *  Only for an assignment with nothing to grade — one that sets a piece is
   *  turned in with `submitAssignmentTake`, and the server rejects the tick. */
  setAssignmentDone(
    token: string,
    id: number,
    assignmentId: number,
    done: boolean,
  ): Promise<{ ok: boolean; done: boolean }> {
    return request<{ ok: boolean; done: boolean }>(
      `/community/classrooms/${id}/assignments/${assignmentId}/done`,
      token,
      { method: done ? "POST" : "DELETE" },
    );
  },

  /**
   * Attach (or replace) the teacher's own PDF part — the repertoire case the
   * Library can't serve. Teacher only.
   *
   * Attaching one makes the assignment recording-only: a PDF has no notes the
   * scorer can read, so the server refuses to let it be ticked off and the take
   * is what turns it in.
   */
  async uploadAssignmentPart(
    token: string,
    id: number,
    assignmentId: number,
    file: Blob,
    filename: string,
  ): Promise<{ filename: string; size_bytes: number }> {
    guardCleartext();
    const form = new FormData();
    form.append("pdf", file, filename);
    let res: Response;
    try {
      // No Content-Type header: the browser sets the multipart boundary.
      res = await fetchWithDeadline(
        `${apiBaseUrl()}/community/classrooms/${id}/assignments/${assignmentId}/attachment`,
        { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form },
        UPLOAD_TIMEOUT_MS,
      );
    } catch {
      throw new Error("Can't reach the practice server — the part wasn't sent.");
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      let detail = body;
      try {
        detail = (JSON.parse(body) as { detail?: string }).detail ?? body;
      } catch {
        /* not JSON */
      }
      throw new ApiError(typeof detail === "string" && detail ? detail : `API ${res.status}`, res);
    }
    return res.json() as Promise<{ filename: string; size_bytes: number }>;
  },

  /** The part's bytes, for the reader. Any member of the class — it's the sheet
   *  they were told to practise. Returned as a Blob so the PDF reader can take
   *  an object URL; it is never cached to disk by this call. */
  async assignmentPart(token: string, id: number, assignmentId: number): Promise<Blob> {
    guardCleartext();
    let res: Response;
    try {
      res = await fetchWithDeadline(
        `${apiBaseUrl()}/community/classrooms/${id}/assignments/${assignmentId}/attachment`,
        { headers: { Authorization: `Bearer ${token}` } },
        REQUEST_TIMEOUT_MS,
      );
    } catch {
      throw new Error("Can't reach the practice server — the part didn't load.");
    }
    if (!res.ok) throw new ApiError(`API ${res.status}`, res);
    return res.blob();
  },

  /** Add seconds of practice to this assignment. ADDS rather than sets — the
   *  client sends the stretch it just counted, so a dropped request costs one
   *  go rather than the running total. */
  addAssignmentPractice(
    token: string,
    id: number,
    assignmentId: number,
    seconds: number,
  ): Promise<{ seconds: number }> {
    return request<{ seconds: number }>(
      `/community/classrooms/${id}/assignments/${assignmentId}/practice`,
      token,
      { method: "POST", body: { seconds } },
    );
  },

  /** Remove the part (teacher only) — e.g. the wrong scan went up. */
  removeAssignmentPart(token: string, id: number, assignmentId: number): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(
      `/community/classrooms/${id}/assignments/${assignmentId}/attachment`,
      token,
      { method: "DELETE" },
    );
  },

  /** Report a finished graded play-through of one of the assignment's attached
   *  pieces (named by `piece_source`/`piece_ext_id`). This logs PRACTICE — the
   *  teacher's "played 3x, best 78" — and does not turn the assignment in; that
   *  takes `submitAssignmentTake`, which sends the recording too. */
  submitAssignmentRun(
    token: string,
    id: number,
    assignmentId: number,
    run: {
      score: number;
      notes_hit?: number;
      notes_total?: number;
      duration_s?: number;
      piece_source?: string;
      piece_ext_id?: string;
    },
  ): Promise<{ ok: boolean; done: boolean; verified: boolean; attempts: number; best_score: number }> {
    return request<{ ok: boolean; done: boolean; verified: boolean; attempts: number; best_score: number }>(
      `/community/classrooms/${id}/assignments/${assignmentId}/runs`,
      token,
      { method: "POST", body: run },
    );
  },

  /** TURN IN a take: the recording and the grade it earned, in one request, so
   *  the two can't come apart. The teacher's roster then shows the score and can
   *  play the take back. */
  async submitAssignmentTake(
    token: string,
    id: number,
    assignmentId: number,
    take: {
      audio: Blob;
      /** Omitted for a piece-less recording — nothing graded it, so there is no
       *  score to send and the teacher's mark becomes the grade. */
      score?: number;
      notes_hit?: number;
      notes_total?: number;
      duration_s?: number;
      piece_source?: string;
      piece_ext_id?: string;
    },
  ): Promise<{
    ok: boolean;
    done: boolean;
    submitted: boolean;
    submission_id: number;
    score: number | null;
    ungraded?: boolean;
  }> {
    guardCleartext();
    const form = new FormData();
    // The extension only labels the part; the server reads the blob's type.
    form.append("audio", take.audio, `take.${(take.audio.type.split("/")[1] || "webm").split(";")[0]}`);
    for (const [key, value] of Object.entries(take)) {
      if (key !== "audio" && value !== undefined) form.append(key, String(value));
    }
    let res: Response;
    try {
      // No Content-Type header: the browser has to set the multipart boundary.
      res = await fetchWithDeadline(
        `${apiBaseUrl()}/community/classrooms/${id}/assignments/${assignmentId}/submissions`,
        { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form },
        UPLOAD_TIMEOUT_MS,
      );
    } catch {
      throw new Error("Can't reach the practice server — your take wasn't sent.");
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      let detail = body;
      try {
        detail = (JSON.parse(body) as { detail?: string }).detail ?? body;
      } catch {
        /* not JSON */
      }
      throw new ApiError(
        typeof detail === "string" && detail ? detail : `API ${res.status}`,
        res,
      );
    }
    return res.json() as Promise<{
      ok: boolean;
      done: boolean;
      submitted: boolean;
      submission_id: number;
      score: number | null;
      ungraded?: boolean;
    }>;
  },

  /** The audio of a turned-in take, as an object URL the caller must revoke.
   *  Readable by that class's teacher and by the student who recorded it — it
   *  needs the auth header, so it can't be an <audio src> straight off the API. */
  async submissionAudio(
    token: string,
    id: number,
    assignmentId: number,
    submissionId: number,
  ): Promise<string> {
    guardCleartext();
    const res = await fetchWithDeadline(
      `${apiBaseUrl()}/community/classrooms/${id}/assignments/${assignmentId}` +
        `/submissions/${submissionId}/audio`,
      { headers: { Authorization: `Bearer ${token}` } },
      REQUEST_TIMEOUT_MS,
    ).catch(() => {
      throw new Error("Can't reach the practice server.");
    });
    if (!res.ok) throw new ApiError(`Couldn't load that take (${res.status})`, res);
    return URL.createObjectURL(await res.blob());
  },

  /** Per-student turn-in roster for one assignment (teacher only). */
  assignmentProgress(
    token: string,
    id: number,
    assignmentId: number,
  ): Promise<AssignmentProgress> {
    return request<AssignmentProgress>(
      `/community/classrooms/${id}/assignments/${assignmentId}/progress`,
      token,
    );
  },

  /** The account's practice backup (history + sheets + gamification), or
   *  `data: null` when nothing's been saved yet. Pulled + merged on sign-in.
   *  `version` is the optimistic-concurrency counter to echo back on write. */
  getState(token: string): Promise<{ data: unknown; updated_at: string | null; version: number }> {
    return request<{ data: unknown; updated_at: string | null; version: number }>(
      "/community/me/state",
      token,
    );
  },

  /** Replace the account's practice backup with the device's merged snapshot.
   *  `version` is the value from the last read; the server 409s if it's stale.
   *  Omit it to force-overwrite regardless of version (the "clear all data" reset). */
  putState(token: string, data: unknown, version?: number): Promise<{ updated_at: string; version: number }> {
    return request<{ updated_at: string; version: number }>("/community/me/state", token, {
      method: "PUT",
      body: { data, version },
    });
  },

  /** A player's saved repertoire. Sign-in-only on the server, like the profile
   *  it belongs to — the list names the pieces a child is practising — so the
   *  token is required here too. Every caller already has one in scope. */
  repertoire(username: string, token: string): Promise<{ repertoire: RepertoireItem[] }> {
    return request<{ repertoire: RepertoireItem[] }>(
      `/community/users/${encodeURIComponent(username)}/repertoire`,
      token,
    );
  },

  /** Save a library score to your repertoire (re-saving is a no-op). */
  addRepertoire(token: string, item: NewRepertoireItem): Promise<RepertoireItem> {
    return request<RepertoireItem>("/community/me/repertoire", token, {
      method: "POST",
      body: item,
    });
  },

  removeRepertoire(token: string, id: number): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/community/me/repertoire/${id}`, token, {
      method: "DELETE",
    });
  },

  /** Search players by name/handle; empty query = newest members. */
  searchUsers(q: string, token: string | null): Promise<{ users: Profile[] }> {
    return request<{ users: Profile[] }>(
      `/community/users?q=${encodeURIComponent(q)}`,
      token,
    );
  },

  getProfile(username: string, token: string | null): Promise<Profile> {
    return request<Profile>(`/community/users/${encodeURIComponent(username)}`, token);
  },

  follow(token: string, username: string): Promise<Profile> {
    return request<Profile>(`/community/users/${encodeURIComponent(username)}/follow`, token, {
      method: "PUT",
    });
  },

  unfollow(token: string, username: string): Promise<Profile> {
    return request<Profile>(`/community/users/${encodeURIComponent(username)}/follow`, token, {
      method: "DELETE",
    });
  },

  /** Players who follow this user (newest first). Public read. */
  followers(username: string, token: string | null): Promise<{ users: Profile[] }> {
    return request<{ users: Profile[] }>(
      `/community/users/${encodeURIComponent(username)}/followers`,
      token,
    );
  },

  /** Players this user follows (newest first). Public read. */
  following(username: string, token: string | null): Promise<{ users: Profile[] }> {
    return request<{ users: Profile[] }>(
      `/community/users/${encodeURIComponent(username)}/following`,
      token,
    );
  },

  /** Your timeline: you + everyone you follow, newest first. */
  /** Whether this viewer may see the feed at all. The feed is deferred (see
   *  state/useFeedEnabled.ts): the server turns it on globally or per
   *  internal/demo account, and every feed endpoint enforces the same check.
   *  Defaults to hidden on any error / old server — never publicises the
   *  surface by accident. */
  async feedEnabled(token: string | null): Promise<boolean> {
    try {
      const r = await request<{ enabled?: boolean }>("/community/feed/enabled", token);
      return r.enabled === true;
    } catch {
      return false;
    }
  },

  feed(token: string, page = 1): Promise<{ posts: Post[] }> {
    return request<{ posts: Post[] }>(`/community/feed?page=${page}`, token);
  },

  /** Everyone's newest posts — the discover stream. */
  recentPosts(token: string | null): Promise<{ posts: Post[] }> {
    return request<{ posts: Post[] }>("/community/posts/recent", token);
  },

  userPosts(username: string, token: string | null): Promise<{ posts: Post[] }> {
    return request<{ posts: Post[] }>(
      `/community/users/${encodeURIComponent(username)}/posts`,
      token,
    );
  },

  createPost(
    token: string,
    caption: string,
    attachment?: PostAttachment | null,
  ): Promise<Post> {
    return request<Post>("/community/posts", token, {
      method: "POST",
      body: { caption, ...(attachment ?? {}) },
    });
  },

  deletePost(token: string, id: number): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/community/posts/${id}`, token, { method: "DELETE" });
  },

  like(token: string, id: number): Promise<Post> {
    return request<Post>(`/community/posts/${id}/like`, token, { method: "PUT" });
  },

  unlike(token: string, id: number): Promise<Post> {
    return request<Post>(`/community/posts/${id}/like`, token, { method: "DELETE" });
  },

  /** A post's thread, oldest first, the newest COMMENT_PAGE of it. The token is
   *  not optional in practice: without it the server answers with the global
   *  feed verdict (503 for an allowlisted tester while the feed is off) and skips
   *  the block filter, so a blocked author's lines came back on every read the
   *  app made. `beforeId` walks further back from the smallest id you have. */
  comments(
    postId: number,
    token: string | null,
    opts?: { limit?: number; beforeId?: number },
  ): Promise<{ comments: PostComment[] }> {
    const q = new URLSearchParams();
    if (opts?.limit) q.set("limit", String(opts.limit));
    if (opts?.beforeId) q.set("before_id", String(opts.beforeId));
    const qs = q.toString();
    return request<{ comments: PostComment[] }>(
      `/community/posts/${postId}/comments${qs ? `?${qs}` : ""}`,
      token,
    );
  },

  addComment(token: string, postId: number, text: string): Promise<PostComment> {
    return request<PostComment>(`/community/posts/${postId}/comments`, token, {
      method: "POST",
      body: { text },
    });
  },

  deleteComment(token: string, commentId: number): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/community/comments/${commentId}`, token, {
      method: "DELETE",
    });
  },

  // --- Notifications ---------------------------------------------------------

  /** The inbox, newest first. `beforeId` pages backwards from a row you already
   *  have (keyset, so a notification arriving mid-scroll can't shift the page). */
  notifications(
    token: string,
    opts?: { limit?: number; beforeId?: number },
  ): Promise<NotificationPage> {
    const q = new URLSearchParams();
    if (opts?.limit) q.set("limit", String(opts.limit));
    if (opts?.beforeId) q.set("before_id", String(opts.beforeId));
    const qs = q.toString();
    return request<NotificationPage>(`/community/notifications${qs ? `?${qs}` : ""}`, token);
  },

  /** Just the badge number — the cheap poll behind the bell. */
  unreadCount(token: string): Promise<{ unread: number }> {
    return request<{ unread: number }>("/community/notifications/unread", token);
  },

  /** Mark rows read; omit `ids` to clear the whole inbox (what opening it does). */
  markNotificationsRead(token: string, ids?: number[]): Promise<{ unread: number }> {
    return request<{ unread: number }>("/community/notifications/read", token, {
      method: "POST",
      body: { ids: ids ?? null },
    });
  },

  /** Claim this device's APNs token for the signed-in account. `push_configured`
   *  reports whether the server can actually deliver yet (APNs credentials set).
   *  `locale` is the app's UI language: lock-screen pushes are composed on the
   *  server, in the language the device registered with (English when omitted),
   *  and every foreground re-registers, so a language change reaches it. */
  registerPushToken(
    token: string,
    deviceToken: string,
    platform = "ios",
    locale?: string,
  ): Promise<{ ok: boolean; push_configured: boolean }> {
    return request<{ ok: boolean; push_configured: boolean }>("/community/push/register", token, {
      method: "POST",
      body: { token: deviceToken, platform, locale: locale ?? null },
    });
  },

  /** Stop pushing to this device (sign-out, or the switch going off). */
  unregisterPushToken(token: string, deviceToken: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(
      `/community/push/register?token=${encodeURIComponent(deviceToken)}`,
      token,
      { method: "DELETE" },
    );
  },
};
