import { useEffect, useState } from "react";

/**
 * How to make the distracting apps actually disappear while you practise.
 *
 * This is guidance, not machinery, and deliberately so: no public API lets an
 * app hide another app's icon, and none lets an app switch a Focus on. What iOS
 * *does* allow is a Focus that shows only chosen Home Screen pages — while it's
 * on, every icon on the other pages is gone from the Home Screen — and a
 * Shortcuts automation that flips that Focus when Tentacle opens and closes. Set
 * up once by the player, it needs nothing from us at run time, which is why
 * there is no toggle here to get out of step with the phone.
 *
 * The stronger, in-app version of this is Screen Time's ManagedSettings shield,
 * and it needs Apple's Family Controls entitlement. Even that leaves the icons
 * on the Home Screen — it puts a block screen behind them — so this route stays
 * the only one that matches "the icon is gone".
 *
 * iOS only. Android's Focus modes can't be driven by a shortcut this way, and
 * the wording here names iOS screens, so a wrong-platform reader would just be
 * misled.
 */
export function FocusSetup() {
  const [isIOS, setIsIOS] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    void import("@capacitor/core").then(({ Capacitor }) =>
      setIsIOS(Capacitor.getPlatform() === "ios"),
    );
  }, []);

  if (!isIOS) return null;

  return (
    <>
      <div className="settings-row-text" style={{ marginTop: 18 }}>
        <span className="settings-row-title">Hide apps while you practise</span>
        <span className="settings-row-sub">
          iOS can hide the apps themselves. Tentacle can't switch a Focus on for you — Shortcuts
          can, automatically.
        </span>
      </div>
      <button className="text-btn" onClick={() => setOpen((v) => !v)} style={{ marginTop: 8 }}>
        {open ? "Hide the steps" : "Show me how"}
      </button>
      {open && (
        // Described rather than quoted from the menus on purpose: the exact
        // labels move between iOS versions, and a step that names a button
        // which no longer exists is worse than one that says what to look for.
        <ol className="hint" style={{ paddingLeft: 20, marginTop: 8, lineHeight: 1.5 }}>
          <li>
            In Settings → Focus, add a Focus called Practice. In its Home Screen options, pick only
            a page that has none of your distracting apps on it.
          </li>
          <li style={{ marginTop: 8 }}>
            In Shortcuts, add an Automation for the app Tentacle, set to run immediately when it
            opens, whose action turns the Practice Focus on.
          </li>
          <li style={{ marginTop: 8 }}>
            Add a second automation, for when Tentacle closes, that turns the same Focus off again.
          </li>
        </ol>
      )}
      {open && (
        <p className="hint">
          While that Focus is on, those icons are gone from the Home Screen. The apps are still in
          App Library and Search, so this is a speed bump rather than a lock.
        </p>
      )}
      {open && (
        // Capacitor hands a non-app scheme to UIApplication.open (see
        // WebViewDelegationHandler), so this leaves the webview for Shortcuts.
        <a className="text-btn" href="shortcuts://">
          Open Shortcuts
        </a>
      )}
    </>
  );
}
