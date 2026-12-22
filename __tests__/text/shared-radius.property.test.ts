import fc from "fast-check";
import { locateText } from "../../src/text/warning-text";
import { circleRadiiNm } from "../helpers/circles";

/** Plan §5: one radius stated for several centres draws a circle around each of them. */

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
const two = (n: number): string => String(n).padStart(2, "0");
const centre = fc
  .tuple(fc.integer({ min: 0, max: 80 }), fc.integer({ min: 0, max: 59 }), fc.nat({ max: 170 }))
  .map(([d, m, e]) => `${two(d)}-${two(m)}.50N ${String(e).padStart(3, "0")}-${two(m)}.50E`);
const centres = fc.array(centre, { minLength: 2, maxLength: 8 });
const read = (text: string): [(number | undefined)[], string | undefined] => {
  const located = locateText(text, "en", WORLD);
  return [circleRadiiNm(located), located.unlocatedReason];
};

test("a lettered or numbered list after the radius, or words that name several centres", () => {
  const wrong: string[] = [];
  const marks: readonly ((i: number) => string)[] = [
    (i) => `${String.fromCharCode(65 + i)}. `,
    (i) => `${String.fromCharCode(65 + i)}) `,
    (i) => `(${i + 1}) `,
    (i) => `${i + 1}. PSN `
  ];
  fc.assert(
    fc.property(
      centres,
      fc.integer({ min: 1, max: 50 }),
      fc.constantFrom(...marks),
      fc.constantFrom("WITHIN # MILES OF", "WITHIN # NM RADIUS OF", "RADIUS OF # NM FROM"),
      fc.constantFrom("", " EACH OF", " THE FOLLOWING POSITIONS"),
      fc.constantFrom(": ", ":\n   ", " "),
      fc.constantFrom(".\n   ", ", ", "; ", " "),
      fc.boolean(),
      (list, nm, mark, wording, several, colon, joint, marked) => {
        const words = several === "" && !marked ? " THE FOLLOWING POSITIONS" : several;
        const items = list.map((c, i) => (marked ? mark(i) : "") + c);
        const text = `EXERCISES IN AREAS ${wording.replace("#", String(nm))}${words}${colon}${items.join(joint)}.\n   2. CANCEL THIS MSG 231400Z DEC 26.`;
        const [radii, reason] = read(text);
        // A drawn circle has 36 sides on a sphere: its radius to a hundredth of a mile.
        if (radii.length !== list.length || radii.some((r) => r !== nm) || reason !== undefined) {
          wrong.push(`${text}: ${radii.join()} ${reason ?? ""}`);
        }
      }
    ),
    { numRuns: 3000 }
  );
  // Before the fix: two points for HYDROPAC 3734/26, and for three centres a triangle.
  expect(wrong).toEqual([]);
});

test("each circle spans the radius and its own centre", () => {
  const text = "WITHIN 15 MILES OF:\nA. 13-25.58N 145-09.86E.\nB. 13-42.00N 144-36.00E.";
  const { geometry } = locateText(text, "en", WORLD);
  expect(
    geometry.map((g) => (g.provenance === "parsed" ? text.slice(g.span.start, g.span.end) : ""))
  ).toEqual([text.slice(0, text.indexOf(".\nB.")), text.slice(0, -1)]);
});

const [A, B, C] = ["10-00.0N 020-00.0E", "11-00.0N 020-00.0E", "11-00.0N 021-00.0E"];
test.each([
  // The water between the two may be meant.
  [`WITHIN 5 NM OF ${A} AND ${B}`, [undefined, undefined]],
  [`WITHIN 5 NM OF ${A}, ${B}, ${C}`, [undefined, undefined, undefined]],
  // The radius is A's own.
  [`IN AREAS A. WITHIN 5 NM OF PSN ${A} B. ${B}`, [5, undefined]],
  // Over 50 NM; a member not read; an item whose position is not beside its letter.
  [`WITHIN 60 NM OF: A. ${A} B. ${B}`, [undefined, undefined]],
  [`WITHIN 5 NM OF: A. ${A} B. 11-00.0N C. ${C}`, [undefined, undefined]],
  [`WITHIN 5 NM OF: A. ${A} B. ${B} C. RIG ALPHA ${C}`, [undefined, undefined, undefined]],
  // Another radius in the list.
  [`WITHIN 5 NM OF: A. ${A} B. ${B} 3 NM RADIUS`, [undefined, 3]]
])("a radius that may not be each centre's is not shared, and is named: %s", (text, radii) => {
  const [got, reason] = read(text);
  expect(got).toEqual(radii);
  if (radii.every((r) => r === undefined)) {
    expect(reason).toMatch(/not drawn|not read/);
  }
});
