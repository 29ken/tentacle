import { useCallback, useEffect, useState } from "react";
import { authorizeShield, pickShieldedApps, shieldStatus } from "../studio/appShield.ts";

/**
 * Pick the apps a studio session blocks — the Opal-shaped half of the shield,
 * which is Apple's Screen Time API underneath (studio/appShield.ts, and
 * ios/App/App/SCREENTIME.md for the entitlement it needs).
 *
 * The row renders **only** where the native side answers, so on the web, on
 * Android, and on any build whose native half predates the plugin there is
 * nothing here at all. A build that has the plugin but not the Family Controls
 * entitlement gets as far as the consent prompt and is told plainly that it
 * can't — which is the state every build is in until the account work in
 * SCREENTIME.md is done.
 *
 * The count is all we may show. `FamilyActivityPicker` hands back opaque
 * tokens, so "12 blocked" is knowable and "Instagram" never is — the number and
 * the sentence are separate text nodes because the DOM translator matches whole
 * nodes (see i18n.ts).
 */
export function AppShieldRow() {
  const [status, setStatus] = useState<{ available: boolean; authorized: boolean; count: number }>({
    available: false,
    authorized: false,
    count: 0,
  });
  const [refused, setRefused] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void shieldStatus().then((s) => alive && setStatus(s));
    return () => {
      alive = false;
    };
  }, []);

  const turnOn = useCallback(async () => {
    setBusy(true);
    const result = await authorizeShield();
    if (result.authorized) {
      setRefused(false);
      setStatus(await shieldStatus());
    } else {
      // Almost always the missing entitlement. The reason is for the log, not
      // for the player — "Family Controls is unavailable" means nothing to them.
      if (result.error) console.warn("[appShield] authorization refused:", result.error);
      setRefused(true);
    }
    setBusy(false);
  }, []);

  const choose = useCallback(async () => {
    setBusy(true);
    const count = await pickShieldedApps();
    setStatus((s) => ({ ...s, count }));
    setBusy(false);
  }, []);

  if (!status.available) return null;

  return (
    <>
      <div className="settings-row-text" style={{ marginTop: 18 }}>
        <span className="settings-row-title">Block chosen apps</span>
        <span className="settings-row-sub">
          While a session is open, the apps you pick show a block screen instead of opening. Their
          icons stay on the Home Screen — nothing in iOS can hide those.
        </span>
      </div>
      {status.authorized ? (
        <>
          {status.count > 0 ? (
            <p className="hint">
              <strong>{status.count}</strong>{" "}
              <span>picked. Tentacle is never told which — iOS doesn't say.</span>
            </p>
          ) : (
            <p className="hint">Nothing picked yet.</p>
          )}
          <button className="tonal" onClick={() => void choose()} disabled={busy}>
            Choose apps
          </button>
        </>
      ) : refused ? (
        <p className="hint">Not available on this build.</p>
      ) : (
        <button className="tonal" onClick={() => void turnOn()} disabled={busy}>
          Turn on
        </button>
      )}
    </>
  );
}
