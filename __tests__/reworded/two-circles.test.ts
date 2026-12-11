import { haversineM } from "../../src/foundation/distance";
import type { Position } from "../../src/foundation/geometry";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { locateText } from "../../src/text/warning-text";

const NM = 1852;
const AREA = sjofartsverketNavtex.descriptor.serviceArea;

/** Each shape as its kind and, for a circle, its radius in NM around `centres[i]`. */
function read(text: string, centres: readonly Position[]): string[] {
  return locateText(text, "en", AREA).geometry.map((g, i) => {
    const ring = g.shape.type === "Polygon" ? g.shape.coordinates[0] : undefined;
    const first = ring?.[0];
    const centre = centres[i];
    return ring?.length === 37 && first !== undefined && centre !== undefined
      ? `circle ${(haversineM(centre, first) / NM).toFixed(1)} NM`
      : g.shape.type;
  });
}

test("two circles in one sentence each keep their own radius", () => {
  // The line of LATVIAN NAV WARN 029/26 (fixtures/sjofartsverket/2026-12-06/Navtex.html),
  // "IN M2 AREA WITH A RADIUS OF 9 NM FROM CENTER PSN 56-43.00N 020-53.00E",
  // with a second circle added in the form the plan lists first, `WITHIN n NM OF`.
  const text =
    "FIRING EXERCISE IN PROGRESS\n" +
    "IN AREAS WITHIN 9 NM OF PSN 56-43.00N 020-53.00E AND WITHIN 5 NM OF PSN 57-10.00N 020-40.00E\n" +
    "AREA CLOSED FOR NAVIGATION DURING EXERCISE";
  const centres: Position[] = [
    [20 + 53 / 60, 56 + 43 / 60],
    [20 + 40 / 60, 57 + 10 / 60]
  ];
  // Before the fix: ["circle 5.0 NM", "Point"]. The first position takes the radius
  // written for the second, and the second is left a point.
  expect(read(text, centres)).toEqual(["circle 9.0 NM", "circle 5.0 NM"]);
});

test("a centre written APPROX. keeps its own radius", () => {
  const text =
    "FIRING EXERCISE IN PROGRESS\n" +
    "IN AREAS WITHIN 9 NM OF PSN 56-43.00N 020-53.00E AND WITHIN 5 NM FROM APPROX. 57-10.00N 020-40.00E\n" +
    "AREA CLOSED FOR NAVIGATION DURING EXERCISE";
  const centres: Position[] = [
    [20 + 53 / 60, 56 + 43 / 60],
    [20 + 40 / 60, 57 + 10 / 60]
  ];
  // Before the fix: ["circle 5.0 NM", "Point"].
  expect(read(text, centres)).toEqual(["circle 9.0 NM", "circle 5.0 NM"]);
});

test("a radius after AND with a comma before PSN keeps to its own centre", () => {
  const text =
    "FIRING EXERCISE IN PROGRESS\n" +
    "IN AREAS WITHIN 9 NM OF PSN 56-43.00N 020-53.00E AND AREA WITH RADIUS: 5 NM, PSN 57-10.00N 020-40.00E\n" +
    "AREA CLOSED FOR NAVIGATION DURING EXERCISE";
  const centres: Position[] = [
    [20 + 53 / 60, 56 + 43 / 60],
    [20 + 40 / 60, 57 + 10 / 60]
  ];
  // Before the fix: ["circle 5.0 NM", "Point"].
  expect(read(text, centres)).toEqual(["circle 9.0 NM", "circle 5.0 NM"]);
  const approx = text.replace(", PSN 57-10.00N", ", PSN APPROX. 57-10.00N");
  // Before the fix: ["circle 5.0 NM", "Point"], as `PSN APPROX.` was not a position word here.
  expect(read(approx, centres)).toEqual(["circle 9.0 NM", "circle 5.0 NM"]);
  // Without AND, a radius after a position and a comma stays with that position.
  const listed = "PSN 56-43.00N 020-53.00E, RADIUS 2 NM, PSN 57-10.00N 020-40.00E, RADIUS 3 NM";
  expect(read(listed, centres)).toEqual(["circle 2.0 NM", "circle 3.0 NM"]);
});

test("the end of a number cut off by the search is not read as a radius", () => {
  const centre: Position[] = [[20, 55]];
  const shape = (spaces: number): string[] =>
    read(`150000 M RADIUS${" ".repeat(spaces)}55-00.0N 020-00.0E`, centre);
  // 150 km is over the limit for a radius, whole or cut to 50000 M at the search's start.
  // Before the fix: ["circle 27.0 NM"] with 106 spaces.
  expect([shape(105), shape(106)]).toEqual([["Point"], ["Point"]]);
  // 15 km is within it: read whole, or not at all once its first digit is outside the search.
  // Before the fix, with 107 spaces: ["circle 2.7 NM"], the 5000 M after the cut.
  const near = (spaces: number): string[] =>
    read(`15000 M RADIUS${" ".repeat(spaces)}55-00.0N 020-00.0E`, centre);
  expect([near(106), near(107)]).toEqual([["circle 8.1 NM"], ["Point"]]);
});

test("a radius stated for a position that is not read goes to no other position", () => {
  const centres: Position[] = [[20, 55]];
  // The second centre is written hemisphere first, which is not read (plan §5).
  const unread = "PSN N56-00.0 E021-00.0";
  const read1 = "PSN 55-00.0N 020-00.0E";
  // Before the fix: ["circle 5.0 NM"] for each. The first circle took the radius the
  // unread centre was written with.
  expect([
    read(`WITHIN 9 NM OF ${read1} AND AREA WITH RADIUS: 5 NM, ${unread}`, centres),
    read(`WITHIN 9 NM OF ${read1} AND WITHIN 5 NM OF ${unread}`, centres)
  ]).toEqual([["circle 9.0 NM"], ["circle 9.0 NM"]]);
  // Without AND, a radius after a position and a comma stays with that position, read
  // or not. Before the fix: ["circle 2.0 NM"].
  expect(read(`${unread}, RADIUS 2 NM, ${read1}`, centres)).toEqual(["Point"]);
  // A centre whose latitude has an O for a zero: only its longitude is named as a
  // problem, and the rest of the coordinate is part of the centre too. Before the fix:
  // ["circle 5.0 NM"].
  expect(
    read(`WITHIN 9 NM OF ${read1} AND AREA WITH RADIUS: 5 NM, PSN O56-00.0N 021-00.0E`, centres)
  ).toEqual(["circle 9.0 NM"]);
  // Nor does one stated before it. Before the fix: ["circle 9.0 NM"].
  expect(read(`WITHIN 9 NM OF ${unread} AND ${read1}`, centres)).toEqual(["Point"]);
  // The radius stated for the read centre is still its own.
  expect(read(`WITHIN 9 NM OF ${unread} AND WITHIN 5 NM OF ${read1}`, centres)).toEqual([
    "circle 5.0 NM"
  ]);
});

test("a radius of the next centre does not hide one stated before it for this centre", () => {
  const centres: Position[] = [
    [20, 55],
    [21, 56]
  ];
  const a = "PSN 55-00.0N 020-00.0E";
  const b = "PSN 56-00.0N 021-00.0E";
  // Before the fix: ["Point", "circle 5.0 NM"]. The 5 NM radius was found last after the
  // first centre and, as the second centre's, set aside, and the 2 NM before it with it.
  expect([
    read(`${a} RADIUS 2 NM AND WITHIN 5 NM OF ${b}`, centres),
    read(`${a} 2 NM RADIUS, AND 5 NM AROUND ${b}`, centres)
  ]).toEqual([
    ["circle 2.0 NM", "circle 5.0 NM"],
    ["circle 2.0 NM", "circle 5.0 NM"]
  ]);
  // One radius for each centre, each before its own, is read as before.
  expect(read(`WITHIN 2 NM OF ${a} AND WITHIN 5 NM OF ${b}`, centres)).toEqual([
    "circle 2.0 NM",
    "circle 5.0 NM"
  ]);
});

test("a radius kept back for a centre that is not read leaves the next list its area word", () => {
  const corners =
    "B. 55-20.00N 020-08.00E 55-20.00N 020-25.00E\n55-07.60N 020-25.00E 55-07.60N 020-08.00E";
  const kinds = (text: string): string[] =>
    locateText(text, "en", AREA).geometry.map((g) => g.shape.type);
  // Before the fix: four points. The radius of A, which is not read, moved the start of the
  // search for B's area word past AREAS and WITHIN.
  expect([
    kinds(`IN AREAS A. WITHIN 9 NM OF PSN N56-00.0 E021-00.0\n${corners}`),
    kinds(`IN AREAS A. PSN N56-00.0 E021-00.0\n${corners}`)
  ]).toEqual([["Polygon"], ["Polygon"]]);
});

test("a lone centre with a radius, next to a position not read in its list, stays a point", () => {
  // Before the fix: a 9 NM circle. The list lost its second member, and the position left
  // of it was read as a circle all the same.
  expect(
    locateText(
      "IN AREA RADIUS: 9 NM PSN 55-00.0N 020-00.0E N56-00.0 E021-00.0",
      "en",
      AREA
    ).geometry.map((g) => g.shape.type)
  ).toEqual(["Point"]);
});

test("a lone centre with a radius, lettered in a list with an area, keeps its circle", () => {
  const text =
    "A. WITHIN 9 NM OF PSN 55-00.0N 020-00.0E B. 56-00.0N 021-00.0E 56-01.0N 021-00.0E 56-01.0N 021-01.0E";
  // Before the fix: ["Point", "Polygon"]. A and B were read as one list split by their
  // letters, and A's part was a point whatever radius it had. B's area comes from a heading
  // before A; A's WITHIN is its radius, not B's area word, so with no heading B is points.
  expect([read(text, [[20, 55]]), read(`IN AREAS ${text}`, [[20, 55]])]).toEqual([
    ["circle 9.0 NM", "Point", "Point", "Point"],
    ["circle 9.0 NM", "Polygon"]
  ]);
});

test("a radius stated for a lone centre drawn as a point is still its own", () => {
  // Before the fix: ["Point", "circle 9.0 NM"]. The first centre's list lost a member, so it
  // is a point, and its radius went to the centre after it.
  expect(
    read("N5600 E02100 5500N 02000E 9 NM RADIUS 5700N 02200E", [
      [20, 55],
      [22, 57]
    ])
  ).toEqual(["Point", "Point"]);
});

test("a lone lettered centre keeps its circle when the position lettered before it is not read", () => {
  const kinds = (text: string): string[] => read(text, [[20, 55]]);
  // Before the fix: ["Point"] for the first. A, written hemisphere first, was counted as a
  // lost member of B's list, though B's letter stands between them.
  expect([
    kinds("IN AREAS A. N5600 E02100 B. 5500N 02000E 9 NM RADIUS"),
    kinds("IN AREAS B. 5500N 02000E 9 NM RADIUS"),
    // A member not read after B's letter is B's, and B is a point.
    kinds("IN AREAS B. WITHIN 9 NM OF PSN 5500N 02000E N5600 E02100"),
    // Two numbered positions read are corners of one list, which its lost first corner breaks.
    kinds("IN AREA 1. N5600 E02100 2. 5500N 02000E 3. 5500N 02100E")
  ]).toEqual([["circle 9.0 NM"], ["circle 9.0 NM"], ["Point"], ["Point", "Point"]]);
});

test("a lone lettered centre keeps its circle after any run of position words", () => {
  const words = ["PSN", "POSN", "POSN:", "POS.", "POSITION", "POSITION:", "POSITIONS"];
  const runs: string[][] = [[]];
  for (const w of words) {
    runs.push([w]);
    for (const v of words) {
      runs.push([w, v]);
      runs.push([w, v, "PSN"]);
    }
  }
  const marks: [string, string][] = [
    ["A.", "B."],
    ["A)", "B)"],
    ["(A)", "(B)"],
    ["1.", "2."],
    ["1)", "2)"],
    ["(1)", "(2)"]
  ];
  const wrong: string[] = [];
  let cases = 0;
  for (const [first, second] of marks) {
    for (const run of runs) {
      const lead = run.map((w) => `${w} `).join("");
      const text = `IN AREAS ${first} N5600 E02100 ${second} ${lead}5500N 02000E 9 NM RADIUS`;
      cases += 1;
      const got = read(text, [[20, 55]]).join(",");
      if (got !== "circle 9.0 NM") {
        wrong.push(`${text} => ${got}`);
      }
      // A member not read after the second marker and its words is that position's.
      const after = `IN AREAS ${first} 5600N 02100E ${second} ${lead}5500N 02000E N5530 E02030 9 NM RADIUS`;
      cases += 1;
      const late = read(after, [[21, 56]]).join(",");
      if (late !== "Point,Point") {
        wrong.push(`${after} => ${late}`);
      }
    }
  }
  // Before the fix 588 of these 1 272 cases were wrong: with two or more position words
  // after its letter, B lost its circle to A's unread position.
  expect(cases).toBe(1272);
  expect(wrong).toEqual([]);
});

test("a lone lettered centre keeps its circle when its letter is written on to a separator", () => {
  // `A. <not read> /B. b 9 NM RADIUS`: the lists join across `/`, so B's letter is found after
  // it too, and A's position is not B's lost member. A `/` straight after a figure is a date's
  // (`12/3.`), so it is written after a space here.
  const wrong: string[] = [];
  let cases = 0;
  for (const sep of [";", ",", ":", " /", " ;", " ,", " / "]) {
    for (const [first, second] of [
      ["A.", "B."],
      ["A)", "B)"],
      ["(A)", "(B)"],
      ["1.", "2."],
      ["1)", "2)"]
    ]) {
      for (const word of ["", "PSN "]) {
        const text = `IN AREAS ${first} N5600 E02100${sep}${second} ${word}5500N 02000E 9 NM RADIUS`;
        cases += 1;
        const got = read(text, [[20, 55]]).join();
        if (got !== "circle 9.0 NM") {
          wrong.push(`${text} => ${got}`);
        }
      }
    }
  }
  // Before the fix 10 of these 70 cases were wrong, all with ` /` before the letter.
  expect(cases).toBe(70);
  expect(wrong).toEqual([]);
});

test("a metre unit closed by a bracket is no list letter", () => {
  // `PSN a. (RADIUS OF 900 M) PSN b`: `M)` is the radius's unit, not an item's letter, so the
  // radius is b's.
  const wrong: string[] = [];
  let cases = 0;
  for (const amount of ["900", "50", "1500"]) {
    for (const form of [
      "(RADIUS OF # M)",
      "(RADIUS: # M)",
      "(WITHIN # M OF)",
      "(AREA WITH RADIUS # M)"
    ]) {
      for (const lead of ["", "PSN 5500N 02000E. ", "A) 5500N 02000E. "]) {
        const text = `${lead}${form.replace("#", amount)} PSN 5600N 02100E`;
        cases += 1;
        const centres: Position[] =
          lead === ""
            ? [[21, 56]]
            : [
                [20, 55],
                [21, 56]
              ];
        const got = read(text, centres).at(-1) ?? "";
        const want = `circle ${(Number(amount) / NM).toFixed(1)} NM`;
        if (got !== want) {
          wrong.push(`${text} => ${got}, not ${want}`);
        }
      }
    }
  }
  // Before the fix 18 of these 36 cases were wrong: `M)` bounded b's radius search.
  expect(cases).toBe(36);
  expect(wrong).toEqual([]);
});

test("a position word with a colon leads the radius on to the next centre", () => {
  // `WITHIN 9 NM OF PSN a AND RADIUS: 5 NM POSN: b`: `POSN:` introduces b as `POSN` does.
  const a = "5500N 02000E";
  const b = "5600N 02100E";
  const centres: Position[] = [
    [20, 55],
    [21, 56]
  ];
  const wrong: string[] = [];
  let cases = 0;
  for (const word of ["POSN:", "PSN:", "POS:", "POSITION:", "POSN", "POSN.", "PSN: APPROX."]) {
    for (const clause of ["AND RADIUS: 5 NM", "AND AREA WITH RADIUS: 5 NM,", "AND RADIUS 5 NM"]) {
      const text = `WITHIN 9 NM OF PSN ${a} ${clause} ${word} ${b}`;
      cases += 1;
      const got = read(text, centres).join();
      if (got !== "circle 9.0 NM,circle 5.0 NM") {
        wrong.push(`${text} => ${got}`);
      }
    }
    // Without AND, a radius after a comma stays with the position before.
    const text = `PSN ${a} RADIUS 2 NM, ${word} ${b}`;
    cases += 1;
    const got = read(text, centres).join();
    if (got !== "circle 2.0 NM,Point") {
      wrong.push(`${text} => ${got}`);
    }
  }
  // Before the fix 15 of these 28 cases were wrong: the radius went to the position before.
  expect(cases).toBe(28);
  expect(wrong).toEqual([]);
});

test("a radius written before the next item's number or letter is not that item's, however far from the area", () => {
  // `A. a b c <spaces> RADIUS: 9 NM (B) d`: the radius is written after A's corners, so `d`
  // stays a point, whether A's area was drawn or lost a corner. After `(B)` it is d's.
  const marks: [string, string][] = [
    ["A.", "B."],
    ["A)", "B)"],
    ["(A)", "(B)"],
    ["1.", "2."],
    ["1)", "2)"],
    ["(1)", "(2)"]
  ];
  const areas: [string, string][] = [
    ["5500N 02000E 5501N 02001E 5501N 02000E", "Polygon"],
    ["5500N 02000E N5530 E02030 5501N 02001E 5501N 02000E", "Point,Point,Point"]
  ];
  const wrong: string[] = [];
  let cases = 0;
  for (const [first, second] of marks) {
    for (const [corners, area] of areas) {
      for (const gap of [1, 30, 59, 60, 61, 90, 119, 121, 200]) {
        for (const wording of [
          "RADIUS: 9 NM",
          "RADIUS OF 9 NM",
          "9 NM RADIUS",
          "WITH A RADIUS OF 9 NM"
        ]) {
          const head = `IN AREAS ${first} ${corners}${" ".repeat(gap)}`;
          const centres: Position[] =
            area === "Polygon"
              ? [
                  [20, 55],
                  [22, 57]
                ]
              : [
                  [20, 55],
                  [21, 55],
                  [20, 55],
                  [22, 57]
                ];
          const expected: [string, string][] = [
            [`${head}${wording} ${second} 5700N 02200E`, `${area},Point`],
            [`${head}${second} ${wording} 5700N 02200E`, `${area},circle 9.0 NM`]
          ];
          for (const [text, want] of expected) {
            cases += 1;
            const got = read(text, centres).join();
            if (got !== want) {
              wrong.push(`${first}/${area}/${gap}/${wording}: ${got}, not ${want}`);
            }
          }
        }
      }
    }
  }
  // Before the fix 224 of these 864 cases were wrong: past the 60 characters an area's own
  // radius is looked for in, the next position took it.
  expect(cases).toBe(864);
  expect(wrong).toEqual([]);
});

test("a centre lettered alone after a circle described in words keeps its own circle", () => {
  // Only B's letter stands right before its position; A's is before WITHIN, so the two
  // positions are not numbered corners of one list. Before the fix: ["Point", "Point"].
  const text = "A. WITHIN 9 NM OF PSN 55-00.0N 020-00.0E B. 56-00.0N 021-00.0E 5 NM RADIUS";
  expect(
    read(text, [
      [20, 55],
      [21, 56]
    ])
  ).toEqual(["circle 9.0 NM", "circle 5.0 NM"]);
});

test("lettered centres with a radius written are each a shape, not corners of one area", () => {
  const a = "55-00.0N 020-00.0E";
  const b = "56-00.0N 021-00.0E";
  const c = "57-00.0N 020-00.0E";
  const centres: Position[] = [
    [20, 55],
    [21, 56],
    [20, 57]
  ];
  // Before the fix: ["Polygon"], a triangle through the three centres, with both radii lost.
  expect(read(`IN AREAS A. WITHIN 9 NM OF PSN ${a} B. ${b} C. ${c} 5 NM RADIUS`, centres)).toEqual([
    "circle 9.0 NM",
    "Point",
    "circle 5.0 NM"
  ]);
  // With no radius written they are the corners of one area, also when a radius follows
  // in a sentence of its own.
  expect(read(`IN AREA A. ${a} B. ${b} C. ${c}`, centres)).toEqual(["Polygon"]);
  expect(
    read(`IN AREA A. ${a} B. ${b} C. ${c}. DANGER WITHIN 2 NM OF PSN ${a}`, [
      [20, 55],
      [20, 55]
    ])
  ).toEqual(["Polygon", "circle 2.0 NM"]);
});

test("a centre introduced by POSITION. keeps the radius before it", () => {
  // Before the fix: ["circle 5.0 NM", "Point"], as the stop after POSITION ended a sentence.
  const text =
    "WITHIN 9 NM OF PSN 55-00.0N 020-00.0E AND AREA WITH RADIUS: 5 NM, POSITION. 56-00.0N 021-00.0E";
  expect(
    read(text, [
      [20, 55],
      [21, 56]
    ])
  ).toEqual(["circle 9.0 NM", "circle 5.0 NM"]);
});

describe("lettered centres and the radius reach of the circle reader", () => {
  const a = "55-00.0N 020-00.0E";
  const b = "56-00.0N 021-00.0E";
  const c = "57-00.0N 020-00.0E";
  const centres: Position[] = [
    [20, 55],
    [21, 56],
    [20, 57]
  ];

  test("a radius before the first centre makes them centres exactly when the circle reader reads it", () => {
    // The circle reader looks up to 120 characters back (radius.ts, leadStart). Before the
    // fix the list was looked at only 60 characters back, and 360 of these 786 failed: a
    // triangle through three centres, with the radius stated for the first one lost.
    const forms: [string, string][] = [
      ["WITHIN 5 NM OF PSN", "circle 5.0 NM"],
      ["RADIUS OF 5 NM FROM POSITION", "circle 5.0 NM"],
      ["5 CABLES AROUND PSN", "circle 0.5 NM"]
    ];
    const wrong: string[] = [];
    for (const [form, circle] of forms) {
      for (const space of [" ", "\n"]) {
        for (let n = 1; n <= 131; n += 1) {
          const text = `IN AREAS A. ${form}${space.repeat(n)}${a} B. ${b} C. ${c}`;
          const reach = text.indexOf(a) - text.indexOf(form) <= 120;
          const expected = reach ? [circle, "Point", "Point"] : ["Polygon"];
          const got = read(text, centres);
          if (got.join() !== expected.join()) {
            wrong.push(`${JSON.stringify(form + space)} x${n}: ${got.join()}`);
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  test("a radius after the next item's letter parts the corners exactly when that item's circle reader reads it", () => {
    // `A) a B) b C) c D) RADIUS: 5 NM, <spaces> PSN d`: the radius is d's when d's circle
    // reader reaches it, 120 characters back in its sentence, and the corners are points.
    // Past that it is no shape's, and the corners keep their area. Before the fix, 590 of
    // these 1 206 lost both: three points and no circle.
    const d = "58-00.0N 021-00.0E";
    const four: Position[] = [...centres, [21, 58]];
    const forms: [string, string][] = [
      ["RADIUS: 5 NM,", "circle 5.0 NM"],
      ["AREA WITH RADIUS: 5 NM,", "circle 5.0 NM"],
      ["WITHIN 5 NM OF", "circle 5.0 NM"]
    ];
    const wrong: string[] = [];
    let cases = 0;
    for (const [form, circle] of forms) {
      for (const [first, mark] of [
        ["A)", "D)"],
        ["A.", "D."]
      ]) {
        const second = first === "A)" ? "B)" : "B.";
        const third = first === "A)" ? "C)" : "C.";
        for (let n = 0; n <= 200; n += 1) {
          const text = `IN AREA ${first} ${a} ${second} ${b} ${third} ${c} ${mark} ${form}${" ".repeat(n)} PSN ${d}`;
          // The wording starts at RADIUS or WITHIN; AREA WITH only leads into it.
          const wording = text.indexOf(form) + (form.startsWith("AREA WITH ") ? 10 : 0);
          const reach = text.indexOf(d) - wording <= 120;
          const expected = reach ? ["Point", "Point", "Point", circle] : ["Polygon", "Point"];
          cases += 1;
          const got = read(text, four);
          if (got.join() !== expected.join()) {
            wrong.push(`${JSON.stringify(form)} ${mark} x${n}: ${got.join()}`);
          }
        }
      }
    }
    expect(cases).toBe(1206);
    expect(wrong).toEqual([]);
  });

  test("a unit cut off where the look ends is not a radius; one that ends there is", () => {
    // `RADIUS:5`, with no space, is no radius wording, and is text not read beside the last
    // corner; the look starts at one space. Before the fix, 7 of these 400 failed: `5 NMETRES` cut after `NM` split the
    // corners into points.
    const wrong: string[] = [];
    for (const unit of ["NMETRES", "NMI", "MX", "CABLESX", "CBLS2"]) {
      for (let n = 1; n <= 80; n += 1) {
        const text = `IN AREA A. ${a} B. ${b} C. ${c} RADIUS:${" ".repeat(n)}5 ${unit}`;
        const got = read(text, centres);
        if (got.join() !== "Polygon") {
          wrong.push(`${unit} x${n}: ${got.join()}`);
        }
      }
    }
    // With a unit that is one, the corners are centres while the radius is in reach of
    // the last of them, as the circle reader looks 60 characters on.
    for (let n = 1; n <= 80; n += 1) {
      const text = `IN AREA A. ${a} B. ${b} C. ${c} RADIUS:${" ".repeat(n)}5 NM`;
      const reach = text.length - (text.indexOf(c) + c.length) <= 60;
      const expected = reach ? ["Point", "Point", "circle 5.0 NM"] : ["Polygon"];
      const got = read(text, centres);
      if (got.join() !== expected.join()) {
        wrong.push(`NM x${n}: ${got.join()}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

test("a radius after a list that lost a member goes to no position after it", () => {
  // The list's positions are points, since a member was not read. Before the fix, all 72
  // failed: the radius stated after its last position read was taken by the
  // position after the list (`5501N 02001E 9 NM RADIUS 5700N 02200E`).
  const a = "5500N 02000E";
  const b = "5501N 02001E";
  const x = "5502N 02002E";
  const c = "5700N 02200E";
  const lost = ["N5600 E02100", "56-00.0N 021-00.0", "N56-00.0 E021-00.0", "5600N 0210OE"];
  const lists = (l: string): string[] => [
    `${a} ${l} ${b}`,
    `${l} ${a} ${b}`,
    `${a} ${l} ${b} ${x}`
  ];
  const radii = [
    "9 NM RADIUS",
    "RADIUS 9 NM",
    "RADIUS OF 9 NM",
    "WITHIN 9 NM",
    "9 CABLES RADIUS",
    "1500 M RADIUS"
  ];
  const wrong: string[] = [];
  for (const l of lost) {
    lists(l).forEach((list, i) => {
      // Every position read is a point, c among them: none dropped, none a shape.
      const expected = Array.from({ length: i === 2 ? 4 : 3 }, () => "Point").join();
      for (const radius of radii) {
        const text = `IN AREA ${list} ${radius} ${c}`;
        const got = locateText(text, "en", AREA).geometry.map((g) => g.shape.type);
        if (got.join() !== expected) {
          wrong.push(`${text}: ${got.join()}`);
        }
      }
    });
  }
  expect(wrong).toEqual([]);
});

test("a radius after an intact area or line in a lettered list goes to no part after it", () => {
  // Plan §5: a radius stated after a part's last position is not the next part's, whether
  // the part lost a member or is a whole area or line. Before the fix, 120 of these 240 failed:
  // `A. a b x RADIUS: 9 NM (B) d` drew a 9 NM circle at d.
  const [a, b, x, d] = ["5500N 02000E", "5501N 02001E", "5501N 02000E", "5700N 02200E"];
  const centre: Position = [22, 57];
  const parts: readonly (readonly [string, string, string])[] = [
    ["IN AREAS", `${a} ${b} ${x}`, "Polygon"],
    ["IN AREAS", `${a} ${b} ${x} ${a}`, "Polygon"],
    ["ALONG LINES", `${a} ${b}`, "LineString"],
    ["ALONG LINES", `${a} ${b} ${x}`, "LineString"]
  ];
  const marks = [
    ["A.", "B."],
    ["(A)", "(B)"],
    ["A)", "B)"],
    ["1.", "2."],
    ["1)", "2)"]
  ];
  const radii = [
    "9 NM RADIUS",
    "RADIUS 9 NM",
    "RADIUS: 9 NM",
    "RADIUS OF 9 NM",
    "WITH RADIUS 9 NM",
    "9 CABLES RADIUS",
    "WITHIN 9 NM",
    "AND WITHIN 9 NM",
    "1500 M RADIUS",
    "9 NM AROUND"
  ];
  const wrong: string[] = [];
  for (const [lead, list, kind] of parts) {
    for (const [ma, mb] of marks) {
      for (const radius of radii) {
        const text = `${lead} ${ma} ${list} ${radius} ${mb} ${d}`;
        const got = read(text, [centre, centre]);
        if (got.join() !== [kind, "Point"].join()) {
          wrong.push(`${text}: ${got.join()}`);
        }
      }
      // Controls: a radius after B's letter or after B's position is B's.
      for (const after of [`${mb} RADIUS: 9 NM ${d}`, `${mb} ${d} 9 NM RADIUS`]) {
        const text = `${lead} ${ma} ${list} ${after}`;
        const got = read(text, [centre, centre]);
        if (got.join() !== [kind, "circle 9.0 NM"].join()) {
          wrong.push(`${text}: ${got.join()}`);
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});

test("a radius in a clause after AND keeps to the centre that follows it", () => {
  // `WITHIN 9 NM OF PSN a AND RADIUS 5 NM PSN b`: before the fix, 72 of these 108 gave a
  // the 5 NM circle and left b a point, as only `AND ..., PSN` with a comma led on to b. With
  // a comma alone added (`AND RADIUS 5 NM, b`), 12 of these 120 failed on 33252f6.
  const a = "55-00.0N 020-00.0E";
  const b = "56-00.0N 021-00.0E";
  const centres: Position[] = [
    [20, 55],
    [21, 56]
  ];
  const firsts = [`WITHIN 9 NM OF PSN ${a}`, `PSN ${a} 9 NM RADIUS`, `RADIUS 9 NM PSN ${a}`];
  const radii = ["RADIUS 5 NM", "RADIUS OF 5 NM", "RADIUS: 5 NM", "AREA WITH RADIUS 5 NM"];
  const words = [
    "PSN",
    "POSITION",
    "POS.",
    "PSN APPROX.",
    ", PSN",
    ", POSITION",
    ",",
    "",
    "CENTRE",
    "POSN"
  ];
  const wrong: string[] = [];
  for (const first of firsts) {
    for (const radius of radii) {
      for (const word of words) {
        const text = `${first} AND ${radius}${word.startsWith(",") ? "" : " "}${word} ${b}`.replace(
          / +/g,
          " "
        );
        const got = read(text, centres);
        if (got.join() !== "circle 9.0 NM,circle 5.0 NM") {
          wrong.push(`${text}: ${got.join()}`);
        }
      }
    }
  }
  // Without AND a radius after a comma stays with the position before it, and so does one
  // closed by `AROUND` and a comma.
  expect(read(`PSN ${a}, RADIUS 2 NM, PSN ${b}`, centres)).toEqual(["circle 2.0 NM", "Point"]);
  expect(read(`PSN ${a}, RADIUS 2 NM, ${b}`, centres)).toEqual(["circle 2.0 NM", "Point"]);
  expect(read(`PSN ${a} 5 CABLES AROUND, ${b}`, centres)).toEqual(["circle 0.5 NM", "Point"]);
  expect(wrong).toEqual([]);
});

test("a radius after the next item's number or letter and words keeps to that item's centre", () => {
  // `WITHIN 9 NM OF PSN a (B) AREA WITH APPROX. RADIUS: 5 NM, PSN b`: before the fix, 144 of
  // these 378 gave a the 5 NM and left b a point. The stop of `APPROX.`, which ends no
  // sentence, was not allowed among the words after the letter. With `RADIUS: 5 NM,` and
  // a comma alone added, 84 of these 504 failed on 33252f6.
  const a = "55-00.0N 020-00.0E";
  const b = "56-00.0N 021-00.0E";
  const centres: Position[] = [
    [20, 55],
    [21, 56]
  ];
  const firsts = [`WITHIN 9 NM OF PSN ${a}`, `PSN ${a} 9 NM RADIUS`, `RADIUS 9 NM PSN ${a}`];
  const marks = ["B.", "(B)", "B)", "2.", "(2)", "2)"];
  const words = [
    "",
    "AREA WITH",
    "AREA WITH APPROX.",
    "APPROX.",
    "POS. AREA WITH",
    "DANGER AREA,",
    "AREA WITH POSN."
  ];
  const radii = [
    "RADIUS: 5 NM, PSN",
    "RADIUS 5 NM PSN",
    "RADIUS OF 5 NM, PSN APPROX.",
    "RADIUS: 5 NM,"
  ];
  const wrong: string[] = [];
  for (const first of firsts) {
    for (const mark of marks) {
      for (const word of words) {
        for (const radius of radii) {
          const text = `${first} ${mark} ${word} ${radius} ${b}`.replace(/ +/g, " ");
          const got = read(text, centres);
          if (got.join() !== "circle 9.0 NM,circle 5.0 NM") {
            wrong.push(`${text}: ${got.join()}`);
          }
        }
      }
    }
  }
  // With no number or letter and no AND, the radius stays with the position before it.
  expect(read(`PSN ${a} AREA WITH APPROX. RADIUS: 5 NM, PSN ${b}`, centres)).toEqual([
    "circle 5.0 NM",
    "Point"
  ]);
  expect(wrong).toEqual([]);
});

test("a list's first number or letter is found across any white space before its position", () => {
  // `IN AREAS A. N5600 E02100 B. <25 spaces> b 9 NM RADIUS`: before the fix, B's letter was
  // looked for only 24 characters back, and not before `POSN:`. Missed, the unread position
  // of A was counted as B's and B's circle was a point: 568 of these 700 failed on 33252f6.
  const b = "55-00.0N 020-00.0E";
  const centre: Position[] = [[20, 55]];
  const spaces = [" ", "\n", "\t", " \n ", "\r\n"];
  const words = ["", "PSN ", "PSN. ", "POSITIONS ", "POSN: "];
  const marks = ["B.", "(B)", "B)", "2."];
  const wrong: string[] = [];
  for (const mark of marks) {
    for (const space of spaces) {
      for (const word of words) {
        for (const n of [1, 10, 23, 24, 25, 40, 120]) {
          const text = `IN AREAS A. N5600 E02100 ${mark}${space.repeat(n)}${word}${b} 9 NM RADIUS`;
          const got = read(text, centre);
          if (got.join() !== "circle 9.0 NM") {
            wrong.push(`${JSON.stringify(text)}: ${got.join()}`);
          }
        }
      }
    }
  }
  // An unread position after B's letter is B's own, and B is a point.
  expect(read(`IN AREAS A. 57-00.0N 020-00.0E B. N5600 E02100 ${b} 9 NM RADIUS`, [])).toEqual([
    "Point",
    "Point"
  ]);
  expect(wrong).toEqual([]);
});
