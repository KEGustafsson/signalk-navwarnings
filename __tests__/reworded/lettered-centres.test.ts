import { haversineM } from "../../src/foundation/distance";
import type { Position } from "../../src/foundation/geometry";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { locateText } from "../../src/text/warning-text";

const AREA = sjofartsverketNavtex.descriptor.serviceArea;
const NM = 1852;
const POSITIONS: readonly (readonly [string, Position])[] = [
  ["55-00.0N 020-00.0E", [20, 55]],
  ["56-00.0N 021-00.0E", [21, 56]],
  ["57-00.0N 020-00.0E", [20, 57]],
  ["56-30.0N 019-00.0E", [19, 56.5]]
];
const MARKS = [
  ["A.", "B.", "C.", "D."],
  ["1.", "2.", "3.", "4."],
  ["(A)", "(B)", "(C)", "(D)"]
];
/** How an item states its radius `r`: the words before its position and after it, in NM. */
type Form = (r: number) => readonly [before: string, after: string, nm: number];
const FORMS: readonly (Form | undefined)[] = [
  undefined,
  (r) => [`WITHIN ${r} NM OF PSN `, "", r],
  (r) => ["", ` ${r} NM RADIUS`, r],
  (r) => [`RADIUS ${r} NM PSN `, "", r],
  (r) => ["", ` ${r} CABLES AROUND`, r / 10],
  (r) => [`WITHIN ${r} NM CENTRED ON PSN `, "", r],
  (r) => [`RADIUS OF ${r} NM FROM CENTRE `, "", r],
  (r) => [`AREA WITH RADIUS: ${r} NM, PSN `, "", r],
  (r) => ["", ` ${r} NM AROUND`, r],
  (r) => [`AREA WITH APPROX. RADIUS: ${r} NM, PSN `, "", r]
];

/** Each shape read from `text` as its radius in NM around the item's position, or its type. */
function shapes(text: string): (number | string)[] {
  return locateText(text, "en", AREA).geometry.map((g, i) => {
    const ring = g.shape.type === "Polygon" ? g.shape.coordinates[0] : undefined;
    const centre = POSITIONS[i]?.[1];
    return ring?.length === 37 && ring[0] !== undefined && centre !== undefined
      ? Math.round((haversineM(centre, ring[0]) / NM) * 10) / 10
      : g.shape.type;
  });
}

test("numbered or lettered items with a radius among them are each a shape of their own", () => {
  const wrong: string[] = [];
  for (const marks of MARKS) {
    for (let k = 2; k <= POSITIONS.length; k += 1) {
      for (let c = 0; c < FORMS.length ** k; c += 1) {
        const forms = Array.from(
          { length: k },
          (_, i) => FORMS[Math.floor(c / FORMS.length ** i) % FORMS.length]
        );
        if (forms.every((f) => f === undefined)) {
          continue;
        }
        const items = forms.map((form, i) => {
          const [before, after, nm] = form?.(i + 2) ?? ["", "", undefined];
          return { text: `${marks[i]} ${before}${POSITIONS[i]?.[0]}${after}`, want: nm ?? "Point" };
        });
        const text = `IN AREAS ${items.map((item) => item.text).join(" ")}`;
        const got = shapes(text);
        if (JSON.stringify(got) !== JSON.stringify(items.map((item) => item.want))) {
          wrong.push(`${text} => ${JSON.stringify(got)}`);
        }
      }
    }
  }
  // Before the fix: 864 of 2316 with the first five forms, among them
  // `A. WITHIN 2 NM OF PSN a B. b C. c` as one triangle and `a (B) RADIUS 3 NM PSN b` with b's
  // radius given to a. With the next four forms added, 2140 of 22104 failed after that fix,
  // among them `A. WITHIN 2 NM CENTRED ON PSN a B. b C. c` as one triangle. With the tenth,
  // 2910 of 33291 failed after that one, `a (B) AREA WITH APPROX. RADIUS: 3 NM, PSN b` among
  // them with b's radius given to a.
  expect(wrong).toEqual([]);
});

test("numbered or lettered items with no radius among them are the corners of one area", () => {
  const corners = POSITIONS.map(([written]) => written);
  const got = MARKS.map((marks) =>
    shapes(`IN AREA ${corners.map((c, i) => `${marks[i]} ${c}`).join(" ")}`)
  );
  expect(got).toEqual([["Polygon"], ["Polygon"], ["Polygon"]]);
});

test("a radius no circle takes, none or over 50 NM, leaves numbered corners one area", () => {
  // `IN AREA 1. a 2. b 3. c 51 NM RADIUS`: the circle reader refuses 51 NM, and so must the
  // reading of numbered positions as centres, or the corners are drawn as points.
  const corners = POSITIONS.map(([written]) => written);
  const wrong: string[] = [];
  for (const marks of MARKS) {
    for (const form of FORMS) {
      for (const r of [0, 51, 500, 99999]) {
        const said = form?.(r);
        if (said === undefined || (said[2] > 0 && said[2] <= 50)) {
          continue;
        }
        for (let k = 3; k <= corners.length; k += 1) {
          // Before the first corner or after the last: words between two corners part the list
          // whatever they say, a radius or not, as other prose there does.
          for (const at of said[1] === "" ? [0] : [k - 1]) {
            const items = corners
              .slice(0, k)
              .map((c, i) => `${marks[i]} ${i === at ? `${said[0]}${c}${said[1]}` : c}`);
            const text = `IN AREA ${items.join(" ")}`;
            const got = shapes(text);
            if (got.join() !== "Polygon") {
              wrong.push(`${text} => ${got.join()}`);
            }
          }
        }
      }
    }
  }
  for (const marks of MARKS) {
    for (const tail of ["RADIUS: 51 NM", "RADIUS: 0 NM", "WITHIN 51 NM", "RADIUS OF 99999 M"]) {
      for (let k = 3; k <= corners.length; k += 1) {
        const text = `IN AREA ${corners
          .slice(0, k)
          .map((c, i) => `${marks[i]} ${c}`)
          .join(" ")} ${tail}`;
        const got = shapes(text);
        if (got.join() !== "Polygon") {
          wrong.push(`${text} => ${got.join()}`);
        }
      }
    }
  }
  // Before the fix: all 228 drew the corners as points.
  expect(wrong).toEqual([]);
});

test("numbers and letters closed by a bracket and written on to their corners still number them", () => {
  // `IN AREA 1)55-00.0N 020-00.0E 2)56-00.0N ...`: before the fix, the 8 of these 24 with no
  // space after the bracket were points, each number named as text not read.
  const corners = POSITIONS.map(([written]) => written);
  const styles = [
    (i: number) => `${i + 1})`,
    (i: number) => `(${i + 1})`,
    (i: number) => `${String.fromCharCode(65 + i)})`,
    (i: number) => `(${String.fromCharCode(65 + i)})`
  ];
  const wrong: string[] = [];
  for (const style of styles) {
    for (let k = 3; k <= corners.length; k += 1) {
      for (const space of ["", " ", "\n"]) {
        const text = `IN AREA ${corners
          .slice(0, k)
          .map((c, i) => `${style(i)}${space}${c}`)
          .join(" ")}`;
        const got = shapes(text);
        if (got.join() !== "Polygon") {
          wrong.push(`${JSON.stringify(text)}: ${got.join()}`);
        }
      }
    }
  }
  expect(wrong).toEqual([]);
  // A number out of its order, written on to a corner, is still text not read.
  expect(shapes(`IN AREA 1)${corners[0]} 7)${corners[1]} 3)${corners[2]}`)).toEqual([
    "Point",
    "Point",
    "Point"
  ]);
});

test("the first item's radius words do not make the list after it an area or a line", () => {
  // Before the fix `ALONG LINES A. WITHIN 9 NM OF PSN a B. b c d` made b c d an area: the
  // WITHIN of a's radius was read as the heading of B. The words are a's also when no circle
  // takes them: a radius of nothing or over 50 NM, or a list that lost a member after a. A
  // heading before the first item still names what the items after it are. 372 of these
  // 2 880 lists were read wrong when only a circle's words were a's.
  const headings: readonly (readonly [string, string])[] = [
    ["ALONG LINES ", "LineString"],
    ["BETWEEN ", "LineString"],
    ["ALONG ", "LineString"],
    ["IN AREAS ", "Polygon"],
    ["AREAS BOUNDED BY ", "Polygon"]
  ];
  const marks = [...MARKS, ["1)", "2)"], ["", "B."]];
  const rest = POSITIONS.slice(1).map(([written]) => written);
  const wrong: string[] = [];
  for (const [heading, kind] of headings) {
    for (const form of FORMS) {
      for (const r of [9, 51.5, 51, 0]) {
        const [before, after] = form?.(r) ?? ["", "", 0];
        if (before === "") {
          continue;
        }
        for (const [a, b] of marks) {
          for (const lost of ["", " N5630 E02030"]) {
            for (const n of [2, 3]) {
              const text = `${heading}${a} ${before}${POSITIONS[0]?.[0]}${after}${lost} ${b} ${rest.slice(0, n).join(" ")}`;
              const read = locateText(text, "en", AREA).geometry.map((g) => g.shape.type);
              const first = r > 0 && r <= 50 && lost === "" ? "Polygon" : "Point";
              const expected = kind === "Polygon" && n < 3 ? ["Point", "Point"] : [kind];
              if (JSON.stringify(read) !== JSON.stringify([first, ...expected])) {
                wrong.push(`${text} => ${read.join(",")}`);
              }
            }
          }
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});
