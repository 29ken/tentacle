/**
 * The month half of the birth-date question, wherever the age gate is asked:
 * the sign-up wizard, the provider-sign-up age screen, and the prompt an older
 * account gets. One control so the three cannot drift, labelled by the platform
 * in the app's language (see birthMonth.ts). Mirrors the sibling year input's
 * label shape — "(required)" — because the gate needs both.
 */
import { useLocale } from "../i18n.ts";
import { monthLabels, parseBirthMonth, type BirthMonth } from "./birthMonth.ts";

export function BirthMonthSelect({
  value,
  onChange,
  disabled,
}: {
  value: BirthMonth | null;
  onChange: (month: BirthMonth | null) => void;
  disabled?: boolean;
}) {
  const locale = useLocale((s) => s.locale);
  return (
    <label>
      Birth month <span className="hint-inline">(required)</span>
      <select
        name="birth-month"
        value={value ?? ""}
        onChange={(e) => onChange(parseBirthMonth(e.target.value))}
        disabled={disabled}
      >
        <option value="">Choose a month</option>
        {monthLabels(locale).map(([m, label]) => (
          <option key={m} value={m} translate="no">
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
