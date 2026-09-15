/**
 * One student's practice, for their teacher.
 *
 * Opened by tapping a name on the People tab. It answers the questions a
 * director asks about a particular student — are they practising, how much,
 * how recently, and is any of it reaching me — and stops there.
 *
 * What it deliberately does NOT show: what they played, any recording, or
 * anything from outside this class. The server won't send those (classroom.py
 * class_students), and this screen is the reason to keep it that way: it's an
 * adult looking at a child's habits at home, so it stays aggregate.
 */
import type { CSSProperties, ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ClassStudent } from "../api/community.ts";
import { useDismissOnEscape } from "../community/useDismissOnEscape.ts";
import { ClassAvatar } from "./shared.tsx";
import {
  attention,
  formatMinutes,
  lastPractisedLabel,
  sparkDays,
  sparkHeights,
} from "./studentStats.ts";
import { useTf } from "../i18n.ts";

export function StudentDetail({
  student,
  today,
  assignmentCount,
  onClose,
  children,
}: {
  student: ClassStudent;
  /** The server's today, so the sparkline is dated without timezone drift. */
  today: string;
  assignmentCount: number;
  onClose: () => void;
  /** Rare per-student actions (promoting a co-teacher). They live here rather
   *  than on every roster row: on a 40-strong orchestra a button per row is
   *  noise, and this is where a teacher already came to look at that person. */
  children?: ReactNode;
}) {
  const tf = useTf();
  useDismissOnEscape(onClose);
  const state = attention(student);
  const heights = sparkHeights(student.minutes_by_day);
  const days = sparkDays(today, student.minutes_by_day.length);
  const silentWindow = student.minutes_by_day.every((m) => m <= 0);

  return createPortal(
    <div style={scrim} onClick={onClose}>
      <div
        className="panel"
        style={card}
        role="dialog"
        aria-modal="true"
        aria-label={tf("{name}'s practice", { name: student.user.display_name })}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row" style={{ gap: 10, alignItems: "center" }}>
          <ClassAvatar name={student.user.display_name} size={40} url={student.user.avatar} />
          <span className="post-names" style={{ flex: 1 }}>
            <span className="post-display" translate="no">
              {student.user.display_name}
            </span>
            <span className="post-handle mono">
              {/* The handle is the student's own; the instrument is the picker's
                  word for it and translates like the chip on their profile. */}
              <span translate="no">@{student.user.username}</span>
              {student.user.instrument && (
                <>
                  {" · "}
                  {student.user.instrument}
                </>
              )}
            </span>
          </span>
          <button className="text-btn" onClick={onClose}>
            Done
          </button>
        </div>

        {/* The verdict first, before any number — it's what the teacher came for. */}
        <p
          className="hint"
          style={{
            margin: "10px 0 0",
            fontWeight: 600,
            color: state === "ok" ? "var(--status-ok)" : "var(--status-bad)",
          }}
        >
          {lastPractisedLabel(student.days_since)}
        </p>

        <div style={statGrid}>
          <Stat label="Last 7 days" value={formatMinutes(student.minutes_7d)} />
          <Stat label="All time" value={formatMinutes(student.minutes_total)} />
          <Stat
            label="Turned in"
            value={
              assignmentCount > 0
                ? tf("{n} of {total}", { n: student.turned_in, total: assignmentCount })
                : "—"
            }
          />
          <Stat
            label="Best score"
            value={student.best_score == null ? "—" : String(Math.round(student.best_score))}
          />
        </div>

        <p className="hint" style={{ margin: "16px 0 6px" }}>
          Last {student.minutes_by_day.length} days
        </p>
        {silentWindow ? (
          // A chart of fourteen empty bars reads as a broken widget. Say it.
          <p className="hint" style={{ margin: 0, fontStyle: "italic" }}>
            {student.minutes_total > 0
              ? "Nothing in this window — their last practice was before it."
              : "No practice recorded yet."}
          </p>
        ) : (
          <div style={spark} aria-hidden="true">
            {heights.map((h, i) => (
              <span
                key={days[i] ?? i}
                title={tf("{day}: {n} min", { day: days[i] ?? "", n: student.minutes_by_day[i] })}
                style={{
                  ...bar,
                  // A silent day keeps a visible baseline, so the row reads as a
                  // fortnight of days rather than a shorter bar chart.
                  height: `${Math.max(6, Math.round(h * 100))}%`,
                  background:
                    student.minutes_by_day[i] > 0
                      ? "var(--status-ok)"
                      : "var(--md-outline-variant)",
                }}
              />
            ))}
          </div>
        )}
        <p className="hint" style={{ margin: "8px 0 0", fontSize: "0.78rem" }}>
          {student.attempts > 1
            ? tf("{n} graded runs in this class", { n: student.attempts })
            : student.attempts === 1
              ? "1 graded run in this class"
              : "No graded runs in this class yet"}
        </p>
        {children && <div style={{ marginTop: 14 }}>{children}</div>}
      </div>
    </div>,
    document.body,
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div style={statCell}>
      <span style={statValue}>{value}</span>
      <span className="hint" style={{ margin: 0, fontSize: "0.75rem" }}>
        {label}
      </span>
    </div>
  );
}

const scrim: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1100,
  background: "rgba(0,0,0,.55)",
  display: "grid",
  placeItems: "center",
  padding: 16,
};
const card: CSSProperties = {
  width: "min(440px, 100%)",
  maxHeight: "90vh",
  overflowY: "auto",
  // Explicit: `.panel` is translucent where it normally sits on a page
  // background, and over a scrim that leaves the roster legible through it.
  // Surface AND ink both come from the theme: an opaque surface painted from a
  // token the app doesn't define falls back to a fixed dark hex while the text
  // keeps the theme's ink — black on black in the light theme.
  background: "var(--md-surface-container-high)",
  color: "var(--md-on-surface)",
  border: "1px solid var(--md-outline-variant)",
  boxShadow: "var(--elev-2)",
};
const statGrid: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, 1fr)",
  gap: 10,
  marginTop: 14,
};
const statCell: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  padding: "10px 12px",
  borderRadius: 12,
  // Outlined rather than filled: the card behind it is already the raised
  // surface, so a matching fill would make the four tiles disappear into it.
  border: "1px solid var(--md-outline-variant)",
};
const statValue: CSSProperties = { fontSize: "1.15rem", fontWeight: 700 };
const spark: CSSProperties = {
  display: "flex",
  alignItems: "flex-end",
  gap: 3,
  height: 54,
};
const bar: CSSProperties = { flex: 1, borderRadius: 2, minWidth: 3 };
