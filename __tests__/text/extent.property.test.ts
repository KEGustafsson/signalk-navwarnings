import fc from "fast-check";
import { locateText } from "../../src/text/warning-text";
import { circleRadiiNm } from "../helpers/circles";

/**
 * Plan §5: each distance a text states is drawn as a circle or is named, whatever stands before and
 * after it, and none is counted twice.
 */
test("each distance is a circle or is named, once", () => {
  const drawn = [
    ["WITHIN 2 NM OF 10-00.0N 020-00.0E", 2],
    ["RADIUS 3 NM, PSN 11-00.0N 020-00.0E", 3],
    ["RIG 12-00.0N 020-00.0E 4 NM RADIUS", 4]
  ] as const;
  const named = [
    "RIG 13-00.0N 020-00.0E. KEEP 2 NM CLEAR",
    "SAFETY ZONE 500 METRES",
    "RADIUS 60 NM, PSN 14-00.0N 020-00.0E",
    "TOW LENGTH 300 METRES, WIDTH OF 40 METRES"
  ];
  const wrong: string[] = [];
  fc.assert(
    fc.property(
      fc.array(fc.constantFrom(...drawn.map(([text]) => text), ...named), { maxLength: 9 }),
      (items) => {
        const text = items.map((item) => `${item}. `).join("");
        const located = locateText(text, "en", [-180, -90, 180, 90]);
        const circles = circleRadiiNm(located).filter((r) => r !== undefined);
        const want = items.flatMap((item) => drawn.find(([t]) => t === item)?.[1] ?? []);
        const rest = items.length - want.length;
        const reason = located.unlocatedReason ?? "";
        const more = Number(/, and (\d+) more$/.exec(reason)?.[1] ?? 0);
        // Without a position the warning is unlocated, and the reason says only that.
        const right =
          located.geometry.length === 0
            ? reason === "the text gives no position" && !items.some((item) => /\dN /.test(item))
            : (reason === "" ? 0 : more + 1) === rest;
        if (circles.join() !== want.join() || !right) {
          wrong.push(`${text}=> ${circles.join()} ${reason}`);
        }
      }
    ),
    { numRuns: 2000 }
  );
  expect(wrong).toEqual([]);
});
