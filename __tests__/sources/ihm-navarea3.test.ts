import fc from "fast-check";
import { shapePositions, type Position } from "../../src/foundation/geometry";
import { warningKey, type WarningKey } from "../../src/foundation/key";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import {
  IHM_NAVAREA_III,
  IHM_NAVAREA_III_URL,
  ihmNavarea3,
  readBulletin,
  readNavareaCancels,
  STALE_AFTER_MS
} from "../../src/sources/ihm-navarea3";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { readPositions } from "../../src/text/position";
import { context, fixture } from "../helpers/make";

/** Against the file read on 2026-12-12 11:07 UTC, recorded in fixtures/ihm-navarea-iii/. */

const READ_AT = Date.UTC(2026, 11, 12, 11, 7, 50);
const FILE = fixture("ihm-navarea-iii/2026-12-12/Index_navareas_eng.xml");
/** `Index_Navareas_eng.xml`, capital N, read the same day: dated 30/01/2026. */
const STALE = fixture("ihm-navarea-iii/2026-12-12/stale-Index_Navareas_eng.xml");
/** The bulletin 0186/26 states the list in force on 08 DEC 26 AT 0600 UTC. */
const BULLETIN_AT = Date.UTC(2026, 11, 8, 6, 0);

const NUMBERS = [
  "186/26",
  "179/26",
  "178/26",
  "175/26",
  "171/26",
  "170/26",
  "169/26",
  "160/26",
  "137/26",
  "132/26",
  "36/26",
  "113/24",
  "34/24",
  "124/22",
  "92/22"
];

function keyOf(number: number, year: number): WarningKey {
  const key = warningKey({ authority: "NAVAREA III", number, year });
  if (key === undefined) {
    throw new Error(`no key for ${number}/${year}`);
  }
  return key;
}

function answering(body: string | (() => Promise<Response>), urls: string[] = []): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    urls.push(String(input));
    return typeof body === "string" ? new Response(body) : body();
  }) as typeof fetch;
}

async function readFile(
  body: string | (() => Promise<Response>),
  nowMs = READ_AT
): Promise<SourceRead> {
  return ihmNavarea3.read(context(answering(body), nowMs));
}

function warning(read: SourceRead, number: string): WarningObservation {
  const found = read.warnings.find((w) => w.identifier === `NAVAREA III ${number}`);
  if (found === undefined) {
    throw new Error(`${number} not in the read`);
  }
  return found;
}

/** The file without the `<navarea>` of `id`. */
function without(xml: string, id: string): string {
  return xml.replace(new RegExp(`<navarea id_nav='${id}'[\\s\\S]*?</navarea>\\n?`), "");
}

/** The file with `item` added as the last `<navarea>`. */
function adding(xml: string, item: string): string {
  return xml.replace("</relacion>", `${item}\n</relacion>`);
}

function failureOf(read: SourceRead): [string, string] {
  return read.outcome === "complete" ? ["complete", ""] : [read.failure.kind, read.failure.detail];
}

describe("IHM NAVAREA III on the recorded file", () => {
  test("reads the lowercase file, one request, with its attribution and licence", async () => {
    const urls: string[] = [];
    await ihmNavarea3.read(context(answering(FILE, urls), READ_AT));
    expect(urls).toEqual(["https://armada.defensa.gob.es/ihm/XML/Index_navareas_eng.xml"]);
    expect(IHM_NAVAREA_III_URL).toContain("/Index_navareas_eng.xml");
    expect([
      IHM_NAVAREA_III.id,
      IHM_NAVAREA_III.attribution,
      IHM_NAVAREA_III.licence,
      IHM_NAVAREA_III.licenceUrl
    ]).toEqual([
      "ihm-navarea-iii",
      "Instituto Hidrográfico de la Marina (IHM), Spain, NAVAREA III coordinator",
      "terms not stated by the service; the Armada's legal notice reserves all intellectual property rights and does not address reuse",
      "https://armada.defensa.gob.es/ArmadaPortal/page/Portal/ArmadaEspannola/iniciolegal/prefLang-es/"
    ]);
  });

  test("is complete with the 15 warnings its bulletin lists, each with text, identifier and link", async () => {
    const read = await readFile(FILE);
    expect([read.outcome, read.at, read.warnings.length]).toEqual(["complete", toIso(READ_AT), 15]);
    expect(read.warnings.map((w) => w.identifier)).toEqual(
      NUMBERS.map((n) => `NAVAREA III ${n.padStart(7, "0")}`)
    );
    const flawed = read.warnings.filter(
      (w) =>
        w.authority !== "NAVAREA III" ||
        w.kind !== "navarea" ||
        w.link !== IHM_NAVAREA_III_URL ||
        (w.text.en ?? "").length < 40 ||
        w.text.en?.includes("<br") === true ||
        w.area === undefined
    );
    expect(flawed).toEqual([]);
    expect(warning(read, "0179/26")).toMatchObject({
      key: keyOf(179, 2026),
      issued: "2026-11-20T00:00:00.000Z",
      area: "BLACK SEA"
    });
    expect(warning(read, "0179/26").text.en?.split("\n").slice(0, 3)).toEqual([
      "YILDIRIM PLATFORM",
      "1. DRILLING OPERATIONS, BY YILDIRIM (IMO 9705469. MMSI 271053959), ALTAN, KORKUT, MURUVVET ILHAN, MIHRIMAH, OSMAN BEY, ORHAN BEY, ERTUGRUL BEY, AYBUKE, SANCAR, PSV YESILKOY, PSV FLORYA, MENDERES, ZORLU AND POLATKAN BETWEEN 23 NOV 26 - 12 JAN 27 IN AREA BOUNDED BY:",
      "42 43.22 N - 030 22.78 E"
    ]);
  });

  test("each warning is located from its text, or unlocated with the reason", async () => {
    const read = await readFile(FILE);
    const outcome = read.warnings.map((w) => {
      const types = [...new Set(w.geometry.map((g) => g.shape.type))].join(",");
      return [w.identifier.slice(12), types, w.geometry.length, w.unlocatedReason ?? ""];
    });
    expect(outcome).toEqual([
      ["0186/26", "", 0, "the text gives no position"],
      [
        "0179/26",
        "Polygon",
        1,
        'the shapes do not show all the text states: "10 NM. WIDE BERTH" is a distance to keep clear, which is not drawn'
      ],
      [
        "0178/26",
        "Polygon",
        1,
        'the shapes do not show all the text states: "SAFETY DISTANCE OF 8 NM" is a distance to keep clear, which is not drawn, and 1 more'
      ],
      ["0175/26", "", 0, "the text gives no position"],
      [
        "0171/26",
        "LineString",
        1,
        'the shapes do not show all the text states: "2 MN OF BERTH" is a distance to keep clear, which is not drawn'
      ],
      [
        "0170/26",
        "Polygon",
        1,
        'the shapes do not show all the text states: "10 MN RECEIPT" is a distance to keep clear, which is not drawn'
      ],
      ["0169/26", "LineString", 2, ""],
      [
        "0160/26",
        "Polygon",
        1,
        'the shapes do not show all the text states: "10 MN RECEIPT" is a distance to keep clear, which is not drawn'
      ],
      [
        "0137/26",
        "Point",
        1,
        'part of the text was not read as a position: "2" is text next to a position that was not read as one; the shapes do not show all the text states: "SAFE DISTANCE OF 500 METERS" is a distance to keep clear, which is not drawn'
      ],
      [
        "0132/26",
        "Polygon",
        1,
        'the shapes do not show all the text states: "10 MN BERTH" is a distance to keep clear, which is not drawn'
      ],
      ["0036/26", "", 0, "the text gives no position"],
      ["0113/24", "", 0, "the text gives no position"],
      [
        "0034/24",
        "Point,Polygon",
        41,
        'part of the text was not read as a position: "2.2.3" is text next to a position that was not read as one, and 3 more; the shapes do not show all the text states: "WIDTH OF THE DOUBLE TRACK IS 3 NM" is a width that is not drawn, and 6 more'
      ],
      [
        "0124/22",
        "LineString",
        1,
        'the shapes do not show all the text states: "TO NORTHERN OF LINE" is the sea on one side of a line, which is not drawn'
      ],
      [
        "0092/22",
        "Polygon",
        7,
        'the shapes do not show all the text states: "AND COASTLINE" is a coast that bounds the area, which is not drawn, and 3 more'
      ]
    ]);
  });

  test("no position without the span of text it was read from", async () => {
    const read = await readFile(FILE);
    const same = (a: Position, b: Position): boolean => a[0] === b[0] && a[1] === b[1];
    const mismatched: string[] = [];
    let shapes = 0;
    for (const w of read.warnings) {
      for (const g of w.geometry) {
        shapes += 1;
        if (g.provenance !== "parsed") {
          mismatched.push(`${w.key}: not parsed`);
          continue;
        }
        const spanText = (w.text[g.span.lang] ?? "").slice(g.span.start, g.span.end);
        const readBack = readPositions(spanText).positions.map((p) => p.position);
        const positions = shapePositions(g.shape);
        const corners =
          g.shape.type === "Polygon" ? positions.slice(0, positions.length - 1) : positions;
        const agrees =
          readBack.length === corners.length &&
          readBack.every((p, i) => same(p, corners[i] ?? [NaN, NaN]));
        if (!agrees) {
          mismatched.push(`${w.key}: ${JSON.stringify(spanText)}`);
        }
      }
    }
    expect(mismatched).toEqual([]);
    expect(shapes).toBe(58);
  });

  test("end times and cancellations from the text; an end not read leaves the warning open", async () => {
    const read = await readFile(FILE);
    const ends = read.warnings.map((w) => [w.identifier.slice(12), w.validUntil ?? "", w.cancels]);
    expect(ends).toEqual([
      ["0186/26", "2026-12-14T23:59:00.000Z", []],
      ["0179/26", "2027-01-12T20:59:00.000Z", []],
      ["0178/26", "2027-01-07T22:00:00.000Z", []],
      ["0175/26", "", [keyOf(122, 2022)]],
      ["0171/26", "2027-03-06T22:00:00.000Z", []],
      // `282059 JAN 27` has no zone: it is read at UTC-12, so it never ends the warning early.
      ["0170/26", "2027-01-29T08:59:00.000Z", [keyOf(122, 2026)]],
      ["0169/26", "", []],
      ["0160/26", "2027-01-03T20:59:00.000Z", [keyOf(128, 2026)]],
      ["0137/26", "", []],
      // `CANCEL THIS PARAGRAPH 232359 UTC MAR 27` ends a paragraph, not the warning.
      ["0132/26", "", [keyOf(105, 2026)]],
      ["0036/26", "", []],
      ["0113/24", "", [keyOf(94, 2024)]],
      ["0034/24", "", [keyOf(23, 2023)]],
      ["0124/22", "", [keyOf(119, 2022)]],
      ["0092/22", "", []]
    ]);
  });
});

describe("IHM NAVAREA III completeness", () => {
  test("the capital-N file of 30/01/2026 is not complete when read on 2026-12-12", async () => {
    const read = await readFile(STALE);
    expect(failureOf(read)).toEqual([
      "completenessMarker",
      "the NAVAREA III file: the file is dated 30/01/2026, 316 days before the read"
    ]);
    // A stale file withdraws nothing and adds nothing: it could bring back warnings a later
    // file had ended. A current file with a stale bulletin still adds its warnings (below).
    expect(read.warnings.length).toBe(0);
    // Read on its own date it was complete: its bulletin lists 0011/26 and cancels it itself.
    const then = await readFile(STALE, Date.UTC(2026, 0, 30, 12));
    expect([then.outcome, then.warnings.length]).toEqual(["complete", 12]);
  });

  test("a bulletin older than two weeks is not complete; the limit is STALE_AFTER_MS", async () => {
    expect(STALE_AFTER_MS).toBe(14 * 86_400_000);
    const atLimit = await readFile(FILE, BULLETIN_AT + STALE_AFTER_MS);
    const past = await readFile(FILE, BULLETIN_AT + STALE_AFTER_MS + 60_000);
    expect([failureOf(atLimit), failureOf(past)]).toEqual([
      ["complete", ""],
      [
        "completenessMarker",
        "the NAVAREA III file: the in-force bulletin is of 2026-12-08T06:00:00.000Z, 14 days before the read"
      ]
    ]);
    // A current file whose bulletin is late still adds its warnings.
    expect(past.warnings.length).toBe(15);
    const oldFile = FILE.replace("fecha='11/12/2026'", "fecha='27/11/2026'");
    const old = await readFile(oldFile);
    expect([failureOf(old), old.warnings.length]).toEqual([
      [
        "completenessMarker",
        "the NAVAREA III file: the file is dated 27/11/2026, 15 days before the read"
      ],
      0
    ]);
  });

  test("a warning the bulletin lists and the file lacks makes the read incomplete", async () => {
    const read = await readFile(without(FILE, "0178"));
    expect(failureOf(read)).toEqual([
      "completenessMarker",
      "the NAVAREA III file: the in-force bulletin lists NAVAREA III 0178/26, which the file does not hold"
    ]);
    expect(read.warnings.length).toBe(14);
    const two = await readFile(without(without(FILE, "0092"), "0036"));
    expect(failureOf(two)[1]).toBe(
      "the NAVAREA III file: the in-force bulletin lists NAVAREA III 0092/22 and 1 more, which the file does not hold"
    );
  });

  test("a warning issued after the bulletin, or one that cancels a listed warning, is expected", async () => {
    const later = adding(
      FILE,
      "<navarea id_nav='0187' fecha_emi='2026-12-11' asunto='BUOY ADRIFT' loca='AEGEAN SEA' >\n" +
        "<![CDATA[1. BUOY ADRIFT VICINITY 38-10.0N 025-20.0E.<br />2. CANCEL NAVAREA III 0178/26.<br />]]>\n</navarea>"
    );
    const read = await readFile(without(later, "0178"));
    expect([read.outcome, read.warnings.length]).toEqual(["complete", 15]);
    expect(warning(read, "0187/26").cancels).toEqual([keyOf(178, 2026)]);
  });

  test("a file with no bulletin, or a bulletin that does not read, is incomplete", async () => {
    const noBulletin = without(FILE, "0186");
    const badHead = FILE.replace(
      "IN FORCE ON 08 DEC 26 AT 0600 UTC",
      "IN FORCE ON 08 DEX 26 AT 0600 UTC"
    );
    const badList = FILE.replace("2024:0034, 0113", "2024:0034, O113");
    const emptyYear = FILE.replace("2024:0034, 0113", "2024:");
    // A wrapped line parted from its year by other text: its numbers would go unchecked.
    const parted = FILE.replace("0132, 0137, ", "0132,<br />SEE BELOW<br />0137, ");
    const details = await Promise.all(
      [noBulletin, badHead, badList, emptyYear, parted].map(async (f) =>
        failureOf(await readFile(f))
      )
    );
    expect(details).toEqual([
      ["completenessMarker", "the NAVAREA III file: the file holds no in-force bulletin"],
      [
        "completenessMarker",
        'the NAVAREA III file: NAVAREA III 0186/26: the bulletin\'s heading "NAVAREA III IN FORCE ON 08 DEX 26 AT 0600 UTC" does not read as a time'
      ],
      [
        "completenessMarker",
        'the NAVAREA III file: NAVAREA III 0186/26: the bulletin\'s line "2024:0034, O113" does not read as a list of numbers'
      ],
      [
        "completenessMarker",
        'the NAVAREA III file: NAVAREA III 0186/26: the bulletin\'s line "2024:" does not read as a list of numbers'
      ],
      [
        "completenessMarker",
        'the NAVAREA III file: NAVAREA III 0186/26: the bulletin\'s line "0137, 0160, 0169, 0170, 0171, 0175, 0178, 0179, 0186." does not read as a list of numbers'
      ]
    ]);
  });

  test("an HTTP error, a cut or garbled body, or another root is incomplete with no warnings", async () => {
    const cases: [string | (() => Promise<Response>), [string, string]][] = [
      [
        () => Promise.resolve(new Response("busy", { status: 503 })),
        ["httpStatus", "HTTP 503 from the NAVAREA III file"]
      ],
      [
        FILE.slice(0, Math.floor(FILE.length / 2)),
        ["parse", "the NAVAREA III file: unclosed CDATA at offset 6572"]
      ],
      [
        '<!DOCTYPE r [<!ENTITY a "a">]><relacion>&a;</relacion>',
        ["parse", "the NAVAREA III file: a document type or declaration is not read at offset 0"]
      ],
      [
        "<html><body>Mantenimiento</body></html>",
        ["parse", "the NAVAREA III file: the root is <html>, not <relacion>"]
      ],
      ["", ["parse", "the NAVAREA III file: no root element at offset 0"]]
    ];
    const reads = await Promise.all(cases.map(async ([body]) => readFile(body)));
    expect(reads.map((r) => [...failureOf(r), r.warnings.length])).toEqual(
      cases.map(([, f]) => [...f, 0])
    );
  });

  test("an item that is not understood makes the read incomplete and keeps the others", async () => {
    const item = (attrs: string, body = "<![CDATA[TEXT]]>"): string =>
      `<navarea ${attrs} asunto='X' loca='Y' >${body}</navarea>`;
    const cases: [string, string][] = [
      [
        item("fecha_emi='2026-12-11'"),
        'navarea "" of "2026-12-11" has no number and date that read'
      ],
      [
        item("id_nav='0190' fecha_emi='11/12/2026'"),
        'navarea "0190" of "11/12/2026" has no number and date that read'
      ],
      [
        item("id_nav='0000' fecha_emi='2026-12-11'"),
        'navarea "0000" of "2026-12-11" is no warning number'
      ],
      [item("id_nav='0190' fecha_emi='2026-12-11'", ""), "NAVAREA III 0190/26 has no text"],
      [item("id_nav='0179' fecha_emi='2026-11-20'"), "NAVAREA III 0179/26 is in the file twice"],
      [
        item("id_nav='0190' fecha_emi='2026-12-11'", "<![CDATA[TEXT]]><b>X</b>"),
        "navarea 0190 holds markup outside its text"
      ],
      ["<aviso id='1'/>", "an element <aviso> in the list"],
      [
        `<ultimo navarea='0190'>${item("id_nav='0190' fecha_emi='2026-12-11'")}</ultimo>`,
        "an element <ultimo> that holds more than its attributes"
      ],
      [
        "<ultimo navarea='0190'>0190</ultimo>",
        "an element <ultimo> that holds more than its attributes"
      ]
    ];
    const reads = await Promise.all(cases.map(async ([extra]) => readFile(adding(FILE, extra))));
    expect(reads.map((r) => [...failureOf(r), r.warnings.length >= 15])).toEqual(
      cases.map(([, why]) => [
        "unmappedItems",
        `the NAVAREA III file: 1 items not understood, first: ${why}`,
        true
      ])
    );
    // An item with markup in its text is not published short: its text is not all read.
    expect(reads.some((r) => r.warnings.some((w) => w.identifier === "NAVAREA III 0190/26"))).toBe(
      false
    );
  });

  test("the hyphenated `CANCEL NAVAREA III 0123-25` of 0146/25 is read", async () => {
    const read = await readFile(STALE, Date.UTC(2026, 0, 30, 12));
    // Before: 0146/25 cancelled nothing, as the pattern took `/` only.
    expect(warning(read, "0146/25").cancels).toEqual([keyOf(123, 2025)]);
  });

  test("property: a file without any of the listed warnings withdraws nothing", async () => {
    const ids = [...FILE.matchAll(/<navarea id_nav='(\d{4})'/g)].map((m) => m[1] ?? "");
    const first = await readFile(FILE);
    const held = applyRead(emptyState(), first, IHM_NAVAREA_III);
    const failures: string[] = [];
    await fc.assert(
      fc.asyncProperty(fc.subarray(ids, { minLength: 1 }), async (gone) => {
        const body = gone.reduce((xml, id) => without(xml, id), FILE);
        const read = await readFile(body);
        const after = applyRead(held, read, IHM_NAVAREA_III);
        const inForce = projectAll(after, READ_AT + 60_000).filter(
          (w) => w.state.status === "inForce"
        ).length;
        if (
          read.outcome !== "incomplete" ||
          read.warnings.length !== 15 - gone.length ||
          inForce !== 15
        ) {
          failures.push(`${gone.join(",")}: ${read.outcome}, ${inForce} in force`);
        }
      })
    );
    expect(failures).toEqual([]);
  });
});

describe("IHM NAVAREA III grammars", () => {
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
  const two = (n: number): string => String(n).padStart(2, "0");

  test("property: a bulletin written in each form reads back as its time and numbers", () => {
    const listArb = fc.uniqueArray(
      fc.record({
        year: fc.integer({ min: 2000, max: 2099 }),
        numbers: fc.uniqueArray(fc.integer({ min: 1, max: 9999 }), { minLength: 1, maxLength: 12 })
      }),
      { minLength: 1, maxLength: 5, selector: (r) => r.year }
    );
    const formArb = fc.record({
      colon: fc.constantFrom(":", ": "),
      comma: fc.constantFrom(", ", ","),
      wrap: fc.integer({ min: 1, max: 13 }),
      stop: fc.constantFrom("", "."),
      headStop: fc.constantFrom("", ".")
    });
    const timeArb = fc.record({
      year: fc.integer({ min: 2000, max: 2099 }),
      month: fc.integer({ min: 1, max: 12 }),
      day: fc.integer({ min: 1, max: 28 }),
      hour: fc.integer({ min: 0, max: 23 }),
      minute: fc.integer({ min: 0, max: 59 })
    });
    const wrong: string[] = [];
    fc.assert(
      fc.property(listArb, formArb, timeArb, (list, form, t) => {
        const lines = list.flatMap(({ year, numbers }, i) => {
          const written = numbers.map((n) => String(n).padStart(4, "0"));
          const out: string[] = [];
          for (let at = 0; at < written.length; at += form.wrap) {
            const chunk = written.slice(at, at + form.wrap).join(form.comma);
            const more = at + form.wrap < written.length ? "," : "";
            out.push(at === 0 ? `${year}${form.colon}${chunk}${more}` : `${chunk}${more}`);
          }
          if (i === list.length - 1) {
            out[out.length - 1] += form.stop;
          }
          return out;
        });
        const head = `NAVAREA III IN FORCE ON ${two(t.day)} ${MONTHS[t.month - 1] ?? ""} ${two(t.year % 100)} AT ${two(t.hour)}${two(t.minute)} UTC${form.headStop}`;
        const body = [head, ...lines, "1.- ONLY THOSE LESS THAN 42 DAYS OLD ARE TRANSMITTED."].join(
          "\n"
        );
        const read = readBulletin(body);
        const expected = list.flatMap(({ year, numbers }) => numbers.map((n) => keyOf(n, year)));
        const at = new Date(0);
        at.setUTCFullYear(t.year, t.month - 1, t.day);
        at.setUTCHours(t.hour, t.minute, 0, 0);
        if (
          typeof read !== "object" ||
          read.inForceMs !== at.getTime() ||
          JSON.stringify(read.listed) !== JSON.stringify(expected)
        ) {
          wrong.push(body);
        }
      })
    );
    expect(wrong).toEqual([]);
  });

  test("property: a cancellation names the warnings it cites, never the warning itself", () => {
    const wrong: string[] = [];
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.record({
            number: fc.integer({ min: 1, max: 9999 }),
            year: fc.integer({ min: 2000, max: 2099 })
          }),
          { minLength: 1, maxLength: 4, selector: (c) => `${c.number}/${c.year}` }
        ),
        fc.constantFrom(", ", " AND ", " & "),
        fc.boolean(),
        fc.constantFrom("/", "-"),
        (cited, joint, fourDigits, mark) => {
          const own = keyOf(9999, 2100);
          const written = cited
            .map(
              (c) =>
                `${String(c.number).padStart(4, "0")}${mark}${fourDigits ? c.year : two(c.year % 100)}`
            )
            .join(joint);
          const text = `1. TEXT.\n2.- Cancel navarea III ${written} AND THIS PARAGRAPH.`;
          const keys = readNavareaCancels(text, own);
          const expected = cited.map((c) => keyOf(c.number, c.year));
          if (JSON.stringify(keys) !== JSON.stringify(expected)) {
            wrong.push(text);
          }
        }
      )
    );
    expect(wrong).toEqual([]);
    const self = keyOf(186, 2026);
    expect(readNavareaCancels("CANCEL NAVAREA III 0186/26 AND 0185/26", self)).toEqual([
      keyOf(185, 2026)
    ]);
  });
});
