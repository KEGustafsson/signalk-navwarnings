import fc from "fast-check";
import { readAmsaCancellations } from "../../src/sources/amsa";
import { cancelsOf } from "../../src/sources/ccg-text";
import { readNavareaCancels } from "../../src/sources/ihm-navarea3";
import { readJcgCancels } from "../../src/sources/jcg-pages";
import { readNavareaCancels as readKystverketCancels } from "../../src/sources/kystverket";
import { readUkhoCancels } from "../../src/sources/ukho";
import { warningKey, type WarningKey } from "../../src/foundation/key";
import {
  readCancelledWarnings,
  readIdentifier,
  readSeriesCancellations
} from "../../src/text/identifier";

/**
 * Plan §5: a cancel word cancels when the message is read. One said to come, refused or set for
 * a time cancels nothing: the warning ends by its own end time, a cancellation that is for now,
 * or its sources no longer listing it, never early.
 */

const OWN = readIdentifier("GERMAN NAV WARN 580/26");
if (OWN === undefined) {
  throw new Error("GERMAN NAV WARN 580/26 is not an identifier");
}
const ownKey = (authority: string, number: number): WarningKey => {
  const k = warningKey({ authority, number, year: 2026 });
  if (k === undefined) {
    throw new Error(`no key for ${authority} ${number}`);
  }
  return k;
};

const NOT_NOW = [
  "THIS MSG WILL CANCEL NAV WARN 516/26.",
  "WILL CANCEL NAV WARN 516/26 ON COMPLETION.",
  "DO NOT CANCEL NAV WARN 516/26.",
  "CANCEL NAV WARN 516/26 AT 121200 UTC DEC.",
  "CANCEL NAV WARN 516/26, ON 12 DEC 26.",
  "CANCEL NAV WARN 516/26 FROM 1200 UTC 12 DEC.",
  "CANCEL NAV WARN 516/26 WEF 121200Z DEC.",
  "CANCEL NAV WARN 516/26 WITH EFFECT FROM 121200 UTC.",
  "CANCEL NAV WARN 516/26 121200 UTC DEC."
];

const NOW = [
  "CANCEL NAV WARN 516/26.",
  "FEHMARN.\nCANCEL NAV WARN 516/26.\nCANCEL THIS MSG 121200 UTC DEC.",
  "CANCEL NAV WARN 516/26. 2. ON 12 DEC A RIG IS MOVED.",
  "CANCEL NAV WARN 516/26 AND THIS MSG.",
  "WILL BE SHOWN. CANCEL NAV WARN 516/26.",
  "CANCEL NAV WARN 516/26. ON 12 DEC SURVEY OPERATIONS RESUME.",
  "CANCEL NAV WARN 516/26.\nAT 121200 UTC A RIG IS MOVED."
];

describe("a cancellation that is not for now", () => {
  test.each(NOT_NOW)("%s cancels nothing", (text) => {
    expect(readCancelledWarnings(text, OWN)).toEqual([]);
  });

  test.each(NOW)("%s cancels 516/26", (text) => {
    expect(readCancelledWarnings(text, OWN)).toEqual(["GERMANNAVWARN-516-2026"]);
  });

  test("every reader of cancellations leaves a timed one", () => {
    const self = ownKey("NAVAREA III", 186);
    expect(readNavareaCancels("CANCEL NAVAREA III 0185/26 AT 121200 UTC DEC", self)).toEqual([]);
    expect(readNavareaCancels("CANCEL NAVAREA III 0185/26.", self)).toEqual([
      ownKey("NAVAREA III", 185)
    ]);
    const amsa = ownKey("NAVAREA X", 140);
    expect(readAmsaCancellations("WILL CANCEL NAVAREA X 139/26.", amsa)).toEqual([]);
    expect(readAmsaCancellations("CANCEL NAVAREA X 139/26.", amsa)).toEqual([
      ownKey("NAVAREA X", 139)
    ]);
    const series = ownKey("NAVAREA XIX", 144);
    expect(readSeriesCancellations("DO NOT CANCEL NAVAREA XIX 143/26.", series)).toEqual([]);
    expect(readSeriesCancellations("CANCEL NAVAREA XIX 143/26.", series)).toEqual([
      ownKey("NAVAREA XIX", 143)
    ]);
    const ccg = ownKey("NAVAREA XVIII", 93);
    expect(cancelsOf("CANCELS NAVAREA XVIII 91/26 ON 151200 UTC", "", ccg)).toEqual([]);
    expect(cancelsOf("CANCELS NAVAREA XVIII 91/26.", "", ccg)).toEqual([
      ownKey("NAVAREA XVIII", 91)
    ]);
  });

  test("a time after the list keeps every warning in it, and a sentence after it none", () => {
    const wrong: string[] = [];
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 500, max: 579 }), { minLength: 1, maxLength: 6 }),
        fc.constantFrom(" AT ", " ON ", " FROM ", " WEF ", ", AT ", " "),
        fc.integer({ min: 0, max: 312359 }),
        fc.constantFrom(". RIG MOVED.", ". 2. AREA CLEAR OF TRAFFIC.", ".\nNNNN", " AND THIS MSG."),
        (numbers, joint, time, sentence) => {
          const list = `CANCEL NAV WARN ${numbers.map((n) => `${n}/26`).join(", ")}`;
          const dtg = `${String(time).padStart(6, "0")} UTC DEC`;
          const timed = readCancelledWarnings(`${list}${joint}${dtg}.`, OWN);
          const plain = readCancelledWarnings(`${list}${sentence}`, OWN);
          if (timed.length !== 0 || plain.length !== new Set(numbers).size) {
            wrong.push(`${list} | ${joint}: ${timed.join()} | ${sentence}: ${plain.join()}`);
          }
        }
      ),
      { numRuns: 1000 }
    );
    expect(wrong).toEqual([]);
  });
});

describe("a cancellation that is not for now, in the other readers", () => {
  test("Kystverket, JCG and UKHO leave a timed one", () => {
    const nor = ownKey("NAVAREA XIX", 144);
    expect(readKystverketCancels("CANCEL NAVAREA XIX 143/26 AT 121200 UTC.", nor)).toEqual([]);
    expect(readKystverketCancels("CANCEL NAVAREA XIX 143/26.", nor)).toEqual([
      ownKey("NAVAREA XIX", 143)
    ]);
    const jcg = ownKey("NAVAREA XI", 900);
    expect(readJcgCancels("WILL CANCEL 899/26.", "NAVAREA XI", jcg)).toEqual([]);
    expect(readJcgCancels("CANCEL 899/26.", "NAVAREA XI", jcg)).toEqual([
      ownKey("NAVAREA XI", 899)
    ]);
    const uk = ownKey("WZ", 690);
    expect(readUkhoCancels("CANCEL WZ 689/26 ON 15 DEC.", uk)).toEqual([]);
    expect(readUkhoCancels("CANCEL WZ 689/26.", uk)).toEqual([ownKey("WZ", 689)]);
  });
});
