import type { SourceRead } from "../../src/foundation/model";
import { readIdentifier } from "../../src/text/identifier";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { locateText, readTextEnd } from "../../src/text/warning-text";
import { context, fixture } from "../helpers/make";

const READ_AT = Date.UTC(2026, 11, 6, 21, 36);
const AREA = sjofartsverketNavtex.descriptor.serviceArea;
let read: SourceRead;

beforeAll(async () => {
  const answer = (async () =>
    new Response(fixture("sjofartsverket/2026-12-06/Navtex.html"))) as typeof fetch;
  read = await sjofartsverketNavtex.read(context(answer, READ_AT));
});

const textOf = (key: string): string => read.warnings.find((w) => w.key === key)?.text.en ?? "";
const kinds = (text: string): string[] =>
  locateText(text, "en", AREA).geometry.map((g) =>
    g.shape.type === "Polygon" ? `Polygon of ${(g.shape.coordinates[0]?.length ?? 1) - 1}` : "Point"
  );

// DANISH NAV WARN 473/26: "... LIGHT BUOY NO 15\n55-57.4N 010-59.5E UNLIT."
const COORD = /(\d{2,3})-(\d{2}\.\d)([NSEW])/g;
const EN_DASH = String.fromCharCode(0x2013);
const ORDINAL = String.fromCharCode(0xba);
const NO_BREAK_SPACE = String.fromCharCode(0xa0);

describe("a position written another way", () => {
  const original = () => textOf("DANISHNAVWARN-473-2026");
  const rewrites: [string, (t: string) => string][] = [
    ["an en dash between degrees and minutes", (t) => t.replace(COORD, `$1${EN_DASH}$2$3`)],
    ["lower case, 55-57.4n 010-59.5e", (t) => t.toLowerCase()],
    ["the ordinal sign for the degree sign", (t) => t.replace(COORD, `$1${ORDINAL}$2'$3`)],
    [
      "a no-break space between latitude and longitude",
      (t) => t.replace("4N 010", `4N${NO_BREAK_SPACE}010`)
    ]
  ];

  test.each(rewrites)(
    "%s: read as the same point, its span quoting the text as written",
    (_n, f) => {
      const text = f(original());
      expect(text).not.toBe(original());
      const [as] = locateText(original(), "en", AREA).geometry;
      const located = locateText(text, "en", AREA);
      expect(located.unlocatedReason).toBeUndefined();
      expect(located.geometry.map((g) => g.shape)).toEqual([as?.shape]);
      const [g] = located.geometry;
      const span = g?.provenance === "parsed" ? g.span : undefined;
      expect(text.slice(span?.start, span?.end)).toMatch(/^55.57\.4'?n.{1,3}010.59\.5'?e$/i);
    }
  );

  test("hemisphere first, N55-57.4 E010-59.5: not read, and the reason names it", () => {
    const text = original().replace(COORD, "$3$1-$2");
    expect(locateText(text, "en", AREA)).toEqual({
      geometry: [],
      unlocatedReason:
        'no position could be read from the text: "N55-57.4 E010-59.5" is a position ' +
        "written hemisphere first, which is not read"
    });
  });
});

describe("the same warnings in sentence case, as Niord writes its text", () => {
  /** Lower case, with a hemisphere letter after a digit put back in upper case. */
  const sentenceCase = (t: string): string =>
    t.toLowerCase().replace(/(\d)([nsew])\b/g, (_m, d: string, h: string) => d + h.toUpperCase());

  test("ESTONIAN NAV WARN 188/26 is still an area of four corners", () => {
    const text = textOf("ESTONIANNAVWARN-188-2026");
    expect(kinds(text)).toEqual(["Polygon of 4"]);
    // Before the fix: ["Point", "Point", "Point", "Point"].
    expect(kinds(sentenceCase(text))).toEqual(["Polygon of 4"]);
  });

  test("LATVIAN NAV WARN 029/26 is still a circle", () => {
    const text = textOf("LATVIANNAVWARN-29-2026");
    expect(kinds(text)).toEqual(["Polygon of 36"]);
    // Before the fix: ["Point"].
    expect(kinds(sentenceCase(text))).toEqual(["Polygon of 36"]);
  });

  test("GERMAN NAV WARN 580/26 still cancels 516/26", () => {
    const id = readIdentifier("GERMAN NAV WARN 580/26");
    if (id === undefined) {
      throw new Error("no identifier");
    }
    const text = textOf("GERMANNAVWARN-580-2026");
    const issued = Date.UTC(2026, 9, 14, 10, 14);
    expect(readTextEnd(text, id, issued, issued).cancels).toEqual(["GERMANNAVWARN-516-2026"]);
    // Before the fix: [].
    expect(readTextEnd(sentenceCase(text), id, issued, issued).cancels).toEqual([
      "GERMANNAVWARN-516-2026"
    ]);
  });
});
