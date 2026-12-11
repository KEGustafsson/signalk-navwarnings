import { haversineM } from "../../src/foundation/distance";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { locateText } from "../../src/text/warning-text";

const AREA = sjofartsverketNavtex.descriptor.serviceArea;
const NM = 1852;

/** Each shape as its kind, a circle as `Circle <radius in whole NM>`. */
function kinds(text: string): string {
  return locateText(text, "en", AREA)
    .geometry.map((g) => {
      const s = g.shape;
      const ring = s.type === "Polygon" ? s.coordinates[0] : undefined;
      const [a, b] = [ring?.[0], ring?.[18]];
      if (ring?.length === 37 && a !== undefined && b !== undefined) {
        return `Circle ${Math.round(haversineM(a, b) / 2 / NM)}`;
      }
      return s.type;
    })
    .join();
}

// The next item's number or letter, in each style the lists read.
const MARKS = ["D)", "D.", "(D)", "4)", "4."];
// The radius of that item, written before its position.
const RADII = ["RADIUS: 5 NM,", "WITHIN 5 NM OF PSN", "AREA WITH RADIUS 5 NM, PSN", "5 NM RADIUS"];
// What follows it: nothing, a stop, more words.
const ENDS = ["", ".", ". AREA CLOSED"];

describe("a radius after a number or letter with no position after it", () => {
  test("is no shape's: the corners before it stay an area and a lone position a point", () => {
    // `IN AREA A) a B) b C) c D) RADIUS: 5 NM,`: the radius is D's, and D has no position.
    // Before the fix, the end of the text was taken as D's position: the radius parted the
    // corners into centres, and C took it as a 5 NM circle.
    const wrong: string[] = [];
    let cases = 0;
    for (const mark of MARKS) {
      for (const radius of RADII) {
        for (const end of ENDS) {
          const tail = ` ${mark} ${radius}${end}`;
          // The corners numbered as the next item is: letters before a letter, figures before
          // a figure.
          const corners = /\d/.test(mark)
            ? "IN AREA 1) 5500N 02000E 2) 5501N 02001E 3) 5501N 02000E"
            : "IN AREA A) 5500N 02000E B) 5501N 02001E C) 5501N 02000E";
          for (const [lead, want] of [
            [corners, "Polygon"],
            ["PSN 5500N 02000E", "Point"]
          ] as const) {
            cases += 1;
            const got = kinds(lead + tail);
            if (got !== want) {
              wrong.push(`${lead + tail} => ${got}`);
            }
          }
        }
      }
    }
    expect(cases).toBe(120);
    // Before the fix: 64 of 120 drew a 5 NM circle at the last position.
    expect(wrong).toEqual([]);
  });

  test("keeps a radius stated with the last position, and gives a readable next item its own", () => {
    const corners = "IN AREA A) 5500N 02000E B) 5501N 02001E C) 5501N 02000E";
    // No number or letter before the radius: C's own.
    expect(kinds(`${corners} 5 NM RADIUS`)).toBe("Point,Point,Circle 5");
    expect(kinds(`${corners} RADIUS: 5 NM`)).toBe("Point,Point,Circle 5");
    // D is read: the radius is D's, and C keeps none.
    expect(kinds(`${corners} D) RADIUS: 5 NM, 5600N 02100E`)).toBe("Point,Point,Point,Circle 5");
    expect(kinds(`${corners} D) WITHIN 5 NM OF PSN 5600N 02100E`)).toBe(
      "Point,Point,Point,Circle 5"
    );
  });
});

// A list's number or letter before its first position, in each style.
const OWN_MARKS = ["(B)", "B)", "B.", "2)", "2."];
// A radius written before it.
const BEFORE = ["RADIUS: 9 NM", "WITHIN 9 NM.", "AREA WITH RADIUS 9 NM,", "9 NM RADIUS"];

describe("a radius written before the first list's own number or letter", () => {
  test("is not that list's", () => {
    // `RADIUS: 9 NM (B) b`: plan §5, no list takes a radius written before its own number or
    // letter. Before the fix, only a list after another shape was bound by its marker, so the
    // first list read the radius back across it.
    const wrong: string[] = [];
    let cases = 0;
    for (const mark of OWN_MARKS) {
      for (const radius of BEFORE) {
        for (const word of ["", "PSN "]) {
          cases += 1;
          const text = `${radius} ${mark} ${word}5700N 02200E`;
          const got = kinds(text);
          if (got !== "Point") {
            wrong.push(`${text} => ${got}`);
          }
        }
      }
    }
    expect(cases).toBe(40);
    // Before the fix: 18 of 40 drew a 9 NM circle.
    expect(wrong).toEqual([]);
  });

  test("while one written after it is", () => {
    for (const mark of OWN_MARKS) {
      expect(kinds(`${mark} RADIUS: 9 NM 5700N 02200E`)).toBe("Circle 9");
      expect(kinds(`${mark} WITHIN 9 NM OF PSN 5700N 02200E`)).toBe("Circle 9");
      expect(kinds(`${mark} PSN 5700N 02200E 9 NM RADIUS`)).toBe("Circle 9");
    }
  });
});

describe("the next item's letter written on to a slash", () => {
  test("takes the radius after it to that item's centre", () => {
    // `WITHIN 9 NM OF PSN a /B) RADIUS: 5 NM, b`: the lists read `/B)` as B's letter, so the
    // radius after it is B's. Before the fix, the radius reader did not, and a took 5 NM.
    const wrong: string[] = [];
    let cases = 0;
    for (const slash of [" /", "/", " / "]) {
      for (const mark of ["B)", "B.", "(B)", "2)", "2."]) {
        for (const radius of ["RADIUS: 5 NM,", "AREA WITH RADIUS 5 NM,", "RADIUS 5 NM PSN"]) {
          cases += 1;
          const text = `WITHIN 9 NM OF PSN 5500N 02000E${slash}${mark} ${radius} 5600N 02100E`;
          const got = kinds(text);
          if (got !== "Circle 9,Circle 5") {
            wrong.push(`${text} => ${got}`);
          }
        }
      }
    }
    expect(cases).toBe(45);
    // Before the fix: 27 of 45 gave a the 5 NM and left b a point.
    expect(wrong).toEqual([]);
  });
});

describe("a fraction before a radius unit", () => {
  test("gives no radius of its denominator", () => {
    // `1/5 NAUTICAL MILES RADIUS PSN a`: `5` is a fraction's denominator, not a radius of 5 NM.
    const wrong: string[] = [];
    let cases = 0;
    for (const numerator of ["1", "3", "12"]) {
      for (const slash of ["/", " / ", "⁄", "∕"]) {
        for (const unit of ["NAUTICAL MILES", "NM", "CABLES", "M"]) {
          for (const [before, after] of [
            ["", " RADIUS PSN 55-00.0N 020-00.0E"],
            ["PSN 55-00.0N 020-00.0E ", " RADIUS"]
          ]) {
            cases += 1;
            const text = `${before}${numerator}${slash}5 ${unit}${after}`;
            const got = kinds(text);
            if (got !== "Point") {
              wrong.push(`${text} => ${got}`);
            }
          }
        }
      }
    }
    expect(cases).toBe(96);
    // Before the fix: 48 of 96 drew a circle of the denominator.
    expect(wrong).toEqual([]);
  });

  test("while an amount of its own keeps its radius", () => {
    expect(kinds("5 NAUTICAL MILES RADIUS PSN 55-00.0N 020-00.0E")).toBe("Circle 5");
    expect(kinds("PSN 55-00.0N 020-00.0E 5 NM RADIUS")).toBe("Circle 5");
    expect(kinds("REF 1/26. 5 NM RADIUS PSN 55-00.0N 020-00.0E")).toBe("Circle 5");
  });
});
