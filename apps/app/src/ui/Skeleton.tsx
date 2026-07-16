import type { CSSProperties } from "react";

/** One shimmering placeholder block — size it inline where used. */
export function Skeleton({ style }: { style?: CSSProperties }) {
  return <div className="skeleton" aria-hidden style={style} />;
}

/** Placeholder for notation while a score renders — a few staff-like bars. */
export function NotationSkeleton() {
  return (
    <div style={{ display: "grid", gap: 14, padding: "18px 8px" }}>
      {[0, 1, 2, 3].map((i) => (
        <Skeleton
          key={i}
          // Notation loads onto the paper-white sheet in one spot and the dark panel in
          // another — a translucent mid-gray reads as a placeholder on both.
          style={{
            height: 32,
            width: i === 3 ? "70%" : "100%",
            background: "rgba(127, 127, 127, 0.22)",
          }}
        />
      ))}
    </div>
  );
}
