import { useEffect } from "react";
import { apiBaseUrl } from "../api/client.ts";
import { useConnectivity } from "./useConnectivity.ts";

/**
 * Recover from a false / stale "offline". Connectivity flips offline after a couple of
 * failed requests, but it only flips back on the next SUCCESSFUL request — so if the
 * app makes none (the user is just reading offline-flagged Library), it stays stuck
 * offline even after the network returns. This actively probes /health while we think
 * we're offline and flips back the moment the server answers.
 */
async function serverReachable(): Promise<boolean> {
  try {
    // ANY HTTP response (even 4xx/5xx) means the server answered → we're online. Only a
    // network-level rejection means still offline. (Mirrors the API client's own rule.)
    await fetch(`${apiBaseUrl()}/health`, { cache: "no-store" });
    return true;
  } catch {
    return false;
  }
}

const PROBE_MS = 5000;

export function useConnectivityWatchdog(): void {
  const online = useConnectivity((s) => s.online);
  useEffect(() => {
    if (online) return; // only poll while offline; live requests keep us fresh online
    let stopped = false;
    const check = async () => {
      if (stopped) return;
      if (await serverReachable()) useConnectivity.getState().setOnline(true);
    };
    void check(); // probe immediately, don't wait a full interval
    const id = window.setInterval(check, PROBE_MS);
    // Regaining a link (WiFi/cellular back) is a strong hint — probe right away.
    const onLink = () => void check();
    window.addEventListener("online", onLink);
    return () => {
      stopped = true;
      window.clearInterval(id);
      window.removeEventListener("online", onLink);
    };
  }, [online]);
}
