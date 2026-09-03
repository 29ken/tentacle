/**
 * Icon contact sheet — every icon in `ui/icons.tsx` in both themes, at the sizes the app actually
 * draws them (20 in a corner button, 24 in a bar, 40 in a tile), plus the `filled` state, and the
 * reader / annotation / studio bars mocked up with the real button styles. Open
 * `/icons-harness.html` under `vite` to look at the family as one thing; `dev/shootIcons.mjs`
 * screenshots it.
 *
 * The "was" column shows the platform glyph a button used to type in where there was one — the
 * reason the set exists (see the header of `ui/icons.tsx`).
 */
import type { CSSProperties, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import * as N from "../ui/icons.tsx";

type Row = { name: string; was?: string; make: (p: N.IconProps) => ReactNode };

const ROWS: { title: string; rows: Row[] }[] = [
  {
    title: "Music tools",
    rows: [
      { name: "Tuner", make: (p) => <N.TunerIcon {...p} /> },
      { name: "Tuning fork", make: (p) => <N.TuningForkIcon {...p} /> },
      { name: "Metronome", make: (p) => <N.MetronomeIcon {...p} /> },
      { name: "Open strings / bow control", make: (p) => <N.OpenStringsIcon {...p} /> },
      { name: "Recordings", was: "🎙", make: (p) => <N.RecorderIcon {...p} /> },
      { name: "Sound check (sliders)", make: (p) => <N.TuneIcon {...p} /> },
      { name: "Violin", was: "🎻", make: (p) => <N.ViolinIcon {...p} /> },
    ],
  },
  {
    title: "Annotation bar",
    rows: [
      { name: "Pen", make: (p) => <N.PenIcon {...p} /> },
      { name: "Fountain pen", make: (p) => <N.FountainPenIcon {...p} /> },
      { name: "Highlighter", make: (p) => <N.HighlighterIcon {...p} /> },
      { name: "Tape", make: (p) => <N.TapeIcon {...p} /> },
      { name: "Eraser", make: (p) => <N.EraserIcon {...p} /> },
      { name: "Precision eraser", make: (p) => <N.EraserPreciseIcon {...p} /> },
      { name: "Text", make: (p) => <N.TextIcon {...p} /> },
      { name: "Undo", make: (p) => <N.UndoIcon {...p} /> },
      { name: "Redo", make: (p) => <N.RedoIcon {...p} /> },
      { name: "Draw with finger", make: (p) => <N.HandIcon {...p} /> },
      { name: "Custom colour", make: (p) => <N.AddColorIcon {...p} /> },
      { name: "Mark up (reader toggle)", was: "✎", make: (p) => <N.PencilIcon {...p} /> },
    ],
  },
  {
    title: "Reader & chrome",
    rows: [
      { name: "Bookmark", was: "☆", make: (p) => <N.StarIcon {...p} /> },
      { name: "Settings", was: "⚙", make: (p) => <N.GearIcon {...p} /> },
      { name: "Close", was: "✕", make: (p) => <N.CloseIcon {...p} /> },
      { name: "Previous / next page", was: "‹ ›", make: (p) => <><N.ChevronLeftIcon {...p} /><N.ChevronRightIcon {...p} /></> },
      { name: "Dropdown", make: (p) => <N.ChevronDownIcon {...p} /> },
      { name: "Full screen", was: "⛶", make: (p) => <N.ExpandIcon {...p} /> },
      { name: "Split page", was: "✂", make: (p) => <N.ScissorsIcon {...p} /> },
      { name: "Done", was: "✓", make: (p) => <N.CheckIcon {...p} /> },
      { name: "Silent switch", was: "🔇", make: (p) => <N.MuteIcon {...p} /> },
      { name: "Page turn: up/down", was: "↕", make: (p) => <N.ArrowsVerticalIcon {...p} /> },
      { name: "Page turn: left/right", was: "↔", make: (p) => <N.ArrowsHorizontalIcon {...p} /> },
      { name: "Leaves the app", was: "↗", make: (p) => <N.ArrowUpRightIcon {...p} /> },
      { name: "Plus / minus", was: "＋ −", make: (p) => <><N.PlusIcon {...p} /><N.MinusIcon {...p} /></> },
      { name: "Stop / record", was: "■ ●", make: (p) => <><N.StopIcon {...p} /><N.RecordIcon {...p} /></> },
      { name: "Delete", was: "🗑", make: (p) => <N.TrashIcon {...p} /> },
      { name: "Search", make: (p) => <N.SearchIcon {...p} /> },
      { name: "Share", make: (p) => <N.ShareIcon {...p} /> },
      { name: "Back", make: (p) => <N.ArrowLeftIcon {...p} /> },
      { name: "Notifications", make: (p) => <N.BellIcon {...p} /> },
      { name: "Clock", make: (p) => <N.ClockIcon {...p} /> },
    ],
  },
  {
    title: "Practice, progress, social",
    rows: [
      { name: "Target / scales", was: "🎯", make: (p) => <N.TargetIcon {...p} /> },
      { name: "Play", make: (p) => <N.PlayIcon {...p} /> },
      { name: "Pause", make: (p) => <N.PauseIcon {...p} /> },
      { name: "Score bars", make: (p) => <N.ScoreIcon {...p} /> },
      { name: "Trophy", make: (p) => <N.TrophyIcon {...p} /> },
      { name: "Heart", make: (p) => <N.HeartIcon {...p} /> },
      { name: "Comment", make: (p) => <N.CommentIcon {...p} /> },
      { name: "Combo flame", was: "🔥", make: (p) => <N.FlameIcon {...p} /> },
      { name: "Sparkles", was: "✨", make: (p) => <N.SparklesIcon {...p} /> },
      { name: "Commitment", was: "🎓", make: (p) => <N.GraduationCapIcon {...p} /> },
      { name: "Blackout", was: "🌙", make: (p) => <N.MoonIcon {...p} /> },
    ],
  },
  {
    title: "Bottom tabs",
    rows: [
      { name: "Home", make: (p) => <N.HomeIcon {...p} /> },
      { name: "Community", make: (p) => <N.PeopleIcon {...p} /> },
      { name: "Studio", make: (p) => <N.MicIcon {...p} /> },
      { name: "Library", make: (p) => <N.BookIcon {...p} /> },
      { name: "Account", make: (p) => <N.PersonIcon {...p} /> },
    ],
  },
];

const cell: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "center", minWidth: 56 };

function Panel({ dark }: { dark: boolean }) {
  const fg = dark ? "#ececf0" : "#26262b";
  const bg = dark ? "#17171a" : "#f7f5f0";
  const dim = dark ? "#8a8a93" : "#8a8781";
  const accent = dark ? "#b9a6ff" : "#5b46d6";
  return (
    <div style={{ background: bg, color: fg, padding: "20px 24px 28px", flex: 1, minWidth: 560 }}>
      <div style={{ display: "grid", gridTemplateColumns: "190px repeat(5, 64px)", alignItems: "center", gap: "2px 6px", fontSize: 12 }}>
        <div style={{ color: dim, paddingBottom: 6 }}>{dark ? "dark" : "light"}</div>
        {["was", "20", "24", "40", "filled · 24"].map((h) => (
          <div key={h} style={{ ...cell, color: dim, paddingBottom: 6 }}>{h}</div>
        ))}
        {ROWS.map((group) => (
          <GroupRows key={group.title} group={group} dim={dim} accent={accent} />
        ))}
      </div>
      <BarMocks dark={dark} />
    </div>
  );
}

function GroupRows({ group, dim, accent }: { group: (typeof ROWS)[number]; dim: string; accent: string }) {
  return (
    <>
      <div style={{ gridColumn: "1 / -1", color: accent, fontWeight: 600, fontSize: 11, letterSpacing: 0.6, textTransform: "uppercase", marginTop: 14, marginBottom: 2 }}>
        {group.title}
      </div>
      {group.rows.map((r) => (
        <RowCells key={r.name} r={r} dim={dim} />
      ))}
    </>
  );
}

function RowCells({ r, dim }: { r: Row; dim: string }) {
  return (
    <>
      <div style={{ color: dim, fontSize: 12, height: 44, display: "flex", alignItems: "center" }}>{r.name}</div>
      <div style={{ ...cell, fontSize: 19, lineHeight: 1, fontFamily: "system-ui" }}>{r.was}</div>
      <div style={cell}>{r.make({ size: 20 })}</div>
      <div style={cell}>{r.make({ size: 24 })}</div>
      <div style={cell}>{r.make({ size: 40 })}</div>
      <div style={cell}>{r.make({ size: 24, filled: true })}</div>
    </>
  );
}

/** The reader top bar, the annotation bar and the studio shelf, with the real button styles. */
function BarMocks({ dark }: { dark: boolean }) {
  const barBtn = (on: boolean): CSSProperties => ({
    minWidth: 44, height: 44, padding: "0 8px", display: "flex", alignItems: "center", justifyContent: "center",
    borderRadius: 999, border: "none", background: on ? "#fff" : "transparent", color: on ? "#111" : "#fff",
    fontSize: 18, lineHeight: 1, flex: "0 0 auto",
  });
  const bar: CSSProperties = { display: "flex", alignItems: "center", gap: 2, background: "#1c1c1f", borderRadius: 14, padding: "4px 8px", width: "max-content", marginTop: 8 };
  const label: CSSProperties = { fontSize: 11, color: dark ? "#8a8a93" : "#8a8781", marginTop: 18 };
  const drop = <N.ChevronDownIcon size={12} strokeWidth={2.6} />;
  const withDrop = (icon: ReactNode) => <span style={{ display: "flex", alignItems: "center", gap: 1 }}>{icon}{drop}</span>;
  return (
    <div>
      <div style={label}>Reader top bar</div>
      <div style={bar}>
        <span style={barBtn(false)}><N.CloseIcon /></span>
        <span style={{ color: "#fff", fontSize: 14, padding: "0 6px" }}>Sonata No. 1</span>
        <span style={barBtn(false)}><N.ChevronLeftIcon /></span>
        <span style={barBtn(false)}><N.ChevronRightIcon /></span>
        <span style={barBtn(false)}><N.StarIcon /></span>
        <span style={barBtn(true)}><N.PencilIcon /></span>
        <span style={{ ...barBtn(false), minWidth: 40 }}><N.TunerIcon /></span>
        <span style={{ ...barBtn(false), minWidth: 40 }}><N.MetronomeIcon /></span>
        <span style={barBtn(false)}><N.RecorderIcon /><span style={{ fontSize: 11, marginLeft: 1 }}>2</span></span>
        <span style={barBtn(false)}><N.GearIcon /></span>
      </div>
      <div style={label}>Annotation bar</div>
      <div style={bar}>
        <span style={{ ...barBtn(true), color: "#d0342c" }}>{withDrop(<N.PenIcon />)}</span>
        <span style={barBtn(false)}>{withDrop(<N.HighlighterIcon />)}</span>
        <span style={barBtn(false)}>{withDrop(<N.TapeIcon />)}</span>
        <span style={barBtn(false)}><span style={{ fontSize: 15, fontFamily: "Georgia, serif" }}>3</span></span>
        <span style={barBtn(false)}><N.TextIcon /></span>
        <span style={barBtn(false)}>{withDrop(<N.EraserIcon />)}</span>
        <span style={barBtn(false)}><N.HandIcon /></span>
        <span style={{ width: 1, height: 24, background: "#444", margin: "0 4px" }} />
        <span style={barBtn(false)}><N.UndoIcon size={22} /></span>
        <span style={barBtn(false)}><N.RedoIcon size={22} /></span>
      </div>
      <div style={label}>Studio tool shelf</div>
      <div style={{ display: "flex", gap: 10, marginTop: 8 }}>
        <Pill dark={dark} icon={<N.TunerIcon size={26} />} label="Tuner" />
        <Pill dark={dark} icon={<N.MetronomeIcon size={26} />} label="Metronome" />
        <Pill dark={dark} icon={<N.OpenStringsIcon size={26} />} label="Bow control" />
      </div>
      <div id="done" />
    </div>
  );
}

function Pill({ dark, icon, label }: { dark: boolean; icon: ReactNode; label: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 14px 8px 10px", borderRadius: 999, background: dark ? "#2a2a30" : "#e8e4f7", color: dark ? "#d8ccff" : "#4a3bb8", fontSize: 13, fontWeight: 600 }}>
      <span style={{ display: "flex" }}>{icon}</span>
      {label}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <div style={{ display: "flex", alignItems: "stretch" }}>
    <Panel dark={false} />
    <Panel dark />
  </div>,
);
