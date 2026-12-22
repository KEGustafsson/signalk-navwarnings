import { warningKey, type WarningKey } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningKind,
  WarningObservation
} from "../foundation/model";
import { MINUTE_MS, toIso } from "../foundation/time";
import { locateText, readTextEnd } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText, type FetchLimits } from "./bounded-fetch";
import {
  readJcgCancels,
  readList,
  readTextPage,
  zuluAsUtc,
  type JcgText,
  type ListMember
} from "./jcg-pages";
import { emptiedYears, recordCounts, type YearCounts } from "./jcg-years";

/**
 * The Japan Coast Guard's warnings in force (plan §2.2), as its NAVAREA XI and NAVTEX pages
 * read them: one list a year (`warnings.cgi`, the form the page posts) and the texts
 * (`disp_warnings.cgi`). Read on 2026-12-12; `fixtures/jcg-navarea-xi/` and `fixtures/jcg-navtex/`
 * hold that read.
 *
 * A year's list holds the warnings of that year still in force: on 2026-12-12 the NAVAREA XI
 * list of 2026 held 0538/26 and not 0531/26, which 0538/26 cancels, and the lists of 2012 to
 * 2025 held 16 older warnings; the service's page of older years is headed "Navigational
 * warnings in force before 2016". So every year is read, not only the current one: on 1
 * January the warnings of the year before stay in its list.
 */
const BASE = "https://www1.kaiho.mlit.go.jp/TUHO/keiho";
export const JCG_LIST_URL = `${BASE}/cgi/warnings.cgi`;
export const JCG_TEXT_URL = `${BASE}/cgi/disp_warnings.cgi`;

/**
 * The JHOD terms (`copyright.html`, set 2016-01-27 under the Government of Japan Standard
 * Terms of Use 2.0) ask for the source to be named with the page's address, and for content
 * that is edited to say so apart from the source, and never to pass as the government's own.
 */
const ATTRIBUTION_EDITED =
  "positions, shapes, end times and cancellations read from the text are this plugin's, not the Coast Guard's";
const LICENCE =
  "JHOD terms of use (Government of Japan Standard Terms of Use 2.0): free use, commercial included, with the source named and edits marked as edits";
const LICENCE_URL = "https://www1.kaiho.mlit.go.jp/copyright.html";

export const JCG_NAVAREA_XI: SourceDescriptor = {
  id: "jcg-navarea-xi",
  name: "Japan Coast Guard NAVAREA XI",
  area: "NAVAREA XI: the north-west Pacific and the seas of East and South-East Asia, from the Java Sea to Japan",
  // Every longitude: space debris areas run past 180 (NAVAREA XI 0553/26 and 0554/26, in force on
  // 2026-12-22, to 145W and 150W), and a box here cannot cross it.
  serviceArea: [-180, -15, 180, 50],
  attribution: `Source: Japan Coast Guard, Hydrographic and Oceanographic Department, ${BASE}/navarea11_en.html; ${ATTRIBUTION_EDITED}`,
  licence: LICENCE,
  licenceUrl: LICENCE_URL,
  region: "asia-pacific",
  defaultIntervalMs: 30 * MINUTE_MS
};

export const JCG_NAVTEX: SourceDescriptor = {
  id: "jcg-navtex",
  name: "Japan Coast Guard NAVTEX",
  area: "Japanese coastal waters and their approaches: the Coast Guard's NAVTEX warnings",
  serviceArea: [118, 20, 150, 48],
  attribution: `Source: Japan Coast Guard, Hydrographic and Oceanographic Department, ${BASE}/navtex_en.html; ${ATTRIBUTION_EDITED}`,
  licence: LICENCE,
  licenceUrl: LICENCE_URL,
  region: "asia-pacific",
  defaultIntervalMs: 30 * MINUTE_MS
};

/** One of the service's two lists. */
export interface JcgSeries {
  readonly descriptor: SourceDescriptor;
  /** The service's `TYPE`. */
  readonly type: "NAVAREA11" | "NAVTEX";
  /** The text page's `<H1>`, which also heads each identifier. */
  readonly heading: string;
  /** The authority in the warning's key. */
  readonly authority: string;
  readonly kind: WarningKind;
}

export const NAVAREA_XI_SERIES: JcgSeries = {
  descriptor: JCG_NAVAREA_XI,
  type: "NAVAREA11",
  heading: "NAVAREA XI",
  authority: "NAVAREA XI",
  kind: "navarea"
};

export const NAVTEX_SERIES: JcgSeries = {
  descriptor: JCG_NAVTEX,
  type: "NAVTEX",
  heading: "NAVTEX",
  authority: "JCG NAVTEX",
  kind: "coastal"
};

/**
 * The first year read. On 2026-12-12 the lists of 2000 to 2011 were empty for both series, and
 * the oldest warnings in force were NAVAREA XI 0262/12 and NAVTEX 1721/15. A year's list only
 * loses warnings once the year is over, since a number is given in its own year, so a year
 * empty then stays empty.
 */
export const FIRST_YEAR = 2012;
/** The year this adapter was written: a clock before it is wrong, and every year up to the
 *  year after it is read whatever the clock says. */
const WRITTEN_YEAR = 2026;
/** Years read past the year after the clock's while each lists warnings: a clock behind. */
const MAX_EXTRA_YEARS = 5;
const PARALLEL = 4;
/** Texts asked for in one request, as the page's form asks for the ones ticked. */
const TEXTS_PER_REQUEST = 100;
/** On 2026-12-12 the largest list was 10.8 kB and the 60 NAVTEX texts 18.9 kB. */
const LIMITS: FetchLimits = { timeoutMs: 30_000, maxBytes: 1024 * 1024 };
const MAX_MEMBERS = 5_000;

export const listForm = (series: JcgSeries, year: number): string =>
  `YEAR=${year}&TYPE=${series.type}&LANG=EG`;
export const textForm = (series: JcgSeries, tanas: readonly string[]): string =>
  `TYPE=${series.type}&TANA=${tanas.map((t) => `${t}:`).join("")}&LANG=EG`;
/** The page of one text: the link the service's own list gives. */
export const textLink = (series: JcgSeries, tana: string): string =>
  `${JCG_TEXT_URL}?TYPE=${series.type}&TANA=${tana}&LANG=EG`;

/** One listed warning and its text, first read at `readMs`, as an observation. */
export function observe(
  series: JcgSeries,
  member: ListMember,
  text: JcgText,
  readMs: number
): WarningObservation | string {
  const key = warningKey({ authority: series.authority, number: member.number, year: member.year });
  if (key === undefined) {
    return `${series.heading} ${member.tana} has no usable number`;
  }
  const id = {
    authority: series.authority,
    number: member.number,
    year: member.year,
    key
  };
  // The service writes `141200Z DEC`; the end grammar reads `141200 UTC DEC`. Only the ends
  // are read from this copy: positions and their spans come from the text as written.
  const forEnds = zuluAsUtc(text.text);
  // No issue time is stated: the page's "Date" is when the text was put on the site. An end
  // without a year is the first such time after it, or, when there is none, after the read
  // that first gave this text: a later read would move an end that has passed a year ahead.
  const end = readTextEnd(forEnds, id, text.postedMs, readMs);
  const cancels = new Set([...end.cancels, ...readJcgCancels(text.text, series.authority, key)]);
  const location = locateText(text.text, "en", series.descriptor.serviceArea);
  return {
    ...listed(series, member, key, text.text),
    ...(end.validUntil === undefined ? {} : { validUntil: end.validUntil }),
    cancels: [...cancels],
    geometry: location.geometry,
    ...(location.unlocatedReason === undefined ? {} : { unlocatedReason: location.unlocatedReason })
  };
}

/** What the list gives of a warning, with `text` as its text. */
function listed(series: JcgSeries, member: ListMember, key: WarningKey, text: string) {
  return {
    key,
    authority: series.authority,
    identifier: `${series.heading} NO.${member.tana.slice(0, 2)}-${member.tana.slice(2)}`,
    kind: series.kind,
    ...(member.category === undefined ? {} : { hazard: member.category }),
    text: { en: text },
    ...(series.kind === "navarea" ? { area: series.heading } : {}),
    link: textLink(series, member.tana)
  };
}

/**
 * A listed warning whose text was not read: it is in force, so it is reported, unlocated, with
 * the list's title in place of its text and the link to the text.
 */
function untexted(series: JcgSeries, member: ListMember): WarningObservation | undefined {
  const key = warningKey({ authority: series.authority, number: member.number, year: member.year });
  const title = member.title.trim();
  return key === undefined
    ? undefined
    : {
        ...listed(series, member, key, title === "" ? `${series.heading} ${member.tana}` : title),
        cancels: [],
        geometry: [],
        unlocatedReason: "the text was not read: the list's title stands in its place"
      };
}

/** Runs `job` over `items`, `PARALLEL` at a time; the first failure stands. */
async function eachLimited<T>(
  items: readonly T[],
  job: (item: T) => Promise<ReadFailure | undefined>
): Promise<ReadFailure | undefined> {
  let next = 0;
  let failure: ReadFailure | undefined;
  const worker = async (): Promise<void> => {
    while (failure === undefined && next < items.length) {
      const f = await job(items[next++] as T);
      failure ??= f;
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return failure;
}

interface Lists {
  /** Members by year, for each year read. */
  readonly byYear: Map<number, ListMember[]>;
  /** Items by year, read or not: a year whose items do not read has not emptied. */
  readonly listed: Map<number, number>;
  readonly failure?: ReadFailure;
}

/** The years to read: `FIRST_YEAR` to the year after the clock's, and at least to 2027. */
export function yearsToRead(nowMs: number, newestHeld: number): number[] {
  const last = Math.max(new Date(nowMs).getUTCFullYear(), WRITTEN_YEAR, newestHeld) + 1;
  return Array.from({ length: last - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
}

async function readYear(
  ctx: ReadContext,
  series: JcgSeries,
  year: number,
  { byYear, listed }: Omit<Lists, "failure">
): Promise<ReadFailure | undefined> {
  const label = `the ${series.heading} list of ${year}`;
  const fetched = await fetchText(JCG_LIST_URL, ctx, label, LIMITS, {
    form: listForm(series, year)
  });
  if (!fetched.ok) {
    return fetched.failure;
  }
  const list = readList(fetched.body, year, label);
  if (!list.ok) {
    return list.failure;
  }
  // The items that read are reported even when others do not.
  byYear.set(year, list.value.members);
  listed.set(year, list.value.listed);
  return list.value.problem;
}

/**
 * Every year's list. A year that fails does not stop the others, so the warnings they list
 * are still reported. A clock a year or more behind would leave the newest year unread, so
 * while the last year read lists warnings the next is read too.
 */
async function readLists(ctx: ReadContext, series: JcgSeries, newestHeld: number): Promise<Lists> {
  const byYear = new Map<number, ListMember[]>();
  const listed = new Map<number, number>();
  const read = { byYear, listed };
  const years = yearsToRead(ctx.now(), newestHeld);
  let failure: ReadFailure | undefined;
  await eachLimited(years, async (y) => {
    // Awaited first: `failure ??= await ...` reads `failure` before the fetch and would put
    // back `undefined` over a failure another year gave meanwhile.
    const f = await readYear(ctx, series, y, read);
    failure ??= f;
    return undefined;
  });
  if (failure !== undefined) {
    return { ...read, failure };
  }
  let last = years[years.length - 1] ?? FIRST_YEAR;
  for (let extra = 0; (byYear.get(last)?.length ?? 0) > 0; extra += 1) {
    if (extra === MAX_EXTRA_YEARS) {
      return {
        ...read,
        failure: {
          kind: "completenessMarker",
          detail: `the ${series.heading} lists go on past ${last}; the clock may be wrong`
        }
      };
    }
    last += 1;
    const f = await readYear(ctx, series, last, read);
    if (f !== undefined) {
      return { ...read, failure: f };
    }
  }
  return read;
}

/**
 * Why the lists are not the whole list in force, or undefined when they are. The service
 * answers an empty list to a request it does not understand, so lists that hold no warning at
 * all, or a year that held warnings on the read before and holds none now, are not taken as
 * all cancelled: the second only when the next read agrees.
 */
function listsFailure(
  series: JcgSeries,
  members: readonly ListMember[],
  emptied: readonly number[]
): ReadFailure | undefined {
  if (members.length === 0) {
    return {
      kind: "completenessMarker",
      detail: `the ${series.heading} lists hold no warning in any year; the service answers so to a request it does not understand`
    };
  }
  if (members.length > MAX_MEMBERS) {
    return {
      kind: "completenessMarker",
      detail: `the ${series.heading} lists hold ${members.length} warnings, more than ${MAX_MEMBERS}`
    };
  }
  if (new Set(members.map((m) => m.tana)).size !== members.length) {
    return {
      kind: "completenessMarker",
      detail: `a ${series.heading} warning is listed twice; the lists changed while read`
    };
  }
  const year = emptied[0];
  return year === undefined
    ? undefined
    : {
        kind: "completenessMarker",
        detail: `the ${series.heading} list of ${year} held warnings on the read before and holds none now; it is taken as empty when the next read agrees`
      };
}

interface Held {
  readonly title: string;
  readonly text: JcgText;
  /** When the text was first read as it reads now: given again unchanged, under a new title
   *  or once its markup is gone, it keeps this time, which ends without a year are read after. */
  readonly readMs: number;
}

/**
 * Fetches the texts of `wanted`, as many per request as the page's form asks for. A batch
 * that fails, or a text that does not read, does not stop the others; the first failure is
 * returned.
 */
async function fetchTexts(
  ctx: ReadContext,
  series: JcgSeries,
  wanted: readonly ListMember[],
  held: Map<string, Held>
): Promise<ReadFailure | undefined> {
  const batches: ListMember[][] = [];
  for (let i = 0; i < wanted.length; i += TEXTS_PER_REQUEST) {
    batches.push(wanted.slice(i, i + TEXTS_PER_REQUEST));
  }
  let failure: ReadFailure | undefined;
  await eachLimited(batches, async (batch) => {
    const f = await fetchBatch(ctx, series, batch, held);
    failure ??= f;
    return undefined;
  });
  return failure;
}

async function fetchBatch(
  ctx: ReadContext,
  series: JcgSeries,
  batch: readonly ListMember[],
  held: Map<string, Held>
): Promise<ReadFailure | undefined> {
  const label = `the ${series.heading} texts`;
  const fetched = await fetchText(JCG_TEXT_URL, ctx, label, LIMITS, {
    form: textForm(
      series,
      batch.map((m) => m.tana)
    )
  });
  if (!fetched.ok) {
    return fetched.failure;
  }
  const page = readTextPage(fetched.body, series.heading);
  if (!page.ok) {
    return page.failure;
  }
  const asked = new Map(batch.map((m) => [m.tana, m]));
  let stray: string | undefined;
  for (const text of page.value.texts) {
    const member = asked.get(text.tana);
    if (member === undefined) {
      stray ??= `${label}: the service gave ${text.tana}, which was not asked for or was given twice`;
      continue;
    }
    asked.delete(text.tana);
    const before = held.get(text.tana);
    const readMs = before?.text.text === text.text ? before.readMs : ctx.now();
    held.set(text.tana, { title: member.title, text, readMs });
  }
  const problem = page.value.problem ?? stray;
  if (problem !== undefined) {
    return { kind: "parse", detail: problem };
  }
  const missing = [...asked.keys()][0];
  return missing === undefined
    ? undefined
    : {
        kind: "completenessMarker",
        detail: `${label}: the service gave no text for ${missing}`
      };
}

/**
 * Each listed warning whose text is held, as an observation, and the first that is not, or
 * whose text did not all read: that one is shown, and its text asked for again.
 */
function observeAll(
  series: JcgSeries,
  members: readonly ListMember[],
  held: ReadonlyMap<string, Held>
): { warnings: WarningObservation[]; failure?: ReadFailure } {
  const warnings: WarningObservation[] = [];
  let failure: ReadFailure | undefined;
  for (const member of members) {
    const text = held.get(member.tana);
    if (text?.title !== member.title) {
      failure ??= {
        kind: "completenessMarker",
        detail: `the text of ${series.heading} ${member.tana} was not read`
      };
      // A text held under another title is the one the store holds; with none, the list's
      // entry is all there is to show.
      const shown = text === undefined ? untexted(series, member) : undefined;
      if (shown !== undefined) {
        warnings.push(shown);
      }
      continue;
    }
    if (text.text.flaw !== undefined) {
      failure ??= { kind: "parse", detail: `the ${series.heading} text page: ${text.text.flaw}` };
    }
    const seen = observe(series, member, text.text, text.readMs);
    if (typeof seen === "string") {
      failure ??= { kind: "unmappedItems", detail: seen };
    } else {
      warnings.push(seen);
    }
  }
  return failure === undefined ? { warnings } : { warnings, failure };
}

/** Drops the texts of warnings no longer listed. */
function prune(held: Map<string, Held>, members: readonly ListMember[]): void {
  const listed = new Set(members.map((m) => m.tana));
  for (const tana of [...held.keys()].filter((t) => !listed.has(t))) {
    held.delete(tana);
  }
}

/**
 * The adapter of one series. It keeps each text it has read under its key and title, so a
 * read after the first fetches only the texts of warnings new to the lists, and the count of
 * each year's list, to tell a year emptied on two reads from one failed answer.
 */
export function makeJcg(series: JcgSeries): SourceAdapter {
  const held = new Map<string, Held>();
  const years: YearCounts = { counts: new Map(), emptiedOnce: new Set() };
  const id = series.descriptor.id;

  async function read(ctx: ReadContext): Promise<SourceRead> {
    const newest = [...years.counts.keys()].reduce((a, y) => Math.max(a, y), FIRST_YEAR);
    const lists = await readLists(ctx, series, newest);
    const members = [...lists.byYear.keys()]
      .sort((a, b) => b - a)
      .flatMap((y) => lists.byYear.get(y) ?? []);
    const emptied = emptiedYears(lists.listed, years);
    // Texts are fetched for every warning listed, also when the lists are not whole, so a new
    // warning is shown from the first read that names it; none for lists past the limit.
    const wanted =
      members.length > MAX_MEMBERS
        ? []
        : members.filter((m) => {
            const h = held.get(m.tana);
            return h?.title !== m.title || h.text.flaw !== undefined;
          });
    const textFailure = await fetchTexts(ctx, series, wanted, held);
    const nowMs = ctx.now();
    const seen = observeAll(series, members, held);
    const failure =
      lists.failure ?? listsFailure(series, members, emptied) ?? textFailure ?? seen.failure;
    // A stopped read's answers are not counted: the poller drops it, and the next would take
    // a year it found empty as confirmed. Texts are dropped only on a read that is whole.
    if (!ctx.signal.aborted) {
      recordCounts(lists.listed, years);
      if (failure === undefined) {
        prune(held, members);
      }
    }
    return failure === undefined
      ? { outcome: "complete", sourceId: id, at: toIso(nowMs), warnings: seen.warnings }
      : incomplete(id, nowMs, failure, seen.warnings);
  }

  return { descriptor: series.descriptor, read };
}

export const jcgNavareaXi: SourceAdapter = makeJcg(NAVAREA_XI_SERIES);
export const jcgNavtex: SourceAdapter = makeJcg(NAVTEX_SERIES);
