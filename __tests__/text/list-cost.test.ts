import { warningKey } from "../../src/foundation/key";
import {
  readCancelledWarnings,
  readCancelTimes,
  readIdentifier,
  readSeriesCancellations
} from "../../src/text/identifier";
import { plainText } from "../../src/text/plain";
import { locateText } from "../../src/text/warning-text";
import { growth } from "../helpers/growth";

/**
 * Text made to be slow for one rule of plan §5 each is read in time linear in its length: less than
 * 8 times from a quarter of it to all (linear about 4, quadratic 16), on every run (plan §10). A
 * bound in milliseconds alone fails a linear reader on a slower machine, and lets a quadratic one
 * pass on a fast one.
 */

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
const A = "10-00.0N 020-00.0E";
const OWN = warningKey({ authority: "WZ", number: 1, year: 1999 })!;
const DANISH = readIdentifier("DANISH NAV WARN 1/99")!;

function readAll(text: string): number {
  const located = locateText(text, "en", WORLD);
  readCancelTimes(plainText(text));
  readSeriesCancellations(text, OWN);
  readCancelledWarnings(plainText(text), DANISH);
  return located.geometry.length;
}

/** `unit` as often as fits in `n` characters. */
const fill = (unit: string, n: number): string => unit.repeat(Math.ceil(n / unit.length));

test.each<[string, (n: number) => string]>([
  [
    "lists between halves of positions",
    (n) => fill(`5900N 01000E, ${"X".repeat(36)} 6000N WALL `, n)
  ],
  ["positions hemisphere first among others", (n) => fill(`${A}; N55-01.0 E020-01.0; `, n)],
  ["positions hemisphere first in one token", (n) => fill("N5500,E02000;", n)],
  ["positions hemisphere first in one word", (n) => fill("N5500E02000'", n)],
  ["one not read before each", (n) => fill("N5500 E02000 UNLIT. PSN 55-00N 020-00E UNLIT. ", n)],
  ["many not read before one", (n) => `${fill("N5500 E02000 UNLIT. ", n)}PSN 55-00N 020-00E`],
  ["lettered radii between two positions", (n) => `${A} ${fill("B) RADIUS: 5 NM. ", n)}${A}`],
  ["words after a number and a radius", (n) => `${A} B) ${fill("UNLIT ", n)}RADIUS 2 NM ${A}`],
  ["radii, each drawn", (n) => fill(`WITHIN 2 NM OF ${A}. `, n)],
  ["radii without a position", (n) => fill("RADIUS 2 NM. ", n)],
  ["one radius for a long list", (n) => fill(`WITHIN 5 NM OF: A. ${A} B. ${A} `, n)],
  ["spaces after a number", (n) => `1${fill(" ", n)}X RADIUS${fill(" ", n)}X`],
  ["spaces and tabs between numbers", (n) => `${A} X${fill(" ", n)}X 1${fill("\t", n)}2 X`],
  ["spaces after `POSITION`", (n) => `${A}. RADIUS 2 MILES FROM POSITION${fill(" ", n)}X`],
  ["spaces after a side of a box", (n) => `BOUNDED BY 39-36.00S TO 41-00.00S${fill(" ", n)}X`],
  ["spaces after `BETWEEN`", (n) => fill("BETWEEN          \n", n)],
  ["spaces before a cancellation", (n) => fill(`.${" ".repeat(400)}CANCEL WZ 12/26 `, n)],
  ["a list written longitude first", (n) => fill("020-00.0E 10-00.0N, ", n)],
  ["sides of boxes", (n) => fill("10-00.0N TO 11-00.0N, 020-00.0E TO 021-00.0E. ", n)],
  ["`BETWEEN` and one side", (n) => fill("BETWEEN 10-00.0N ", n)],
  ["one long line of latitudes", (n) => fill("10-00.0N ", n)],
  ["`BOUNDED BY` with corners that stay points", (n) => fill(`BOUNDED BY P1 ${A} P2 `, n)],
  ["one long area", (n) => `AREA BOUNDED BY ${fill(`${A}, `, n)}`],
  ["closed rings", (n) => fill(`${A} 11-00.0N 020-00.0E 11-00.0N 021-00.0E ${A} `, n)],
  ["words that may go on with a list", (n) => fill(`AREA ${A}, ${A}, ${A} AND BY `, n)],
  ["one long list of letters", (n) => fill("A. B. C. D. ", n)],
  ["number words", (n) => fill("TWENTY FIVE ", n)],
  ["number words of a longer number", (n) => fill("ONE HUNDRED AND ", n)],
  ["amounts with no unit", (n) => fill("WITHIN ABOUT 5 TO 10 ", n)],
  ["words of a circle", (n) => fill("WITHIN A CIRCLE OF ", n)],
  ["one long clause", (n) => `WITHIN ${fill("THE LIMITS ", n)}${A}`],
  ["many clauses", (n) => `${fill("ALONG THE COAST A. ", n)}${A}`],
  ["`BOUNDED BY` and lines", (n) => `BOUNDED BY ${fill("LINES JOINING ", n)}`],
  ["paragraph numbers", (n) => fill(`${A}\n2.2.3. AREA `, n)],
  ["figures after a position", (n) => `${A} ${fill("1 ", n)}X`],
  ["numbers after a position", (n) => `${A} ${fill("1.", n)} ${fill("1. ", n)}X`],
  ["figures before a position", (n) => `${A} WALL N5500 E02000 ${fill("5.2 6.1 ", n)}${A}`],
  ["days with no month", (n) => fill(`${A} 24 AND 25 THRU `, n)],
  ["another notation", (n) => fill("55 DEGREES 31 MINUTES ", n)],
  ["figures of another notation", (n) => fill("5.5.5.5 N ", n)],
  ["figures and marks in one word", (n) => fill("12/26)A'", n)],
  ["parts of cancellations", (n) => fill("CANCEL WZ 12/26, 13/26, AND PARA 2 ", n)],
  ["one long cancellation", (n) => `CANCEL WZ 12/26 ${fill("AND NAVAREA IV 13/26 ", n)}`],
  ["spaces after a cancellation", (n) => `CANCEL WZ 12/26${fill(" ", n)}X`],
  ["lines in a cancellation", (n) => `CANCEL WZ 12/26,${fill(" \n", n)}13/26${fill("\n", n)}X`],
  ["spaces in an end time", (n) => `CANCEL THIS MSG${fill(" ", n)}121200Z DEC${fill(" ", n)}X`],
  ["cancellations of each other", (n) => fill(". CANCEL WZ 12/26 AND CANCEL WZ 13/26 AND ", n)],
  ["conditions after cancellations", (n) => fill("DO NOT YET CANCEL WZ 12/26 (  ,  ", n)]
])("%s", async (_name, text) => {
  const run = async (n: number): Promise<number> => readAll(text(n));
  expect(await growth(run, 20_000, 80_000)).toBeLessThan(8);
});

test("the time of a cancellation grows with its numbers, not with their combinations", async () => {
  // `AND` was read as what parts two warnings and as a word of an authority's name. Before the fix
  // each number doubled the time: 0.2 s for 20 of them.
  const text = (k: number): string => `CANCEL NAV WARN 2/26${", AND NAV WARN 1/26".repeat(k)}! `;
  const run = async (k: number): Promise<number> => readAll(fill(text(k), 4000));
  expect(await growth(run, 5, 20)).toBeLessThan(8);
});

test("shapes outside the service area are counted in time linear in the text", async () => {
  // Before the fix `01.` started no list of its own, so each was a circle and was quoted from the
  // radius on.
  const text = (n: number): string => `WITHIN 2 NM OF ${fill(`01. ${A} `, n)}`;
  const run = async (n: number): Promise<number> =>
    locateText(text(n), "en", [0, 0, 1, 1]).geometry.length;
  expect(await run(20_000)).toBe(0);
  expect(await growth(run, 20_000, 80_000)).toBeLessThan(8);
});

test("a long run of any one character in a word is read in time linear in its length", async () => {
  // Each printable character and the marks the text is normalised from. A run over 200 ms is timed
  // again at two lengths: it is slow only when its time grows faster than its length, so that a
  // pause of the machine, such as a CI runner's, is not read as a slow parser.
  const chars = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
  chars.push("′", "°", "º", "“", "”", "–", "\u00a0", "\t", "\n");
  const forms = [
    (run: string) => `PSN 55-00.0N 020-00.0E X${run}X 56-00.0N 021-00.0E`,
    (run: string) => `PSN 55-00.0N 020-00.0E 1${run}X\n`,
    (run: string) => `PSN 55-00N 020-00E 1${run}X Q`,
    (run: string) => `1${run}X 500 M PSN 55-00N 020-00E`
  ];
  const slow: string[] = [];
  for (const c of chars) {
    for (const [i, form] of forms.entries()) {
      const started = performance.now();
      readAll(form(c.repeat(24_000)));
      if (performance.now() - started > 200) {
        const g = await growth(async (n) => readAll(form(c.repeat(n))), 6_000, 24_000);
        if (g > 8) {
          slow.push(`${JSON.stringify(c)} form ${i}: ${g.toFixed(1)} times from 6 000 to 24 000`);
        }
      }
    }
  }
  expect(slow).toEqual([]);
});

test("a long run of spaces between any two words is read in time linear in its length", async () => {
  // Two runs of spaces side by side in a pattern, or a look back over one from each of its spaces,
  // take the square of it.
  const B = "11-00.0N 021-00.0E";
  const wordings = [
    `WORKS ALONG THE COAST FROM ${A} TO ${B}`,
    `THENCE NORTH ALONG THE SHORE TO ${A}; THENCE TO ${B}`,
    `AREA BOUNDED BY THE LINES JOINING A. ${A} B. ${B}`,
    `BOUNDED BY 39-36.00S TO 41-00.00S AND 146-36.00E TO 146-57.00E`,
    `WITHIN THE LIMITS, POSITIONS 1) ${A} 2) ${B}`,
    `REPAIR OF NO. 2 CABLE BETWEEN BUOYS IN ${A} AND ${B}`,
    `WITHIN A CIRCLE WITH A RADIUS OF 2 NM CENTRED ON ${A}`,
    `AREA WITH RADIUS 2 NM, PSN ${A} B. ${B}`,
    `AREA BOUNDED BY RHUMB LINES JOINING ${A} (A) AND ${B} (B)`,
    `30 METRES OF CABLE IN ${A} UNLIT, RADIUS 2 NM, ${B}`,
    `${A}. RADIUS 2 MILES FROM THE POSITION PROHIBITED`,
    `UNTIL 31 DEC 2026 500 M RADIUS AROUND ${A} WIDE BERTH OF 5 CABLES REQUESTED`,
    `CANCEL THIS MSG 121200 UTC DEC 26. CANCEL WZ 12/26, 13/26 AND NAVAREA I 14/26.`
  ];
  const slow: string[] = [];
  for (const wording of wordings) {
    for (const { index } of wording.matchAll(/ /g)) {
      const form = (n: number): string =>
        wording.slice(0, index) + " ".repeat(n) + wording.slice(index);
      const started = performance.now();
      readAll(form(24_000));
      if (performance.now() - started > 200) {
        const g = await growth(async (n) => readAll(form(n)), 6_000, 24_000);
        if (g > 8) {
          slow.push(`${wording.slice(0, index)}…: ${g.toFixed(1)} times from 6 000 to 24 000`);
        }
      }
    }
  }
  expect(slow).toEqual([]);
});

/** The parser appends in loops: more members than a call takes arguments are read, not lost to a
 *  RangeError that fails the whole read. */
test("130 000 positions or problems in one text are all read", () => {
  const read = (text: string): [number, string | undefined] => {
    const { geometry, unlocatedReason } = locateText(text, "en", WORLD);
    return [geometry.length, unlocatedReason?.split(", ").at(-1)];
  };
  // Before the fix: RangeError for both.
  expect(read("N55-00 E020-00; ".repeat(130_000))).toEqual([0, "and 129999 more"]);
  expect(read("A. 55-00.0N 020-00.0E\n".repeat(130_000))).toEqual([130_000, undefined]);
});
