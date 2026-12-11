import fc from "fast-check";
import { readCancelledWarnings, readIdentifier } from "../../src/text/identifier";
import { readTextEnd } from "../../src/text/warning-text";

const GERMAN = readIdentifier("GERMAN NAV WARN 580/26");
if (GERMAN === undefined) {
  throw new Error("GERMAN NAV WARN 580/26 is not an identifier");
}
const OWN = GERMAN;
const DEC_4 = Date.parse("2026-12-04T00:00:00Z");

/**
 * Plan §5: a cancellation list names each warning once, in the order first written, and
 * never the warning itself. Checked against the list as written, repeats and the warning's
 * own number among them.
 */
test("a cancellation list gives each other warning once, in the order first written", () => {
  const wrong: string[] = [];
  fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 575, max: 585 }), { minLength: 1, maxLength: 20 }),
      fc.constantFrom(", ", " AND ", " & ", ","),
      (numbers, joint) => {
        const text = `CANCEL NAV WARNS ${numbers.map((n) => `${n}/26`).join(joint)}.`;
        const expected: string[] = [];
        for (const n of numbers) {
          const key = `GERMANNAVWARN-${n}-2026`;
          if (n !== 580 && !expected.includes(key)) {
            expected.push(key);
          }
        }
        const got = readCancelledWarnings(text, OWN);
        if (got.join() !== expected.join()) {
          wrong.push(`${text}: ${got.join()}`);
        }
      }
    ),
    { numRuns: 2000 }
  );
  expect(wrong).toEqual([]);
});

/**
 * A long cancellation list, in sentence case as some pages write it: each key is checked
 * against those already found in a set, not by a scan of all of them.
 */
test("a long cancellation list is read in time linear in its length", () => {
  const timed = (n: number): [number, number] => {
    const numbers = Array.from(
      { length: n },
      (_, i) => `${(i % 9999) + 1}/${2000 + Math.floor(i / 9999)}`
    );
    const text = `Exercises.\nCancel nav warns ${numbers.join(", ")}.`;
    const started = performance.now();
    const { cancels } = readTextEnd(text, OWN, DEC_4, DEC_4);
    return [performance.now() - started, cancels.length];
  };
  timed(100);
  const [ms, count] = timed(32000);
  expect(count).toBe(32000);
  // About 40 ms here. Before the fix: 1.5 s, and four times as long for each doubling.
  expect(ms).toBeLessThan(400);
});
