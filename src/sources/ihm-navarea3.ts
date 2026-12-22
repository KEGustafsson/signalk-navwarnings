import { warningKey, type WarningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningObservation
} from "../foundation/model";
import { MINUTE_MS, parseIso, toIso } from "../foundation/time";
import { dateTimeGroupIn } from "../text/dtg";
import { cancelsNow, type NavWarnIdentifier } from "../text/identifier";
import { plainText } from "../text/plain";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { parseXml, XmlError, type XmlElement } from "./xml";

/**
 * The NAVAREA III warnings in force, as the coordinator, the Instituto Hidrográfico de la
 * Marina (IHM, Spain), publishes them in one XML file: `<relacion fecha='DD/MM/YYYY'>`, then
 * `<ultimo navarea='nnnn'/>` and one `<navarea id_nav fecha_emi asunto loca>` per warning,
 * its NAVTEX text as CDATA with `<br />` line breaks. Read on 2026-12-12; `fixtures/` holds
 * that read. English only: one request is one state of the list, and the text reader reads
 * English NAVTEX wording; the Spanish file (`Index_navareas_esp.xml`) is a second file
 * written at its own moment.
 *
 * The file `Index_Navareas_eng.xml`, capital N, which the service's own HTML page loads, was
 * dated 30/01/2026 on 2026-12-12: an old list. The adapter reads the lowercase name and
 * takes no file older than `STALE_AFTER_MS` as complete.
 */
export const IHM_NAVAREA_III_URL = "https://armada.defensa.gob.es/ihm/XML/Index_navareas_eng.xml";

export const IHM_NAVAREA_III: SourceDescriptor = {
  id: "ihm-navarea-iii",
  name: "IHM NAVAREA III",
  area: "NAVAREA III: the Mediterranean, the Black Sea and the Sea of Azov",
  serviceArea: [-6, 30, 42, 48],
  attribution: "Instituto Hidrográfico de la Marina (IHM), Spain, NAVAREA III coordinator",
  licence:
    "terms not stated by the service; the Armada's legal notice reserves all intellectual property rights and does not address reuse",
  licenceUrl:
    "https://armada.defensa.gob.es/ArmadaPortal/page/Portal/ArmadaEspannola/iniciolegal/prefLang-es/",
  region: "mediterranean",
  defaultIntervalMs: 60 * MINUTE_MS
};

const AUTHORITY = "NAVAREA III";
const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * A file or bulletin older than this is not taken as complete. The in-force bulletin is
 * reissued weekly (0186/26, `WEEKLY GROUP 49`, issued 2026-12-07, cancels itself on
 * 14 December 23:59 UTC) and the file's own date moves with every new warning, so a current
 * file is at most about a week old. Two weeks allows one late bulletin; the stale file of
 * 30/01/2026 is ten months old.
 */
export const STALE_AFTER_MS = 14 * DAY_MS;

/** One `<navarea>` as the file gives it. */
interface Item {
  readonly number: string;
  readonly issued: string;
  readonly subject: string;
  readonly area: string;
  readonly body: string;
}

/** The text with `<br />` as a line break and the white space around it removed. */
function bodyOf(el: XmlElement): string {
  return el.text.replace(/<br\s*\/?>/gi, "\n").trim();
}

function describeItem(el: XmlElement): string {
  return `navarea ${el.attrs.id_nav ?? "without id_nav"}`;
}

/** The root's items, and what the root holds that is not one. */
function itemsOf(root: XmlElement): { items: Item[]; unread: string[] } {
  const items: Item[] = [];
  const unread: string[] = [];
  for (const el of root.children) {
    // `<ultimo navarea='0186' />` names the newest number and holds nothing: a warning inside
    // it would be read by no one, and a read that missed it could withdraw a held warning.
    if (el.name === "ultimo") {
      if (el.children.length > 0 || el.text.trim() !== "") {
        unread.push("an element <ultimo> that holds more than its attributes");
      }
      continue;
    }
    if (el.name !== "navarea") {
      unread.push(`an element <${el.name}> in the list`);
      continue;
    }
    // Its text without the markup's would be published short and could replace the whole text.
    if (el.children.length > 0) {
      unread.push(`${describeItem(el)} holds markup outside its text`);
      continue;
    }
    items.push({
      number: el.attrs.id_nav ?? "",
      issued: el.attrs.fecha_emi ?? "",
      subject: (el.attrs.asunto ?? "").trim(),
      area: (el.attrs.loca ?? "").trim(),
      body: bodyOf(el)
    });
  }
  return { items, unread };
}

/** `11/12/2026`, the root's `fecha`, as the start of that day UTC. */
export function fileDateMs(written: string | undefined): number | undefined {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(written ?? "");
  return m === null ? undefined : parseIso(`${m[3]}-${m[2]}-${m[1]}T00:00:00Z`);
}

function keyOf(number: number, year: number): WarningKey | undefined {
  return warningKey({ authority: AUTHORITY, number, year });
}

/** `0179/26`, as the service's stylesheet and its cancellations cite a warning. */
function citation(key: WarningKey): string {
  const [number = "", year = ""] = key.split("-").slice(-2);
  return `${number.padStart(4, "0")}/${year.slice(2)}`;
}

// `CANCEL NAVAREA III 0122/22 AND THIS PARAGRAPH`, `CANCEL NAVAREA III 0094/2024`,
// `CANCEL NAVAREA III 0123-25` (0146/25).
const NUMBER = String.raw`(\d{1,4})[/-](\d{4}|\d{2})(?!\d)`;
const CANCEL_NAVAREA = new RegExp(
  String.raw`\bCANCEL\s+NAVAREA\s+III\s+((?:${NUMBER}(?:\s*(?:,\s*AND\b|,|AND|&)\s*)?)+)`,
  "g"
);
const NUMBERS = new RegExp(NUMBER, "g");

/** The NAVAREA III warnings that `text` cancels, never the warning itself. */
export function readNavareaCancels(text: string, own: WarningKey): WarningKey[] {
  const keys = new Set<WarningKey>();
  const plain = plainText(text);
  for (const m of plain.matchAll(CANCEL_NAVAREA)) {
    if (!cancelsNow(plain, m.index, m.index + m[0].length)) {
      continue;
    }
    for (const n of (m[1] ?? "").matchAll(NUMBERS)) {
      const year = (n[2] ?? "").length === 2 ? 2000 + Number(n[2]) : Number(n[2]);
      const key = keyOf(Number(n[1]), year);
      if (key !== undefined && key !== own) {
        keys.add(key);
      }
    }
  }
  return [...keys];
}

/**
 * One item as an observation, or why it cannot be one. The year of the number is the year of
 * `fecha_emi`, as the service's stylesheet writes it (`substring(@fecha_emi, 3, 2)`).
 */
export function mapItem(item: Item, nowMs: number): WarningObservation | string {
  const issuedMs = /^\d{4}-\d{2}-\d{2}$/.test(item.issued)
    ? parseIso(`${item.issued}T00:00:00Z`)
    : undefined;
  if (!/^\d{1,4}$/.test(item.number) || issuedMs === undefined) {
    return `navarea "${item.number}" of "${item.issued}" has no number and date that read`;
  }
  const number = Number(item.number);
  const year = new Date(issuedMs).getUTCFullYear();
  const key = keyOf(number, year);
  if (key === undefined) {
    return `navarea "${item.number}" of "${item.issued}" is no warning number`;
  }
  if (item.body === "") {
    return `NAVAREA III ${citation(key)} has no text`;
  }
  const text = item.subject === "" ? item.body : `${item.subject}\n${item.body}`;
  const id: NavWarnIdentifier = { authority: AUTHORITY, number, year, key };
  const location = locateText(text, "en", IHM_NAVAREA_III.serviceArea);
  // `fecha_emi` is a date with no time and no zone. An end time without a year is placed
  // after the end of that day, not its start, so it is read late rather than early.
  const end = readTextEnd(text, id, issuedMs + DAY_MS, nowMs);
  const cancels = new Set([...end.cancels, ...readNavareaCancels(text, key)]);
  return {
    key,
    authority: AUTHORITY,
    identifier: `NAVAREA III ${citation(key)}`,
    kind: "navarea",
    text: { en: text },
    issued: toIso(issuedMs),
    ...(end.validUntil === undefined ? {} : { validUntil: end.validUntil }),
    cancels: [...cancels],
    geometry: location.geometry,
    ...(location.unlocatedReason === undefined
      ? {}
      : { unlocatedReason: location.unlocatedReason }),
    ...(item.area === "" ? {} : { area: item.area }),
    link: IHM_NAVAREA_III_URL
  };
}

export interface Bulletin {
  /** The time the bulletin states the list for. */
  readonly inForceMs: number;
  /** The warnings it lists as in force. */
  readonly listed: readonly WarningKey[];
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const BULLETIN_HEAD =
  /^NAVAREA III IN FORCE ON (\d{1,2}) ([A-Z]{3}) (\d{4}|\d{2}) AT (\d{2})(\d{2}) UTC\.?$/;
const YEAR_LINE = /^(\d{4})\s*:\s*(.*)$/;
const NUMBERS_LINE = /^\d{1,4}(?:\s*,\s*\d{1,4})*\s*[,.]?$/;

function headTime(head: RegExpExecArray): number | undefined {
  const [, day = "", month = "", year = "", hour = "", minute = ""] = head;
  const group = {
    day: Number(day),
    month: MONTHS.indexOf(month) + 1,
    hour: Number(hour),
    minute: Number(minute),
    start: 0,
    end: 0
  };
  return group.month === 0
    ? undefined
    : dateTimeGroupIn(group, year.length === 2 ? 2000 + Number(year) : Number(year));
}

/** One line of the list: its year, or the year before, and its numbers; `undefined` when it is
 *  not a line of the list. A blank line is one with no numbers. */
function listLine(
  line: string,
  before: number | undefined
): { year: number | undefined; numbers: string[] } | undefined {
  const y = YEAR_LINE.exec(line);
  const rest = y === null ? line : (y[2] ?? "").trim();
  if (line === "") {
    return { year: before, numbers: [] };
  }
  if (!NUMBERS_LINE.test(rest) || (y === null && before === undefined)) {
    return undefined;
  }
  return { year: y === null ? before : Number(y[1]), numbers: rest.match(/\d{1,4}/g) ?? [] };
}

/**
 * The numbers under `NAVAREA III IN FORCE ON ...`: lines `2022:0092, 0124` and lines of
 * numbers that go on the year before (`0186.`), until the first line that is neither. A line
 * after them that starts with a year (`2025:` with nothing read after it) or holds only
 * numbers means the list was not read to its end, so the read cannot count on it.
 */
function listedKeys(lines: readonly string[]): WarningKey[] | string {
  const listed: WarningKey[] = [];
  let year: number | undefined;
  let i = 0;
  for (; i < lines.length; i++) {
    const read = listLine((lines[i] ?? "").trim(), year);
    if (read === undefined) {
      break;
    }
    year = read.year;
    for (const n of read.numbers) {
      const key = year === undefined ? undefined : keyOf(Number(n), year);
      if (key === undefined) {
        return `the bulletin lists ${n}, which is no warning number`;
      }
      listed.push(key);
    }
  }
  const after = lines
    .slice(i)
    .find((l) => /^\s*\d{2,4}\s*:/.test(l) || NUMBERS_LINE.test(l.trim()));
  if (after !== undefined) {
    return `the bulletin's line "${after.trim()}" does not read as a list of numbers`;
  }
  return listed.length > 0 ? listed : "the bulletin lists no warning numbers";
}

/**
 * The in-force bulletin in a warning's text, `undefined` when the text is not one, or why it
 * cannot be read. As read on 2026-12-12 (0186/26) and in the file of 30/01/2026 (0012/26).
 */
export function readBulletin(body: string): Bulletin | string | undefined {
  const lines = body.split("\n");
  const first = (lines[0] ?? "").replace(/\s+/g, " ").trim();
  if (!first.startsWith("NAVAREA III IN FORCE ON")) {
    return undefined;
  }
  const head = BULLETIN_HEAD.exec(first);
  const inForceMs = head === null ? undefined : headTime(head);
  if (inForceMs === undefined) {
    return `the bulletin's heading "${first}" does not read as a time`;
  }
  const listed = listedKeys(lines.slice(1));
  return typeof listed === "string" ? listed : { inForceMs, listed };
}

interface Mapped {
  readonly item: Item;
  readonly warning: WarningObservation;
}

function days(ms: number): string {
  return `${Math.floor(ms / DAY_MS)} days`;
}

/** The newest bulletin in the file, or why there is none that reads. */
function bulletinOf(mapped: readonly Mapped[]): Bulletin | string {
  let newest: Bulletin | undefined;
  for (const { item, warning } of mapped) {
    const read = readBulletin(item.body);
    if (typeof read === "string") {
      return `${warning.identifier}: ${read}`;
    }
    if (read !== undefined && (newest === undefined || read.inForceMs > newest.inForceMs)) {
      newest = read;
    }
  }
  return newest ?? "the file holds no in-force bulletin";
}

/**
 * Why the file is not the whole list in force, or `undefined` when it is (plan §6.1): its date
 * and its bulletin's are within `STALE_AFTER_MS` of the read, and every warning the bulletin
 * lists is in the file, unless a warning in the file cancels it. A warning issued after the
 * bulletin is in the file and not in the bulletin; that is expected.
 */
function completeness(
  root: XmlElement,
  mapped: readonly Mapped[],
  nowMs: number
): string | undefined {
  const fileMs = fileDateMs(root.attrs.fecha);
  if (fileMs === undefined) {
    return `the file's date "${root.attrs.fecha ?? ""}" does not read as a date`;
  }
  if (nowMs - fileMs > STALE_AFTER_MS) {
    return `the file is dated ${root.attrs.fecha ?? ""}, ${days(nowMs - fileMs)} before the read`;
  }
  const bulletin = bulletinOf(mapped);
  if (typeof bulletin === "string") {
    return bulletin;
  }
  if (nowMs - bulletin.inForceMs > STALE_AFTER_MS) {
    return `the in-force bulletin is of ${toIso(bulletin.inForceMs)}, ${days(nowMs - bulletin.inForceMs)} before the read`;
  }
  // A listed warning is accounted for when the file holds it or a warning in the file cancels it.
  const accounted = new Set<WarningKey>(mapped.map((m) => m.warning.key));
  for (const m of mapped) {
    for (const k of m.warning.cancels) {
      accounted.add(k);
    }
  }
  const missing = bulletin.listed.filter((k) => !accounted.has(k));
  const first = missing[0];
  if (first === undefined) {
    return undefined;
  }
  const more = missing.length > 1 ? ` and ${missing.length - 1} more` : "";
  return `the in-force bulletin lists NAVAREA III ${citation(first)}${more}, which the file does not hold`;
}

function failureOf(
  marker: string | undefined,
  unmapped: readonly string[]
): ReadFailure | undefined {
  if (marker !== undefined) {
    return { kind: "completenessMarker", detail: `the NAVAREA III file: ${marker}` };
  }
  const first = unmapped[0];
  return first === undefined
    ? undefined
    : {
        kind: "unmappedItems",
        detail: `the NAVAREA III file: ${unmapped.length} items not understood, first: ${first}`
      };
}

/** Each item once by key; a second item with a key already read is not understood. */
function mapAll(items: readonly Item[], nowMs: number, unmapped: string[]): Mapped[] {
  const mapped: Mapped[] = [];
  const seen = new Set<WarningKey>();
  for (const item of items) {
    const warning = mapItem(item, nowMs);
    if (typeof warning === "string") {
      unmapped.push(warning);
    } else if (seen.has(warning.key)) {
      unmapped.push(`${warning.identifier} is in the file twice`);
    } else {
      seen.add(warning.key);
      mapped.push({ item, warning });
    }
  }
  return mapped;
}

async function read(ctx: ReadContext): Promise<SourceRead> {
  const id = IHM_NAVAREA_III.id;
  const fetched = await fetchText(IHM_NAVAREA_III_URL, ctx, "the NAVAREA III file");
  const nowMs = ctx.now();
  if (!fetched.ok) {
    return incomplete(id, nowMs, fetched.failure);
  }
  let root: XmlElement;
  try {
    root = parseXml(fetched.body);
  } catch (error) {
    const detail = error instanceof XmlError ? error.message : String(error);
    return incomplete(id, nowMs, { kind: "parse", detail: `the NAVAREA III file: ${detail}` });
  }
  if (root.name !== "relacion") {
    return incomplete(id, nowMs, {
      kind: "parse",
      detail: `the NAVAREA III file: the root is <${root.name}>, not <relacion>`
    });
  }
  const { items, unread } = itemsOf(root);
  const unmapped = [...unread];
  const mapped = mapAll(items, nowMs, unmapped);
  const warnings = mapped.map((m) => m.warning);
  const failure = failureOf(completeness(root, mapped, nowMs), unmapped);
  if (failure === undefined) {
    return { outcome: "complete", sourceId: id, at: toIso(nowMs), warnings };
  }
  // A file with no date that reads, or older than STALE_AFTER_MS, adds nothing as well as
  // withdrawing nothing: it could bring back warnings a later file had ended.
  const fileMs = fileDateMs(root.attrs.fecha);
  const stale = fileMs === undefined || nowMs - fileMs > STALE_AFTER_MS;
  return incomplete(id, nowMs, failure, stale ? [] : warnings);
}

export const ihmNavarea3: SourceAdapter = { descriptor: IHM_NAVAREA_III, read };
