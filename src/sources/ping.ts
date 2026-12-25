import type { BBox } from "../foundation/geometry";
import { keyAuthority, normaliseKeyPart } from "../foundation/key";
import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningObservation
} from "../foundation/model";
import type { SeaRegion } from "../foundation/regions";
import { MINUTE_MS, toIso } from "../foundation/time";
import { locateText } from "../text/warning-text";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { DEFAULT_LIMITS, fetchText, type FetchLimits } from "./bounded-fetch";
import { readS124Dataset } from "./s124";
import { NO_GEOMETRY } from "./s124-geometry";
import { childrenNamed, localName, parseXml, textAt, XmlError, type XmlElement } from "./xml";

/**
 * PING, France's platform of nautical information, run by the Shom and the DGAMPA (plan
 * §2.22). Its REST API v2 gives every warning in force of one series as an S-124 edition 2.0
 * exchange set, one dataset per warning, in French and, for the NAVAREA II and AVURNAV series,
 * in English too. Read on 2026-12-15; `fixtures/ping/` holds that read.
 */
export const PING_BASE = "https://services.ping-info-nautique.fr/nw/v2/Get_NW_Messages";

const LICENCE = "Licence Ouverte 2.0 (Etalab), PING's terms of use §8.3";
const LICENCE_URL =
  "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf";
const ATTRIBUTION =
  "Source: PING (Shom, DGAMPA), https://portail.ping-info-nautique.fr/, as read at the time each report shows";

/**
 * The slowest series, AVINAV BREST, took 17 s for 1.4 MB on 2026-12-15: the default 30 s
 * leaves too little room.
 */
const LIMITS: FetchLimits = { ...DEFAULT_LIMITS, timeoutMs: 60_000 };

interface Region {
  readonly area: string;
  readonly box: BBox;
  readonly sea: SeaRegion;
}

/**
 * The waters each series reports for. Every box holds every position its series gave on
 * 2026-12-15, with a margin.
 */
const REGIONS = {
  // To 05-40S 012-05E in the Gulf of Guinea, and 43-22N 008-27W off Spain.
  navarea: {
    area: "NAVAREA II: the eastern Atlantic, from France to the Gulf of Guinea",
    box: [-35, -10, 15, 49],
    sea: "east-atlantic"
  },
  cherbourg: {
    area: "the Channel and the North Sea coast of France",
    box: [-6, 48, 3, 52],
    sea: "north-sea"
  },
  brest: { area: "the Atlantic coast of France", box: [-10, 43, 0, 49.5], sea: "east-atlantic" },
  toulon: {
    area: "the Mediterranean coast of France and Corsica",
    box: [2.5, 41, 10.5, 44.5],
    sea: "mediterranean"
  },
  antilles: { area: "the French Antilles", box: [-64, 13.5, -59.5, 18.5], sea: "north-america" },
  guiana: { area: "French Guiana", box: [-55, 2, -50, 8], sea: "south-america" },
  // Mayotte at 12-46S 042-43E to Kerguelen at 49-22S 070-05E.
  reunion: {
    area: "La Réunion, Mayotte and the French Southern Lands",
    box: [38, -52, 80, -10],
    sea: "indian-ocean"
  }
} as const satisfies Record<string, Region>;

export interface PingSeries {
  readonly descriptor: SourceDescriptor;
  /** As PING names it: `AVURNAV LOCAL BREST`. */
  readonly series: string;
  /** Whether PING gives the series in English as well as French. */
  readonly english: boolean;
}

function series(written: string, region: Region, english = false): PingSeries {
  return {
    descriptor: {
      id: `ping-${written.toLowerCase().replace(/ /g, "-")}`,
      name: `PING ${written}`,
      area: region.area,
      serviceArea: region.box,
      region: region.sea,
      attribution: ATTRIBUTION,
      licence: LICENCE,
      licenceUrl: LICENCE_URL,
      defaultIntervalMs: 60 * MINUTE_MS
    },
    series: written,
    english
  };
}

export const PING_SERIES: readonly PingSeries[] = [
  series("NAVAREA II", REGIONS.navarea, true),
  series("AVURNAV CHERBOURG", REGIONS.cherbourg, true),
  series("AVURNAV LOCAL CHERBOURG", REGIONS.cherbourg),
  series("AVIRADE CHERBOURG", REGIONS.cherbourg),
  series("AVINAV CHERBOURG", REGIONS.cherbourg),
  series("AVURNAV BREST", REGIONS.brest, true),
  series("AVURNAV LOCAL BREST", REGIONS.brest),
  series("AVIRADE BREST", REGIONS.brest),
  series("AVINAV BREST", REGIONS.brest),
  series("AVURNAV TOULON", REGIONS.toulon, true),
  series("AVURNAV LOCAL TOULON", REGIONS.toulon),
  series("AVINAV TOULON", REGIONS.toulon),
  series("AVURNAV FORT DE FRANCE", REGIONS.antilles, true),
  series("AVURNAV LOCAL FORT DE FRANCE", REGIONS.antilles),
  series("AVINAV FORT DE FRANCE", REGIONS.antilles),
  series("AVURNAV CAYENNE", REGIONS.guiana, true),
  series("AVURNAV LOCAL CAYENNE", REGIONS.guiana),
  series("AVINAV CAYENNE", REGIONS.guiana),
  series("AVURNAV LA REUNION", REGIONS.reunion, true),
  series("AVURNAV LOCAL LA REUNION", REGIONS.reunion),
  series("AVINAV LA REUNION", REGIONS.reunion)
];

export function pingUrl(s: PingSeries, lang: "fr" | "en"): string {
  return `${PING_BASE}?nameOfSeries=${encodeURIComponent(s.series)}&lang=${lang}`;
}

/** One language's list: its warnings, and why the list or some of its warnings did not read. */
interface PingList {
  readonly warnings: WarningObservation[];
  /** Of the list as a whole: it does not stand for the series in force. */
  readonly problem?: string;
  /** Of single datasets. */
  readonly unmapped: string[];
}

/** The namespace of S-124 edition 2.0, the only edition read. */
const S124_NS = "http://www.iho.int/S124/gml/2.0";

/** The namespace of an element's prefix, declared on it or on `outer`. */
function namespaceOf(el: XmlElement, outer?: XmlElement): string | undefined {
  const colon = el.name.indexOf(":");
  const attr = colon < 0 ? "xmlns" : `xmlns:${el.name.slice(0, colon)}`;
  return el.attrs[attr] ?? outer?.attrs[attr];
}

/**
 * Why a dataset is not one of S-124 edition 2.0.0, the edition this reader knows: another
 * edition may name the same fields for other things, and its read must not withdraw.
 */
function formatProblem(dataset: XmlElement, root: XmlElement): string | undefined {
  const id = dataset.attrs["gml:id"] ?? "without an id";
  const ns = namespaceOf(dataset, root);
  if (ns !== S124_NS) {
    return `dataset ${id} is in the namespace ${ns ?? "none"}, not ${S124_NS}`;
  }
  const product = textAt(dataset, "DatasetIdentificationInformation", "productIdentifier");
  const edition = textAt(dataset, "DatasetIdentificationInformation", "productEdition");
  return product === "S-124" && edition === "2.0.0"
    ? undefined
    : `dataset ${id} is ${product ?? "no product"} edition ${edition ?? "none"}, not S-124 2.0.0`;
}

/** The root of an S-124 exchange set, or why the body is none. */
function exchangeSet(body: string): XmlElement | string {
  let root;
  try {
    root = parseXml(body);
  } catch (error) {
    if (error instanceof XmlError) {
      return `it does not read as XML: ${error.message}`;
    }
    throw error;
  }
  if (localName(root.name) !== "ExchangeSet") {
    return `it is a ${root.name}, not an S-124 exchange set`;
  }
  const ns = namespaceOf(root);
  return ns === S124_NS ? root : `it is in the namespace ${ns ?? "none"}, not ${S124_NS}`;
}

/**
 * The warnings of one exchange set. Each dataset is read on its own, as its members' ids are
 * its own. A dataset of another format, one that gives no warning or more than one, a warning
 * of another series, or one listed twice makes the list one that does not stand for the series
 * in force; each warning read is still given.
 */
export function readPingList(body: string, s: PingSeries, link: string): PingList {
  const root = exchangeSet(body);
  if (typeof root === "string") {
    return { warnings: [], unmapped: [], problem: root };
  }
  const own = normaliseKeyPart(s.series);
  const warnings: WarningObservation[] = [];
  const unmapped: string[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const dataset of childrenNamed(root, "Dataset")) {
    const format = formatProblem(dataset, root);
    if (format !== undefined) {
      problems.push(format);
    }
    const read = readS124Dataset(dataset, link, s.descriptor.serviceArea, "series");
    for (const p of read.problems) {
      unmapped.push(p);
    }
    const name = dataset.attrs["gml:id"] ?? "without an id";
    if (read.warnings.length === 0 && read.problems.length === 0) {
      problems.push(`dataset ${name} gives no warning`);
    } else if (read.warnings.length > 1) {
      problems.push(`dataset ${name} gives ${read.warnings.length} warnings`);
    }
    for (const w of read.warnings) {
      if (keyAuthority(w.key) !== own) {
        problems.push(`it lists ${w.identifier}, of another series`);
      }
      if (seen.has(w.key)) {
        problems.push(`it lists ${w.identifier} twice`);
        continue;
      }
      seen.add(w.key);
      warnings.push(w);
    }
  }
  return problems.length === 0
    ? { warnings, unmapped }
    : { warnings, unmapped, problem: problems[0] };
}

/**
 * The French list with the English text of each warning added. Each list must name the
 * warnings the other names: a warning only one names is still given, and the read does not
 * stand for the series in force.
 */
export function withEnglish(fr: PingList, en: PingList): PingList {
  const english = new Map(en.warnings.map((w) => [w.key, w]));
  const french = new Set(fr.warnings.map((w) => w.key));
  const warnings = fr.warnings.map((w) => {
    const text = english.get(w.key)?.text;
    return text === undefined ? w : { ...w, text: { ...w.text, ...text } };
  });
  const onlyEnglish = en.warnings.filter((w) => !french.has(w.key));
  const onlyFrench = fr.warnings.find((w) => !english.has(w.key));
  const problem =
    fr.problem ??
    (en.problem === undefined ? undefined : `in English, ${en.problem}`) ??
    (onlyEnglish[0] === undefined
      ? undefined
      : `${onlyEnglish[0].identifier} is listed in English only`) ??
    (onlyFrench === undefined ? undefined : `${onlyFrench.identifier} is listed in French only`);
  const unmapped = [...fr.unmapped, ...en.unmapped];
  const all = [...warnings, ...onlyEnglish];
  return problem === undefined ? { warnings: all, unmapped } : { warnings: all, unmapped, problem };
}

/**
 * A warning the source gives no geometry for, or none it can use, located from its text, French
 * first as the reference: the shapes are labelled as parsed, with the span they were read from
 * (invariant 4), and the reason keeps why the source's geometry was not used. On 2026-12-15, 3 of
 * the 13 such warnings gave positions (AVINAV BREST 399/2023, 401/2023 and 109/2023); the in-force bulletins and notices of a light or a signal give none.
 */
export function locatedFromText(w: WarningObservation, area: BBox): WarningObservation {
  if (w.geometry.length > 0) {
    return w;
  }
  const lang = w.text.fr === undefined ? Object.keys(w.text)[0] : "fr";
  const text = lang === undefined ? undefined : w.text[lang];
  if (lang === undefined || text === undefined) {
    return w;
  }
  const location = locateText(text, lang, area);
  const { unlocatedReason: given, ...rest } = w;
  return location.unlocatedReason === undefined
    ? {
        ...rest,
        geometry: location.geometry,
        ...(given === undefined || given === NO_GEOMETRY ? {} : { unlocatedReason: given })
      }
    : {
        ...rest,
        geometry: location.geometry,
        unlocatedReason: `${given ?? NO_GEOMETRY}; in the text, ${location.unlocatedReason}`
      };
}

function failureOf(label: string, list: PingList): ReadFailure | undefined {
  if (list.problem !== undefined) {
    return { kind: "completenessMarker", detail: `${label}: ${list.problem}` };
  }
  return list.unmapped.length > 0
    ? {
        kind: "unmappedItems",
        detail: `${label}: ${list.unmapped.length} items not understood, first: ${list.unmapped[0] ?? ""}`
      }
    : undefined;
}

/**
 * The adapter of one series. A list with no warning is taken as complete only when the read
 * before it was also an empty list: a series may have none in force, and one empty answer is
 * not enough to withdraw every warning it gave (invariant 1).
 */
export function makePing(s: PingSeries): SourceAdapter {
  const id = s.descriptor.id;
  const label = `the PING ${s.series} list`;
  let emptyBefore = false;
  async function fetchList(ctx: ReadContext, lang: "fr" | "en") {
    const url = pingUrl(s, lang);
    const fetched = await fetchText(
      url,
      ctx,
      lang === "fr" ? label : `${label} in English`,
      LIMITS
    );
    return fetched.ok ? { ok: true as const, list: readPingList(fetched.body, s, url) } : fetched;
  }
  async function read(ctx: ReadContext): Promise<SourceRead> {
    // Taken and cleared first: a read that fails, or throws, leaves no confirmation behind.
    const before = emptyBefore;
    emptyBefore = false;
    const fr = await fetchList(ctx, "fr");
    if (!fr.ok) {
      return incomplete(id, ctx.now(), fr.failure);
    }
    const en = s.english ? await fetchList(ctx, "en") : undefined;
    if (en !== undefined && !en.ok) {
      return incomplete(id, ctx.now(), en.failure, fr.list.warnings);
    }
    const both = en === undefined ? fr.list : withEnglish(fr.list, en.list);
    const list = {
      ...both,
      warnings: both.warnings.map((w) => locatedFromText(w, s.descriptor.serviceArea))
    };
    // A list whose datasets did not map is no empty list: it must not prime the next read.
    const empty =
      list.problem === undefined && list.warnings.length === 0 && list.unmapped.length === 0;
    const unconfirmed = empty && !before;
    const failure = unconfirmed
      ? {
          kind: "emptyUnconfirmed" as const,
          detail: `${label}: it lists no warning; an empty list is taken as complete when the next read is empty too`
        }
      : failureOf(label, list);
    const nowMs = ctx.now();
    emptyBefore = empty;
    return failure === undefined
      ? { outcome: "complete", sourceId: id, at: toIso(nowMs), warnings: list.warnings }
      : incomplete(id, nowMs, failure, list.warnings);
  }
  return { descriptor: s.descriptor, read };
}

export const PING_ADAPTERS: readonly SourceAdapter[] = PING_SERIES.map(makePing);
