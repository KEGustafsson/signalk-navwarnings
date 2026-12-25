import { circleRadiiNm } from "../helpers/circles";
import { locateText } from "../../src/text/warning-text";

/**
 * Plan §5: a number is read whole, also one written in words. Before the fix `WITHIN TWENTY FIVE
 * MILES OF a` drew a circle of 5 NM and gave no reason.
 */

const A = "10-00.0N 020-00.0E";
const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
const ONES = ["ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT", "NINE"];
const TEENS =
  "TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN".split(" ");
const TENS = "TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY".split(" ");
/** `[words, value]` for 1 to 99, a tens and a ones word joined by `joint`. */
const numbers = (joint: string): [string, number][] => [
  ...ONES.map((w, i): [string, number] => [w, i + 1]),
  ...TEENS.map((w, i): [string, number] => [w, i + 10]),
  ...TENS.flatMap((t, i): [string, number][] => [
    [t, (i + 2) * 10],
    ...ONES.map((w, k): [string, number] => [`${t}${joint}${w}`, (i + 2) * 10 + k + 1])
  ])
];

test("a number in one word up to TWENTY is that radius, and any other in words is named", () => {
  const wrong: string[] = [];
  for (const joint of [" ", "-", "\n"]) {
    for (const [words, n] of numbers(joint)) {
      for (const text of [
        `WITHIN ${words} MILES OF ${A}`,
        `${words} MILE RADIUS ${A}`,
        `IN AREAS WITHIN: A. ${words} MILES OF ${A}`
      ]) {
        const located = locateText(text, "en", WORLD);
        const [r] = circleRadiiNm(located);
        const right =
          n <= 20 ? r === n : r === undefined && located.unlocatedReason?.includes("not drawn");
        if (right !== true) {
          wrong.push(`${text}: ${String(r)}, ${located.unlocatedReason ?? "no reason"}`);
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});

test.each([
  `WITHIN ONE HUNDRED TEN MILES OF ${A}`,
  `WITHIN ONE HUNDRED AND TEN MILES OF ${A}`,
  `WITHIN ONE POINT FIVE MILES OF ${A}`,
  `POINT FIVE MILES OF ${A}`,
  `WITHIN ONE THOUSAND FIVE METERS OF ${A}`
])("the end of a longer number in words is no radius: %s", (text) => {
  const located = locateText(text, "en", WORLD);
  expect(located.geometry.map((g) => g.shape.type)).toEqual(["Point"]);
  expect(located.unlocatedReason).toContain("is a distance that is not drawn");
});

test("a number word after another clause's `AND` is a number of its own", () => {
  const text = `WITHIN THREE MILES OF ${A} AND FIVE MILES OF 11-00.0N 020-00.0E`;
  expect(circleRadiiNm(locateText(text, "en", WORLD))).toEqual([3, 5]);
});
