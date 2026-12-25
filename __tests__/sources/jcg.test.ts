import fs from "fs";
import path from "path";
import fc from "fast-check";
import { warningKey, type WarningKey } from "../../src/foundation/key";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import {
  FIRST_YEAR,
  JCG_LIST_URL,
  JCG_NAVAREA_XI,
  JCG_NAVTEX,
  JCG_TEXT_URL,
  jcgNavareaXi,
  jcgNavtex,
  makeJcg,
  NAVAREA_XI_SERIES,
  NAVTEX_SERIES,
  observe,
  textLink,
  yearsToRead,
  type JcgSeries
} from "../../src/sources/jcg";
import { readJcgCancels, readList, readTextPage, zuluAsUtc } from "../../src/sources/jcg-pages";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { readTextEnd } from "../../src/text/warning-text";
import { growth } from "../helpers/growth";
import { context, fixture } from "../helpers/make";

/** Against the reads of 2026-12-12 11:21 UTC, recorded in fixtures/jcg-navarea-xi/ and jcg-navtex/. */

const READ_AT = Date.UTC(2026, 11, 12, 11, 22);
const DIRS: Record<JcgSeries["type"], string> = {
  NAVAREA11: "jcg-navarea-xi/2026-12-12",
  NAVTEX: "jcg-navtex/2026-12-12"
};
const EMPTY = fixture("jcg-navarea-xi/2026-12-12/list-2027.xml");

/** A recorded year's list, or the service's empty answer for a year not recorded. */
function recordedList(series: JcgSeries, year: number): string {
  const file = path.join(__dirname, "..", "..", "fixtures", DIRS[series.type], `list-${year}.xml`);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : EMPTY;
}

/** The recorded text page, cut into its head and one block per key. */
function recordedBlocks(series: JcgSeries): { head: string; blocks: Map<string, string> } {
  const page = fixture(`${DIRS[series.type]}/texts.html`);
  const h1 = `<H1>${series.heading}</H1>`;
  const at = page.indexOf(h1) + h1.length;
  const blocks = new Map<string, string>();
  for (const block of page.slice(at).split("<hr><br>")) {
    const m = /<STRONG>NO\.(\d{2})-(\d{4})/.exec(block);
    blocks.set(`${m?.[1]}${m?.[2]}`, block);
  }
  return { head: page.slice(0, at), blocks };
}

/**
 * The text page for the keys asked: the recorded bytes when all are asked in the recorded
 * order, otherwise the recorded blocks of those keys, joined as the service joins them. A key
 * of a year not recorded (`280548`) gets the block of the same number of 2026, renumbered.
 */
function recordedTexts(series: JcgSeries, form: string): string {
  const asked = (/TANA=([\d:]*)/.exec(form)?.[1] ?? "").split(":").filter((t) => t !== "");
  const { head, blocks } = recordedBlocks(series);
  if (asked.join(":") === [...blocks.keys()].join(":")) {
    return fixture(`${DIRS[series.type]}/texts.html`);
  }
  const blockOf = (t: string): string =>
    blocks.get(t) ??
    (blocks.get(`26${t.slice(2)}`) ?? "").replace("NO.26-", `NO.${t.slice(0, 2)}-`);
  return head + asked.map(blockOf).join("<hr><br>");
}

/** The service's answer to a text key it does not hold, as read on 2026-12-12: no heading. */
const NO_TEXT = `<body TEXT="#000000" LINK="#0000ff" VLINK="#800080" BGCOLOR="#ffffff">\n</body>\n</html>\n`;

interface Call {
  readonly url: string;
  readonly form: string;
  /** The method and content type, `POST application/x-www-form-urlencoded`. */
  readonly method: string;
}

type Override = (call: Call) => string | Response | undefined;

/** A fetch that answers as the service did on 2026-12-12, unless `override` answers first. */
function service(series: JcgSeries, override: Override = () => undefined, calls: Call[] = []) {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const call = {
      url: String(input),
      form: typeof init?.body === "string" ? init.body : "",
      method: `${init?.method ?? "GET"} ${new Headers(init?.headers).get("content-type") ?? ""}`
    };
    calls.push(call);
    const own = override(call);
    if (own !== undefined) {
      return typeof own === "string" ? new Response(own) : own;
    }
    const year = /YEAR=(\d+)/.exec(call.form)?.[1];
    if (call.url === JCG_LIST_URL && year !== undefined) {
      return new Response(recordedList(series, Number(year)));
    }
    if (call.url === JCG_TEXT_URL) {
      return new Response(recordedTexts(series, call.form));
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
}

const yearOf = (call: Call): number => Number(/YEAR=(\d+)/.exec(call.form)?.[1] ?? NaN);

async function readOnce(
  series: JcgSeries,
  override?: Override,
  nowMs = READ_AT,
  calls: Call[] = []
): Promise<SourceRead> {
  return makeJcg(series).read(context(service(series, override, calls), nowMs));
}

function failureOf(read: SourceRead): string {
  return read.outcome === "incomplete" ? `${read.failure.kind}: ${read.failure.detail}` : "";
}

function warning(read: SourceRead, key: string): WarningObservation {
  const found = read.warnings.find((w) => w.key === key);
  if (found === undefined) {
    throw new Error(`${key} not in the read`);
  }
  return found;
}

const NAVAREA_UNLOCATED = [
  "NAVAREAXI-549-2026",
  "NAVAREAXI-547-2026",
  "NAVAREAXI-538-2026",
  "NAVAREAXI-412-2025"
];

describe("Japan Coast Guard adapters on the recorded read", () => {
  test("ask each year's list as the service's page does, then the new texts in one request", async () => {
    const calls: Call[] = [];
    await readOnce(NAVAREA_XI_SERIES, undefined, READ_AT, calls);
    const lists = calls.filter((c) => c.url === JCG_LIST_URL);
    expect(calls.map((c) => c.method)).toEqual(
      Array(17).fill("POST application/x-www-form-urlencoded")
    );
    expect(lists.map(yearOf).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 16 }, (_, i) => 2012 + i)
    );
    expect(lists[0]?.form).toMatch(/^YEAR=\d{4}&TYPE=NAVAREA11&LANG=EG$/);
    const texts = calls.filter((c) => c.url === JCG_TEXT_URL);
    expect(texts.length).toBe(1);
    expect(texts[0]?.form.startsWith("TYPE=NAVAREA11&TANA=260549:260548:")).toBe(true);
  });

  test("are complete with every warning listed, each with its text, identifier and link", async () => {
    const reads = [await readOnce(NAVAREA_XI_SERIES), await readOnce(NAVTEX_SERIES)];
    expect(reads.map((r) => [r.sourceId, r.outcome, r.at, r.warnings.length])).toEqual([
      ["jcg-navarea-xi", "complete", toIso(READ_AT), 33],
      ["jcg-navtex", "complete", toIso(READ_AT), 60]
    ]);
    const bad = reads
      .flatMap((r) => r.warnings)
      .filter(
        (w) =>
          (w.text.en ?? "") === "" ||
          !/^(NAVAREA XI|NAVTEX) NO\.\d{2}-\d{4}$/.test(w.identifier) ||
          !w.link.startsWith(`${JCG_TEXT_URL}?TYPE=`) ||
          (w.authority !== "NAVAREA XI" && w.authority !== "JCG NAVTEX")
      )
      .map((w) => w.key);
    expect(bad).toEqual([]);
    const w = warning(reads[0] as SourceRead, "NAVAREAXI-548-2026");
    expect([w.identifier, w.kind, w.hazard, w.area, w.link]).toEqual([
      "NAVAREA XI NO.26-0548",
      "navarea",
      "Other",
      "NAVAREA XI",
      `${JCG_TEXT_URL}?TYPE=NAVAREA11&TANA=260548&LANG=EG`
    ]);
    expect(w.text.en?.split("\n").slice(0, 3)).toEqual([
      "SULU SEA.",
      "SPACE DEBRIS.",
      "140500Z TO 141100Z DEC. AREAS BOUNDED BY"
    ]);
    expect(w.text.en?.endsWith("CANCEL THIS MSG 141200Z DEC.")).toBe(true);
    // The text is kept as written: lines with their leading spaces, no carriage returns.
    expect(w.text.en).toContain("\n   09-24.0N 119-09.0E\n");
    expect(w.text.en).not.toContain("\r");
  });

  test("the warnings of past years still in force are read: on 1 January they stay", async () => {
    const read = await readOnce(NAVAREA_XI_SERIES);
    const years = [...new Set(read.warnings.map((w) => w.key.slice(-4)))];
    expect(years).toEqual(["2026", "2025", "2024", "2023", "2021", "2020", "2019", "2016", "2012"]);
    // At 00:30 UTC on 1 January 2027 the list of 2027 is still empty.
    const newYear = Date.UTC(2027, 0, 1, 0, 30);
    const calls: Call[] = [];
    const after = await readOnce(NAVAREA_XI_SERIES, undefined, newYear, calls);
    expect([after.outcome, after.warnings.length]).toEqual(["complete", 33]);
    const asked = calls.filter((c) => c.url === JCG_LIST_URL).map(yearOf);
    expect(asked.sort((a, b) => a - b).at(-1)).toBe(2028);
  });

  test("located, or unlocated with the reason, and every parsed shape spans its own text", async () => {
    const navarea = await readOnce(NAVAREA_XI_SERIES);
    const navtex = await readOnce(NAVTEX_SERIES);
    const unlocated = (r: SourceRead): WarningObservation[] =>
      r.warnings.filter((w) => w.geometry.length === 0);
    expect(unlocated(navarea).map((w) => w.key)).toEqual(NAVAREA_UNLOCATED);
    expect([unlocated(navtex).length, navtex.warnings.length - unlocated(navtex).length]).toEqual([
      1, 59
    ]);
    const all = [...navarea.warnings, ...navtex.warnings];
    expect(
      all.filter((w) => w.geometry.length === 0 && !w.unlocatedReason).map((w) => w.key)
    ).toEqual([]);
    expect(warning(navarea, "NAVAREAXI-549-2026").unlocatedReason).toBe(
      "the text gives no position"
    );
    // Degrees, minutes and seconds (`28-15-15N 146-29-47E`) are read.
    expect(
      [warning(navarea, "NAVAREAXI-527-2026"), warning(navtex, "JCGNAVTEX-2399-2026")].map((w) => [
        w.geometry.map((g) => g.shape.type),
        w.unlocatedReason
      ])
    ).toEqual([
      [["Polygon"], undefined],
      // `WITHIN 3 MILES OF`: a circle of 3 NM.
      [["Polygon"], undefined]
    ]);
    // A box by its sides (`AREA BETWEEN 31-47-12N 32-20-12N AND 128-45-52E 129-09-52E`).
    const box = warning(navtex, "JCGNAVTEX-2324-2026");
    const dms = (d: number, m: number, s: number): number => d + m / 60 + s / 3600;
    const [w, e] = [dms(128, 45, 52), dms(129, 9, 52)];
    const [south, north] = [dms(31, 47, 12), dms(32, 20, 12)];
    expect([box.unlocatedReason, box.geometry.map((g) => g.shape.coordinates)]).toEqual([
      undefined,
      [
        [
          [
            [w, south],
            [e, south],
            [e, north],
            [w, north],
            [w, south]
          ]
        ]
      ]
    ]);
    const badSpans = all.flatMap((w) =>
      w.geometry
        .filter(
          (g) =>
            g.provenance !== "parsed" ||
            g.span.lang !== "en" ||
            g.span.end > (w.text.en ?? "").length ||
            !/\d/.test((w.text.en ?? "").slice(g.span.start, g.span.end))
        )
        .map(() => w.key)
    );
    expect(badSpans).toEqual([]);
    expect(warning(navarea, "NAVAREAXI-548-2026").geometry.map((g) => g.shape.type)).toEqual([
      "Polygon",
      "Polygon"
    ]);
    // A cable laid to the antimeridian, 180E.
    expect(warning(navarea, "NAVAREAXI-539-2026").geometry.map((g) => g.shape.type)).toEqual([
      "LineString"
    ]);
    // `IN VICINITY OF LINE JOINING` four positions: one line, not four points.
    expect(warning(navtex, "JCGNAVTEX-1721-2015").geometry.map((g) => g.shape.type)).toEqual([
      "LineString"
    ]);
  });

  test("an area that runs past 180 is drawn: a space debris area in force on 2026-12-22", () => {
    // The text page of NAVAREA XI 26-0554, read 2026-12-22 21:44 UTC (the terms of the recorded reads).
    const text = [
      "NORTH PACIFIC.",
      "SPACE DEBRIS.",
      "2032Z TO 2358Z DAILY 21 TO 23 DEC AND",
      "05 TO 08 JAN 2027. ",
      "AREA BOUNDED BY",
      "09-09N 153-46E 10-48N 156-18E",
      "14-04N 162-04E 16-07N 165-35E",
      "20-38N 174-31E 22-43N 179-15E",
      "24-51N 176-13W 25-53N 173-20W",
      "26-04N 171-02W 28-31N 161-14W",
      "30-33N 150-16W 29-23N 150-15W",
      "26-01N 153-49W 24-46N 154-54W",
      "25-24N 157-46W 24-54N 161-42W",
      "23-11N 168-32W 22-08N 173-08W",
      "20-12N 179-07W 19-21N 178-12E",
      "18-13N 174-58E 17-02N 170-17E",
      "15-11N 165-56E 11-55N 159-26E",
      "08-48N 154-06E.",
      "CANCEL THIS MSG 090058Z JAN 2027."
    ].join("\n");
    const seen = observe(
      NAVAREA_XI_SERIES,
      { tana: "260554", number: 554, year: 2026, title: "NORTH PACIFIC." },
      { tana: "260554", text },
      READ_AT
    ) as WarningObservation;
    const ring = seen.geometry[0]?.shape;
    expect([
      seen.unlocatedReason,
      seen.geometry.length,
      ring?.type === "Polygon" ? ring.coordinates[0]?.length : undefined
    ]).toEqual([undefined, 1, 26]);
    expect(
      [
        [153.7667, 9.15],
        [-150.25, 29.3833]
      ].map(([lon = 0, lat = 0]) =>
        ring?.type === "Polygon"
          ? ring.coordinates[0]?.some(
              (p) => Math.abs(p[0] - lon) < 1e-3 && Math.abs(p[1] - lat) < 1e-3
            )
          : false
      )
    ).toEqual([true, true]);
  });

  test("end times and cancellations read from the texts", async () => {
    const navarea = await readOnce(NAVAREA_XI_SERIES);
    const navtex = await readOnce(NAVTEX_SERIES);
    expect(
      ["NAVAREAXI-548-2026", "NAVAREAXI-527-2026", "NAVAREAXI-549-2026"].map(
        (k) => warning(navarea, k).validUntil
      )
    ).toEqual(["2026-12-14T12:00:00.000Z", "2026-12-31T10:00:00.000Z", undefined]);
    expect(warning(navarea, "NAVAREAXI-547-2026").cancels).toEqual([
      "NAVAREAXI-541-2026",
      "NAVAREAXI-542-2026",
      "NAVAREAXI-543-2026",
      "NAVAREAXI-544-2026"
    ]);
    expect(warning(navarea, "NAVAREAXI-132-2019").cancels).toEqual([
      "NAVAREAXI-34-2016",
      "NAVAREAXI-454-2018"
    ]);
    // `CANCEL 1982, 1983, 2098, 2994/13`: the numbers before the year take it.
    expect(warning(navtex, "JCGNAVTEX-1721-2015").cancels).toEqual([
      "JCGNAVTEX-1982-2013",
      "JCGNAVTEX-1983-2013",
      "JCGNAVTEX-2098-2013",
      "JCGNAVTEX-2994-2013"
    ]);
    // 2408/26 has no "Date": its end, `121330Z DEC`, is read after the time of the read.
    expect(warning(navtex, "JCGNAVTEX-2408-2026").validUntil).toBe("2026-12-12T13:30:00.000Z");
  });

  test("descriptors name the source and its page, mark derived fields, and link the terms", () => {
    for (const d of [JCG_NAVAREA_XI, JCG_NAVTEX]) {
      expect(d.attribution).toMatch(
        /^Source: Japan Coast Guard, Hydrographic and Oceanographic Department, https:\/\/www1\.kaiho\.mlit\.go\.jp\/TUHO\/keiho\/(navarea11|navtex)_en\.html; positions, shapes, end times and cancellations read from the text are this plugin's, not the Coast Guard's$/
      );
      expect(d.licenceUrl).toBe("https://www1.kaiho.mlit.go.jp/copyright.html");
    }
    expect([jcgNavareaXi.descriptor.id, jcgNavtex.descriptor.id]).toEqual([
      "jcg-navarea-xi",
      "jcg-navtex"
    ]);
  });
});

describe("Japan Coast Guard adapters keep texts between reads", () => {
  test("a second read asks only for the lists, and a new warning's text alone", async () => {
    const adapter = makeJcg(NAVAREA_XI_SERIES);
    const calls: Call[] = [];
    await adapter.read(context(service(NAVAREA_XI_SERIES, undefined, calls), READ_AT));
    calls.length = 0;
    const second = await adapter.read(
      context(service(NAVAREA_XI_SERIES, undefined, calls), READ_AT)
    );
    expect([second.outcome, second.warnings.length]).toEqual(["complete", 33]);
    expect(calls.filter((c) => c.url !== JCG_LIST_URL)).toEqual([]);
    // 2026 lists 0549 again under a new title: its text alone is fetched again.
    calls.length = 0;
    const retitled: Override = (c) =>
      yearOf(c) === 2026
        ? recordedList(NAVAREA_XI_SERIES, 2026).replace(
            "<title>JAPAN SEA EAST CHINA SEA AND NORTH PACIFIC JAPAN. </title>",
            "<title>CHANGED</title>"
          )
        : undefined;
    const third = await adapter.read(context(service(NAVAREA_XI_SERIES, retitled, calls), READ_AT));
    expect(third.outcome).toBe("complete");
    expect(calls.filter((c) => c.url === JCG_TEXT_URL).map((c) => c.form)).toEqual([
      "TYPE=NAVAREA11&TANA=260549:&LANG=EG"
    ]);
  });

  test("an end with no year stays where the read that gave the text put it", async () => {
    // 2408/26 has no "Date"; `CANCEL THIS MSG 121330Z DEC` is still listed after 13:30.
    const adapter = makeJcg(NAVTEX_SERIES);
    const before = await adapter.read(context(service(NAVTEX_SERIES), READ_AT));
    const after = await adapter.read(context(service(NAVTEX_SERIES), Date.UTC(2026, 11, 12, 14)));
    expect([before, after].map((r) => warning(r, "JCGNAVTEX-2408-2026").validUntil)).toEqual([
      "2026-12-12T13:30:00.000Z",
      "2026-12-12T13:30:00.000Z"
    ]);
  });

  test("a text given again unchanged keeps the time it was first read", async () => {
    // 2408/26 with markup, then clean at 14:00: the same text, so `121330Z DEC` stays in 2026.
    const adapter = makeJcg(NAVTEX_SERIES);
    const marked: Override = (c) =>
      c.url === JCG_TEXT_URL
        ? recordedTexts(NAVTEX_SERIES, c.form).replace("TUG TSURUGI", "<b>TUG TSURUGI</b>")
        : undefined;
    const first = await adapter.read(context(service(NAVTEX_SERIES, marked), READ_AT));
    const calls: Call[] = [];
    const clean = await adapter.read(
      context(service(NAVTEX_SERIES, undefined, calls), Date.UTC(2026, 11, 12, 14))
    );
    expect([
      first.outcome,
      clean.outcome,
      calls.filter((c) => c.url === JCG_TEXT_URL).map((c) => c.form),
      warning(clean, "JCGNAVTEX-2408-2026").validUntil
    ]).toEqual([
      "incomplete",
      "complete",
      ["TYPE=NAVTEX&TANA=262408:&LANG=EG"],
      "2026-12-12T13:30:00.000Z"
    ]);
  });

  test("a text that held markup is asked for again, and is whole only once it reads", async () => {
    const adapter = makeJcg(NAVAREA_XI_SERIES);
    const marked: Override = (c) =>
      c.url === JCG_TEXT_URL
        ? recordedTexts(NAVAREA_XI_SERIES, c.form).replace("SULU SEA.", "<b>SULU SEA.</b>")
        : undefined;
    const calls: Call[] = [];
    const reads: SourceRead[] = [];
    for (const override of [marked, marked, undefined]) {
      calls.length = 0;
      reads.push(await adapter.read(context(service(NAVAREA_XI_SERIES, override, calls), READ_AT)));
    }
    expect(
      reads.map((r) => [r.outcome, r.warnings.some((w) => w.key === "NAVAREAXI-548-2026")])
    ).toEqual([
      ["incomplete", true],
      ["incomplete", true],
      ["complete", true]
    ]);
    expect(failureOf(reads[1] as SourceRead)).toMatch(/^parse: .*the text of 260548 holds markup/);
    expect(calls.filter((c) => c.url === JCG_TEXT_URL).map((c) => c.form)).toEqual([
      "TYPE=NAVAREA11&TANA=260548:&LANG=EG"
    ]);
  });

  test("a read stopped while it runs does not count a year it found empty", async () => {
    const adapter = makeJcg(NAVAREA_XI_SERIES);
    await adapter.read(context(service(NAVAREA_XI_SERIES), READ_AT));
    const stop = new AbortController();
    // 2025 answers empty, and the read is stopped while it asks for a retitled text.
    const stopped: Override = (c) => {
      if (c.url === JCG_TEXT_URL) {
        stop.abort();
        return new Response("", { status: 503 });
      }
      return yearOf(c) === 2025
        ? EMPTY
        : yearOf(c) === 2026
          ? recordedList(NAVAREA_XI_SERIES, 2026).replace(/<title>[^<]*/, "<title>CHANGED")
          : undefined;
    };
    await adapter.read(context(service(NAVAREA_XI_SERIES, stopped), READ_AT + 60_000, stop.signal));
    const emptied = service(NAVAREA_XI_SERIES, (c) => (yearOf(c) === 2025 ? EMPTY : undefined));
    const next = await adapter.read(context(emptied, READ_AT + 120_000));
    expect(failureOf(next)).toMatch(/the NAVAREA XI list of 2025 held warnings on the read before/);
  });

  test("a read that is not whole keeps the texts of warnings it does not list", async () => {
    const adapter = makeJcg(NAVAREA_XI_SERIES);
    const first = await adapter.read(context(service(NAVAREA_XI_SERIES), READ_AT));
    // Every list empty, as the service answers a request it does not understand.
    const allEmpty = service(NAVAREA_XI_SERIES, (c) =>
      c.url === JCG_LIST_URL ? EMPTY : undefined
    );
    const second = await adapter.read(context(allEmpty, READ_AT + 60_000));
    const calls: Call[] = [];
    const refused: Override = (c) =>
      c.url === JCG_TEXT_URL ? new Response("", { status: 500 }) : undefined;
    const third = await adapter.read(
      context(service(NAVAREA_XI_SERIES, refused, calls), READ_AT + 120_000)
    );
    expect([second.outcome, third.outcome, calls.filter((c) => c.url === JCG_TEXT_URL)]).toEqual([
      "incomplete",
      "complete",
      []
    ]);
    expect(third.warnings).toEqual(first.warnings);
  });

  test("lists of more than 5000 warnings are not whole, and ask for no text", async () => {
    const member = (year: number, n: number): string =>
      `<Member><number>${String(n).padStart(4, "0")}</number><tana>${year % 100}${String(n).padStart(4, "0")}</tana><title>T</title></Member>`;
    // 14 years of 358: 5012 warnings.
    const big: Override = (c) =>
      c.url === JCG_LIST_URL && yearOf(c) >= 2013 && yearOf(c) <= 2026
        ? `<opt>${Array.from({ length: 358 }, (_, i) => member(yearOf(c), i + 1)).join("")}</opt>`
        : undefined;
    const calls: Call[] = [];
    const read = await readOnce(NAVTEX_SERIES, big, READ_AT, calls);
    expect([failureOf(read), calls.filter((c) => c.url === JCG_TEXT_URL).length]).toEqual([
      "completenessMarker: the NAVTEX lists hold 5012 warnings, more than 5000",
      0
    ]);
  });
});

describe("Japan Coast Guard reads that are not whole withdraw nothing (invariant 1)", () => {
  const list2025 =
    (body: string | Response): Override =>
    (c) =>
      yearOf(c) === 2025 ? body : undefined;

  test.each<[string, Override, RegExp]>([
    [
      "HTTP 503 for one year",
      list2025(new Response("", { status: 503 })),
      /^httpStatus: HTTP 503 from the NAVAREA XI list of 2025$/
    ],
    [
      "a list cut off",
      list2025(recordedList(NAVAREA_XI_SERIES, 2025).slice(0, 200)),
      /^parse: the NAVAREA XI list of 2025 is not XML it reads/
    ],
    [
      "a list that is not a list",
      list2025("<error>busy</error>"),
      /^parse: the NAVAREA XI list of 2025 is not a list of warnings$/
    ],
    [
      "an item of another kind",
      list2025("<opt><Notice>busy</Notice></opt>"),
      /^unmappedItems: .* an item it does not read: <Notice>$/
    ],
    [
      "an item of another year",
      list2025(recordedList(NAVAREA_XI_SERIES, 2025).replace("<tana>250437", "<tana>260437")),
      /^unmappedItems: .*"0437" with the key "260437", which is not a warning of 2025$/
    ],
    [
      "a warning listed twice",
      list2025(
        recordedList(NAVAREA_XI_SERIES, 2025).replace(
          "</opt>",
          "<Member><number>0437</number><tana>250437</tana><title>X</title></Member></opt>"
        )
      ),
      /^completenessMarker: a NAVAREA XI warning is listed twice/
    ],
    [
      "every year empty, as for a request the service does not understand",
      (c) => (c.url === JCG_LIST_URL ? EMPTY : undefined),
      /^completenessMarker: the NAVAREA XI lists hold no warning in any year/
    ],
    [
      "the texts refused",
      (c) => (c.url === JCG_TEXT_URL ? new Response("", { status: 500 }) : undefined),
      /^httpStatus: HTTP 500 from the NAVAREA XI texts$/
    ],
    [
      "a text cut off after a whole line",
      (c) =>
        c.url === JCG_TEXT_URL
          ? fixture("jcg-navarea-xi/2026-12-12/texts.html").replace(/\r<br>$/, "")
          : undefined,
      /^parse: the NAVAREA XI text page: the text of 120262 does not end as the service ends a text$/
    ],
    [
      "a text with markup in it",
      (c) =>
        c.url === JCG_TEXT_URL
          ? fixture("jcg-navarea-xi/2026-12-12/texts.html").replace("SULU SEA.", "<b>SULU SEA.</b>")
          : undefined,
      /^parse: the NAVAREA XI text page: the text of 260548 holds markup/
    ],
    [
      "a text left out",
      (c) =>
        c.url === JCG_TEXT_URL
          ? recordedTexts(NAVAREA_XI_SERIES, c.form.replace("260548:", ""))
          : undefined,
      /^completenessMarker: the NAVAREA XI texts: the service gave no text for 260548$/
    ],
    [
      "a page for keys the service does not hold",
      (c) => (c.url === JCG_TEXT_URL ? NO_TEXT : undefined),
      /^parse: the NAVAREA XI text page has no heading/
    ]
  ])("%s", async (_name, override, reason) => {
    const good = await readOnce(NAVAREA_XI_SERIES);
    const bad = await readOnce(NAVAREA_XI_SERIES, override, READ_AT + 60_000);
    expect([bad.outcome, failureOf(bad)]).toEqual(["incomplete", expect.stringMatching(reason)]);
    let state = applyRead(emptyState(), good, JCG_NAVAREA_XI);
    state = applyRead(state, bad, JCG_NAVAREA_XI);
    const inForce = projectAll(state, READ_AT + 60_000).filter((w) => w.state.status === "inForce");
    expect(inForce.map((w) => w.key)).toEqual(
      projectAll(applyRead(emptyState(), good, JCG_NAVAREA_XI), READ_AT + 60_000)
        .filter((w) => w.state.status === "inForce")
        .map((w) => w.key)
    );
  });

  test("a list that does not answer in 30 s is a timeout, and withdraws nothing", async () => {
    const good = await readOnce(NAVAREA_XI_SERIES);
    const answering = service(NAVAREA_XI_SERIES);
    const hanging = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      typeof init?.body === "string" && init.body.includes("YEAR=2025")
        ? new Promise<Response>((_, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          })
        : answering(input, init)) as typeof fetch;
    jest.useFakeTimers();
    let bad: SourceRead;
    try {
      const pending = makeJcg(NAVAREA_XI_SERIES).read(context(hanging, READ_AT + 60_000));
      await jest.advanceTimersByTimeAsync(30_000);
      bad = await pending;
    } finally {
      jest.useRealTimers();
    }
    const state = applyRead(applyRead(emptyState(), good, JCG_NAVAREA_XI), bad, JCG_NAVAREA_XI);
    const inForce = projectAll(state, READ_AT + 60_000).filter((w) => w.state.status === "inForce");
    expect([failureOf(bad), inForce.length]).toEqual([
      expect.stringMatching(/^timeout: the NAVAREA XI list of 2025 /),
      good.warnings.length
    ]);
  });

  test("a year that does not answer between two empty answers is not taken as emptied", async () => {
    const adapter = makeJcg(NAVAREA_XI_SERIES);
    const answers: Override[] = [
      () => undefined,
      (c) => (yearOf(c) === 2025 ? EMPTY : undefined),
      (c) => (yearOf(c) === 2025 ? new Response("", { status: 503 }) : undefined),
      (c) => (yearOf(c) === 2025 ? EMPTY : undefined)
    ];
    const reads: SourceRead[] = [];
    for (const [i, answer] of answers.entries()) {
      reads.push(
        await adapter.read(context(service(NAVAREA_XI_SERIES, answer), READ_AT + i * 60_000))
      );
    }
    expect(reads.map(failureOf).map((f) => f.split(":")[0])).toEqual([
      "",
      "completenessMarker",
      "httpStatus",
      "completenessMarker"
    ]);
    expect(failureOf(reads[3] as SourceRead)).toMatch(
      /list of 2025 held warnings on the read before/
    );
  });

  test("a network failure is incomplete and names the list", async () => {
    const read = await makeJcg(NAVTEX_SERIES).read(
      context((async () => Promise.reject(new TypeError("fetch failed"))) as typeof fetch, READ_AT)
    );
    expect(failureOf(read)).toMatch(/^network: the NAVTEX list of \d{4}: fetch failed$/);
  });

  test("a year emptied since the read before is withdrawn only when the next read agrees", async () => {
    const adapter = makeJcg(NAVAREA_XI_SERIES);
    const first = await adapter.read(context(service(NAVAREA_XI_SERIES), READ_AT));
    const emptied = service(NAVAREA_XI_SERIES, (c) => (yearOf(c) === 2025 ? EMPTY : undefined));
    const second = await adapter.read(context(emptied, READ_AT + 60_000));
    const third = await adapter.read(context(emptied, READ_AT + 120_000));
    expect([first.outcome, second.outcome, third.outcome]).toEqual([
      "complete",
      "incomplete",
      "complete"
    ]);
    expect(failureOf(second)).toBe(
      "completenessMarker: the NAVAREA XI list of 2025 held warnings on the read before and holds none now; it is taken as empty when the next read agrees"
    );
    expect(third.warnings.filter((w) => w.key.endsWith("-2025"))).toEqual([]);
  });

  test("a year whose items did not read, then empty, is not taken as emptied", async () => {
    // Counted by the items that read, the year would have held none on the read before, and
    // an empty answer, as to a request the service does not understand, would withdraw it.
    const adapter = makeJcg(NAVAREA_XI_SERIES);
    const first = await adapter.read(context(service(NAVAREA_XI_SERIES), READ_AT));
    const unread = recordedList(NAVAREA_XI_SERIES, 2025).replaceAll("<tana>25", "<tana>27");
    const second = await adapter.read(
      context(
        service(NAVAREA_XI_SERIES, (c) => (yearOf(c) === 2025 ? unread : undefined)),
        READ_AT + 60_000
      )
    );
    const third = await adapter.read(
      context(
        service(NAVAREA_XI_SERIES, (c) => (yearOf(c) === 2025 ? EMPTY : undefined)),
        READ_AT + 120_000
      )
    );
    expect([first.outcome, second.outcome, failureOf(third)]).toEqual([
      "complete",
      "incomplete",
      expect.stringMatching(/the NAVAREA XI list of 2025 held warnings on the read before/)
    ]);
  });

  test("an incomplete read still reports the warnings whose lists and texts it read", async () => {
    const read = await readOnce(NAVAREA_XI_SERIES, (c) =>
      yearOf(c) === 2012 ? new Response("", { status: 503 }) : undefined
    );
    expect([read.outcome, read.warnings.length]).toEqual(["incomplete", 32]);
  });
});

describe("Japan Coast Guard first reads that are not whole still show what they read", () => {
  const texts =
    (edit: (page: string, form: string) => string): Override =>
    (c) =>
      c.url === JCG_TEXT_URL ? edit(recordedTexts(NAVAREA_XI_SERIES, c.form), c.form) : undefined;
  const UNTEXTED = "the text was not read: the list's title stands in its place";

  // [name, fault, keys left out, keys shown by their list title]
  test.each<[string, Override, string[], string[]]>([
    [
      "an item of another kind beside the warnings of its year",
      (c) =>
        yearOf(c) === 2025
          ? recordedList(NAVAREA_XI_SERIES, 2025).replace("</opt>", "<Notice>busy</Notice></opt>")
          : undefined,
      [],
      []
    ],
    [
      "an item of another year beside the warnings of its year",
      (c) =>
        yearOf(c) === 2025
          ? recordedList(NAVAREA_XI_SERIES, 2025).replace("<tana>250437", "<tana>260437")
          : undefined,
      ["NAVAREAXI-437-2025"],
      []
    ],
    ["a text with markup in it", texts((p) => p.replace("SULU SEA.", "<b>SULU SEA.</b>")), [], []],
    [
      "the last text cut off",
      texts(() => fixture("jcg-navarea-xi/2026-12-12/texts.html").replace(/\r<br>$/, "")),
      [],
      ["NAVAREAXI-262-2012"]
    ],
    [
      "a text left out",
      (c) =>
        c.url === JCG_TEXT_URL
          ? recordedTexts(NAVAREA_XI_SERIES, c.form.replace("260548:", ""))
          : undefined,
      [],
      ["NAVAREAXI-548-2026"]
    ],
    [
      "a text given twice",
      (c) =>
        c.url === JCG_TEXT_URL
          ? recordedTexts(NAVAREA_XI_SERIES, c.form.replace("TANA=", "TANA=260548:"))
          : undefined,
      [],
      []
    ]
  ])("%s", async (_name, fault, left, untexted) => {
    const good = await readOnce(NAVAREA_XI_SERIES);
    const bad = await readOnce(NAVAREA_XI_SERIES, fault);
    expect(bad.outcome).toBe("incomplete");
    expect(bad.warnings.map((w) => w.key).sort()).toEqual(
      good.warnings
        .map((w) => w.key)
        .filter((k) => !left.includes(k))
        .sort()
    );
    expect(bad.warnings.filter((w) => w.unlocatedReason === UNTEXTED).map((w) => w.key)).toEqual(
      untexted
    );
    expect(bad.warnings.filter((w) => (w.text.en ?? "").includes("<"))).toEqual([]);
  });

  test("a warning whose text was not read is shown by its title, its link and no position", async () => {
    const read = await readOnce(NAVAREA_XI_SERIES, (c) =>
      c.url === JCG_TEXT_URL ? new Response("", { status: 500 }) : undefined
    );
    const w = warning(read, "NAVAREAXI-548-2026");
    expect([read.outcome, read.warnings.length]).toEqual([
      "incomplete",
      (await readOnce(NAVAREA_XI_SERIES)).warnings.length
    ]);
    expect([w.text, w.geometry, w.cancels, w.validUntil, w.link, w.identifier]).toEqual([
      { en: "SULU SEA. SPACE DEBRIS." },
      [],
      [],
      undefined,
      textLink(NAVAREA_XI_SERIES, "260548"),
      "NAVAREA XI NO.26-0548"
    ]);
  });

  test("a batch of texts that fails does not stop the batches after it", async () => {
    const four = (n: number): string => String(n).padStart(4, "0");
    const numbers = Array.from({ length: 600 }, (_, i) => i + 1);
    const list = `<opt>${numbers
      .map(
        (n) =>
          `<Member><number>${four(n)}</number><tana>26${four(n)}</tana><title>T</title></Member>`
      )
      .join("")}</opt>`;
    const block = (tana: string): string =>
      `<STRONG>NO.26-${tana.slice(2)}\r</STRONG><br>\r<br>WARNING ${tana}\r\r<br>\r<br>`;
    const read = await readOnce(NAVTEX_SERIES, (c) => {
      if (c.url === JCG_LIST_URL) {
        return yearOf(c) === 2026 ? list : EMPTY;
      }
      const asked = (/TANA=([\d:]*)/.exec(c.form)?.[1] ?? "").split(":").filter((t) => t !== "");
      return asked.includes("260001")
        ? new Response("", { status: 500 })
        : `<H1>NAVTEX</H1>${asked.map(block).join("<hr><br>")}`;
    });
    expect([
      failureOf(read),
      read.warnings.length,
      read.warnings.filter((w) => w.unlocatedReason === UNTEXTED).length
    ]).toEqual(["httpStatus: HTTP 500 from the NAVTEX texts", 600, 100]);
  });
});

describe("Japan Coast Guard years to read", () => {
  test("from 2012 to the year after the clock's, and never short of 2027", () => {
    expect(yearsToRead(Date.UTC(2026, 11, 12), FIRST_YEAR)).toEqual(
      Array.from({ length: 16 }, (_, i) => 2012 + i)
    );
    // A board with no clock set yet reads 1970: every year is still read.
    expect(yearsToRead(0, FIRST_YEAR).at(-1)).toBe(2027);
    expect(yearsToRead(0, 2030).at(-1)).toBe(2031);
  });

  /** The 2026 list as the list of each year that `listed` holds; the texts are 2026's,
   *  renumbered. */
  const listedIn =
    (listed: (year: number) => boolean): Override =>
    (c) =>
      c.url === JCG_LIST_URL && listed(yearOf(c))
        ? recordedList(NAVAREA_XI_SERIES, 2026).replace(/<tana>26/g, `<tana>${yearOf(c) % 100}`)
        : undefined;

  test("a clock a year behind: the year after it lists warnings, so the next is read too", async () => {
    const calls: Call[] = [];
    const nowMs = Date.UTC(2027, 5, 1);
    const read = await readOnce(
      NAVAREA_XI_SERIES,
      listedIn((y) => y === 2028),
      nowMs,
      calls
    );
    expect(read.outcome).toBe("complete");
    expect(
      calls
        .filter((c) => c.url === JCG_LIST_URL)
        .map(yearOf)
        .at(-1)
    ).toBe(2029);
    expect(read.warnings.filter((w) => w.key.endsWith("-2028")).length).toBe(17);
  });

  test("a new year in Japan before it is one in UTC: the next year's list is read", async () => {
    // 15:30 UTC on 31 December is 00:30 on 1 January in Japan.
    const nowMs = Date.UTC(2026, 11, 31, 15, 30);
    const read = await readOnce(
      NAVAREA_XI_SERIES,
      listedIn((y) => y === 2027),
      nowMs
    );
    expect([read.outcome, read.warnings.filter((w) => w.key.endsWith("-2027")).length]).toEqual([
      "complete",
      17
    ]);
  });

  test("lists that go on past five more years are not taken as whole", async () => {
    const read = await readOnce(
      NAVAREA_XI_SERIES,
      listedIn((y) => y >= 2027)
    );
    expect(failureOf(read)).toBe(
      "completenessMarker: the NAVAREA XI lists go on past 2032; the clock may be wrong"
    );
  });

  test("a year found empty once is asked for again before its warnings are withdrawn", async () => {
    const adapter = makeJcg(NAVAREA_XI_SERIES);
    await adapter.read(
      context(
        service(
          NAVAREA_XI_SERIES,
          listedIn((y) => y >= 2027 && y <= 2029)
        ),
        READ_AT
      )
    );
    const calls: Call[] = [];
    const emptied = service(NAVAREA_XI_SERIES, undefined, calls);
    const second = await adapter.read(context(emptied, READ_AT + 60_000));
    calls.length = 0;
    const third = await adapter.read(context(emptied, READ_AT + 120_000));
    expect([
      failureOf(second),
      third.outcome,
      calls
        .filter((c) => c.url === JCG_LIST_URL)
        .map(yearOf)
        .sort((a, b) => a - b)
        .at(-1)
    ]).toEqual([
      expect.stringMatching(/list of 2027 held warnings on the read before/),
      "complete",
      2030
    ]);
  });
});

describe("Japan Coast Guard text grammar", () => {
  const MONTHS = [
    "JAN",
    "FEB",
    "MAR",
    "APR",
    "MAY",
    "JUN",
    "JUL",
    "AUG",
    "SEP",
    "OCT",
    "NOV",
    "DEC"
  ];
  const own = warningKey({ authority: "NAVAREA XI", number: 999, year: 2026 }) as WarningKey;
  const pad = (n: number, width: number): string => String(n).padStart(width, "0");

  test("`CANCEL n/yy, ... AND n/yy` gives every number with its year, never the warning's own", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(
            fc.integer({ min: 1, max: 9999 }),
            fc.integer({ min: 0, max: 99 }),
            fc.boolean()
          ),
          { minLength: 1, maxLength: 8 }
        ),
        fc.constantFrom(", ", ",\n", " AND ", " & ", ","),
        (items, joint) => {
          // A number may leave out its year; it then takes the next one written.
          const last = items[items.length - 1];
          const list = items.map(([n, y, bare], i) =>
            bare && i < items.length - 1 ? pad(n, 4) : `${pad(n, 4)}/${pad(y, 2)}`
          );
          const text = `SOUTH CHINA SEA.\nCANCEL ${list.join(joint)} AND THIS MSG.`;
          const expected = new Set<string>();
          let pending: number[] = [];
          for (const [i, [n, y, bare]] of items.entries()) {
            pending.push(n);
            if (!(bare && i < items.length - 1)) {
              for (const p of pending) {
                const k = warningKey({ authority: "NAVAREA XI", number: p, year: 2000 + y });
                if (k !== undefined && k !== own) {
                  expected.add(k);
                }
              }
              pending = [];
            }
          }
          return (
            last !== undefined &&
            JSON.stringify(readJcgCancels(text, "NAVAREA XI", own).sort()) ===
              JSON.stringify([...expected].sort())
          );
        }
      )
    );
  });

  test("`CANCEL THIS MSG ddhhmmZ MON` is read as that time, after the page's Date", () => {
    const id = { authority: "NAVAREA XI", number: 999, year: 2026, key: own };
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 365 * 24 * 60 - 1 }), (minutes) => {
        const posted = Date.UTC(2026, 0, 1);
        const end = new Date(posted + minutes * 60_000);
        const dtg = `${pad(end.getUTCDate(), 2)}${pad(end.getUTCHours(), 2)}${pad(end.getUTCMinutes(), 2)}Z ${MONTHS[end.getUTCMonth()]}`;
        const text = `SULU SEA.\nSPACE DEBRIS.\nCANCEL THIS MSG ${dtg}.`;
        return readTextEnd(zuluAsUtc(text), id, posted, posted).validUntil === end.toISOString();
      })
    );
  });

  test("a year's list reads back what it lists, and refuses a key of another year", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2000, max: 2099 }),
        fc.uniqueArray(fc.integer({ min: 1, max: 9999 }), { maxLength: 20 }),
        fc.integer({ min: 0, max: 99 }),
        (year, numbers, otherYy) => {
          const yy = pad(year % 100, 2);
          const member = (n: number, tanaYy: string): string =>
            `<Member><categoly>Other</categoly><number>${pad(n, 4)}</number><tana>${tanaYy}${pad(n, 4)}</tana><title>T &amp; ${n}</title><visual>0</visual></Member>`;
          const xml = `<opt>\n${numbers.map((n) => member(n, yy)).join("\n")}\n</opt>\n`;
          const read = readList(xml, year, "x");
          const good =
            read.ok &&
            read.value.problem === undefined &&
            read.value.listed === numbers.length &&
            JSON.stringify(
              read.value.members.map((m) => [m.number, m.tana, m.title, m.category])
            ) === JSON.stringify(numbers.map((n) => [n, `${yy}${pad(n, 4)}`, `T & ${n}`, "Other"]));
          const other = pad(otherYy, 2);
          const wrong = readList(`<opt>${member(numbers[0] ?? 1, other)}</opt>`, year, "x");
          const refused =
            wrong.ok && wrong.value.members.length === 0 && wrong.value.problem !== undefined;
          return good && (other === yy ? wrong.ok && !wrong.value.problem : refused);
        }
      )
    );
  });

  test("a text page reads back the texts it holds, joined as the service joins them", () => {
    const { head, blocks } = recordedBlocks(NAVTEX_SERIES);
    const keys = [...blocks.keys()];
    fc.assert(
      fc.property(fc.shuffledSubarray(keys, { minLength: 1 }), (chosen) => {
        const page = readTextPage(
          head + chosen.map((k) => blocks.get(k)).join("<hr><br>"),
          "NAVTEX"
        );
        return (
          page.ok &&
          page.value.problem === undefined &&
          JSON.stringify(page.value.texts.map((t) => t.tana)) === JSON.stringify(chosen)
        );
      })
    );
  });

  test("an observation's link is the service's page of that one text", () => {
    const member = { tana: "260548", number: 548, year: 2026, title: "T" };
    const seen = observe(NAVAREA_XI_SERIES, member, { tana: "260548", text: "SULU SEA." }, READ_AT);
    expect(typeof seen === "string" ? seen : seen.link).toBe(textLink(NAVAREA_XI_SERIES, "260548"));
  });
});

describe("Japan Coast Guard texts are read in time linear in their length", () => {
  // Each text holds as many pieces that end at once as pieces that never end, so that the
  // small one is not over in a single scan of memory.
  const OWN = warningKey({ authority: "NAVAREA XI", number: 1, year: 2026 }) as WarningKey;
  test.each<[string, (n: number) => string]>([
    [
      "a list of numbers that never ends",
      (n) => "CANCEL 1/26. ".repeat(n) + "CANCEL " + "1, ".repeat(n)
    ],
    ["numbers apart by blanks", (n) => "CANCEL 1/26. ".repeat(n) + "CANCEL 1" + " ".repeat(n * 4)],
    ["times with no month", (n) => "141200Z DEC ".repeat(n) + "141200Z" + " ".repeat(n * 4)]
  ])("cancellations and times: %s", async (_name, text) => {
    const texts = new Map([1000, 4000].map((n) => [n, text(n)]));
    const g = await growth(
      async (n) => [
        readJcgCancels(texts.get(n) ?? "", "NAVAREA XI", OWN),
        zuluAsUtc(texts.get(n) ?? "")
      ],
      1000,
      4000
    );
    expect(g).toBeLessThan(8);
  });

  test("a text page of many texts, and lines of markup", async () => {
    const block = "<STRONG>NO.26-0001\r</STRONG><br>\r<br>A <b\r\r<br>\r<br>";
    const pages = new Map(
      [1000, 4000].map((n) => [n, `<H1>NAVTEX</H1>${Array(n).fill(block).join("<hr><br>")}`])
    );
    const g = await growth(async (n) => readTextPage(pages.get(n) ?? "", "NAVTEX"), 1000, 4000);
    expect(g).toBeLessThan(8);
  });
});
