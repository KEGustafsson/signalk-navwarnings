import fc from "fast-check";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { safeRead, type ReadContext } from "../../src/sources/adapter";
import { ADAPTERS } from "../../src/sources/registry";
import {
  makePing,
  PING_SERIES,
  pingUrl,
  readPingList,
  type PingSeries
} from "../../src/sources/ping";
import { readS124Dataset } from "../../src/sources/s124";
import { parseXml } from "../../src/sources/xml";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { growth } from "../helpers/growth";
import { context, fixture } from "../helpers/make";

/** The read of 2026-12-15 at 10:26 UTC, recorded in fixtures/ping/. */
const AT = Date.UTC(2026, 11, 15, 10, 30);

function seriesNamed(name: string): PingSeries {
  const s = PING_SERIES.find((x) => x.series === name);
  if (s === undefined) {
    throw new Error(`no series ${name}`);
  }
  return s;
}

const NAVAREA_II = seriesNamed("NAVAREA II");
const AVINAV_BREST = seriesNamed("AVINAV BREST");

const recorded = (s: PingSeries, lang: "fr" | "en"): string =>
  fixture(`ping/2026-12-15/${s.series.toLowerCase().replace(/ /g, "_")}_${lang}.xml`);

type Answer = string | Response;

/** A fetch that answers only the series' own addresses: a read that asked for another would fail. */
function serving(
  s: PingSeries,
  fr: Answer = recorded(s, "fr"),
  en: Answer | undefined = s.english ? recorded(s, "en") : undefined
): typeof fetch {
  const answer = (a: Answer): Response => (typeof a === "string" ? new Response(a) : a);
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (url === pingUrl(s, "fr")) {
      return answer(fr);
    }
    return url === pingUrl(s, "en") && en !== undefined
      ? answer(en)
      : new Response("", { status: 404 });
  }) as typeof fetch;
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

async function readAll(): Promise<SourceRead[]> {
  return Promise.all(PING_SERIES.map((s) => makePing(s).read(context(serving(s), AT))));
}

describe("PING series on the recorded read", () => {
  test("21 sources, registered, naming PING, the licence and the series", () => {
    expect(
      PING_SERIES.map((s) => [s.descriptor.id, ADAPTERS.some((a) => a.descriptor === s.descriptor)])
    ).toEqual(PING_SERIES.map((s) => [expect.stringMatching(/^ping-[a-z-]+$/), true]));
    expect(PING_SERIES.filter((s) => s.english).map((s) => s.series)).toEqual([
      "NAVAREA II",
      "AVURNAV CHERBOURG",
      "AVURNAV BREST",
      "AVURNAV TOULON",
      "AVURNAV FORT DE FRANCE",
      "AVURNAV CAYENNE",
      "AVURNAV LA REUNION"
    ]);
    for (const s of PING_SERIES) {
      expect([s.descriptor.attribution, s.descriptor.licenceUrl]).toEqual([
        expect.stringMatching(
          /^Source: PING \(Shom, DGAMPA\), https:\/\/portail\.ping-info-nautique\.fr\//
        ),
        "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf"
      ]);
    }
  });

  test("each list is complete with every warning, each once, keyed by its series, with its text and link", async () => {
    const reads = await readAll();
    expect(reads.map((r) => [r.outcome, r.warnings.length])).toEqual(
      [10, 17, 77, 4, 268, 7, 62, 13, 401, 13, 52, 107, 1, 5, 8, 2, 1, 6, 1, 11, 14].map((n) => [
        "complete",
        n
      ])
    );
    const wrong = reads.flatMap((r, i) => {
      const s = PING_SERIES[i] as PingSeries;
      const own = s.series.replace(/ /g, "");
      return r.warnings
        .filter(
          (w) =>
            !w.key.startsWith(`${own}-`) ||
            w.authority !== s.series ||
            w.link !== pingUrl(s, "fr") ||
            w.text.fr === undefined
        )
        .map((w) => w.key);
    });
    expect(wrong).toEqual([]);
  });

  test("a series given in English too has both texts; a French-only series keeps the language each text is tagged with", async () => {
    const [nav] = await readAll();
    const w = warning(nav as SourceRead, "NAVAREAII-437-2026");
    expect([w.text.fr?.split("\n")[0], w.text.en?.split("\n")[0]]).toEqual([
      "MODIFICATION DE SERVICE NAVTEX",
      "NAVTEX SERVICE CHANGE"
    ]);
    // AVURNAV LOCAL CHERBOURG 1673/2026 tags one text `eng` beside its French one.
    const local = await makePing(seriesNamed("AVURNAV LOCAL CHERBOURG")).read(
      context(serving(seriesNamed("AVURNAV LOCAL CHERBOURG")), AT)
    );
    expect(Object.keys(warning(local, "AVURNAVLOCALCHERBOURG-1673-2026").text).sort()).toEqual([
      "en",
      "fr"
    ]);
  });

  test("located by the source, or from the text with the span, or unlocated with the reason (invariant 4)", async () => {
    const reads = await readAll();
    expect(reads.map((r) => r.warnings.filter((w) => w.geometry.length > 0).length)).toEqual([
      9, 17, 77, 4, 268, 6, 62, 13, 400, 12, 52, 107, 0, 5, 8, 1, 1, 6, 0, 10, 13
    ]);
    const all = reads.flatMap((r) => r.warnings);
    const parsed = all.filter((w) => w.geometry.some((g) => g.provenance === "parsed"));
    expect(parsed.map((w) => w.key).sort()).toEqual([
      "AVINAVBREST-109-2023",
      "AVINAVBREST-359-2023",
      "AVINAVBREST-399-2023",
      "AVINAVBREST-401-2023"
    ]);
    // Each parsed shape names the span of the French text it was read from.
    const spans = parsed.flatMap((w) =>
      w.geometry.flatMap((g) =>
        g.provenance === "parsed" ? [[g.span.lang, w.text.fr?.slice(g.span.start, g.span.end)]] : []
      )
    );
    expect(spans).toEqual([
      ["fr", "49-01.5N, 002-48.4W"],
      // 359/2023: degrees, minutes and seconds with a degree sign and an apostrophe.
      ["fr", "46°10’04.66N – 001°14’06.62W"],
      ["fr", "46°10’05.85N – 001°14’05.07W"],
      ["fr", "46°10’04.77N – 001°14’03.34W"],
      ["fr", "46°10’03.57N – 001°14’04.90W"],
      ["fr", "47 39.486N - 003 16.446W"],
      ["fr", "47 39.826N - 003 17.119W"],
      ["fr", "46-00.332N, 001-07.098W"]
    ]);
    // The one dataset with a `NavwarnAreaAffected`, which is not drawn.
    expect(
      all
        .filter((w) => w.geometry.length > 0 && w.unlocatedReason)
        .map((w) => [w.key, w.unlocatedReason])
    ).toEqual([["AVINAVTOULON-13-2026", "the source gives an area affected, which is not drawn"]]);
    const unlocated = all.filter((w) => w.geometry.length === 0);
    expect([
      unlocated.length,
      unlocated.every((w) =>
        /^the source gives no geometry; in the text, /.test(w.unlocatedReason ?? "")
      )
    ]).toEqual([9, true]);
  });

  test("identity by series, whether the agency is given or not; times and cancellations", async () => {
    const [nav] = await readAll();
    const w = warning(nav as SourceRead, "NAVAREAII-437-2026");
    expect([w.identifier, w.kind, w.issued, w.area, w.hazard]).toEqual([
      "NAVAREA II 437/2026",
      "navarea",
      "2026-12-14T08:29:37.000Z",
      "CANTABRICO",
      "Communication or Broadcast Service Change"
    ]);
    expect(warning(nav as SourceRead, "NAVAREAII-418-2026").cancels).toEqual([
      "NAVAREAII-389-2026"
    ]);
    // One reference may name several warnings it cancels; an in-force list names many and
    // cancels none of them.
    const cherbourg = await makePing(seriesNamed("AVINAV CHERBOURG")).read(
      context(serving(seriesNamed("AVINAV CHERBOURG")), AT)
    );
    const brestList = await makePing(seriesNamed("AVURNAV BREST")).read(
      context(serving(seriesNamed("AVURNAV BREST")), AT)
    );
    expect([
      [...warning(cherbourg, "AVINAVCHERBOURG-130-2026").cancels].sort(),
      warning(brestList, "AVURNAVBREST-467-2026").cancels.filter((k) =>
        ["AVURNAVBREST-447-2026", "AVURNAVBREST-425-2026"].includes(k)
      )
    ]).toEqual([
      ["AVINAVCHERBOURG-122-2026", "AVINAVCHERBOURG-48-2026", "AVINAVCHERBOURG-58-2026"],
      []
    ]);
    // AVINAV BREST 132/2022 leaves its agency empty; keyed by its agency it would not read.
    const brest = await makePing(AVINAV_BREST).read(context(serving(AVINAV_BREST), AT));
    expect(warning(brest, "AVINAVBREST-132-2022").kind).toBe("local");
    const set = parseXml(recorded(AVINAV_BREST, "fr"));
    const dataset = set.children.find((d) => d.attrs["gml:id"] === "NW.AVINAV_BREST.132.2022.fra");
    expect(
      dataset && readS124Dataset(dataset, "x", AVINAV_BREST.descriptor.serviceArea).problems
    ).toEqual(["a warning without an agency, number or year"]);
    // Every warning of AVURNAV LOCAL TOULON gives the date it is to be cancelled.
    const toulon = await makePing(seriesNamed("AVURNAV LOCAL TOULON")).read(
      context(serving(seriesNamed("AVURNAV LOCAL TOULON")), AT)
    );
    expect(toulon.warnings.filter((x) => x.validUntil === undefined).length).toBe(0);
  });
});

describe("PING reads that are not whole withdraw nothing (invariant 1)", () => {
  const FR = recorded(NAVAREA_II, "fr");
  const EN = recorded(NAVAREA_II, "en");
  const FIRST =
    /<S124:Dataset [^>]*gml:id="NW\.NAVAREA_II\.437\.2026\.(?:fra|eng)">[\s\S]*?<\/S124:Dataset>/;
  const firstOf = (xml: string): string => FIRST.exec(xml)?.[0] ?? "";
  // The members of the dataset after the first, to be read inside the first.
  const secondMembers = (xml: string): string =>
    /<S124:Dataset [\s\S]*?<S124:Dataset [\s\S]*?<S124:members>([\s\S]*?)<\/S124:members>/.exec(
      xml
    )?.[1] ?? "";
  const EMPTY =
    '<?xml version="1.0" encoding="UTF-8"?><S124:ExchangeSet xmlns:S124="http://www.iho.int/S124/gml/2.0"></S124:ExchangeSet>';
  // [case, French answer, English answer, the reason]
  test.each<[string, Answer, Answer, RegExp]>([
    [
      "HTTP 503",
      new Response("busy", { status: 503 }),
      EN,
      /^httpStatus: HTTP 503 from the PING NAVAREA II list$/
    ],
    [
      "the English list fails",
      FR,
      new Response("busy", { status: 503 }),
      /^httpStatus: HTTP 503 from the PING NAVAREA II list in English$/
    ],
    [
      "a page in place of the list",
      "<!DOCTYPE html><html>maintenance</html>",
      EN,
      /^parse|^(completenessMarker|emptyUnconfirmed): .*(XML|exchange set)/
    ],
    ["a body cut short", FR.slice(0, Math.floor(FR.length / 2)), EN, /does not read as XML/],
    [
      "another root",
      FR.replace(/S124:ExchangeSet/g, "S124:Other"),
      EN,
      /it is a S124:Other, not an S-124 exchange set$/
    ],
    [
      "a warning of another series",
      FR.replace(
        "<S124:nameOfSeries>NAVAREA II</S124:nameOfSeries>",
        "<S124:nameOfSeries>AVURNAV BREST</S124:nameOfSeries>"
      ),
      EN,
      /it lists AVURNAV BREST 437\/2026, of another series$/
    ],
    [
      "a warning listed twice",
      FR.replace(firstOf(FR), firstOf(FR) + firstOf(FR)),
      EN,
      /it lists NAVAREA II 437\/2026 twice$/
    ],
    [
      "a dataset that gives no warning",
      FR.replace(
        /<S124:NavwarnPreamble gml:id="PR\.NAVAREA_II\.437\.2026\.fra">[\s\S]*?<\/S124:NavwarnPreamble>/,
        ""
      ),
      EN,
      /dataset NW\.NAVAREA_II\.437\.2026\.fra gives no warning$/
    ],
    [
      "a dataset that gives two warnings",
      FR.replace(
        /(gml:id="NW\.NAVAREA_II\.437\.2026\.fra">[\s\S]*?)(<\/S124:members>)/,
        (_, head: string, end: string) => `${head}${secondMembers(FR)}${end}`
      ),
      EN,
      /dataset NW\.NAVAREA_II\.437\.2026\.fra gives 2 warnings$/
    ],
    [
      "another S-124 edition",
      FR.replace(
        "<S100:productEdition>2.0.0</S100:productEdition>",
        "<S100:productEdition>1.0.0</S100:productEdition>"
      ),
      EN,
      /dataset NW\.NAVAREA_II\.437\.2026\.fra is S-124 edition 1\.0\.0, not S-124 2\.0\.0$/
    ],
    [
      "another namespace",
      FR.replace(/http:\/\/www\.iho\.int\/S124\/gml\/2\.0/g, "http://www.iho.int/S124/gml/1.0"),
      EN,
      /is in the namespace http:\/\/www\.iho\.int\/S124\/gml\/1\.0, not http:\/\/www\.iho\.int\/S124\/gml\/2\.0$/
    ],
    [
      "a warning the English list gives twice",
      FR,
      EN.replace(firstOf(EN), firstOf(EN) + firstOf(EN)),
      /: in English, it lists NAVAREA II 437\/2026 twice$/
    ],
    [
      "a warning the English list lacks",
      FR,
      EN.replace(firstOf(EN), ""),
      /NAVAREA II 437\/2026 is listed in French only$/
    ],
    [
      "a warning the French list lacks",
      FR.replace(firstOf(FR), ""),
      EN,
      /NAVAREA II 437\/2026 is listed in English only$/
    ],
    [
      "an empty list, read once",
      EMPTY,
      EMPTY,
      /it lists no warning; an empty list is taken as complete when the next read is empty too$/
    ]
  ])("%s", async (_name, fr, en, reason) => {
    const good = await makePing(NAVAREA_II).read(context(serving(NAVAREA_II), AT));
    const bad = await makePing(NAVAREA_II).read(context(serving(NAVAREA_II, fr, en), AT + 60_000));
    expect([bad.outcome, failureOf(bad)]).toEqual(["incomplete", expect.stringMatching(reason)]);
    const inForce = (reads: SourceRead[]) =>
      projectAll(
        reads.reduce((st, r) => applyRead(st, r, NAVAREA_II.descriptor), emptyState()),
        AT + 60_000
      )
        .filter((w) => w.state.status === "inForce")
        .map((w) => w.key);
    // Every warning the complete read gave is still in force; what the bad read adds is kept.
    expect(inForce([good, bad])).toEqual(expect.arrayContaining(inForce([good])));
  });

  test("a network failure, and a list that does not answer in 60 s", async () => {
    const down = await makePing(NAVAREA_II).read(
      context((async () => Promise.reject(new TypeError("fetch failed"))) as typeof fetch, AT)
    );
    const hanging = ((_input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;
    jest.useFakeTimers();
    let slow: SourceRead;
    try {
      const pending = makePing(NAVAREA_II).read(context(hanging, AT));
      let settled = false;
      void pending.then(() => {
        settled = true;
      });
      await jest.advanceTimersByTimeAsync(59_000);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(1_000);
      slow = await pending;
    } finally {
      jest.useRealTimers();
    }
    expect([failureOf(down), slow.outcome, failureOf(slow)]).toEqual([
      "network: the PING NAVAREA II list: fetch failed",
      "incomplete",
      expect.stringMatching(/^timeout: the PING NAVAREA II list /)
    ]);
  });

  test("an empty list is complete only when the read before was empty too", async () => {
    const EMPTY =
      '<S124:ExchangeSet xmlns:S124="http://www.iho.int/S124/gml/2.0"></S124:ExchangeSet>';
    // Datasets whose warnings give no series: nothing maps, and that is no empty list.
    const UNMAPPED = exchangeSet([dataset("", 7, 2026, "AVIS")]);
    const adapter = makePing(NAVAREA_II);
    const outcomes: string[] = [];
    for (const [fr, en] of [
      [EMPTY, EMPTY],
      [EMPTY, EMPTY],
      [FR, EN],
      [EMPTY, EMPTY],
      [new Response("", { status: 500 }), EMPTY],
      [EMPTY, EMPTY],
      [UNMAPPED, UNMAPPED],
      [EMPTY, EMPTY]
    ] as const) {
      outcomes.push((await adapter.read(context(serving(NAVAREA_II, fr, en), AT))).outcome);
    }
    expect(outcomes).toEqual([
      "incomplete",
      "complete",
      "complete",
      "incomplete",
      "incomplete",
      "incomplete",
      "incomplete",
      "incomplete"
    ]);
  });

  test("a foreign root, and a read that throws, leave no empty list to confirm", async () => {
    const EMPTY =
      '<S124:ExchangeSet xmlns:S124="http://www.iho.int/S124/gml/2.0"></S124:ExchangeSet>';
    const FOREIGN = '<S124:ExchangeSet xmlns:S124="urn:other"></S124:ExchangeSet>';
    const foreign = makePing(NAVAREA_II);
    const twice = [];
    for (let i = 0; i < 2; i++) {
      twice.push(await foreign.read(context(serving(NAVAREA_II, FOREIGN, FOREIGN), AT)));
    }
    // A context whose signal cannot be read makes the read throw before it fetches.
    const throwing: ReadContext = {
      fetch: serving(NAVAREA_II, EMPTY, EMPTY),
      now: () => AT,
      get signal(): AbortSignal {
        throw new Error("no signal");
      }
    };
    const adapter = makePing(NAVAREA_II);
    const outcomes: string[] = [];
    for (const ctx of [
      context(serving(NAVAREA_II, EMPTY, EMPTY), AT),
      context(serving(NAVAREA_II, EMPTY, EMPTY), AT),
      throwing,
      context(serving(NAVAREA_II, EMPTY, EMPTY), AT)
    ]) {
      outcomes.push((await safeRead(adapter, ctx)).outcome);
    }
    expect([twice.map(failureOf), outcomes]).toEqual([
      [
        expect.stringMatching(
          /it is in the namespace urn:other, not http:\/\/www\.iho\.int\/S124\/gml\/2\.0$/
        ),
        expect.stringMatching(/it is in the namespace urn:other/)
      ],
      ["incomplete", "complete", "incomplete", "incomplete"]
    ]);
  });

  test("a geometry or a language named as what every object inherits is read as unknown", async () => {
    const first = firstOf(FR);
    const odd = first
      .replace(/S100:pointProperty/g, "S100:__proto__")
      .replace(
        /<S124:language>fra<\/S124:language>/g,
        "<S124:language>constructor</S124:language>"
      );
    const read = await makePing(NAVAREA_II).read(
      context(serving(NAVAREA_II, FR.replace(first, odd), EN), AT)
    );
    const w = warning(read, "NAVAREAII-437-2026");
    // The point the source gave is no use; the position is read from the text instead.
    expect([
      read.outcome,
      read.warnings.length,
      Object.keys(w.text).sort(),
      w.geometry.map((g) => g.provenance),
      w.unlocatedReason
    ]).toEqual([
      "complete",
      10,
      ["constructor", "en"],
      ["parsed"],
      "the source's geometry could not be read"
    ]);
  });

  test("a complete read that no longer lists a warning withdraws that one only", async () => {
    const good = await makePing(NAVAREA_II).read(context(serving(NAVAREA_II), AT));
    const next = await makePing(NAVAREA_II).read(
      context(
        serving(NAVAREA_II, FR.replace(firstOf(FR), ""), EN.replace(firstOf(EN), "")),
        AT + 60_000
      )
    );
    let state = applyRead(emptyState(), good, NAVAREA_II.descriptor);
    state = applyRead(state, next, NAVAREA_II.descriptor);
    const gone = projectAll(state, AT + 60_000)
      .filter((w) => w.state.status !== "inForce")
      .map((w) => w.key);
    expect([next.outcome, next.warnings.length, gone]).toEqual([
      "complete",
      9,
      ["NAVAREAII-437-2026"]
    ]);
  });
});

/** A dataset as PING writes one: a preamble, then one part with its text, in French. */
function dataset(series: string, number: number, year: number, text: string, agency = ""): string {
  const id = `${series.replace(/ /g, "_")}.${number}.${year}.fra`;
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return (
    `<S124:Dataset xmlns:gml="http://www.opengis.net/gml/3.2" xmlns:S124="http://www.iho.int/S124/gml/2.0" xmlns:xlink="http://www.w3.org/1999/xlink" gml:id="NW.${id}">` +
    `<S100:DatasetIdentificationInformation xmlns:S100="http://www.iho.int/s100gml/5.0"><S100:productIdentifier>S-124</S100:productIdentifier><S100:productEdition>2.0.0</S100:productEdition></S100:DatasetIdentificationInformation>` +
    `<S124:members><S124:NavwarnPreamble gml:id="PR.${id}"><S124:messageSeriesIdentifier>` +
    `<S124:agencyResponsibleForProduction>${agency}</S124:agencyResponsibleForProduction>` +
    `<S124:nameOfSeries>${series}</S124:nameOfSeries><S124:warningNumber>${number}</S124:warningNumber>` +
    `<S124:warningType code="180">Local notices to mariners</S124:warningType><S124:year>${year}</S124:year>` +
    `</S124:messageSeriesIdentifier><S124:publicationTime>2026-12-14T08:29:37Z</S124:publicationTime></S124:NavwarnPreamble>` +
    `<S124:NavwarnPart gml:id="NW.${id}.1"><S124:warningInformation><S124:information><S124:language>fra</S124:language>` +
    `<S124:text>${escaped}</S124:text></S124:information></S124:warningInformation>` +
    `<S124:header xlink:href="#PR.${id}"/></S124:NavwarnPart></S124:members></S124:Dataset>`
  );
}

const exchangeSet = (datasets: readonly string[]): string =>
  `<?xml version='1.0' encoding='UTF-8'?><S124:ExchangeSet xmlns:S124="http://www.iho.int/S124/gml/2.0">${datasets.join("")}</S124:ExchangeSet>`;

describe("PING exchange sets", () => {
  test("property: each dataset written, with or without an agency, reads back once with its key and text", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PING_SERIES),
        fc.uniqueArray(
          fc.record({
            number: fc.integer({ min: 1, max: 9999 }),
            year: fc.integer({ min: 2010, max: 2030 }),
            text: fc.stringMatching(/^[A-Z0-9][A-Za-z0-9 .,'&<>:/-]{0,40}[A-Z0-9]$/),
            agency: fc.constantFrom("", "FR00", "FR02")
          }),
          { selector: (w) => `${w.number}/${w.year}`, minLength: 1, maxLength: 8 }
        ),
        (s, warnings) => {
          const list = readPingList(
            exchangeSet(warnings.map((w) => dataset(s.series, w.number, w.year, w.text, w.agency))),
            s,
            "x"
          );
          expect([
            list.problem,
            list.unmapped,
            list.warnings.map((w) => [w.key, w.identifier, w.text.fr])
          ]).toEqual([
            undefined,
            [],
            warnings.map((w) => [
              `${s.series.replace(/ /g, "")}-${w.number}-${w.year}`,
              `${s.series} ${w.number}/${w.year}`,
              w.text
            ])
          ]);
        }
      ),
      { numRuns: 300 }
    );
  });

  // 16 times the datasets: the reading measured 17 to 19.5 here, and 67 to 70 with a
  // duplicate check that compares each warning with those before it. A limit of 8 at 4 times
  // the datasets failed the reading at 8.2 on a macOS runner.
  test("an exchange set is read in time linear in its datasets", async () => {
    const sets = new Map(
      [125, 2000].map((n) => [
        n,
        exchangeSet(
          Array.from({ length: n }, (_, i) =>
            dataset(
              "AVINAV BREST",
              (i % 9999) + 1,
              2000 + Math.floor(i / 9999),
              "BOUEE DERADEE 47-35.70N 003-23.58W"
            )
          )
        )
      ])
    );
    const g = await growth(
      async (n) => readPingList(sets.get(n) ?? "", AVINAV_BREST, "x"),
      125,
      2000
    );
    expect(g).toBeLessThan(40);
  });
});
