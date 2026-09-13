import { useEffect, type CSSProperties } from "react";
import { useConnectivity } from "../state/useConnectivity.ts";
import { announce } from "./announcer.ts";

/**
 * A thin banner pinned to the top of the app when the server can't be reached. Replaces
 * the old scary "can't reach the practice server" errors — the app keeps working with
 * downloaded content while this shows. Mounted once at the app root.
 *
 * The sentence is the same text node the banner shows, so the dictionary entry the
 * DOM translator has for the bar serves the announcement too.
 */
const OFFLINE_TEXT = "⚠ Offline — showing your downloaded content";

export function OfflineBar() {
  const online = useConnectivity((s) => s.online);
  // Spoken through the app's one permanent live region, not by a role on this
  // div: the bar mounts with its text already inside, which a screen reader does
  // not reliably announce, and going offline is exactly the event a blind player
  // must hear as it happens.
  useEffect(() => {
    if (!online) announce(OFFLINE_TEXT);
  }, [online]);
  if (online) return null;
  return <div style={barStyle}>{OFFLINE_TEXT}</div>;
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
