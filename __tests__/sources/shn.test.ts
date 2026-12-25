import fc from "fast-check";
import { shapePositions, type Position } from "../../src/foundation/geometry";
import type { SourceRead, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import type { SourceAdapter } from "../../src/sources/adapter";
import {
  argentineDateMs,
  SHN_COASTAL,
  SHN_NAVAREA_VI,
  shnCoastal,
  shnNavareaVi
} from "../../src/sources/shn";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { plainText } from "../../src/text/plain";
import { readPositions } from "../../src/text/position";
import { growth } from "../helpers/growth";
import { context, fixture } from "../helpers/make";

/** Against the pages read on 2026-12-12 11:07 UTC, recorded in fixtures/shn-navarea-vi/ and fixtures/shn-coastal/. */

const READ_AT = Date.UTC(2026, 11, 12, 11, 7, 49);
const NAVAREA = fixture("shn-navarea-vi/2026-12-12/RadioavisosNauticos-op8.html");
const COASTAL = fixture("shn-coastal/2026-12-12/RadioavisosNauticos-op9.html");

function answering(body: string | (() => Promise<Response>), urls: string[] = []): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    urls.push(String(input));
    return typeof body === "string" ? new Response(body) : body();
  }) as typeof fetch;
}

async function readPage(
  adapter: SourceAdapter,
  body: string | (() => Promise<Response>),
  nowMs = READ_AT
): Promise<SourceRead> {
  return adapter.read(context(answering(body), nowMs));
}

function warning(read: SourceRead, key: string): WarningObservation {
  const found = read.warnings.find((w) => w.key === key);
  if (found === undefined) {
    throw new Error(`${key} not in the read`);
  }
  return found;
}

/** The page without the item headed `header` in the list that starts at `stamp`. */
function withoutItem(page: string, stamp: string, header: string): string {
  const at = page.indexOf(`<H2>${header}`, page.indexOf(stamp));
  const next = page.indexOf("<H2>", at + 4);
  const end = next < 0 ? page.indexOf("</pre>", at) : next;
  return page.slice(0, at) + page.slice(end);
}

/** The item headed `header` in the list that starts at `stamp`, as the page writes it. */
function itemOf(page: string, stamp: string, header: string): string {
  const at = page.indexOf(`<H2>${header}`, page.indexOf(stamp));
  const next = page.indexOf("<H2>", at + 4);
  const pre = page.indexOf("</pre>", at);
  return page.slice(at, next < 0 || pre < next ? pre : next);
}

/** A page of the recorded form with `items` as [heading, English text, Spanish text]. */
function page(items: readonly (readonly [string, string, string])[], stamp = "12/12/2026"): string {
  const list = (lang: 1 | 2): string =>
    items.map((item) => `\r\n<H2>${item[0]}</H2>${item[lang]}<br>\r\n`).join("");
  return [
    "<!DOCTYPE html><html><body>",
    `<p class="lead">Updated on: ${stamp}</p>\r\n<BR>\r\n<pre class="texto_radioaviso">${list(1)}</pre>`,
    `<p class="lead">Actualizado: ${stamp}</P>\r\n<BR>\r\n<pre class="texto_radioaviso">${list(2)}</pre>`,
    "</body>\r\n</html>\r\n"
  ].join("\r\n");
}

const same = (a: Position, b: Position): boolean =>
  Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;

describe("SHN Argentina adapters on the recorded pages", () => {
  test("read their own pages, with attribution and the terms the site states", async () => {
    expect([SHN_NAVAREA_VI, SHN_COASTAL].map((d) => [d.id, d.attribution, d.licence])).toEqual([
      [
        "shn-navarea-vi",
        "Servicio de Hidrografía Naval (SHN), Argentina",
        "terms not stated by the service; the site footer reads © Servicio de Hidrografía Naval, all rights reserved"
      ],
      [
        "shn-coastal",
        "Servicio de Hidrografía Naval (SHN), Argentina",
        "terms not stated by the service; the site footer reads © Servicio de Hidrografía Naval, all rights reserved"
      ]
    ]);
    const urls: string[] = [];
    await shnNavareaVi.read(context(answering(NAVAREA, urls), READ_AT));
    await shnCoastal.read(context(answering(COASTAL, urls), READ_AT));
    expect(urls).toEqual([
      "https://www.hidro.gov.ar/nautica/RadioavisosNauticos.asp?op=8",
      "https://www.hidro.gov.ar/nautica/RadioavisosNauticos.asp?op=9"
    ]);
  });

  test("complete reads of 3 NAVAREA VI and 21 coastal warnings, each with both texts, its identifier and link", async () => {
    const navarea = await readPage(shnNavareaVi, NAVAREA);
    const coastal = await readPage(shnCoastal, COASTAL);
    expect([navarea.outcome, navarea.at, navarea.warnings.length]).toEqual([
      "complete",
      toIso(READ_AT),
      3
    ]);
    expect([coastal.outcome, coastal.warnings.length]).toEqual(["complete", 21]);
    expect(navarea.warnings.map((w) => [w.key, w.identifier, w.kind, w.area])).toEqual([
      ["NAVAREAVI-425-2026", "NAVAREA - 0425-2026", "navarea", "NAVAREA VI"],
      ["NAVAREAVI-424-2026", "NAVAREA - 0424-2026", "navarea", "NAVAREA VI"],
      ["NAVAREAVI-391-2026", "NAVAREA - 0391-2026", "navarea", "NAVAREA VI"]
    ]);
    expect(coastal.warnings.map((w) => w.key)).toEqual([
      "SHNCOSTERO-M-22-2026",
      "SHNCOSTERO-M-20-2026",
      "SHNCOSTERO-N-19-2026",
      "SHNCOSTERO-N-18-2026",
      "SHNCOSTERO-N-13-2026",
      "SHNCOSTERO-O-64-2026",
      "SHNCOSTERO-O-61-2026",
      "SHNCOSTERO-P-146-2026",
      "SHNCOSTERO-P-130-2026",
      "SHNCOSTERO-P-126-2026",
      "SHNCOSTERO-P-113-2026",
      "SHNCOSTERO-P-96-2026",
      "SHNCOSTERO-P-83-2026",
      "SHNCOSTERO-P-57-2026",
      "SHNCOSTERO-P-36-2026",
      "SHNCOSTERO-P-14-2026",
      "SHNCOSTERO-Q-172-2026",
      "SHNCOSTERO-Q-166-2026",
      "SHNCOSTERO-R-234-2026",
      "SHNCOSTERO-R-214-2026",
      "SHNCOSTERO-R-183-2026"
    ]);
    const all = [...navarea.warnings, ...coastal.warnings];
    const lacking = all.filter(
      (w) =>
        !(w.text.en ?? "").includes("\n") ||
        !(w.text.es ?? "").includes("\n") ||
        w.identifier === "" ||
        !w.link.startsWith("https://www.hidro.gov.ar/nautica/RadioavisosNauticos.asp?op=") ||
        w.cancels.length !== 0 ||
        w.validUntil !== undefined
    );
    expect(lacking.map((w) => w.key)).toEqual([]);
  });

  test("texts as the page gives them, the heading's date as the Argentine day it was issued", async () => {
    const read = await readPage(shnCoastal, COASTAL);
    const toba = warning(read, "SHNCOSTERO-M-20-2026");
    expect(toba.text.en).toBe(
      "PROVINCIA DE TIERRA DEL FUEGO\nISLA DE LOS ESTADOS\nCHARTS H-418 AR304180\n\n" +
        "TUGBOAT WRECKS\n\nTUGBOAT A.R.A TOBA SUNKEN 120 M. DEEP \n54-24.13 S 064-29.47 W."
    );
    expect(toba.text.es?.startsWith("PROVINCIA DE TIERRA DEL FUEGO\nISLA DE LOS ESTADOS")).toBe(
      true
    );
    expect([toba.issued, toba.locality, toba.area, toba.authority]).toEqual([
      "2026-10-17T03:00:00.000Z",
      "PROVINCIA DE TIERRA DEL FUEGO",
      "COSTERO M",
      "SHN COSTERO"
    ]);
    // Characters other than ASCII come through as UTF-8.
    expect(warning(read, "SHNCOSTERO-P-57-2026").locality).toBe("GOLFO SAN MATÍAS");
  });

  test("a southern and western position reads south and west", async () => {
    const read = await readPage(shnCoastal, COASTAL);
    // `54-24.13 S 064-29.47 W.`
    expect(
      warning(read, "SHNCOSTERO-M-20-2026").geometry.map((g) => shapePositions(g.shape))
    ).toEqual([[[-(64 + 29.47 / 60), -(54 + 24.13 / 60)]]]);
    // `60-45.00S 044-41.00W` in the beacon list of NAVAREA VI 424/26.
    const navarea = await readPage(shnNavareaVi, NAVAREA);
    expect(shapePositions(warning(navarea, "NAVAREAVI-424-2026").geometry[0]!.shape)).toEqual([
      [-(44 + 41 / 60), -(60 + 45 / 60)]
    ]);
  });

  test("each warning located, or unlocated with its reason", async () => {
    const navarea = await readPage(shnNavareaVi, NAVAREA);
    const coastal = await readPage(shnCoastal, COASTAL);
    const all = [...navarea.warnings, ...coastal.warnings];
    expect(all.filter((w) => w.geometry.length === 0 && w.unlocatedReason === undefined)).toEqual(
      []
    );
    expect(
      all.filter((w) => w.geometry.length === 0).map((w) => [w.key, w.unlocatedReason])
    ).toEqual([
      ["NAVAREAVI-391-2026", "the text gives no position"],
      [
        "SHNCOSTERO-P-130-2026",
        'no position could be read from the text: "38-47.52 S" is a latitude with no longitude, and 1 more'
      ],
      ["SHNCOSTERO-P-126-2026", "the text gives no position"],
      ["SHNCOSTERO-P-113-2026", "the text gives no position"],
      ["SHNCOSTERO-P-36-2026", "the text gives no position"]
    ]);
    expect(
      all
        .filter((w) => w.geometry.length > 0)
        .map((w) => [w.key, w.geometry.length, w.unlocatedReason !== undefined])
    ).toEqual([
      ["NAVAREAVI-425-2026", 19, true],
      ["NAVAREAVI-424-2026", 31, true],
      ["SHNCOSTERO-M-22-2026", 20, false],
      ["SHNCOSTERO-M-20-2026", 1, false],
      ["SHNCOSTERO-N-19-2026", 10, false],
      ["SHNCOSTERO-N-18-2026", 1, false],
      ["SHNCOSTERO-N-13-2026", 25, true],
      ["SHNCOSTERO-O-64-2026", 1, false],
      ["SHNCOSTERO-O-61-2026", 12, false],
      ["SHNCOSTERO-P-146-2026", 16, false],
      ["SHNCOSTERO-P-96-2026", 1, false],
      ["SHNCOSTERO-P-83-2026", 3, false],
      // Two circles, `OF A 450-METRE RADIUS EACH`.
      ["SHNCOSTERO-P-57-2026", 2, false],
      ["SHNCOSTERO-P-14-2026", 1, false],
      ["SHNCOSTERO-Q-172-2026", 1, true],
      ["SHNCOSTERO-Q-166-2026", 7, false],
      ["SHNCOSTERO-R-234-2026", 2, true],
      ["SHNCOSTERO-R-214-2026", 2, true],
      ["SHNCOSTERO-R-183-2026", 1, false]
    ]);
  });

  test("no position without the span of English text it was read from", async () => {
    const all = [
      ...(await readPage(shnNavareaVi, NAVAREA)).warnings,
      ...(await readPage(shnCoastal, COASTAL)).warnings
    ];
    const mismatched: string[] = [];
    const circles: string[] = [];
    let shapes = 0;
    for (const w of all) {
      for (const g of w.geometry) {
        shapes += 1;
        if (g.provenance !== "parsed" || g.span.lang !== "en") {
          mismatched.push(`${w.key}: not parsed from the English text`);
          continue;
        }
        const spanText = (w.text.en ?? "").slice(g.span.start, g.span.end);
        const read = readPositions(plainText(spanText)).positions.map((p) => p.position);
        const ring = shapePositions(g.shape);
        if (ring.length === 37) {
          circles.push(`${w.key}: ${spanText.replace(/\s+/g, " ")}`);
          continue;
        }
        const positions = g.shape.type === "Polygon" ? ring.slice(0, -1) : ring;
        // In any order: 0425's area B lists its corners NE, SE, NW, SW, and its ring does not cross.
        if (
          read.length !== positions.length ||
          !read.every((p) => positions.some((q) => same(p, q)))
        ) {
          mismatched.push(`${w.key}: ${JSON.stringify(spanText)}`);
        }
      }
    }
    expect(mismatched).toEqual([]);
    // Each circle spans the words of its radius and its centre.
    const radius =
      "450-METRE RADIUS EACH, CENTRED IN THE FOLLOWING POSITIONS: A- 41-37.82 S 064-57.04 W";
    expect(circles).toEqual([
      `SHNCOSTERO-P-57-2026: ${radius}`,
      `SHNCOSTERO-P-57-2026: ${radius} B- 41-37.90 S 064-55.47 W`
    ]);
    expect(shapes).toBe(156);
  });
});

describe("SHN Argentina reads that are not the whole list", () => {
  /** The end of 12 December in Argentina, and 2 days more, and a millisecond. */
  const STALE = Date.UTC(2026, 11, 15, 3) + 1;
  const cases: readonly (readonly [
    string,
    string | (() => Promise<Response>),
    string,
    string,
    number
  ])[] = [
    [
      "HTTP 503",
      async () => new Response("busy", { status: 503 }),
      "httpStatus",
      "HTTP 503 from the SHN coastal page",
      0
    ],
    [
      "a network error",
      async () => {
        throw new TypeError("fetch failed");
      },
      "network",
      "the SHN coastal page: fetch failed",
      0
    ],
    [
      "a page cut off in the Spanish list",
      COASTAL.slice(0, COASTAL.indexOf("COSTERO P - 0126-2026", COASTAL.indexOf("Actualizado"))),
      "completenessMarker",
      "the SHN coastal page: the page does not end",
      21
    ],
    [
      "a page cut off and closed",
      `${COASTAL.slice(0, COASTAL.indexOf("COSTERO P - 0126-2026", COASTAL.indexOf("Actualizado")))}</html>`,
      "completenessMarker",
      "the SHN coastal page: the Spanish list does not end",
      21
    ],
    [
      "no English stamp",
      COASTAL.replace("Updated on:", "Updated:"),
      "completenessMarker",
      'the SHN coastal page: the English list has no "Updated on:" stamp',
      21
    ],
    [
      "a stamp that is no date",
      COASTAL.replace("Actualizado: 12/12/2026", "Actualizado: 31/11/2026"),
      "completenessMarker",
      'the SHN coastal page: the Spanish "Actualizado:" stamp is no date',
      21
    ],
    [
      "a Spanish list without a warning the English one has",
      withoutItem(COASTAL, "Actualizado", "COSTERO P - 0126-2026"),
      "completenessMarker",
      "the SHN coastal page: COSTERO P - 0126-2026 is in the English list only",
      21
    ],
    [
      "a warning listed twice",
      COASTAL.replace("COSTERO M - 0020-2026 - 17/10/2026", "COSTERO M - 0022-2026 - 17/10/2026"),
      "completenessMarker",
      "the SHN coastal page: COSTERO M - 0022-2026 is listed twice in the English list",
      21
    ],
    [
      "text before the first heading",
      COASTAL.replace(
        "\r\n<H2>COSTERO M - 0022-2026",
        "\r\nTHE LIST IS BEING UPDATED\r\n<H2>COSTERO M - 0022-2026"
      ),
      "completenessMarker",
      'the SHN coastal page: the English list holds "THE LIST IS BEING UPDATED" before its first warning',
      21
    ],
    [
      "a heading that is not read",
      COASTAL.replaceAll(
        "COSTERO P - 0126-2026 - 19/11/2026",
        "COSTERO P - 0126/2026 - 19/11/2026"
      ),
      "unmappedItems",
      'the SHN coastal page: 1 items not understood, first: "COSTERO P - 0126/2026 - 19/11/2026" is not a heading of the SHN coastal page',
      20
    ]
  ];

  test.each(cases)("%s: incomplete, with the reason", async (_name, body, kind, detail, kept) => {
    const read = await readPage(shnCoastal, body);
    expect(read).toMatchObject({ outcome: "incomplete", failure: { kind, detail } });
    expect(read.warnings).toHaveLength(kept);
  });

  test("a warning moved out of both lists, to a second copy or outside any list, is not gone", async () => {
    // The two lists would agree without it; the page still holds it, so nothing is withdrawn.
    const header = "COSTERO P - 0126-2026";
    const en = itemOf(COASTAL, "Updated on", header);
    const es = itemOf(COASTAL, "Actualizado", header);
    const moved = withoutItem(withoutItem(COASTAL, "Updated on", header), "Actualizado", header);
    const copies = moved.replace(
      "</html>",
      `<p>Updated on: 12/12/2026</p><pre>${en}</pre><p>Actualizado: 12/12/2026</p><pre>${es}</pre></html>`
    );
    const outside = moved.replace("</html>", `<pre>${en}${es}</pre></html>`);
    const reads = [await readPage(shnCoastal, copies), await readPage(shnCoastal, outside)];
    expect(
      reads.map((r) => [r.outcome, r.outcome === "incomplete" ? r.failure.detail : ""])
    ).toEqual([
      ["incomplete", "the SHN coastal page: the page has more than one English list"],
      ["incomplete", "the SHN coastal page: the page has 2 warning headings outside its two lists"]
    ]);
    let state = applyRead(emptyState(), await readPage(shnCoastal, COASTAL), SHN_COASTAL);
    for (const r of reads) {
      state = applyRead(state, r, SHN_COASTAL);
    }
    expect(projectAll(state, READ_AT).filter((w) => w.state.status === "inForce")).toHaveLength(21);
  });

  test("an English list missing from its place is not read from the Spanish one", async () => {
    // The search for the English `<pre>` would find the Spanish one, and the two lists would
    // be the same; a warning missing from it would then read as withdrawn.
    const stamp = COASTAL.indexOf("Updated on:");
    const open = COASTAL.indexOf("<pre", stamp);
    const close = COASTAL.indexOf("</pre>", open) + "</pre>".length;
    const page = COASTAL.slice(0, open) + COASTAL.slice(close);
    const read = await readPage(shnCoastal, page);
    expect([read.outcome, read.outcome === "incomplete" ? read.failure.detail : ""]).toEqual([
      "incomplete",
      "the SHN coastal page: the English list has no list of its own before the next stamp"
    ]);
    expect(read.warnings.map((w) => [Object.keys(w.text), w.geometry.length])).toEqual(
      Array(21).fill([["es"], 0])
    );
    let state = applyRead(emptyState(), await readPage(shnCoastal, COASTAL), SHN_COASTAL);
    state = applyRead(
      state,
      await readPage(shnCoastal, withoutItem(page, "Actualizado", "COSTERO P - 0126-2026")),
      SHN_COASTAL
    );
    expect(projectAll(state, READ_AT).filter((w) => w.state.status === "inForce")).toHaveLength(21);
  });

  // Only the Spanish stamp after the English list shows that list is not the Spanish one.
  const enOpen = COASTAL.indexOf("<pre", COASTAL.indexOf("Updated on:"));
  const enClose = COASTAL.indexOf("</pre>", enOpen) + "</pre>".length;
  const esStamp = COASTAL.indexOf("Actualizado:");
  test.each([
    [
      "with the English list gone",
      (COASTAL.slice(0, enOpen) + COASTAL.slice(enClose)).replace("Actualizado:", "Fecha:")
    ],
    [
      "with all from the English list to the Spanish stamp gone",
      COASTAL.slice(0, enOpen) + COASTAL.slice(esStamp + "Actualizado:".length)
    ],
    ["with the English list in place", COASTAL.replace("Actualizado:", "Fecha:")]
  ])("a page with no Spanish stamp gives no warnings %s", async (_, page) => {
    const read = await readPage(shnCoastal, page);
    expect([
      read.outcome,
      read.outcome === "complete" ? "" : read.failure.detail,
      read.warnings.length
    ]).toEqual([
      "incomplete",
      'the SHN coastal page: the English list is not followed by the "Actualizado:" stamp, so it may be the Spanish list',
      0
    ]);
    let state = applyRead(emptyState(), await readPage(shnCoastal, COASTAL), SHN_COASTAL);
    state = applyRead(state, read, SHN_COASTAL);
    expect(projectAll(state, READ_AT).filter((w) => w.state.status === "inForce")).toHaveLength(21);
  });

  test("markup between a stamp and its list does not stop the list being read", async () => {
    const page = COASTAL.replace(
      /(Updated on:|Actualizado:)( \d{2}\/\d{2}\/\d{4}<\/p>)/gi,
      '$1$2<div class="x"><br></div>'
    );
    const read = await readPage(shnCoastal, page);
    expect([read.outcome, read.warnings.length]).toEqual(["complete", 21]);
  });

  test("a warning whose English text is empty keeps its Spanish text and is unlocated", async () => {
    // R-0234's Spanish text gives its points but not, in words the reader knows, the distances
    // from the stern and bow that widen them: drawn from it, the warning would look smaller.
    const header = "COSTERO R - 0234-2026";
    const en = itemOf(COASTAL, "Updated on", header);
    const heading = en.slice(0, en.indexOf("</H2>") + "</H2>".length);
    const read = await readPage(shnCoastal, COASTAL.replace(en, `${heading}\r\n`));
    expect([
      read.outcome,
      read.outcome === "incomplete" ? read.failure.detail : "",
      read.warnings.length
    ]).toEqual([
      "incomplete",
      `the SHN coastal page: 1 items not understood, first: ${header} has a listing with no text`,
      21
    ]);
    const w = warning(read, "SHNCOSTERO-R-234-2026");
    expect([Object.keys(w.text), w.text.es === undefined]).toEqual([["es"], false]);
    expect([w.geometry, w.unlocatedReason, w.validUntil, w.cancels]).toEqual([
      [],
      "the warning has no English text, and positions are read from English text only",
      undefined,
      []
    ]);
    const english = warning(await readPage(shnCoastal, COASTAL), "SHNCOSTERO-R-234-2026");
    expect(english.geometry.length).toBeGreaterThan(0);
  });

  test("a heading listed twice keeps the text of its first listing", async () => {
    const body = COASTAL.replace(
      "COSTERO M - 0020-2026 - 17/10/2026",
      "COSTERO M - 0022-2026 - 17/10/2026"
    );
    const read = await readPage(shnCoastal, body);
    expect(warning(read, "SHNCOSTERO-M-22-2026").text.en?.split("\n", 2)).toEqual([
      "PROVINCIA DE TIERRA DEL FUEGO, ANTARTIDA E ISLAS DEL ATLANTICO SUR.",
      "BEACONING UPDATES   "
    ]);
  });

  test("a NAVAREA VI page with a coastal heading is not the NAVAREA VI list", async () => {
    const body = NAVAREA.replaceAll("NAVAREA - 0391-2026", "COSTERO M - 0391-2026");
    const read = await readPage(shnNavareaVi, body);
    expect(read).toMatchObject({
      outcome: "incomplete",
      failure: {
        kind: "unmappedItems",
        detail:
          'the SHN NAVAREA VI page: 1 items not understood, first: "COSTERO M - 0391-2026 - 14/11/2026" is not a heading of the SHN NAVAREA VI page'
      }
    });
  });

  test("lists with no warning are no complete read: the page's form of an empty list is not known", async () => {
    const read = await readPage(shnNavareaVi, page([]));
    expect(read).toMatchObject({
      outcome: "incomplete",
      warnings: [],
      failure: { detail: "the SHN NAVAREA VI page: the English list names no warning" }
    });
  });

  test("a stamp more than 2 days old is not the current list; its warnings are still added", async () => {
    expect((await readPage(shnCoastal, COASTAL, STALE - 1)).outcome).toBe("complete");
    const stale = await readPage(shnCoastal, COASTAL, STALE);
    expect(stale).toMatchObject({
      outcome: "incomplete",
      failure: {
        kind: "completenessMarker",
        detail:
          "the SHN coastal page: the English list is stamped 2026-12-12, over 2 days before the read"
      }
    });
    // A first read that finds only an old list shows its warnings rather than none.
    const state = applyRead(emptyState(), stale, SHN_COASTAL);
    expect(projectAll(state, STALE).filter((w) => w.state.status === "inForce")).toHaveLength(21);
  });

  test("text before the first heading of both lists still gives every warning", async () => {
    const note = (p: string, stamp: string): string => {
      const at = p.indexOf("<H2>", p.indexOf(stamp));
      return `${p.slice(0, at)}THE LIST IS BEING UPDATED\r\n${p.slice(at)}`;
    };
    const read = await readPage(shnCoastal, note(note(COASTAL, "Updated on"), "Actualizado"));
    expect([read.outcome, read.warnings.length]).toEqual(["incomplete", 21]);
    expect(read).toMatchObject({
      failure: {
        detail:
          'the SHN coastal page: the English list holds "THE LIST IS BEING UPDATED" before its first warning'
      }
    });
    const state = applyRead(emptyState(), read, SHN_COASTAL);
    expect(projectAll(state, READ_AT).filter((w) => w.state.status === "inForce")).toHaveLength(21);
  });

  test("after a complete read, every failed read keeps all 21 warnings in force", async () => {
    let state = applyRead(emptyState(), await readPage(shnCoastal, COASTAL), SHN_COASTAL);
    const outcomes: string[] = [];
    for (const [, body] of cases) {
      const failed = await readPage(shnCoastal, body, READ_AT + 60_000);
      outcomes.push(failed.outcome);
      state = applyRead(state, failed, SHN_COASTAL);
    }
    expect(outcomes).toEqual(Array(cases.length).fill("incomplete"));
    expect(projectAll(state, READ_AT + 60_000).map((w) => w.state.status)).toEqual(
      Array(21).fill("inForce")
    );
  });

  test("a complete page that no longer lists a warning withdraws that one only", async () => {
    let state = applyRead(emptyState(), await readPage(shnCoastal, COASTAL), SHN_COASTAL);
    const header = "COSTERO P - 0126-2026";
    const later = await readPage(
      shnCoastal,
      withoutItem(withoutItem(COASTAL, "Updated on", header), "Actualizado", header),
      READ_AT + 60_000
    );
    expect([later.outcome, later.warnings.length]).toEqual(["complete", 20]);
    state = applyRead(state, later, SHN_COASTAL);
    const states = projectAll(state, READ_AT + 60_000).map((w) => [w.key, w.state.status]);
    expect(states.filter(([, s]) => s !== "inForce")).toEqual([
      ["SHNCOSTERO-P-126-2026", "cancelled"]
    ]);
  });
});

describe("SHN Argentina grammar", () => {
  test("argentineDateMs: a calendar date is the start of that day at UTC-3; any other is none", () => {
    const wrong: string[] = [];
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 31 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1000, max: 9999 }),
        (day, month, year) => {
          const d = new Date(0);
          d.setUTCFullYear(year, month - 1, day);
          const real = d.getUTCDate() === day;
          const got = argentineDateMs(
            String(day).padStart(2, "0"),
            String(month).padStart(2, "0"),
            String(year)
          );
          const want = real ? d.getTime() + 3 * 3_600_000 : undefined;
          if (got !== want) {
            wrong.push(`${day}/${month}/${year}: ${String(got)}`);
          }
        }
      ),
      { numRuns: 500 }
    );
    expect(wrong).toEqual([]);
  });

  test("a heading of any number, year and date reads as its key and issue day", async () => {
    const wrong: string[] = [];
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("M", "N", "O", "P", "Q", "R"),
        fc.integer({ min: 1, max: 9999 }),
        fc.integer({ min: 1000, max: 9999 }),
        fc.date({
          min: new Date("2000-01-01T00:00:00Z"),
          max: new Date("2099-12-31T00:00:00Z"),
          noInvalidDate: true
        }),
        async (series, number, year, date) => {
          const dd = String(date.getUTCDate()).padStart(2, "0");
          const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
          const yyyy = String(date.getUTCFullYear());
          const id = `COSTERO ${series} - ${String(number).padStart(4, "0")}-${year}`;
          const read = await readPage(
            shnCoastal,
            page([[`${id} - ${dd}/${mm}/${yyyy}`, "BUOY MISSING.", "BOYA FALTANTE."]])
          );
          const w = read.warnings[0];
          const issued = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 3);
          const ok =
            read.outcome === "complete" &&
            w?.key === `SHNCOSTERO-${series}-${number}-${year}` &&
            w.identifier === id &&
            w.issued === toIso(issued);
          if (!ok) {
            wrong.push(
              `${id} ${dd}/${mm}/${yyyy}: ${JSON.stringify([read.outcome, w?.key, w?.issued])}`
            );
          }
        }
      ),
      { numRuns: 200 }
    );
    expect(wrong).toEqual([]);
  });

  test("positions written south and west, with a dot or a comma, read back where they were written", async () => {
    const wrong: string[] = [];
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 31, max: 79 }),
        fc.integer({ min: 0, max: 5999 }),
        fc.integer({ min: 11, max: 74 }),
        fc.integer({ min: 0, max: 5999 }),
        fc.constantFrom(".", ","),
        fc.constantFrom("", " "),
        async (latDeg, latCenti, lonDeg, lonCenti, mark, gap) => {
          const minutes = (c: number): string =>
            `${String(Math.floor(c / 100)).padStart(2, "0")}${mark}${String(c % 100).padStart(2, "0")}`;
          const lat = `${String(latDeg).padStart(2, "0")}-${minutes(latCenti)}${gap}S`;
          const lon = `${String(lonDeg).padStart(3, "0")}-${minutes(lonCenti)}${gap}W`;
          const text = `GOLFO SAN MATIAS\nWRECK\n${lat} ${lon}.`;
          const read = await readPage(
            shnCoastal,
            page([["COSTERO P - 0001-2026 - 01/12/2026", text, text]])
          );
          const got = read.warnings[0]?.geometry.map((g) => shapePositions(g.shape));
          const want: Position = [-(lonDeg + lonCenti / 6000), -(latDeg + latCenti / 6000)];
          if (got?.length !== 1 || got[0]?.length !== 1 || !same(got[0][0]!, want)) {
            wrong.push(`${lat} ${lon}: ${JSON.stringify(got)}`);
          }
        }
      ),
      { numRuns: 200 }
    );
    expect(wrong).toEqual([]);
  });
});

/**
 * The page is untrusted and read on the server's event loop: four times the text takes about
 * four times as long, never sixteen.
 */
describe("SHN pages are read in time linear in their text", () => {
  test("a warning text of tags that never close is read once", async () => {
    // Before the fix `<[^>]*>` searched the rest of the text again from each `<`.
    const pages = new Map(
      [4_000, 16_000].map((n) => [
        n,
        page([["NAVAREA - 0425-2026 - 11/12/2026", "<".repeat(n), "<".repeat(n)]])
      ])
    );
    const read = await readPage(shnNavareaVi, pages.get(4_000) ?? "");
    expect(read.warnings[0]?.text.en).toBe("<".repeat(4_000));
    const g = await growth(async (n) => readPage(shnNavareaVi, pages.get(n) ?? ""), 4_000, 16_000);
    expect(g).toBeLessThan(8);
  });
});
