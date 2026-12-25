import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { locateText } from "../../src/text/warning-text";

const AREA = sjofartsverketNavtex.descriptor.serviceArea;

/** Each shape as its kind, a circle as `Circle`. */
function kinds(text: string): string {
  return locateText(text, "en", AREA)
    .geometry.map((g) => {
      const s = g.shape;
      if (s.type === "Polygon") {
        return s.coordinates[0]?.length === 37 ? "Circle" : "Polygon";
      }
      return s.type;
    })
    .join();
}

// The words a centre's radius is written with, before the centre.
const WORDINGS = [
  "WITHIN 9 NM OF PSN",
  "AREA WITH RADIUS 9 NM, PSN",
  "AREA WITH RADIUS 51.5 NM, PSN",
  "RADIUS OF 9 NM FROM PSN",
  "WITHIN 2 CABLES OF"
];
// A centre that is not read: written hemisphere first, with or without a stop after it.
const UNREAD = ["N5600 E02100", "N5600 E02100."];

describe("the radius words of a centre not read", () => {
  test("are its own and make no area of the next item's corners", () => {
    // `A. WITHIN 9 NM OF PSN <not read>. B. b c d`: no area is stated for B. Before the fix,
    // the WITHIN of A's radius made B's corners a triangle. A heading before A is shared.
    const corners = "5500N 02000E 5501N 02001E 5501N 02000E";
    const wrong: string[] = [];
    let cases = 0;
    for (const wording of WORDINGS) {
      for (const unread of UNREAD) {
        for (const [heading, want] of [
          ["", "Point,Point,Point"],
          ["IN AREAS ", "Polygon"],
          ["ALONG LINES ", "LineString"]
        ] as const) {
          for (const [a, b] of [
            ["A.", "B."],
            ["1)", "2)"]
          ]) {
            const text = `${heading}${a} ${wording} ${unread} ${b} ${corners}`;
            cases += 1;
            const got = kinds(text);
            if (got !== want) {
              wrong.push(`${JSON.stringify(text)}: ${got}, not ${want}`);
            }
          }
        }
      }
    }
    // Before the fix 32 of these 60 cases were wrong: A's WITHIN or AREA made B an area,
    // also after a heading of lines before A.
    expect(cases).toBe(60);
    expect(wrong).toEqual([]);
  });

  test("do not hide a heading written after them from the next items", () => {
    // `A. WITHIN 9 NM OF PSN <not read> ALONG LINES B. b C. c d`: ALONG LINES is B's and C's,
    // so C's positions are a line. Before the fix, B's words were taken to start at A's radius,
    // and the heading after it was lost.
    const wrong: string[] = [];
    let cases = 0;
    for (const wording of WORDINGS) {
      for (const unread of UNREAD) {
        for (const [heading, want] of [
          ["ALONG LINES", "Point,LineString"],
          ["IN AREAS", "Point,Polygon"]
        ] as const) {
          for (const [a, b, c] of [
            ["A.", "B.", "C."],
            ["(1)", "(2)", "(3)"]
          ]) {
            const text = `${a} ${wording} ${unread} ${heading} ${b} 5500N 02000E ${c} 5600N 02100E 5601N 02101E 5600N 02102E`;
            cases += 1;
            const got = kinds(text);
            if (got !== want) {
              wrong.push(`${JSON.stringify(text)}: ${got}, not ${want}`);
            }
          }
        }
      }
    }
    // Before the fix 40 of these 40 cases were wrong.
    expect(cases).toBe(40);
    expect(wrong).toEqual([]);
  });
});
