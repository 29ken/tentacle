/**
 * The birth-month half of the age gate.
 *
 * A birth year alone counts a 12-year-old as 13 from the first of January, so
 * the December-born child skipped the parental-consent path for eleven months.
 * The month closes that on the server; this is the client's side: a list of
 * twelve months in the app's language, produced by the platform rather than by
 * twelve dictionary entries per locale (the dictionaries are keyed by rendered
 * English text, and a month name is exactly the kind of string a translator
 * should never have to re-type). Every locale the app ships is one
 * `Intl.DateTimeFormat` knows, and a runtime that lacks the locale data falls
 * back to English inside Intl itself.
 */

/** 1–12, the way the server stores it (`users.birth_month`). */
export type BirthMonth = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

export const BIRTH_MONTHS: readonly BirthMonth[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

/** The twelve month names for `locale`, January first, as `[month, label]`. A
 *  fixed UTC noon keeps the formatter off the day boundary in every zone: the
 *  label for month N must never come out as month N−1's. */
export function monthLabels(locale: string): Array<[BirthMonth, string]> {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
  } catch {
    fmt = new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" });
  }
  return BIRTH_MONTHS.map((m) => [m, fmt.format(new Date(Date.UTC(2000, m - 1, 15, 12)))]);
}

/** The picker's string value back to a month, or null for the empty "choose"
 *  option and anything a tampered select could send. */
export function parseBirthMonth(raw: string): BirthMonth | null {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 12 ? (n as BirthMonth) : null;
}
