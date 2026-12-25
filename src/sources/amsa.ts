import { warningKey, type WarningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningKind,
  WarningObservation
} from "../foundation/model";
import { HOUR_MS, MINUTE_MS, toIso } from "../foundation/time";
import { dateTimeGroupIn, readDateTimeGroups } from "../text/dtg";
import { cancelsNow, type NavWarnIdentifier } from "../text/identifier";
import { plainText } from "../text/plain";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { pageTooOld } from "./page-age";
import { decodeHtml, withoutTags } from "./html";

/**
 * The Australian Maritime Safety Authority's page of all valid Maritime Safety Information
 * (plan §2.2): sea safety messages, NAVAREA X warnings and AUSCOAST warnings, each in full
 * NAVTEX form from `SECURITE` to `NNNN`. Markup as read on 2026-12-12; `fixtures/amsa/` holds
 * that read. One source: the three parts come in one answer under one "current at" stamp, so
 * they cannot be read, or fail, apart.
 */
export const AMSA_PAGE = "https://www.operations.amsa.gov.au/AMSA.Web.MSIPublication/Home";

export const AMSA: SourceDescriptor = {
  id: "amsa",
  name: "AMSA NAVAREA X and AUSCOAST",
  area: "NAVAREA X and Australian coastal waters (AUSCOAST areas A to H), with AMSA's sea safety messages",
  // West to 60°E: NAVAREA X 135/26 of 2026-12-14 reaches 70°55'E (Cocos Keeling Islands to Île
  // Saint-Paul). A position read in the wrong hemisphere still falls outside.
  serviceArea: [60, -70, 175, 0],
  attribution: "Australian Maritime Safety Authority (AMSA), RCC Australia",
  licence: "terms not read: the copyright page refused automated reads",
  licenceUrl: "https://www.amsa.gov.au/copyright",
  region: "asia-pacific",
  defaultIntervalMs: 30 * MINUTE_MS
};

const LABEL = "the AMSA MSI page";

/** The three message series the page lists, one per part, and what each warning is filed as. */
interface Series {
  readonly authority: string;
  readonly kind: WarningKind;
}

const SEA_SAFETY: Series = { authority: "SEA SAFETY MESSAGE", kind: "other" };
const NAVAREA_X: Series = { authority: "NAVAREA X", kind: "navarea" };
const AUSCOAST: Series = { authority: "AUSCOAST WARNING", kind: "coastal" };
const SERIES = [SEA_SAFETY, NAVAREA_X, AUSCOAST];

/** The AUSCOAST areas, as the page's filter and the weekly in-force list name them. */
const AUSCOAST_AREAS = "ABCDEFGH";

/** One message of the page, as the page files it. */
export interface PageMessage {
  /** From `SECURITE` to `NNNN`, one line per `<br />`, character references decoded. */
  readonly text: string;
  /** `NAVAREA X`, `AUSCOAST area C`, `Safety Messages`. */
  readonly area: string;
  /** The series of the part it is listed in. */
  readonly listedAs: Series;
}

interface Section {
  readonly messages: PageMessage[];
  /** Why this stretch of the page is not the whole list, in page order. */
  readonly problems: string[];
}

const BR = String.raw`<br\s*\/?>`;
/**
 * `<br />SECURITE<br />` ... `<br />NNNN`, with no other message's start or end inside. The end
 * may be written longer: NAVAREA X 135/26 of 2026-12-14 ends `NNNNNNNN`.
 */
const MESSAGE = new RegExp(
  String.raw`${BR}[ \t]*SECURITE[ \t]*${BR}((?:(?!NNNN|SECURITE[ \t]*<br)[\s\S])*?)${BR}[ \t]*(N{4,})`,
  "g"
);

function quote(html: string): string {
  const text = decodeHtml(withoutTags(html, " ")).replace(/\s+/g, " ").trim();
  return `"${text.length > 60 ? `${text.slice(0, 60)}...` : text}"`;
}

/**
 * The message's text, ending with its end marker as written, or `undefined` when a line holds
 * markup, which is not read.
 */
function messageText(inner: string, end: string): string | undefined {
  const lines = inner.split(new RegExp(BR));
  if (lines.some((line) => /[<>]/.test(line))) {
    return undefined;
  }
  return decodeHtml(["SECURITE", ...lines, end].join("\n")).replace(/\r\n?/g, "\n");
}

/**
 * The messages in a stretch of the page. Anything besides them, line breaks and white space is
 * unread: a message in another form must not read as an empty list (invariant 1).
 */
function messagesIn(html: string, area: string, listedAs: Series): Section {
  const messages: PageMessage[] = [];
  const problems: string[] = [];
  for (const m of html.matchAll(MESSAGE)) {
    const text = messageText(m[1] ?? "", m[2] ?? "NNNN");
    if (text === undefined) {
      problems.push(`a message in ${area} holds markup: ${quote(m[0])}`);
    } else {
      messages.push({ text, area, listedAs });
    }
  }
  const rest = html.replace(MESSAGE, "").replace(new RegExp(BR, "g"), " ");
  if (rest.trim() !== "") {
    problems.push(`${quote(rest)} in ${area} is not a message`);
  }
  return { messages, problems };
}

/** The spaces after `nil` are inside its group, so that two runs never part one run of spaces. */
export const AREA_HEADING =
  /<p>AUSCOAST coastal warning - area ([A-Z]):[ \t]*(?:(nil)[ \t]*)?<\/p>/gi;

/**
 * Part 3: a heading for each AUSCOAST area, A to H in order, each `nil` with nothing under it
 * or with its messages under it. An area missing, out of order or listed twice, a `nil` area
 * with a message or an area without `nil` and without one is not the whole list.
 */
function coastalPart(html: string): Section {
  const headings = [...html.matchAll(AREA_HEADING)];
  const part = messagesIn(html.slice(0, headings[0]?.index ?? html.length), "Part 3", AUSCOAST);
  const letters = headings.map((h) => (h[1] ?? "").toUpperCase()).join("");
  if (letters !== AUSCOAST_AREAS) {
    part.problems.push(`Part 3 lists the AUSCOAST areas "${letters}", not ${AUSCOAST_AREAS}`);
  }
  headings.forEach((h, i) => {
    const from = (h.index ?? 0) + h[0].length;
    const to = headings[i + 1]?.index ?? html.length;
    const area = `AUSCOAST area ${(h[1] ?? "").toUpperCase()}`;
    const section = messagesIn(html.slice(from, to), area, AUSCOAST);
    append(part, section);
    const nil = h[2] !== undefined;
    if (nil !== (section.messages.length === 0)) {
      part.problems.push(
        nil ? `${area} is nil and lists a message` : `${area} lists no message and is not nil`
      );
    }
  });
  return part;
}

/** Adds `section`'s messages and problems to `into`. */
function append(into: Section, section: Section): void {
  for (const m of section.messages) {
    into.messages.push(m);
  }
  for (const p of section.problems) {
    into.problems.push(p);
  }
}

interface Part {
  readonly heading: string;
  readonly read: (html: string) => Section;
}

const PARTS: readonly Part[] = [
  {
    heading: "<p>Part 1. Safety Messages:</p>",
    read: (html) => messagesIn(html, "Safety Messages", SEA_SAFETY)
  },
  {
    heading: "<p>Part 2. NAVAREA X warnings:</p>",
    read: (html) => {
      const section = messagesIn(html, "NAVAREA X", NAVAREA_X);
      // NAVAREA X always has a weekly list of its warnings in force, itself in force for a week
      // (NAVAREA X 133/26 on 2026-12-12), so a Part 2 without a message did not load its list.
      return section.messages.length > 0
        ? section
        : { ...section, problems: [...section.problems, "Part 2 lists no NAVAREA X warning"] };
    }
  },
  { heading: "<p>Part 3. Coastal warnings:</p>", read: coastalPart }
];

/** The "current at" stamp: `Maritime Safety Information current at 121107 UTC Dec 26`. */
const STAMP = /<p>Maritime Safety Information current at ([^<]*)<\/p>/;

/** The page's "current at" time, or `undefined` when it has no stamp that reads as a time. */
export function currentAtMs(html: string): number | undefined {
  const written = STAMP.exec(html)?.[1]?.trim().toUpperCase() ?? "";
  const group = readDateTimeGroups(written)[0];
  if (group?.year === undefined || group.start !== 0 || group.end !== written.length) {
    return undefined;
  }
  return dateTimeGroupIn(group, group.year);
}

const CHECKED = '<input checked="checked"';
const SELECT_ALL_ID = /\bid="SelectAll"/;

/**
 * Whether a checked `<input>` has the id `SelectAll` before its `>`, as
 * `/<input checked="checked"[^>]*\bid="SelectAll"/` would tell, read forward once: an input
 * with no `>` after it is the last one looked at, since each after it runs to the page's end
 * as well, where the pattern would search the rest of the page again for each.
 */
function selectsAll(html: string): boolean {
  for (let at = html.indexOf(CHECKED); at >= 0;) {
    const end = html.indexOf(">", at);
    // From the `"` that ends CHECKED, so that `\b` sees the character before `id`.
    if (SELECT_ALL_ID.test(html.slice(at + CHECKED.length - 1, end < 0 ? html.length : end))) {
      return true;
    }
    if (end < 0) {
      return false;
    }
    at = html.indexOf(CHECKED, end);
  }
  return false;
}

interface PageRead {
  readonly messages: readonly PageMessage[];
  readonly problems: readonly string[];
}

/**
 * Every message of the page, and why the page is not the whole list in force (plan §6.1). The
 * evidence, as read on 2026-12-12: the "current at" stamp reads as a time; the page is not
 * filtered ("Select All Valid Australian MSI" is checked); Parts 1, 2 and 3 are there in that
 * order, each ending at the rule (`<hr`) before the next, so a page cut off inside one lacks
 * its end; each holds only whole messages from `SECURITE` to `NNNN`; Part 2 holds at least the
 * weekly in-force list; Part 3 names all eight AUSCOAST areas. The page states no count.
 */
export function readPage(html: string): PageRead {
  const page: Section = { messages: [], problems: [] };
  const { problems } = page;
  if (currentAtMs(html) === undefined) {
    problems.push("the page has no 'current at' stamp that reads as a time");
  }
  if (!selectsAll(html)) {
    problems.push("the page is filtered: 'Select All Valid Australian MSI' is not checked");
  }
  let from = 0;
  for (const [i, part] of PARTS.entries()) {
    const at = html.indexOf(part.heading, from);
    if (at < 0) {
      problems.push(
        i === 0 ? "the page has no Part 1" : `the page has no Part ${i + 1} after Part ${i}`
      );
      // The part's messages are not read; the parts after it are, from the same place on.
      continue;
    }
    const start = at + part.heading.length;
    const end = html.indexOf("<hr", start);
    append(page, part.read(html.slice(start, end < 0 ? html.length : end)));
    if (end < 0) {
      problems.push(`Part ${i + 1} does not end: the page is cut off`);
      break;
    }
    from = end;
  }
  return page;
}

/** `NAVAREA X 129/26`, `AUSCOAST WARNING 389/26`, `SEA SAFETY MESSAGE 038/26`. */
const IDENTIFIER = /^(NAVAREA X|AUSCOAST WARNING|SEA SAFETY MESSAGE) (\d{1,4})\/(\d{4}|\d{2})$/;

/** The identifier as the message's third line writes it, read as a key, or `undefined`. */
export function readAmsaIdentifier(
  line: string
): (NavWarnIdentifier & { readonly listed: Series }) | undefined {
  const m = IDENTIFIER.exec(line.replace(/\s+/g, " ").trim());
  const series = SERIES.find((s) => s.authority === m?.[1]);
  if (m === null || series === undefined) {
    return undefined;
  }
  const year = (m[3] ?? "").length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const id = { authority: series.authority, number: Number(m[2]), year };
  const key = warningKey(id);
  return key === undefined ? undefined : { ...id, key, listed: series };
}

/** `FM JRCC AUSTRALIA 270633Z NOV 26`: the issue time, which states its year and is UTC. */
const FROM = /^FM [A-Z ]+? (\d{2})(\d{2})(\d{2})Z ([A-Z]{3}) (\d{4}|\d{2})$/;

/** The issue time of the message's second line, or `undefined` when it is no time. */
export function readIssueTime(line: string): number | undefined {
  const m = FROM.exec(line.replace(/\s+/g, " ").trim());
  if (m === null) {
    return undefined;
  }
  const group = readDateTimeGroups(`${m[1]}${m[2]}${m[3]} UTC ${m[4]} ${m[5]}`)[0];
  return group?.year === undefined ? undefined : dateTimeGroupIn(group, group.year);
}

/** Each way the texts name a series in a cancellation, as the series' authority. */
const CANCELLED_SERIES = String.raw`(NAVAREA\s+X|AUSCOAST(?:\s+WARNINGS?)?|SEA\s+SAFETY\s+MESSAGES?)`;
const NUMBER = String.raw`(\d{1,4})\/(\d{4}|\d{2})(?!\d)`;
const CANCELS = new RegExp(
  String.raw`\bCANCEL\s+${CANCELLED_SERIES}\s+((?:${NUMBER}(?:\s*(?:,\s*AND\b|,|AND|&)\s*)?)+)`,
  "g"
);

function seriesNamed(written: string): Series {
  const word = written.replace(/\s+/g, " ");
  if (word === "NAVAREA X") {
    return NAVAREA_X;
  }
  return word.startsWith("AUSCOAST") ? AUSCOAST : SEA_SAFETY;
}

/**
 * The warnings `text` cancels: `CANCEL NAVAREA X 125/26`, `CANCEL AUSCOAST WARNING 380/26 AND
 * 381/26`. The page's texts write no `NAV WARN`, so the text layer's cancellation reader finds
 * none of these. A message never cancels itself.
 */
export function readAmsaCancellations(text: string, own: WarningKey): WarningKey[] {
  const keys = new Set<WarningKey>();
  const plain = plainText(text);
  for (const m of plain.matchAll(CANCELS)) {
    if (!cancelsNow(plain, m.index, m.index + m[0].length)) {
      continue;
    }
    const series = seriesNamed(m[1] ?? "");
    for (const n of (m[2] ?? "").matchAll(new RegExp(NUMBER, "g"))) {
      const year = (n[2] ?? "").length === 2 ? 2000 + Number(n[2]) : Number(n[2]);
      const key = warningKey({ authority: series.authority, number: Number(n[1]), year });
      if (key !== undefined && key !== own) {
        keys.add(key);
      }
    }
  }
  return [...keys];
}

/**
 * One message as an observation, or why it cannot be one. `anchorMs` is the page's own time,
 * or the clock's when it gives none. All times on the page are UTC (`Z`, `UTC`).
 */
export function mapMessage(message: PageMessage, anchorMs: number): WarningObservation | string {
  const lines = message.text.split("\n");
  const id = readAmsaIdentifier(lines[2] ?? "");
  if (id === undefined) {
    return `${quote(lines[2] ?? "")} in ${message.area} is not a message identifier`;
  }
  const issuedMs = readIssueTime(lines[1] ?? "");
  const location = locateText(message.text, "en", AMSA.serviceArea);
  const end = readTextEnd(message.text, id, issuedMs, anchorMs);
  return {
    key: id.key,
    authority: id.authority,
    identifier: (lines[2] ?? "").trim(),
    kind: id.listed.kind,
    text: { en: message.text },
    ...(issuedMs === undefined ? {} : { issued: toIso(issuedMs) }),
    ...(end.validUntil === undefined ? {} : { validUntil: end.validUntil }),
    cancels: readAmsaCancellations(message.text, id.key),
    geometry: location.geometry,
    ...(location.unlocatedReason === undefined
      ? {}
      : { unlocatedReason: location.unlocatedReason }),
    area: message.area,
    link: AMSA_PAGE
  };
}

/**
 * Each message mapped, and why some are not: a message with no identifier, one listed in
 * another series' part, and a key listed twice with two texts make the read incomplete. A message
 * in the wrong part is still a warning and is kept. The same message listed again, word for word,
 * is one warning in each area it is listed under: AUSCOAST WARNING 392/26 was under areas G and H
 * on 2026-12-17.
 */
function mapAll(
  messages: readonly PageMessage[],
  anchorMs: number
): { warnings: WarningObservation[]; unmapped: string[] } {
  const warnings: WarningObservation[] = [];
  const unmapped: string[] = [];
  const at = new Map<string, number>();
  for (const message of messages) {
    const mapped = mapMessage(message, anchorMs);
    if (typeof mapped === "string") {
      unmapped.push(mapped);
      continue;
    }
    if (mapped.authority !== message.listedAs.authority) {
      unmapped.push(`${mapped.identifier} is listed under ${message.area}`);
    }
    const seen = at.get(mapped.key);
    const first = seen === undefined ? undefined : warnings[seen];
    if (seen !== undefined && first !== undefined) {
      if (first.text.en !== mapped.text.en) {
        unmapped.push(`${mapped.identifier} is listed twice with two texts`);
      } else if (!(first.area ?? "").split(", ").includes(mapped.area ?? "")) {
        warnings[seen] = { ...first, area: `${first.area ?? ""}, ${mapped.area ?? ""}` };
      }
      continue;
    }
    at.set(mapped.key, warnings.length);
    warnings.push(mapped);
  }
  return { warnings, unmapped };
}

function failureOf(
  problems: readonly string[],
  unmapped: readonly string[]
): ReadFailure | undefined {
  const marker = problems[0];
  if (marker !== undefined) {
    const more = problems.length > 1 ? `, and ${problems.length - 1} more` : "";
    return { kind: "completenessMarker", detail: `${LABEL}: ${marker}${more}` };
  }
  return unmapped.length === 0
    ? undefined
    : {
        kind: "unmappedItems",
        detail: `${LABEL}: ${unmapped.length} items not understood, first: ${unmapped[0] ?? ""}`
      };
}

/**
 * The oldest "current at" time a page read as complete may have: the page is written again
 * within hours, as recorded on 2026-12-12, 14 and 17 (plan §6.1).
 */
export const MAX_PAGE_AGE_MS = 72 * HOUR_MS;

async function read(ctx: ReadContext): Promise<SourceRead> {
  const fetched = await fetchText(AMSA_PAGE, ctx, LABEL);
  if (!fetched.ok) {
    return incomplete(AMSA.id, ctx.now(), fetched.failure);
  }
  const nowMs = ctx.now();
  // The page's own time dates its warnings, where it gives one, not the plugin's clock.
  const stampMs = currentAtMs(fetched.body);
  const anchorMs = stampMs ?? nowMs;
  const page = readPage(fetched.body);
  const { warnings, unmapped } = mapAll(page.messages, anchorMs);
  const old = stampMs === undefined ? undefined : pageTooOld(stampMs, nowMs, MAX_PAGE_AGE_MS);
  const failure = failureOf(old === undefined ? page.problems : [old, ...page.problems], unmapped);
  return failure === undefined
    ? { outcome: "complete", sourceId: AMSA.id, at: toIso(nowMs), warnings }
    : incomplete(AMSA.id, nowMs, failure, warnings);
}

export const amsa: SourceAdapter = { descriptor: AMSA, read };
