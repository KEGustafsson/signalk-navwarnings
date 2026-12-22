import { readCancelTimes, readSeriesCancellations } from "../../src/text/identifier";
import { warningKey } from "../../src/foundation/key";
import { plainText } from "../../src/text/plain";
import { locateText } from "../../src/text/warning-text";
import { growth } from "../helpers/growth";

/**
 * Text made to be slow for one rule of plan §5 each, in time linear in its length: less than 8 times
 * from a quarter of it to all (linear about 4, quadratic 16).
 */

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
const A = "10-00.0N 020-00.0E";
const OWN = warningKey({ authority: "WZ", number: 1, year: 1999 })!;

test.each([
  ["a list written longitude first", "020-00.0E 10-00.0N, "],
  ["sides of boxes", "10-00.0N TO 11-00.0N, 020-00.0E TO 021-00.0E. "],
  ["`BETWEEN` and one side", "BETWEEN 10-00.0N "],
  ["one radius for a long list", `WITHIN 5 NM OF: A. ${A} B. ${A} `],
  ["`BOUNDED BY` with corners that stay points", `BOUNDED BY P1 ${A} P2 `],
  ["closed rings", `${A} 11-00.0N 020-00.0E 11-00.0N 021-00.0E ${A} `],
  ["words that may go on with a list", `AREA ${A}, ${A}, ${A} AND BY `],
  ["number words", "TWENTY FIVE "],
  ["number words of a longer number", "ONE HUNDRED AND "],
  ["amounts with no unit", "WITHIN ABOUT 5 TO 10 "],
  ["paragraph numbers", `${A}\n2.2.3. AREA `],
  ["days with no month", `${A} 24 AND 25 THRU `],
  ["another notation", "55 DEGREES 31 MINUTES "],
  ["figures of another notation", "5.5.5.5 N "],
  ["white space after `BETWEEN`", "BETWEEN          \n"],
  ["parts of cancellations", "CANCEL WZ 12/26, 13/26, AND PARA 2 "],
  ["conditions after cancellations", "DO NOT YET CANCEL WZ 12/26 (  ,  "]
])("%s", async (_name, unit) => {
  const run = async (length: number): Promise<void> => {
    const text = unit.repeat(Math.ceil(length / unit.length));
    locateText(text, "en", WORLD);
    readCancelTimes(plainText(text));
    readSeriesCancellations(text, OWN);
  };
  await run(2000);
  expect(await growth(run, 25_000, 100_000)).toBeLessThan(8);
});
