import { pathDistanceM } from "../../src/foundation/distance";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { locateText } from "../../src/text/warning-text";

const NM = 1852;
const AREA = sjofartsverketNavtex.descriptor.serviceArea;

// The corners of KALININGRAD NAV WARN 283/26 (BR-161) and 280/26 (BR-42), as
// recorded in fixtures/sjofartsverket/2026-12-06/Navtex.html.
const BR161 =
  "55-09.50N 019-45.30E 55-09.50N 020-00.00E\n55-02.00N 020-00.00E 55-02.00N 019-39.60E";
const BR42 = "55-20.00N 020-08.00E 55-20.00N 020-25.00E\n55-07.60N 020-25.00E 55-07.60N 020-08.00E";
const HEAD = "SOUTHEASTERN BALTIC\nSHIPS EXERCISES 302100 UTC NOV THRU 312100 UTC DEC\n";
const TAIL = "\nCANCEL MESSAGE 312200 UTC DEC";

function shapes(text: string): string[] {
  return locateText(text, "en", AREA).geometry.map((g) =>
    g.shape.type === "Polygon"
      ? `Polygon of ${(g.shape.coordinates[0]?.length ?? 1) - 1}`
      : g.shape.type
  );
}

/** The rings drawn for a text, each as its corners in order of position, in sorted order. */
function rings(text: string): string[] {
  return locateText(text, "en", AREA)
    .geometry.flatMap((g) => (g.shape.type === "Polygon" ? [g.shape.coordinates[0] ?? []] : []))
    .map((ring) =>
      JSON.stringify(
        ring
          .slice(0, -1)
          .map((p) => p.map((v) => Number(v.toFixed(5))))
          .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0))
      )
    )
    .sort();
}

/** The ring of one area's corners read alone. */
const ringOf = (corners: string): string =>
  rings(`${HEAD}IN AREA TEMPORARILY DANGEROUS TO SHIPPING\n${corners}${TAIL}`)[0] ?? "";

describe("two areas in one warning", () => {
  test("each alone is a polygon of four corners", () => {
    const alone = (corners: string): string[] =>
      shapes(`${HEAD}IN AREA TEMPORARILY DANGEROUS TO SHIPPING\n${corners}${TAIL}`);
    expect([alone(BR161), alone(BR42)]).toEqual([["Polygon of 4"], ["Polygon of 4"]]);
  });

  test("numbered 1. and 2., they stay two polygons", () => {
    const text = `${HEAD}IN AREAS TEMPORARILY DANGEROUS TO SHIPPING\n1. ${BR161}\n2. ${BR42}${TAIL}`;
    // Before the fix: ["Polygon of 8"], one ring through all eight corners that crosses itself.
    expect(shapes(text)).toEqual(["Polygon of 4", "Polygon of 4"]);
  });

  test("a boat inside either area is inside what is drawn", () => {
    const nearest = (text: string, boat: readonly [number, number]): number =>
      Math.min(
        ...locateText(text, "en", AREA).geometry.map((g) => pathDistanceM([boat, boat], g.shape))
      ) / NM;
    const both = `${HEAD}IN AREAS TEMPORARILY DANGEROUS TO SHIPPING\n1. ${BR161}\n2. ${BR42}${TAIL}`;
    const inFirst = [19.73, 55.125] as const;
    const inSecond = [20.3, 55.25] as const;
    // Before the fix: 1.9 NM, outside the default alert distance of 1 NM.
    expect(nearest(both, inFirst)).toBe(0);
    // The second area is drawn too, not the first twice: the boat in it is outside BR-161 alone.
    const first = `${HEAD}IN AREA TEMPORARILY DANGEROUS TO SHIPPING\n${BR161}${TAIL}`;
    expect(nearest(first, inSecond)).toBeGreaterThan(1);
    expect(nearest(both, inSecond)).toBe(0);
  });

  test("lettered A. and B., the second is an area too", () => {
    const text = `${HEAD}IN AREAS TEMPORARILY DANGEROUS TO SHIPPING\nA. ${BR161}\nB. ${BR42}${TAIL}`;
    // Before the fix: ["Polygon of 4", "Point", "Point", "Point", "Point"].
    expect(shapes(text)).toEqual(["Polygon of 4", "Polygon of 4"]);
    // Both areas, not one of them twice.
    expect(rings(text)).toEqual([ringOf(BR161), ringOf(BR42)].sort());
  });

  test("a first marker with PSN or spaces after it still parts the two areas", () => {
    const parted = (one: string, two: string): string[] =>
      shapes(
        `${HEAD}IN AREAS TEMPORARILY DANGEROUS TO SHIPPING\n${one}${BR161}\n${two}${BR42}${TAIL}`
      );
    // Before the fix: ["Polygon of 8"] for both, as only the second marker was seen.
    expect(parted("1. PSN ", "2. PSN ")).toEqual(["Polygon of 4", "Polygon of 4"]);
    expect(parted("1.       ", "2. ")).toEqual(["Polygon of 4", "Polygon of 4"]);
  });

  test("a corner lost from the second area leaves the first a polygon", () => {
    const broken = BR42.replace(/020-08\.00E$/, "020-08.0OE");
    const text = `${HEAD}IN AREAS TEMPORARILY DANGEROUS TO SHIPPING\nA. ${BR161}\nB. ${broken}${TAIL}`;
    // Before the fix: seven points, the intact first area among them.
    expect(shapes(text)).toEqual(["Polygon of 4", "Point", "Point", "Point"]);
  });

  test("a corner lost at the end of area 1. leaves area 2. a polygon", () => {
    const lost = "55 31.52 019 49.77";
    const text = (one: string, two: string): string =>
      `${HEAD}IN AREAS TEMPORARILY DANGEROUS TO SHIPPING ${one} ${BR161} ${lost} ${two} ${BR42}${TAIL}`;
    expect(shapes(text("A.", "B."))).toEqual(["Point", "Point", "Point", "Point", "Polygon of 4"]);
    // Before the fix: eight points, as the unread corner took the `2.` after it as its minutes.
    expect(shapes(text("1.", "2."))).toEqual(["Point", "Point", "Point", "Point", "Polygon of 4"]);
  });

  test("a longitude cut short before the next list's number leaves that list a polygon", () => {
    // The last corner of the first area keeps its latitude and loses most of its longitude.
    const [a, b, c] = BR161.split(/(?<=E)\s+/);
    const cuts = [
      "020",
      "O20",
      "020-",
      "020°",
      "020 0",
      "020 08",
      "020 2.5",
      "020 08.0O",
      "O20 08.0"
    ];
    const markers = [
      ["1.", "2."],
      ["1)", "2)"],
      ["A.", "B."],
      ["A)", "B)"]
    ];
    const gaps = [" ", "  ", "\n", " \n", "\t"];
    const wrong: string[] = [];
    for (const cut of cuts) {
      for (const [one, two] of markers) {
        for (const gap of gaps) {
          for (const before of [" ", "\n"]) {
            const text = `${HEAD}IN AREAS TEMPORARILY DANGEROUS TO SHIPPING\n${one} ${a} ${b} ${c}${before}55-02.00N ${cut}${gap}${two} ${BR42}${TAIL}`;
            const got = shapes(text);
            if (got.join() !== "Point,Point,Point,Polygon of 4") {
              wrong.push(`${JSON.stringify([cut, one, gap, before])}: ${got.join()}`);
            }
          }
        }
      }
    }
    // Before the fix: 56 of these 360 drew points only, as a list number such as `2.` was taken for minutes.
    expect(wrong).toEqual([]);
  });

  test("numbered corners with the first repeated unnumbered close one polygon", () => {
    const [a, b, c, d] = BR161.split(/(?<=E)\s+/);
    const text = `${HEAD}IN AREA TEMPORARILY DANGEROUS TO SHIPPING\n1. ${a} 2. ${b} 3. ${c} 4. ${d} ${a}${TAIL}`;
    // Before the fix: five points, as the repeat made the last number stand before two positions.
    expect(shapes(text)).toEqual(["Polygon of 4"]);
  });

  test("an area with no corner read leaves the area beside it a polygon", () => {
    const unread = (corners: string): string =>
      corners.replace(/(\d{2}-\d{2}\.\d{2})([NS]) (\d{3}-\d{2}\.\d{2})([EW])/g, "$2$1 $4$3");
    const read = (one: string, two: string, three = ""): string[] =>
      shapes(`${HEAD}IN AREAS TEMPORARILY DANGEROUS TO SHIPPING\n${one}${two}${three}${TAIL}`);
    expect(unread(BR161)).toContain("N55-09.50 E019-45.30");
    // Before the fix: four points, as the last corner of the unread A was taken for B's.
    expect(read(`A. ${unread(BR161)}\n`, `B. ${BR42}`)).toEqual(["Polygon of 4"]);
    expect(read(`A. ${BR161}\n`, `B. ${unread(BR42)}`)).toEqual(["Polygon of 4"]);
    expect(read(`A. ${BR161}\n`, `B. ${unread(BR42)}\n`, `C. ${BR42}`)).toEqual([
      "Polygon of 4",
      "Polygon of 4"
    ]);
    // Each polygon is the area that was read, not the other one drawn again.
    const ringsOf = (one: string, two: string, three = ""): string[] =>
      rings(`${HEAD}IN AREAS TEMPORARILY DANGEROUS TO SHIPPING\n${one}${two}${three}${TAIL}`);
    expect(ringsOf(`A. ${unread(BR161)}\n`, `B. ${BR42}`)).toEqual([ringOf(BR42)]);
    expect(ringsOf(`A. ${BR161}\n`, `B. ${unread(BR42)}`)).toEqual([ringOf(BR161)]);
    expect(ringsOf(`A. ${BR161}\n`, `B. ${unread(BR42)}\n`, `C. ${BR42}`)).toEqual(
      [ringOf(BR161), ringOf(BR42)].sort()
    );
    const text = `${HEAD}IN AREAS TEMPORARILY DANGEROUS TO SHIPPING\nA. ${unread(BR161)}\nB. ${BR42}`;
    expect(locateText(text, "en", AREA).unlocatedReason).toContain(
      "in a notation that is not read"
    );
  });
});
