import { useEffect } from "react";
import { apiBaseUrl } from "../api/client.ts";
import { useConnectivity } from "./useConnectivity.ts";

const PROBE_MS = 5000;
const MAX_PROBE_MS = 60_000;
const PROBE_TIMEOUT_MS = 8000;

/**
 * Recover from a false / stale "offline". Connectivity flips offline after a couple of
 * failed requests, but it only flips back on the next SUCCESSFUL request — so if the
 * app makes none (the user is just reading offline-flagged Library), it stays stuck
 * offline even after the network returns. This actively probes /health while we think
 * we're offline and flips back the moment the server answers.
 */
async function serverReachable(): Promise<boolean> {
  const ctl = new AbortController();
  // A probe that never settles (captive portal, black-holed route) must not pin a
  // socket open until the next one starts — give it a deadline of its own.
  const timer = setTimeout(() => ctl.abort(), PROBE_TIMEOUT_MS);
  try {
    // ANY HTTP response (even 4xx/5xx) means the server answered → we're online. Only a
    // network-level rejection means still offline. (Mirrors the API client's own rule.)
    await fetch(`${apiBaseUrl()}/health`, { cache: "no-store", signal: ctl.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Back off while nobody answers: a phone left in a tunnel (or on a plane) shouldn't
 *  keep waking the radio every 5s for hours. Doubles up to a minute; any hint that
 *  the link is back (an `online` event) resets it to PROBE_MS. */
export function nextProbeDelay(prev: number): number {
  return Math.min(prev * 2, MAX_PROBE_MS);
}

export function useConnectivityWatchdog(): void {
  const online = useConnectivity((s) => s.online);
  useEffect(() => {
    if (online) return; // only poll while offline; live requests keep us fresh online
    let stopped = false;
    let probing = false;
    let delay = PROBE_MS;
    let id = 0;
    const check = async () => {
      if (stopped || probing) return; // one probe in flight at a time — no parallel chains
      probing = true;
      const reachable = await serverReachable();
      probing = false;
      if (stopped) return;
      if (reachable) {
        useConnectivity.getState().setOnline(true);
        return; // the effect is about to be torn down — stop scheduling
      }
      id = window.setTimeout(check, delay);
      delay = nextProbeDelay(delay);
    };
    void check(); // probe immediately, don't wait a full interval
    // Regaining a link (WiFi/cellular back) is a strong hint — probe right away.
    const onLink = () => {
      window.clearTimeout(id);
      delay = PROBE_MS;
      void check();
    };
    window.addEventListener("online", onLink);
    return () => {
      stopped = true;
      window.clearTimeout(id);
      window.removeEventListener("online", onLink);
    };
  }, [online]);
}
