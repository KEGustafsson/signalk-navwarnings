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

/** The types of the shapes read from `text`. */
const shapes = (text: string): string[] =>
  locateText(text, "en", AREA).geometry.map((g) => g.shape.type);

/** The number in POSITIONS of the item at `p`, or -1. */
const itemAt = ([lon, lat]: Position): number =>
  POSITIONS.findIndex(([, [x, y]]) => Math.abs(x - lon) < 1e-4 && Math.abs(y - lat) < 1e-4);

/** What `text` is read as, by item: the radius in NM of the circle around it, `Point`, or `Corner`
 *  of an area. An item read twice has both, and what is read at no item stands after the last. */
function byItem(text: string): string[] {
  const items: string[] = [];
  for (const { shape } of locateText(text, "en", AREA).geometry) {
    const ring = shape.type === "Polygon" ? (shape.coordinates[0] ?? []) : [];
    const [north, south] = [ring[0], ring[18]];
    const circle = ring.length === 37 && north !== undefined && south !== undefined;
    const radius = circle ? Math.round((haversineM(north, south) / 2 / NM) * 10) / 10 : undefined;
    const read = String(radius ?? (shape.type === "Point" ? "Point" : "Corner"));
    const places = circle
      ? [[north[0], (north[1] + south[1]) / 2] as const]
      : shape.type === "Point"
        ? [shape.coordinates]
        : ring.slice(0, -1);
    for (const place of places) {
      const item = itemAt(place);
      const at = item === -1 ? POSITIONS.length : item;
      items[at] = items[at] === undefined ? read : `${items[at]} and ${read}`;
    }
  }
  return items;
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
        const one = forms.findIndex((f) => f !== undefined);
        if (one === -1) {
          continue;
        }
        const items = forms.map((form, i) => {
          const [before, after, nm] = form?.(i + 2) ?? ["", "", undefined];
          const text = `${marks[i]} ${before}${POSITIONS[i]?.[0]}${after}`;
          return { text, after, want: nm ?? "Point" };
        });
        // Three or more in a row before the first radius are the corners of an area. A radius after
        // the last of them is no corner's, and named. Two alone make no area, which is named.
        const last = items[one]?.after === "" ? one - 1 : one;
        const want = items.map((item, i) => (last >= 2 && i <= last ? "Corner" : item.want));
        const named = last >= 2 ? last === one : last === 1 && last < one;
        const text = `IN AREAS ${items.map((item) => item.text).join(" ")}`;
        const got = byItem(text);
        const reason = locateText(text, "en", AREA).unlocatedReason;
        if (got.join() !== want.join() || named !== (reason?.includes("not drawn") ?? false)) {
          wrong.push(`${text} => ${JSON.stringify(got)} ${reason}`);
        }
      }
    }
  }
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
  // `IN AREA 1. a 2. b 3. c 51 NM RADIUS`: before the fix each drew the corners as points.
  const corners = POSITIONS.map(([written]) => written);
  const tails = FORMS.flatMap((form) => [0, 51, 500, 99999].map((r) => form?.(r)))
    .filter((said) => said !== undefined && said[1] !== "" && (said[2] <= 0 || said[2] > 50))
    .map((said) => said?.[1] ?? "");
  const wrong: string[] = [];
  for (const marks of MARKS) {
    for (const tail of [
      ...tails,
      " RADIUS: 51 NM",
      " RADIUS: 0 NM",
      " WITHIN 51 NM",
      " RADIUS OF 99999 M"
    ]) {
      for (let k = 3; k <= corners.length; k += 1) {
        const items = corners.slice(0, k).map((c, i) => `${marks[i]} ${c}`);
        const text = `IN AREA ${items.join(" ")}${tail}`;
        const got = shapes(text);
        if (got.join() !== "Polygon") {
          wrong.push(`${text} => ${got.join()}`);
        }
      }
    }
  }
  expect(tails.length).toBeGreaterThan(5);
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
});

test("the first item's radius words do not make the list after it an area or a line", () => {
  // Before the fix `LINES JOINING A. WITHIN 9 NM OF PSN a B. b c d` made b c d an area: the
  // WITHIN of a's radius was read as the heading of B. The words are a's also when no circle
  // takes them: a radius of nothing or over 50 NM, or a list that lost a member after a. A
  // heading before the first item still names what the items after it are. 372 of these
  // 2 880 lists were read wrong when only a circle's words were a's.
  const headings: readonly (readonly [string, string])[] = [
    ["ALONG LINES JOINING ", "LineString"],
    ["CABLES ", "LineString"],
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
        // `AREA WITH A RADIUS OF` has a heading of its own.
        if (before === "" || before.startsWith("AREA")) {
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
