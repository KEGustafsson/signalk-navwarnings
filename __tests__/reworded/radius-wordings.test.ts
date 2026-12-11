import { haversineM } from "../../src/foundation/distance";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { locateText } from "../../src/text/warning-text";
import { context, fixture } from "../helpers/make";

const READ_AT = Date.UTC(2026, 11, 6, 21, 36);
const NM = 1852;
const AREA = sjofartsverketNavtex.descriptor.serviceArea;
const CENTRE = [20 + 53 / 60, 56 + 43 / 60] as const;

/** The radius, in NM, of each circle read from `text`, and "point" for each point. */
function radii(text: string): (number | string)[] {
  return locateText(text, "en", AREA).geometry.map((g) =>
    g.shape.type === "Polygon" && g.shape.coordinates[0]?.length === 37
      ? Math.round((haversineM(CENTRE, g.shape.coordinates[0]?.[0] ?? CENTRE) / NM) * 100) / 100
      : g.shape.type.toLowerCase()
  );
}

describe("LATVIAN NAV WARN 029/26, its radius written other ways", () => {
  let text = "";
  beforeAll(async () => {
    const answer = (async () =>
      new Response(fixture("sjofartsverket/2026-12-06/Navtex.html"))) as typeof fetch;
    const read = await sjofartsverketNavtex.read(context(answer, READ_AT));
    text = read.warnings.find((w) => w.key === "LATVIANNAVWARN-29-2026")?.text.en ?? "";
  });
  const reworded = (to: string): string => {
    const from = "WITH A RADIUS OF 9 NM FROM CENTER PSN 56-43.00N 020-53.00E";
    expect(text).toContain(from);
    return text.replace(from, to);
  };

  test("as recorded: a circle of 9 NM", () => {
    expect(radii(text)).toEqual([9]);
  });

  test("999 m is a circle, and so is 1000 m", () => {
    // In metres, to the half metre: rounded to NM, both read 0.54 and a 1000 m radius clamped
    // to 999 m would pass.
    const metres = (amount: string): number[] =>
      locateText(
        reworded(`WITH A RADIUS OF ${amount} M FROM CENTER PSN 56-43.00N 020-53.00E`),
        "en",
        AREA
      ).geometry.map((g) =>
        g.shape.type === "Polygon" && g.shape.coordinates[0]?.length === 37
          ? haversineM(CENTRE, g.shape.coordinates[0]?.[0] ?? CENTRE)
          : NaN
      );
    // One circle each, its radius within half a metre of the one written.
    const off = (amount: string, want: number): number[] =>
      metres(amount).map((m) => Math.abs(m - want));
    expect(off("999", 999)).toEqual([expect.closeTo(0, 0)]);
    // Before the fix: a point, no circle.
    expect(off("1000", 1000)).toEqual([expect.closeTo(0, 0)]);
  });

  test("RADIUS 9 NM, without OF", () => {
    // Before the fix: ["point"].
    expect(radii(reworded("WITH RADIUS 9 NM FROM CENTER PSN 56-43.00N 020-53.00E"))).toEqual([9]);
  });

  test("a radius wrapped to the next line after its amount", () => {
    // Before the fix: ["point"], as the 9 was taken for unread text after the centre.
    expect(radii(reworded("PSN 56-43.00N 020-53.00E 9\nNM RADIUS"))).toEqual([9]);
    // Thousands parted by a line break are not read as one amount: `2` may be all of it
    // or its thousands, so the centre stays a point with the text kept.
    expect(radii(reworded("PSN 56-43.00N 020-53.00E 2\n500 M RADIUS"))).toEqual(["point"]);
  });

  test("the position introduced by POS. with a full stop", () => {
    // Before the fix: ["point"].
    expect(radii(reworded("WITH A RADIUS OF 9 NM FROM CENTER POS. 56-43.00N 020-53.00E"))).toEqual([
      9
    ]);
  });
});

test("the end of a number written with spaces or a tab in it is not an amount of its own", () => {
  // `1  005 NAUTICAL MILES RADIUS` is one number, as residue.ts reads it, of 1005 NM, over
  // what a circle may be: the position stays a point. Before the fix, 96 of these 120 gave
  // a circle of the last three digits alone.
  const psn = "PSN 56-43.00N 020-53.00E";
  const wrong: string[] = [];
  for (const head of ["1", "4", "12"]) {
    for (const gap of [" ", "  ", "   ", "\t", " \t"]) {
      for (const unit of ["NM", "NAUTICAL MILES", "CABLES", "CBL"]) {
        for (const text of [
          `${psn} ${head}${gap}005 ${unit} RADIUS`,
          `${psn} ${head}${gap}005 ${unit} AROUND`
        ]) {
          const got = radii(text);
          if (got.join() !== "point") {
            wrong.push(`${JSON.stringify(text)}: ${got.join()}`);
          }
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});

test("three figures on the line after a number of one or two figures are no amount of their own", () => {
  // `2\n005 NAUTICAL MILES RADIUS PSN a` may be 2 005 NM or a stray `2` and 5 NM: the
  // centre stays a point, as it does with a space for the line break.
  const psn = "PSN 56-43.00N 020-53.00E";
  const units: [string, string, number][] = [
    ["005", "NM", 5],
    ["005", "NAUTICAL MILES", 5],
    ["005", "CABLES", 0.5],
    ["005", "CBL", 0.5],
    ["500", "M", 0.27],
    ["500", "METRES", 0.27]
  ];
  const wrong: string[] = [];
  let cases = 0;
  const check = (text: string, want: string): void => {
    cases += 1;
    const got = radii(text).join();
    if (got !== want) {
      wrong.push(`${JSON.stringify(text)}: ${got}, not ${want}`);
    }
  };
  for (const [amount, unit, nm] of units) {
    for (const wrap of ["\n", " \n", "\n ", "\n\t", " \n ", "\r", "\r\n", " \r\n "]) {
      const forms = (head: string): string[] => [
        `${head}${wrap}${amount} ${unit} RADIUS ${psn}`,
        `${head}${wrap}${amount} ${unit} AROUND ${psn}`,
        `${psn} ${head}${wrap}${amount} ${unit} RADIUS`
      ];
      for (const head of ["2", "12", "DEPTH 7"]) {
        for (const text of forms(head)) {
          check(text, "point");
        }
      }
      // A number of more figures is no thousands, nor is a word; the amount is the radius.
      for (const head of ["DEC 2026", "BUOY"]) {
        for (const text of forms(head).slice(0, 2)) {
          check(text, String(nm));
        }
      }
    }
    // With nothing before it, or the unit wrapped after its amount, the amount is the radius.
    check(`${amount} ${unit} RADIUS ${psn}`, String(nm));
    check(`${psn} ${amount}\n${unit} RADIUS`, String(nm));
  }
  // Before the fix 210 of the 402 with `\n` gave a circle of the three figures alone, and
  // after that, 42 of the 234 with `\r` (Niord text keeps one inside a line).
  expect(cases).toBe(636);
  expect(wrong).toEqual([]);
});

test("a number written with spaces in it is read whole wherever the look for a radius starts", () => {
  // The look for a radius before a position starts up to 120 characters back, and may
  // start in the spaces of `1   005`. Before the fix, 283 of these 2424 gave a circle of
  // the last three digits alone: only eight characters before the look were read.
  const psn = "56-43.00N 020-53.00E";
  const wrong: string[] = [];
  for (const unit of ["NM", "NAUTICAL MILES", "CABLES"]) {
    for (const gap of [1, 2, 5, 9, 12, 20, 40, 60]) {
      for (let tail = 0; tail <= 100; tail += 1) {
        const text = `1${" ".repeat(gap)}005 ${unit} RADIUS${" ".repeat(tail)} ${psn}`;
        const got = radii(text);
        if (got.join() !== "point") {
          wrong.push(`${unit} gap ${gap} tail ${tail}: ${got.join()}`);
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});

test("an amount with a sign before it is no radius; one after a dash and a space is", () => {
  // Before the fix `-5 NAUTICAL MILES RADIUS` was a circle of 5 NM: the sign was not read.
  // 280 of the 320 signed amounts were circles.
  const signs = ["-", "+", "−", "–"];
  const units = ["NM", "NAUTICAL MILES", "NAUTICAL MILE", "CABLES", "CABLE", "CBLS", "CBL"];
  const metric = ["METRES", "METERS", "M"];
  const psn = "PSN 56-43.00N 020-53.00E";
  const wrong: string[] = [];
  const check = (text: string, circle: boolean): void => {
    const shapes = radii(text);
    if (shapes.some((r) => typeof r === "number") !== circle || shapes.length !== 1) {
      wrong.push(`${text} => ${JSON.stringify(shapes)}`);
    }
  };
  for (const [unit, amount] of [
    ...units.flatMap((u) => ["5", "2.5"].map((a) => [u, a] as const)),
    ...metric.flatMap((u) => ["500", "1500"].map((a) => [u, a] as const))
  ]) {
    for (const word of ["RADIUS", "AROUND"]) {
      for (const sign of signs) {
        check(`${psn} ${sign}${amount} ${unit} ${word}`, false);
        check(`${sign}${amount} ${unit} ${word} ${psn}`, false);
      }
      check(`${psn} ${amount} ${unit} ${word}`, true);
      check(`${psn} - ${amount} ${unit} ${word}`, true);
      check(`${amount} ${unit} ${word} ${psn}`, true);
    }
  }
  expect(wrong).toEqual([]);
});
