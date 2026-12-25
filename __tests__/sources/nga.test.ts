import fc from "fast-check";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { ADAPTERS } from "../../src/sources/registry";
import {
  makeNga,
  mapListed,
  NGA_BASE,
  NGA_HYDROARC,
  NGA_HYDROLANT,
  NGA_HYDROPAC,
  NGA_NAVAREA_IV,
  NGA_NAVAREA_XII,
  readList,
  stampMs,
  type NgaSeries
} from "../../src/sources/nga";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { growth } from "../helpers/growth";
import { context, fixture } from "../helpers/make";

/**
 * Against the memoranda read on 2026-12-15 at 07:12 UTC, recorded in fixtures/nga-msi/. Each
 * is stamped `IN FORCE AS OF 091440Z DEC`, so a read an hour later finds it current.
 */
const FRESH = Date.UTC(2026, 11, 9, 15, 40);
const RECORDED_AT = Date.UTC(2026, 11, 15, 7, 12);
const ALL: readonly NgaSeries[] = [
  NGA_NAVAREA_IV,
  NGA_NAVAREA_XII,
  NGA_HYDROLANT,
  NGA_HYDROPAC,
  NGA_HYDROARC
];

const recorded = (s: NgaSeries): string => fixture(`nga-msi/2026-12-15/${s.file}`);

/** A fetch that answers only the series' own file: a read that asked for another would fail. */
function serving(s: NgaSeries, body: string | Response = recorded(s)): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) =>
    String(input) === `${NGA_BASE}/${s.file}`
      ? typeof body === "string"
        ? new Response(body)
        : body
      : new Response("", { status: 404 })) as typeof fetch;
}

async function readWith(s: NgaSeries, f: typeof fetch, nowMs = FRESH): Promise<SourceRead> {
  return makeNga(s).read(context(f, nowMs));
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

describe("NGA broadcast warnings on the recorded read", () => {
  test("five sources, registered, naming NGA, the terms and the edits", () => {
    expect(
      ALL.map((s) => [s.descriptor.id, ADAPTERS.some((a) => a.descriptor === s.descriptor)])
    ).toEqual([
      ["nga-navarea-iv", true],
      ["nga-navarea-xii", true],
      ["nga-hydrolant", true],
      ["nga-hydropac", true],
      ["nga-hydroarc", true]
    ]);
    for (const s of ALL) {
      expect(s.descriptor.attribution).toMatch(
        /^Source: U\.S\. National Geospatial-Intelligence Agency, .*read from the text are this plugin's, not NGA's$/
      );
      expect(s.descriptor.licenceUrl).toBe("https://www.law.cornell.edu/uscode/text/17/105");
    }
  });

  test("each list is complete with every warning it heads, each once, with its text and link", async () => {
    const reads = await Promise.all(ALL.map((s) => readWith(s, serving(s))));
    expect(reads.map((r) => [r.outcome, r.warnings.length])).toEqual([
      ["complete", 106],
      ["complete", 25],
      ["complete", 94],
      ["complete", 151],
      ["complete", 46]
    ]);
    const wrong = reads.flatMap((r, i) => {
      const s = ALL[i] as NgaSeries;
      const headings = recorded(s).match(
        /^(?:NAVAREA [IVX]+|HYDRO(?:LANT|PAC|ARC)) \d+\/\d{2}(?:\(\w+\))?\.?[ \t]*$/gm
      );
      return [
        ...(headings?.length === r.warnings.length ? [] : [`${s.series}: headings`]),
        ...r.warnings
          .filter(
            (w) =>
              !(w.text.en ?? "").includes(`\n${w.identifier}`) ||
              w.link !== `${NGA_BASE}/${s.file}` ||
              w.authority !== s.series ||
              new Set(r.warnings.map((x) => x.key)).size !== r.warnings.length
          )
          .map((w) => w.key)
      ];
    });
    expect(wrong).toEqual([]);
  });

  test("located, or unlocated with the reason; every parsed shape spans its own text (invariant 4)", async () => {
    const reads = await Promise.all(ALL.map((s) => readWith(s, serving(s))));
    const all = reads.flatMap((r) => r.warnings);
    const bad = all.filter(
      (w) =>
        (w.geometry.length === 0 && w.unlocatedReason === undefined) ||
        w.geometry.some(
          (g) =>
            g.provenance !== "parsed" ||
            g.span.end > (w.text.en ?? "").length ||
            !/\d/.test((w.text.en ?? "").slice(g.span.start, g.span.end))
        )
    );
    expect(bad.map((w) => w.key)).toEqual([]);
    expect(reads.map((r) => r.warnings.filter((w) => w.geometry.length > 0).length)).toEqual([
      104, 23, 90, 148, 44
    ]);
    // `IN AREAS WITHIN: A. 11 MILES OF a B. 106 MILES OF b ...`: an 11 NM circle, and points
    // whose circles, over 50 NM, are named as not drawn.
    const launch = warning(reads[0] as SourceRead, "NAVAREAIV-1194-2026");
    expect([launch.geometry.map((g) => g.shape.type), launch.unlocatedReason]).toEqual([
      ["Polygon", "Point", "Point", "Point"],
      'the shapes do not show all the text states: "106 MILES OF" is a radius that is not drawn, and 2 more'
    ]);
    // `WITHIN ONE MILE OF`, a circle; the iceberg limit east of 35W; Antarctic icebergs at 108W.
    const xii = warning(reads[1] as SourceRead, "NAVAREAXII-843-2026");
    const ice = warning(reads[0] as SourceRead, "NAVAREAIV-1190-2026");
    const bergs = warning(reads[2] as SourceRead, "HYDROLANT-1279-2026");
    expect([
      xii.geometry.map((g) => g.shape.type),
      ice.geometry
        .flatMap((g) => (g.shape.type === "LineString" ? g.shape.coordinates.map((c) => c[0]) : []))
        .some((lon) => lon === -28),
      bergs.geometry.some((g) => g.shape.type === "Point" && g.shape.coordinates[0] === -108.6)
    ]).toEqual([["Polygon"], true, true]);
    // The western Aleutians, west of 180, are in NAVAREA XII.
    const aleutians = (reads[1] as SourceRead).warnings.filter((w) =>
      (w.text.en ?? "").includes("174-07.00E")
    );
    expect(aleutians.map((w) => w.geometry.length > 0)).toEqual([true, true, true]);
  });

  test("times sent, end times and cancellations by series", async () => {
    const [iv, , lant, pac] = await Promise.all(ALL.map((s) => readWith(s, serving(s))));
    const pick = (r: SourceRead | undefined, key: string) => {
      const w = warning(r as SourceRead, key);
      return [w.issued, w.validUntil, w.cancels];
    };
    expect([
      pick(iv, "NAVAREAIV-1194-2026"),
      // `041659 DEC 26.`, written without its `Z`; the bulletin in force cancels four.
      pick(lant, "HYDROLANT-2457-2026"),
      pick(pac, "HYDROPAC-1772-2026"),
      // `MSGID/GENADMIN/NGA NAVSAFETY WASHINGTON DC//` in place of the time sent.
      pick(iv, "NAVAREAIV-277-2021")
    ]).toEqual([
      ["2026-12-01T01:25:00.000Z", "2026-12-18T00:15:00.000Z", []],
      [
        "2026-12-04T16:59:00.000Z",
        undefined,
        ["HYDROLANT-2293-2026", "HYDROLANT-2361-2026", "HYDROLANT-2391-2026", "HYDROLANT-2403-2026"]
      ],
      ["2026-06-18T21:34:00.000Z", undefined, ["HYDROPAC-1586-2026"]],
      [undefined, undefined, []]
    ]);
  });

  test("a list stamped 36 h ago or more is not current, and still gives its warnings", async () => {
    const read = await readWith(NGA_NAVAREA_IV, serving(NGA_NAVAREA_IV), RECORDED_AT);
    expect([failureOf(read), read.warnings.length]).toEqual([
      "completenessMarker: the NGA NAVAREA IV list: it is in force as of 2026-12-09T14:40:00.000Z, 36 h ago or more",
      106
    ]);
    const edge = Date.UTC(2026, 11, 9, 14, 40) + 36 * 3_600_000;
    const [before, at] = await Promise.all(
      [edge - 1, edge].map((t) => readWith(NGA_NAVAREA_IV, serving(NGA_NAVAREA_IV), t))
    );
    expect([before?.outcome, at?.outcome]).toEqual(["complete", "incomplete"]);
  });

  test("the stamp has no year: it is the latest such time not after the read, with a day's slack", () => {
    const line = "NAVAREA IV IN FORCE AS OF 311200Z DEC.";
    expect(
      [Date.UTC(2027, 0, 2), Date.UTC(2026, 11, 31, 6), Date.UTC(2026, 11, 29)].map((t) =>
        new Date(stampMs(line, "NAVAREA IV", t) ?? 0).toISOString()
      )
    ).toEqual(["2026-12-31T12:00:00.000Z", "2026-12-31T12:00:00.000Z", "2025-12-31T12:00:00.000Z"]);
    expect(stampMs("HYDROPAC IN FORCE AS OF 311200Z DEC.", "NAVAREA IV", FRESH)).toBeUndefined();
  });
});

describe("NGA HYDROARC on 2026-12-22, whose first time sent is mistyped", () => {
  const LIVE = fixture("nga-msi/2026-12-22/DailyMemARC.txt");
  const READ_AT = Date.UTC(2026, 11, 22, 21, 29);

  test("`1815437Z DEC 26` starts HYDROARC 380/26, which is read with no time sent", async () => {
    const read = await readWith(NGA_HYDROARC, serving(NGA_HYDROARC, LIVE), READ_AT);
    const bulletin = warning(read, "HYDROARC-380-2026");
    // 380/26 is the bulletin in force: it numbers every other warning of the list.
    const numbered = [...(bulletin.text.en ?? "").matchAll(/\b(\d{1,4})\/(20\d{2})/g)].map(
      (m) => `HYDROARC-${m[1]}-${m[2]}`
    );
    expect([
      failureOf(read),
      read.warnings.length,
      bulletin.issued,
      bulletin.cancels,
      (bulletin.text.en ?? "").split("\n").slice(0, 2)
    ]).toEqual(["", 43, undefined, ["HYDROARC-376-2026"], ["1815437Z DEC 26", "HYDROARC 380/26."]]);
    expect(read.warnings.map((w) => w.key).filter((k) => k !== bulletin.key)).toEqual(numbered);
  });

  test("a time sent in another spacing, with `UTC` or a year of four digits is read", () => {
    const sent = (line: string) =>
      readList(LIVE.replace("151805Z DEC 26", line), "HYDROARC", READ_AT).warnings.find(
        (w) => w.number === 379
      )?.sentMs;
    const at = Date.UTC(2026, 11, 15, 18, 5);
    expect(
      ["151805Z  DEC 26", "151805 UTC DEC 26", "151805Z DEC 2026.", "151805ZDEC26"].map(sent)
    ).toEqual([at, at, at, at]);
    // Mistyped: no time is given, and none is guessed.
    expect(["15 1805Z DEC 26", "15180Z DEC 26", "151805Z DCE 26"].map(sent)).toEqual([
      undefined,
      undefined,
      undefined
    ]);
  });
});

/** A wreck with no end, sent before a gunnery area that ends and cancels: `sent` is the line
 *  before the second warning's heading, `heading` that heading. */
const WRECK = "220100Z DEC 26\nHYDROPAC 3800/26.\nSOUTH CHINA SEA.\nWRECK IN 05-00.0N 108-00.0E.";
const GUNNERY =
  "ARABIAN SEA.\n1. GUNNERY WITHIN 20 MILES OF 20-00.0N 065-00.0E.\n2. CANCEL HYDROPAC 3790/26.\n3. CANCEL THIS MSG 230100Z DEC 26.";
const listOf = (...warnings: string[]): string =>
  `HYDROPAC IN FORCE AS OF 221530Z DEC.\n\nA notice.\n\n${warnings.join("\n\n")}\n`;
const LISTED_AT = Date.UTC(2026, 11, 22, 16);

describe("NGA headings and times wrapped onto a line of their own", () => {
  test.each([
    ["2. CANCEL\nHYDROPAC 3790/26.", "a heading after CANCEL"],
    ["2. CANCEL HYDROPAC 3789/26 AND\nHYDROPAC 3790/26.", "a heading after AND"],
    ["2. CANCEL HYDROPAC 3789/26,\nHYDROPAC 3790/26.", "a heading after a comma"]
  ])("%j is text of its warning: %s", async (written) => {
    const list = listOf(
      `212300Z DEC 26\nHYDROPAC 3799/26.\n${GUNNERY.replace("2. CANCEL HYDROPAC 3790/26.", written)}`,
      WRECK
    );
    const read = await readWith(NGA_HYDROPAC, serving(NGA_HYDROPAC, list), LISTED_AT);
    const w = warning(read, "HYDROPAC-3799-2026");
    expect([failureOf(read), read.warnings.length, w.validUntil]).toEqual([
      "",
      2,
      "2026-12-23T01:00:00.000Z"
    ]);
    expect(w.text.en).toContain(written);
    expect(w.cancels.length).toBeGreaterThan(0);
  });

  test("an end time wrapped after `CANCEL THIS MSG` is its warning's end", async () => {
    const list = listOf(
      `212300Z DEC 26\nHYDROPAC 3799/26.\n${GUNNERY.replace("MSG 230100Z", "MSG\n230100Z")}`,
      WRECK
    );
    const read = await readWith(NGA_HYDROPAC, serving(NGA_HYDROPAC, list), LISTED_AT);
    expect([failureOf(read), warning(read, "HYDROPAC-3799-2026").validUntil]).toEqual([
      "",
      "2026-12-23T01:00:00.000Z"
    ]);
  });
});

describe("a warning of an NGA list that does not fit leaves the one before it as it is (invariants 1, 4, 5)", () => {
  const LAST = "200100Z DEC 26\nHYDROPAC 3798/26.\nCORAL SEA.\nBUOY ADRIFT IN 15-00.0S 150-00.0E.";
  const read = (second: string) =>
    readWith(NGA_HYDROPAC, serving(NGA_HYDROPAC, listOf(WRECK, second, LAST)), LISTED_AT + 60_000);
  // [the lines before the second warning's text, whether that warning is listed, the outcome]
  test.each([
    ["212300Z DEC 26\nHYDROPAC 3799/26.", true, "complete"],
    ["2123007Z DEC 26\nHYDROPAC 3799/26.", true, "complete"],
    ["212300Z  DEC 26\nHYDROPAC 3799/26.", true, "complete"],
    ["21 2300Z DEC 26\nHYDROPAC 3799/26.", true, "complete"],
    ["212300Z DEC 2026\nHYDROPAC 3799/26.", true, "complete"],
    ["212300 UTC DEC 26\nHYDROPAC 3799/26.", true, "complete"],
    ["212300Z DEC 26\nHYDROPAC 3799/26 (63).", true, "complete"],
    ["212300Z DEC 26\nHYDROPAC 3799/2026.", true, "complete"],
    ["HYDROPAC 3799/26.", true, "incomplete"],
    ["2123Z0 DEC 26\nHYDROPAC 3799/26.", true, "incomplete"],
    ["212300Z DEC 26\n\nHYDROPAC 3799/26.", true, "incomplete"],
    ["MSGID/GENADMIN/NGA NAVSAFETY WASHINGTON DC//\nHYDROPAC 3799/26.", true, "incomplete"],
    ["RMKS/\nHYDROPAC 3799/26.", true, "incomplete"],
    ["212300Z DEC 26\nHYDROPAC 3799 26.", false, "incomplete"],
    ["212300Z DEC 26\nHYROPAC 3799/26.", false, "incomplete"],
    ["2123007Z DEC 26\nHYDROPAC 3799 26.", false, "incomplete"],
    ["2123007Z DEC 26\nHYROPAC 3799/26.", false, "incomplete"],
    ["2123Z0 DEC 26\nHYDROPAC 3799 26.", false, "incomplete"],
    ["HYDROPAC 3799 26.", false, "incomplete"],
    ["MSGID/GENADMIN/NGA NAVSAFETY WASHINGTON DC//\nRMKS/\nHYDROPAC 3799 26.", false, "incomplete"]
  ])("%j", async (start, listed, outcome) => {
    const before = await readWith(
      NGA_HYDROPAC,
      serving(NGA_HYDROPAC, listOf(WRECK, LAST)),
      LISTED_AT
    );
    const bad = await read(`${start}\n${GUNNERY}`);
    const good = applyRead(emptyState(), before, NGA_HYDROPAC.descriptor);
    const after = applyRead(good, bad, NGA_HYDROPAC.descriptor);
    // After the end of the second warning, which the first has not taken.
    const at = LISTED_AT + 24 * 3_600_000;
    const shown = (state: typeof good, key: string) => {
      const w = projectAll(state, at).find((x) => x.key === key);
      return [w?.state, w?.text, w?.validUntil, w?.cancels, w?.geometry.map((g) => g.shape)];
    };
    const own = ["HYDROPAC-3800-2026", "HYDROPAC-3798-2026"];
    expect([bad.outcome, bad.warnings.some((w) => w.key === "HYDROPAC-3799-2026")]).toEqual([
      outcome,
      listed
    ]);
    expect(own.map((k) => shown(after, k))).toEqual(own.map((k) => shown(good, k)));
    expect(shown(after, "HYDROPAC-3800-2026")[0]).toMatchObject({ status: "inForce" });
    if (listed) {
      const w = warning(bad, "HYDROPAC-3799-2026");
      expect([w.text.en, w.geometry.length, w.cancels, w.validUntil]).toEqual([
        expect.stringContaining(GUNNERY),
        1,
        ["HYDROPAC-3790-2026"],
        "2026-12-23T01:00:00.000Z"
      ]);
    }
  });

  test("a heading in a sentence not known to be wrapped ends the text before it and is not listed", async () => {
    const bad = await read(
      `212300Z DEC 26\nHYDROPAC 3799/26.\nARABIAN SEA.\n1. THIS SUPERSEDES\nHYDROPAC 3790/26.\n${GUNNERY}`
    );
    expect([failureOf(bad), bad.warnings.map((w) => w.key)]).toEqual([
      'completenessMarker: the NGA HYDROPAC list: "HYDROPAC 3790/26." has no time or MSGID line before it',
      ["HYDROPAC-3800-2026", "HYDROPAC-3799-2026", "HYDROPAC-3798-2026"]
    ]);
    expect(warning(bad, "HYDROPAC-3799-2026").validUntil).toBeUndefined();
  });
});

describe("NGA times sent with the year before the warning's number", () => {
  const readAt = async (sent: string, number: string, nowMs: number) => {
    const day = String(new Date(nowMs).getUTCDate()).padStart(2, "0");
    const list = `HYDROPAC IN FORCE AS OF ${day}0100Z JAN.\n\n${sent}\nHYDROPAC ${number}.\nSOUTH CHINA SEA.\nBUOY ADRIFT IN 05-00.0N 108-00.0E.\nCANCEL THIS MSG 040100Z JAN.\n`;
    const read = await readWith(NGA_HYDROPAC, serving(NGA_HYDROPAC, list), nowMs);
    const shown = projectAll(applyRead(emptyState(), read, NGA_HYDROPAC.descriptor), nowMs)[0];
    return [read.outcome, read.warnings[0]?.issued, shown?.validUntil, shown?.state.status];
  };

  test("`020100Z JAN 26` before 3/27 is 2 January 2027, and the warning has not ended", async () => {
    expect(await readAt("020100Z JAN 26", "3/27", Date.UTC(2027, 0, 2, 2))).toEqual([
      "complete",
      "2027-01-02T01:00:00.000Z",
      "2027-01-04T01:00:00.000Z",
      "inForce"
    ]);
  });

  test("a December time before the next year's number keeps its year while that December is to come", async () => {
    const sent = "312300Z DEC 26";
    expect([
      await readAt(sent, "1/27", Date.UTC(2027, 0, 1, 2)),
      // 1/27 sent in December 2026, or in December 2027 with the year mistyped.
      (await readAt(sent, "3900/27", Date.UTC(2028, 0, 1, 2)))[1],
      // The year of the number, and one after it, are read as written.
      (await readAt(sent, "3900/26", Date.UTC(2027, 0, 1, 2)))[1]
    ]).toEqual([
      ["complete", "2026-12-31T23:00:00.000Z", "2027-01-04T01:00:00.000Z", "inForce"],
      undefined,
      "2026-12-31T23:00:00.000Z"
    ]);
  });
});

describe("NGA reads that are not whole withdraw nothing (invariant 1)", () => {
  const IV = recorded(NGA_NAVAREA_IV);
  const STAMP = "NAVAREA IV IN FORCE AS OF 091440Z DEC.";
  // [case, the body or answer, the reason]
  test.each<[string, string | Response, RegExp]>([
    [
      "HTTP 503",
      new Response("busy", { status: 503 }),
      /^httpStatus: HTTP 503 from the NGA NAVAREA IV list$/
    ],
    [
      "a page in place of the list",
      "<!DOCTYPE html><html>maintenance</html>\n",
      /no "NAVAREA IV IN FORCE AS OF" stamp/
    ],
    ["no stamp", IV.replace(STAMP, ""), /no "NAVAREA IV IN FORCE AS OF" stamp/],
    [
      "a stamp only",
      `\n${STAMP}\n\nTo receive Broadcast Warning messages.\n`,
      /it holds no warning$/
    ],
    [
      "a body cut inside a line",
      IV.slice(0, IV.indexOf("TONALA LIGHT") + 8),
      /it does not end with a whole line$/
    ],
    [
      "a heading with no time sent before it",
      IV.replace("091347Z DEC 26\nNAVAREA IV 1196/26.", "NAVAREA IV 1196/26."),
      /"NAVAREA IV 1196\/26\." has no time or MSGID line before it$/
    ],
    [
      "a time sent with no heading after it",
      IV.replace("091347Z DEC 26\nNAVAREA IV 1196/26.", "091347Z DEC 26\nNAVAREA IV 1196 26."),
      /"091347Z DEC 26" has no warning heading after it$/
    ],
    [
      "a warning of another series",
      IV.replace("NAVAREA IV 1196/26.", "HYDROLANT 1196/26."),
      /it lists "HYDROLANT 1196\/26\.", of another series$/
    ],
    [
      "a warning listed twice",
      IV.replace("NAVAREA IV 1195/26.", "NAVAREA IV 1196/26."),
      /it lists a warning twice$/
    ]
  ])("%s", async (_name, body, reason) => {
    const good = await readWith(NGA_NAVAREA_IV, serving(NGA_NAVAREA_IV));
    const bad = await readWith(NGA_NAVAREA_IV, serving(NGA_NAVAREA_IV, body), FRESH + 60_000);
    expect([bad.outcome, failureOf(bad)]).toEqual(["incomplete", expect.stringMatching(reason)]);
    const inForce = (reads: SourceRead[]) =>
      projectAll(
        reads.reduce((st, r) => applyRead(st, r, NGA_NAVAREA_IV.descriptor), emptyState()),
        FRESH + 60_000
      )
        .filter((w) => w.state.status === "inForce")
        .map((w) => w.key);
    // Every warning the complete read gave is still in force; what the bad read adds is kept.
    expect(inForce([good, bad])).toEqual(expect.arrayContaining(inForce([good])));
  });

  test("a network failure, and a list that does not answer in 30 s", async () => {
    const down = await readWith(NGA_NAVAREA_IV, (async () =>
      Promise.reject(new TypeError("fetch failed"))) as typeof fetch);
    const hanging = ((_input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;
    jest.useFakeTimers();
    let slow: SourceRead;
    try {
      const pending = readWith(NGA_NAVAREA_IV, hanging);
      await jest.advanceTimersByTimeAsync(30_000);
      slow = await pending;
    } finally {
      jest.useRealTimers();
    }
    expect([failureOf(down), slow.outcome, failureOf(slow)]).toEqual([
      "network: the NGA NAVAREA IV list: fetch failed",
      "incomplete",
      expect.stringMatching(/^timeout: the NGA NAVAREA IV list /)
    ]);
  });

  test("a complete read that no longer lists a warning withdraws that one only", async () => {
    const good = await readWith(NGA_NAVAREA_IV, serving(NGA_NAVAREA_IV));
    const fewer = recorded(NGA_NAVAREA_IV).replace(
      /091347Z DEC 26\nNAVAREA IV 1196\/26\.[\s\S]*?\n\n/,
      ""
    );
    const next = await readWith(NGA_NAVAREA_IV, serving(NGA_NAVAREA_IV, fewer), FRESH + 60_000);
    let state = applyRead(emptyState(), good, NGA_NAVAREA_IV.descriptor);
    state = applyRead(state, next, NGA_NAVAREA_IV.descriptor);
    const gone = projectAll(state, FRESH + 60_000)
      .filter((w) => w.state.status !== "inForce")
      .map((w) => w.key);
    expect([next.outcome, next.warnings.length, gone]).toEqual([
      "complete",
      105,
      ["NAVAREAIV-1196-2026"]
    ]);
  });
});

describe("NGA list grammar", () => {
  const SERIES = ["NAVAREA IV", "NAVAREA XII", "HYDROLANT", "HYDROPAC", "HYDROARC"] as const;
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
  const pad = (n: number): string => String(n).padStart(2, "0");

  const warningArb = fc.record({
    number: fc.integer({ min: 1, max: 9999 }),
    yy: fc.integer({ min: 10, max: 26 }),
    sent: fc.option(
      fc.record({
        day: fc.integer({ min: 1, max: 28 }),
        hour: fc.integer({ min: 0, max: 23 }),
        minute: fc.integer({ min: 0, max: 59 }),
        month: fc.integer({ min: 1, max: 12 }),
        zulu: fc.boolean(),
        stop: fc.boolean()
      }),
      { nil: undefined }
    ),
    subregion: fc.option(fc.constantFrom("(26)", "(GEN)", "(4)"), { nil: "" }),
    stop: fc.boolean(),
    lines: fc.array(
      fc.constantFrom(
        "NORTH ATLANTIC.",
        "1. DERELICT VESSEL IN 11-21.82N 071-56.57W.",
        "CANCEL THIS MSG 180015Z DEC 26.",
        "   WIDE BERTH REQUESTED.",
        ""
      ),
      { maxLength: 5 }
    )
  });

  test("property: each warning written, with or without a blank line between, reads back once with its time and text", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SERIES),
        fc.uniqueArray(warningArb, {
          selector: (w) => `${w.number}/${w.yy}`,
          minLength: 1,
          maxLength: 8
        }),
        fc.boolean(),
        (series, warnings, blank) => {
          const blocks = warnings.map((w) => {
            const start =
              w.sent === undefined
                ? "MSGID/GENADMIN/NGA NAVSAFETY WASHINGTON DC//\nRMKS/"
                : `${pad(w.sent.day)}${pad(w.sent.hour)}${pad(w.sent.minute)}${w.sent.zulu ? "Z" : ""} ${MONTHS[w.sent.month - 1]} ${w.yy}${w.sent.stop ? "." : ""}`;
            const heading = `${series} ${w.number}/${w.yy}${w.subregion}${w.stop ? "." : ""}`;
            return [start, heading, ...w.lines.filter((l) => l !== "" || blank), "LAST LINE."].join(
              "\n"
            );
          });
          const body = `\n${series} IN FORCE AS OF 091440Z DEC.\n\nTo receive Broadcast Warning messages.\n\n${blocks.join(blank ? "\n\n" : "\n")}\n`;
          const list = readList(body, series, FRESH);
          const expected = warnings.map((w, i) => ({
            number: w.number,
            yy: String(w.yy),
            sentMs:
              w.sent === undefined
                ? undefined
                : Date.UTC(2000 + w.yy, w.sent.month - 1, w.sent.day, w.sent.hour, w.sent.minute),
            text: (blocks[i] ?? "").trim()
          }));
          expect([
            list.problem,
            list.warnings.map((w) => ({
              number: w.number,
              yy: w.yy,
              sentMs: w.sentMs,
              text: w.text
            }))
          ]).toEqual([undefined, expected]);
        }
      ),
      { numRuns: 300 }
    );
  });

  test("a warning that does not map is named, and the others are kept", () => {
    expect(
      mapListed(NGA_NAVAREA_IV, { series: "NAVAREA IV", number: 0, yy: "26", text: "x" }, FRESH)
    ).toBe('"NAVAREA IV 0/26" is no warning number');
  });

  test("a list is read in time linear in its length", async () => {
    const list = (n: number): string =>
      `NAVAREA IV IN FORCE AS OF 091440Z DEC.\n\n${Array.from(
        { length: n },
        (_, i) =>
          `091347Z DEC 26\nNAVAREA IV ${(i % 9999) + 1}/${10 + Math.floor(i / 9999)}.\nNORTH ATLANTIC.\n1. DERELICT VESSEL IN 11-21.82N 071-56.57W.`
      ).join("\n\n")}\n`;
    const lists = new Map([1000, 4000].map((n) => [n, list(n)]));
    const g = await growth(
      async (n) => readList(lists.get(n) ?? "", "NAVAREA IV", FRESH),
      1000,
      4000
    );
    expect(g).toBeLessThan(8);
  });

  test("a line of a time and a long run of spaces is read in time linear in its length", async () => {
    // Before: 1 s for 32 000 spaces, four times as long for each doubling.
    const line = (n: number): string =>
      `151805${" ".repeat(n)}!\nNAVAREA IV 1/26${" ".repeat(n)}!\n`;
    const g = await growth(async (n) => readList(line(n), "NAVAREA IV", FRESH), 8000, 32000);
    expect(g).toBeLessThan(8);
  });
});
