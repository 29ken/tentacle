import type { CSSProperties } from "react";
import { useConnectivity } from "../state/useConnectivity.ts";

/**
 * A thin banner pinned to the top of the app when the server can't be reached. Replaces
 * the old scary "can't reach the practice server" errors — the app keeps working with
 * downloaded content while this shows. Mounted once at the app root.
 */
export function OfflineBar() {
  const online = useConnectivity((s) => s.online);
  if (online) return null;
  return (
    <div style={barStyle} role="status" aria-live="polite">
      ⚠ Offline — showing your downloaded content
    </div>
  );
}

const barStyle: CSSProperties = {
  position: "sticky",
  top: 0,
  zIndex: 900,
  background: "var(--danger, #e5484d)",
  color: "#fff",
  textAlign: "center",
  padding: "6px 12px",
  // Clear the status bar / notch so the text isn't hidden under it (see screenshots).
  paddingTop: "calc(env(safe-area-inset-top, 0px) + 6px)",
  fontSize: "0.82rem",
  fontWeight: 600,
  letterSpacing: 0.2,
};
