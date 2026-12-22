import { warningKey, type WarningKey } from "../foundation/key";
import { dateTimeGroupIn, readDateTimeGroups } from "../text/dtg";
import { cancelsNow } from "../text/identifier";
import { plainText } from "../text/plain";
import { elements, htmlText } from "./html";

/**
 * The text of the Canadian Coast Guard's NAVAREA XVII and XVIII messages (plan §2.18): their
 * identifiers, the warnings they cancel, and the in-force bulletin each NAVAREA issues.
 */

export const NAVAREAS = ["XVII", "XVIII"] as const;
export type Navarea = (typeof NAVAREAS)[number];

/** An in-force bulletin: the warnings of one NAVAREA in force at a time (plan §6.1). */
export interface Bulletin {
  readonly navarea: Navarea;
  readonly atMs: number;
  readonly inForce: ReadonlySet<WarningKey>;
}

export const words = (text: string): string => text.replace(/\s+/g, " ").trim();

export const navareaOf = (written: string): Navarea | undefined =>
  NAVAREAS.find((n) => n === written);

export function keyOf(navarea: string, number: string, year: string): WarningKey | undefined {
  const y = year.length === 2 ? 2000 + Number(year) : Number(year);
  return warningKey({ authority: `NAVAREA ${navarea}`, number: Number(number), year: y });
}

// `NAVAREA XVII 155/2026`, `NAVAREA XVIII 91/26`. XVIII before XVII, so the longer is tried first.
const CITED = String.raw`NAVAREA\s+(XVIII|XVII)\s+(\d{1,4})\/(\d{4}|\d{2})(?!\d)`;
export const IDENTIFIER = new RegExp(`^${CITED}$`);
// `CANCEL NAVAREA XVII 152/2026`, `CANCELS NAVAREA XVIII 91/26 AND NAVAREA XVIII 92/26`.
const CANCELS = new RegExp(
  String.raw`\bCANCELS?\s+((?:${CITED}(?:\s*(?:,\s*AND\b|,|AND|&)\s*)?)+)`,
  "g"
);

function citedKeys(text: string): WarningKey[] {
  const keys: WarningKey[] = [];
  for (const m of text.matchAll(new RegExp(CITED, "g"))) {
    const k = keyOf(m[1] ?? "", m[2] ?? "", m[3] ?? "");
    if (k !== undefined) {
      keys.push(k);
    }
  }
  return keys;
}

/**
 * The warnings a message cancels: those its text names after `CANCEL` and those the page's
 * `Cancels` line names. Both are read since they differ: on 2026-12-12 `NAVAREA XVIII 93/2026`
 * says `CANCELS NAVAREA XVIII 91/26 AND NAVAREA XVIII 92/26` and its `Cancels` line names 92 only.
 */
export function cancelsOf(text: string, description: string, own: WarningKey): WarningKey[] {
  const keys = new Set<WarningKey>();
  const plain = plainText(text);
  for (const m of plain.matchAll(CANCELS)) {
    if (cancelsNow(plain, m.index, m.index + m[0].length)) {
      citedKeys(m[1] ?? "").forEach((k) => keys.add(k));
    }
  }
  for (const div of elements(description, "div")) {
    const line = words(htmlText(div.inner));
    if (line.startsWith("Cancels ")) {
      citedKeys(line).forEach((k) => keys.add(k));
    }
  }
  keys.delete(own);
  return [...keys];
}

/**
 * A description without the page's own `Cancels NAVAREA XVII 152/2026` line, a `<div>` whose
 * text starts so; any other `<div>` is the warning's and stays. Of `<div>`s inside each other
 * the innermost is looked at. Read forward once: a `<div>` with no `</div>` after it ends the
 * search, and the `</div>` found is looked for again only once it is passed.
 */
export function withoutCancelsLine(html: string): string {
  let out = "";
  let from = 0;
  let close = -1;
  for (let at = html.indexOf("<div"); at >= 0;) {
    const next = html.indexOf("<div", at + 4);
    if (close < at) {
      close = html.indexOf("</div>", at);
    }
    if (close < 0) {
      break;
    }
    const inner =
      next >= 0 && next < close ? undefined : /^<div(?:\s[^<>]*)?>/.exec(html.slice(at, close));
    if (inner !== undefined && inner !== null) {
      if (words(htmlText(html.slice(at + inner[0].length, close))).startsWith("Cancels ")) {
        out += html.slice(from, at);
        from = close + "</div>".length;
      }
    }
    at = next;
  }
  return out + html.slice(from);
}

const HEADING = /NAVAREA (XVIII|XVII) WARNINGS IN FORCE AT /g;
const COLON_OR_LINE_END = /[:\n]/g;
const SERIES = /^(\d{4}) SERIES: (\d{1,4}(?:, \d{1,4})*)\.$/;

/**
 * The bulletin a text is, `undefined` when it is none, or why it does not read. Every line from
 * the heading to `NOTES:` is `<year> SERIES: n, n, n.`, and the time is a date-time group with
 * its year: a bulletin read in part would make a complete read withdraw what it left out.
 */
function bulletinHead(plain: string): { navarea: Navarea; atMs: number; body: string } | undefined {
  const m = headingOf(plain);
  const navarea = navareaOf(m?.[1] ?? "");
  const group = readDateTimeGroups(m?.[2] ?? "")[0];
  const atMs = group?.year === undefined ? undefined : dateTimeGroupIn(group, group.year);
  return navarea === undefined || atMs === undefined
    ? undefined
    : { navarea, atMs, body: m?.[3] ?? "" };
}

/**
 * The first `NAVAREA XVII WARNINGS IN FORCE AT <time>:` that ends its line, with its NAVAREA,
 * its time and the text from the next line to `\nNOTES:`, as
 * `/NAVAREA (XVIII|XVII) WARNINGS IN FORCE AT ([^:\n]*):\n([\s\S]*?)\nNOTES:/` would give. Read
 * forward once: the pattern searched the rest of the text again from each heading that has no
 * `NOTES:` after it, and from each one of a line that does not end at its colon.
 */
export function headingOf(plain: string): [string, string, string, string] | undefined {
  HEADING.lastIndex = 0;
  for (let m = HEADING.exec(plain); m !== null; m = HEADING.exec(plain)) {
    // The first colon or line end, whichever comes first: searched for apart, one of them
    // could lie far on and be searched for again from each heading.
    const from = m.index + m[0].length;
    COLON_OR_LINE_END.lastIndex = from;
    const stop = COLON_OR_LINE_END.exec(plain);
    if (stop === null) {
      return undefined;
    }
    if (stop[0] === "\n") {
      // No colon before the line ends: no heading starts before that line ends either.
      HEADING.lastIndex = stop.index;
      continue;
    }
    const colon = stop.index;
    if (plain[colon + 1] !== "\n") {
      // The colon does not end the line: a heading after the colon may still.
      HEADING.lastIndex = colon + 1;
      continue;
    }
    const notes = plain.indexOf("\nNOTES:", colon + 2);
    if (notes < 0) {
      // No `NOTES:` after this heading, so none after any later one.
      return undefined;
    }
    return [
      plain.slice(m.index, notes + "\nNOTES:".length),
      m[1] ?? "",
      plain.slice(from, colon),
      plain.slice(colon + 2, notes)
    ];
  }
  return undefined;
}

function seriesKeys(navarea: Navarea, body: string): Set<WarningKey> | string {
  const inForce = new Set<WarningKey>();
  for (const line of body.split("\n")) {
    const s = SERIES.exec(line.trim());
    if (s === null) {
      return `NAVAREA ${navarea} in-force bulletin: "${line.trim()}" is not a series line`;
    }
    for (const n of (s[2] ?? "").split(", ")) {
      const k = keyOf(navarea, n, s[1] ?? "");
      if (k === undefined) {
        return `NAVAREA ${navarea} in-force bulletin: ${n}/${s[1] ?? ""} is not a warning number`;
      }
      inForce.add(k);
    }
  }
  return inForce;
}

/**
 * The bulletin a text is, `undefined` when it is none, or why it does not read. Every line from
 * the heading to `NOTES:` is `<year> SERIES: n, n, n.`, and the time is a date-time group with
 * its year: a bulletin read in part would make a complete read withdraw what it left out.
 */
export function readBulletin(text: string): Bulletin | string | undefined {
  const plain = plainText(text);
  if (!plain.includes("WARNINGS IN FORCE AT")) {
    return undefined;
  }
  const head = bulletinHead(plain);
  if (head === undefined) {
    return "an in-force bulletin's heading does not read";
  }
  const inForce = seriesKeys(head.navarea, head.body);
  if (typeof inForce === "string") {
    return inForce;
  }
  return inForce.size > 0
    ? { navarea: head.navarea, atMs: head.atMs, inForce }
    : "an in-force bulletin lists no warning";
}
