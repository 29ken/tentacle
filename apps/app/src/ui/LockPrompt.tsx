import { useEffect, useState } from "react";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useSessionLock } from "../state/useSessionLock.ts";

/**
 * Fallback lock nudge. When a locked practice session starts but the phone
 * couldn't lock automatically (not supervised, and Assessment Mode isn't
 * entitled yet), this top banner tells the player to triple-click the side
 * button to start Guided Access. It auto-hides the instant the lock engages
 * (the native status listener flips `locked`). iOS only.
 */
export function LockPrompt() {
  const studioActive = useStudioSession((s) => s.session !== null);
  const lockOn = useSessionLock((s) => s.lockDuringPractice);
  const locked = useSessionLock((s) => s.locked);
  const manualPrompt = useSessionLock((s) => s.manualPrompt);
  const [isIOS, setIsIOS] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  useEffect(() => {
    void import("@capacitor/core").then(({ Capacitor }) =>
      setIsIOS(Capacitor.getPlatform() === "ios"),
    );
  }, []);

  // Reset the dismissal when a session ends, so it can show again next time.
  useEffect(() => {
    if (!studioActive) {
      setDismissed(false);
      setShowHelp(false);
    }
  }, [studioActive]);

  if (!(isIOS && studioActive && lockOn && manualPrompt && !locked && !dismissed)) return null;

  return (
    <div className="lock-prompt" role="status">
      <div className="lock-prompt-body">
        <strong>Lock into practice</strong>
        <span>Triple-click the side button to lock the phone to Tentacle.</span>
        {showHelp && (
          <span className="lock-prompt-help">
            First time? Turn on Settings → Accessibility → Guided Access, then set a passcode.
          </span>
        )}
        <button className="lock-prompt-link" onClick={() => setShowHelp((v) => !v)}>
          {showHelp ? "Hide setup steps" : "How do I enable it?"}
        </button>
      </div>
      <button className="lock-prompt-x" onClick={() => setDismissed(true)} aria-label="Dismiss">
        ✕
      </button>
    </div>
  );
}
