import fc from "fast-check";
import { endsInFigures } from "../../src/text/measures";

/** The pattern the scan replaces, which tried every start in the word. */
const OLD = /\d[\dO]*['′°]?$/;

test("a word ends in figures exactly where the pattern it replaces says so", () => {
  const wrong: string[] = [];
  const char = fc.constantFrom(..."0159OoX'′°.- N");
  fc.assert(
    fc.property(fc.array(char, { maxLength: 12 }), (chars) => {
      const word = chars.join("");
      if (endsInFigures(word) !== OLD.test(word)) {
        wrong.push(JSON.stringify(word));
      }
    }),
    { numRuns: 20000 }
  );
  expect(wrong).toEqual([]);
});
