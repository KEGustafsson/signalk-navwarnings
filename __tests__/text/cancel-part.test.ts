import fc from "fast-check";
import { readNavareaCancels } from "../../src/sources/ihm-navarea3";
import { warningKey } from "../../src/foundation/key";
import {
  readCancelledWarnings,
  readIdentifier,
  readSeriesCancellations
} from "../../src/text/identifier";
import { readTextEnd } from "../../src/text/warning-text";

/**
 * Plan §5: a warning is cancelled whole and now, or not at all. A cancellation of a part of it, on a
 * condition or for a time leaves it in force: before the fix each of these cancelled 516/26.
 */

const own = readIdentifier("GERMAN NAV WARN 580/26")!;
const wz = warningKey({ authority: "WZ", number: 690, year: 2026 })!;

test("a part, a condition and a time each leave the warnings named in force", () => {
  const wrong: string[] = [];
  const number = fc.integer({ min: 500, max: 579 });
  fc.assert(
    fc.property(
      fc.array(number, { minLength: 1, maxLength: 4 }),
      fc.constantFrom(
        "PARA 2",
        "PARAGRAPH 3 ONLY",
        "(PARA B)",
        "PART 2",
        "PART B",
        "ITEM 2",
        "POINT B.",
        "PARAS 1 AND 2",
        "ONLY PARA 1",
        "ON COMPLETION",
        "WHEN COMPLETED",
        "UPON COMPLETION OF WORKS",
        "AFTER COMPLETION",
        "ONCE WORKS END",
        "IF NOT RENEWED",
        "BY 010000 UTC JAN 27",
        "(011200 UTC JAN 27)",
        "- 011200 UTC JAN 27",
        "01 JAN 2027",
        "IN 2 DAYS",
        "UNTIL 1200 UTC",
        // No numbers of other warnings, and no next field of the text.
        "FROM 24/12.",
        "EFFECTIVE FROM 24/12",
        "AND AFTER 24/12.",
        "EFFECTIVE: 121200 UTC DEC 26"
      ),
      fc.constantFrom(" ", ", ", "\n"),
      (numbers, after, gap) => {
        const list = numbers.map((n) => `${n}/26`).join(", ");
        const nav = readCancelledWarnings(`CANCEL NAV WARN ${list}${gap}${after}`, own);
        const series = readSeriesCancellations(`CANCEL WZ ${list}${gap}${after}`, wz);
        if (nav.length + series.length > 0) {
          wrong.push(`${list}${gap}${after}: ${nav.join()} ${series.join()}`);
        }
      }
    ),
    { numRuns: 2000 }
  );
  expect(wrong).toEqual([]);
});

test.each(["CANNOT", "DO NOT YET", "MAY", "SHOULD", "REQUEST TO", "WILL"])(
  "%s CANCEL cancels nothing",
  (before) => {
    expect(readCancelledWarnings(`${before} CANCEL NAV WARN 516/26.`, own)).toEqual([]);
  }
);

test("a whole warning is still cancelled", () => {
  const key = "GERMANNAVWARN-516-2026";
  for (const text of [
    "CANCEL NAV WARN 516/26 AND THIS PARAGRAPH.",
    "BUOY RED UNLIT. CANCEL NAV WARN 516/26",
    "2. CANCEL NAV WARN 516/26.\n3. PARA 1 REFERS.",
    "CANCEL NAV WARN 516/26\n3. PARA 1 REFERS",
    "CANCEL NAV WARN 516/26\nNNNN",
    "CANCEL NAV WARN 516/26, NAVAREA XVII 2/26 AND WZ 700/26.",
    "CANCEL NAV WARN 516/26\nAIDS: PITT ISLAND RACON"
  ]) {
    expect([text, readCancelledWarnings(text, own)]).toEqual([text, [key]]);
  }
  // IHM NAVAREA III: `CANCEL NAVAREA III 0011/26 BY TEST IN THE SYSTEM AND THIS PARAGRAPH`.
  const ihm = (n: number) => warningKey({ authority: "NAVAREA III", number: n, year: 2026 })!;
  expect(
    readNavareaCancels(
      "CANCEL NAVAREA III 0011/26 BY TEST IN THE SYSTEM AND THIS PARAGRAPH",
      ihm(12)
    )
  ).toEqual([ihm(11)]);
});

test("a comma and AND part the last two of a list", () => {
  // Before the fix 518/26 was not read.
  expect(readCancelledWarnings("CANCEL NAV WARNS 516/26, 517/26, AND 518/26.", own)).toHaveLength(
    3
  );
  expect(readSeriesCancellations("CANCEL WZ 516/26, 517/26, AND 518/26.", wz)).toHaveLength(3);
});

test("the end of a part is not the end of the warning", () => {
  const issued = Date.UTC(2026, 11, 4);
  const end = (text: string) => readTextEnd(text, own, issued, issued).validUntil;
  expect(end("CANCEL 230000 UTC DEC 26 PARA 1.")).toBeUndefined();
  expect(end("CANCEL THIS MSG 230000 UTC DEC 26 PARA 2 ONLY.")).toBeUndefined();
  expect(end("CANCEL THIS MSG 230000 UTC DEC 26.\nPARA 2 REFERS.")).toBe(
    "2026-12-23T00:00:00.000Z"
  );
});
