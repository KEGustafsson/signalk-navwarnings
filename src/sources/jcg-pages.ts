import { warningKey, type WarningKey } from "../foundation/key";
import type { ReadFailure } from "../foundation/model";
import { parseIso } from "../foundation/time";
import { decodeHtml } from "./html";
import { childrenNamed, localName, parseXml, textAt, XmlError, type XmlElement } from "./xml";

/**
 * The two answers of the Japan Coast Guard's warning service (plan §2.2), as read on
 * 2026-12-12: a year's list (`warnings.cgi`, XML) and a page of texts (`disp_warnings.cgi`).
 */
export type Step<T> = { ok: true; value: T } | { ok: false; failure: ReadFailure };

const fail = <T>(kind: ReadFailure["kind"], detail: string): Step<T> => ({
  ok: false,
  failure: { kind, detail }
});

/** A warning as a year's list names it. */
export interface ListMember {
  /** `260548`: the year's last two digits and the number. */
  readonly tana: string;
  readonly number: number;
  readonly year: number;
  readonly title: string;
  readonly category?: string;
}

/**
 * `<opt><Member><categoly/><number>0548</number><tana>260548</tana><title/><visual/></Member>
 * ...</opt>`. The service answers `<opt></opt>` to a year with no warnings and also to a request
 * it does not understand (a year `abc`, a `TYPE` it does not have), so an empty list is judged
 * by the adapter with the other years, not here.
 */
export function readList(xml: string, year: number, label: string): Step<ListMember[]> {
  let root;
  try {
    root = parseXml(xml);
  } catch (e) {
    const why = e instanceof XmlError ? e.message : String(e);
    return fail("parse", `${label} is not XML it reads: ${why}`);
  }
  if (root.name !== "opt" || root.text.trim() !== "") {
    return fail("parse", `${label} is not a list of warnings`);
  }
  const members: ListMember[] = [];
  for (const child of root.children) {
    const member = localName(child.name) === "Member" ? readMember(child, year) : undefined;
    if (member === undefined) {
      return fail("unmappedItems", `${label} has an item it does not read: <${child.name}>`);
    }
    if (typeof member === "string") {
      return fail("unmappedItems", `${label}: ${member}`);
    }
    members.push(member);
  }
  return { ok: true, value: members };
}

/** A member whose `tana` is not its year's two digits and its four-digit number does not read. */
function readMember(el: XmlElement, year: number): ListMember | string {
  const tana = textAt(el, "tana") ?? "";
  const written = textAt(el, "number") ?? "";
  const title = childrenNamed(el, "title")[0]?.text ?? "";
  const category = textAt(el, "categoly");
  const yy = String(year % 100).padStart(2, "0");
  if (!/^\d{4}$/.test(written) || tana !== `${yy}${written}` || Number(written) < 1) {
    return `the item numbered "${written}" with the key "${tana}" is not a warning of ${year}`;
  }
  return {
    tana,
    number: Number(written),
    year,
    title,
    ...(category === undefined ? {} : { category })
  };
}

/** A text as the service's text page gives it. */
export interface JcgText {
  readonly tana: string;
  readonly text: string;
  /** The page's "Date", when the text was put on the site, rounded down to the hour. */
  readonly postedMs?: number;
}

const HEADER =
  /^\s*<STRONG>NO\.(\d{2})-(\d{4})(?:[ \t]+Date:(\d{4})\/(\d{2})\/(\d{2}) (\d{2}) UTC)?\r?<\/STRONG><br>/;
/** Between two texts of one page. */
const SEPARATOR = "<hr><br>";
/** What may follow the last text: the page ends there, or closes its body. */
const PAGE_END = /^\s*(?:<\/body>\s*<\/html>\s*)?$/;

function postedMs(m: RegExpExecArray): number | undefined {
  const [, , , year, month, day, hour] = m;
  return year === undefined ? undefined : parseIso(`${year}-${month}-${day}T${hour}:00:00Z`);
}

/**
 * One text block: its header, then its lines, each ended by `\r\r<br>`, and one blank line
 * `\r<br>` that ends the text. A block cut off before that line, or with markup other than
 * `<br>` in it, does not read.
 */
function readBlock(block: string, last: boolean): JcgText | string {
  const head = HEADER.exec(block);
  if (head === null) {
    return `a text has no "NO.yy-nnnn" header: "${block.slice(0, 60).trim()}"`;
  }
  const tana = `${head[1] ?? ""}${head[2] ?? ""}`;
  const segments = block.slice(head[0].length).split("<br>");
  const after = segments.pop() ?? "";
  const lines = segments.map((s) => s.replace(/\r/g, ""));
  if (!(last ? PAGE_END.test(after) : after.trim() === "") || lines[lines.length - 1] !== "") {
    return `the text of ${tana} does not end as the service ends a text`;
  }
  if (lines.some((l) => l.includes("<"))) {
    return `the text of ${tana} holds markup the adapter does not read`;
  }
  const text = decodeHtml(lines.join("\n"))
    .replace(/^\s*\n/, "")
    .trimEnd();
  if (text === "") {
    return `the text of ${tana} is empty`;
  }
  const posted = postedMs(head);
  return { tana, text, ...(posted === undefined ? {} : { postedMs: posted }) };
}

/**
 * The texts of a text page, which holds one text or several (`TANA=a:b:`), each under the
 * page's one `<H1>` and parted by `<hr><br>`. A page for a key the service does not hold has
 * no `<H1>` and no text.
 */
export function readTextPage(html: string, heading: string): Step<JcgText[]> {
  const h1 = `<H1>${heading}</H1>`;
  const at = html.indexOf(h1);
  if (at < 0 || html.indexOf(h1, at + h1.length) >= 0) {
    return fail("parse", `the ${heading} text page has no heading "${heading}", or more than one`);
  }
  const blocks = html.slice(at + h1.length).split(SEPARATOR);
  const texts: JcgText[] = [];
  for (const [i, block] of blocks.entries()) {
    const read = readBlock(block, i === blocks.length - 1);
    if (typeof read === "string") {
      return fail("parse", `the ${heading} text page: ${read}`);
    }
    texts.push(read);
  }
  return { ok: true, value: texts };
}

const MONTHS = "JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC";
/** `141200Z DEC`, as the service writes a time. */
const ZULU = new RegExp(String.raw`(?<!\d)(\d{6})Z(?=[ \t]+(?:${MONTHS})(?![A-Z]))`, "g");

/** `text` with `141200Z DEC` written `141200 UTC DEC`, the form the end grammar reads (plan §5). */
export function zuluAsUtc(text: string): string {
  return text.replace(ZULU, "$1 UTC");
}

/**
 * `CANCEL 0541/26, 0542/26 AND THIS MSG`, `CANCEL 1982, 1983, 2098, 2994/13`: numbers of the
 * series' own, each with its year or taking the next one written. Group 1 is the list.
 */
const CANCEL_NUMBERS =
  /\bCANCEL\s+((?:\d{1,4}(?:\/\d{2})?\s*(?:,|\bAND\b|&)\s*)*\d{1,4}\/\d{2})(?!\d)/g;

/** The keys of the warnings of its own series that `text` cancels; never its own. */
export function readJcgCancels(text: string, authority: string, own: WarningKey): WarningKey[] {
  const keys = new Set<WarningKey>();
  for (const m of text.toUpperCase().matchAll(CANCEL_NUMBERS)) {
    const pending: number[] = [];
    for (const n of (m[1] ?? "").matchAll(/(\d{1,4})(?:\/(\d{2}))?/g)) {
      pending.push(Number(n[1]));
      if (n[2] === undefined) {
        continue;
      }
      const year = 2000 + Number(n[2]);
      for (const number of pending.splice(0)) {
        const key = warningKey({ authority, number, year });
        if (key !== undefined && key !== own) {
          keys.add(key);
        }
      }
    }
  }
  return [...keys];
}
