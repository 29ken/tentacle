import { create } from "zustand";

/**
 * App connectivity — whether our server is actually reachable (not just whether the
 * device has a network link). Seeded from navigator.onLine and kept live by the
 * browser's online/offline events AND by the API client: a failed request flips it
 * offline, a success flips it back. That server-reachability signal is what the UI
 * needs — `navigator.onLine` is true on a captive/again-reachable-later WiFi even
 * when api.jointentacle.com can't be reached.
 */
interface ConnectivityState {
  online: boolean;
  setOnline: (online: boolean) => void;
}

function initialOnline(): boolean {
  try {
    return typeof navigator === "undefined" || navigator.onLine !== false;
  } catch {
    return true;
  }
}

export const useConnectivity = create<ConnectivityState>((set) => ({
  online: initialOnline(),
  setOnline: (online) => set((s) => (s.online === online ? s : { online })),
}));

// Link-level events (best-effort; the API client refines this with real reachability).
if (typeof window !== "undefined") {
  window.addEventListener("online", () => useConnectivity.getState().setOnline(true));
  window.addEventListener("offline", () => useConnectivity.getState().setOnline(false));
}
