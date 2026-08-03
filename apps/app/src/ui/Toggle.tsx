/**
 * Material 3 switch — an on/off toggle with a sliding thumb. Keyboard- and
 * screen-reader-accessible (role="switch" + aria-checked). The track/thumb are
 * styled in styles.css (".m3-switch"); this owns only the state plumbing.
 *
 * Flipping it ticks — a switch is the one control whose whole job is to feel
 * like a physical throw, and every switch in the app comes through here.
 */
import { tapLight } from "./haptics.ts";

interface ToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Accessible label (the visible row title isn't tied to the control). */
  label: string;
  disabled?: boolean;
}

export function Toggle({ checked, onChange, label, disabled }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={["m3-switch", checked ? "m3-switch-on" : ""].join(" ")}
      onClick={() => {
        tapLight();
        onChange(!checked);
      }}
    >
      <span className="m3-switch-thumb" aria-hidden="true" />
    </button>
  );
}
