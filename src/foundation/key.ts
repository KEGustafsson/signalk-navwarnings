/**
 * A warning's identity across sources (plan §6.2): authority, series, number
 * and year. Only `warningKey` and `asWarningKey` make one.
 */
export type WarningKey = string & { readonly __warningKey: unique symbol };

export interface WarningId {
  /** The issuing service, e.g. `DANISH NAV WARN` or `Traficom`. */
  readonly authority: string;
  /** The series within the authority, where it has several. */
  readonly series?: string;
  readonly number: number;
  /** Four digits. */
  readonly year: number;
}

/** Upper case, diacritics dropped, everything but `A-Z0-9` removed. */
export function normaliseKeyPart(part: string): string {
  return part
    .normalize("NFKD")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

const KEY = /^[A-Z0-9]+(-[A-Z0-9]+)?-[1-9]\d*-\d{4}$/;

/**
 * `AUTHORITY[-SERIES]-NUMBER-YEAR`. The characters are safe as a Signal K path
 * segment (`notifications.navigation.navWarnings.<key>`) and in a URL.
 * `undefined` when the authority is empty or the number or year is not usable.
 */
export function warningKey(id: WarningId): WarningKey | undefined {
  const authority = normaliseKeyPart(id.authority);
  const series = id.series === undefined ? "" : normaliseKeyPart(id.series);
  if (
    authority === "" ||
    !Number.isSafeInteger(id.number) ||
    id.number < 1 ||
    !Number.isInteger(id.year) ||
    id.year < 1000 ||
    id.year > 9999
  ) {
    return undefined;
  }
  const parts = [authority, ...(series === "" ? [] : [series]), String(id.number), String(id.year)];
  return parts.join("-") as WarningKey;
}

/** For keys read back from disk or a URL. */
export function asWarningKey(value: unknown): WarningKey | undefined {
  return typeof value === "string" && KEY.test(value) ? (value as WarningKey) : undefined;
}

/** The normalised authority a key starts with; a cancellation must share it (plan §6.3). */
export function keyAuthority(key: WarningKey): string {
  return key.slice(0, key.indexOf("-"));
}

/**
 * The series, number and year of a key as a warning is cited, e.g. `LC 660/2026`,
 * or `660/2026` for an authority with one series.
 */
export function keyCitation(key: WarningKey): string {
  const parts = key.split("-");
  const year = parts[parts.length - 1] ?? "";
  const number = parts[parts.length - 2] ?? "";
  const series = parts.length > 3 ? `${parts[1] ?? ""} ` : "";
  return `${series}${number}/${year}`;
}
