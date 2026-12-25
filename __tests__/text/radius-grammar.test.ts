import { haversineM } from "../../src/foundation/distance";
import type { Position } from "../../src/foundation/geometry";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { locateText } from "../../src/text/warning-text";
import { readGap } from "../../src/text/lists";

const AREA = sjofartsverketNavtex.descriptor.serviceArea;
const C = "55-00.0N 020-00.0E";
const CENTRE: Position = [20, 55];
const NM = 1852;

// Every amount, unit and spacing the radius grammar (src/text/distance.ts) reads, in each
// wording it reads, before and after the centre.
const AMOUNTS = ["5", "05", "005", "0.5", "1,5", "12.25", "1500", "1500.5", "2 500", "09"];
const UNITS = ["NM", "NAUTICAL MILES", "NAUTICAL MILE", "CABLES", "CABLE", "CBLS", "CBL"];
const METRE_UNITS = ["METRES", "METERS", "M"];
const GAPS = [" ", "", "\n", "  "];
const FORMS: readonly ((amount: string) => string)[] = [
  (a) => `WITHIN ${a} OF PSN ${C}.`,
  (a) => `RADIUS OF ${a} FROM PSN ${C}.`,
  (a) => `RADIUS ${a} PSN ${C}.`,
  (a) => `RADIUS: ${a}, PSN ${C}.`,
  (a) => `PSN ${C} ${a} RADIUS.`,
  (a) => `PSN ${C} ${a} AROUND.`,
  (a) => `DANGER ${a} AROUND PSN ${C}.`,
  (a) => `PSN ${C}\n${a} RADIUS.`
];

function metres(amount: string, unit: string): number {
  const n = Number(amount.replace(" ", "").replace(",", "."));
  if (unit.startsWith("N")) {
    return n * NM;
  }
  return unit.startsWith("C") ? (n * NM) / 10 : n;
}

test("each radius the grammar reads makes a circle of that radius, not a point beside unread text", () => {
  const points: string[] = [];
  for (const form of FORMS) {
    for (const amount of AMOUNTS) {
      for (const unit of [...UNITS, ...METRE_UNITS]) {
        for (const gap of GAPS) {
          const m = metres(amount, unit);
          if (m <= 0 || m > 50 * NM) {
            continue;
          }
          const text = form(`${amount}${gap}${unit}`);
          const shapes = locateText(text, "en", AREA).geometry.map((g) => g.shape);
          const [only] = shapes;
          const ring = only?.type === "Polygon" ? only.coordinates[0] : undefined;
          const circle = shapes.length === 1 && ring?.length === 37;
          // Each vertex stands the stated radius from the centre: `1,5 NM` read as 15 NM, or
          // a unit read as another, is a circle of the wrong size.
          const sized = ring?.every((v) => Math.abs(haversineM(CENTRE, v) - m) <= m * 1e-6 + 0.01);
          if (!circle || sized !== true) {
            points.push(text);
          }
        }
      }
    }
  }
  // Before the fix: 215 of them, among them `WITHIN 05NM OF`, `RADIUS 1500.5 M`, `2 500M RADIUS`.
  expect(points).toEqual([]);
});

/** The radii in NM of the circles around C, NEXT and LAST, in that order; `-` for a point. */
const [NEXT, LAST] = ["56-00.0N 021-00.0E", "57-00.0N 022-00.0E"];
function radii(text: string): string {
  return locateText(text, "en", AREA)
    .geometry.map(({ shape }, i) => {
      const top = shape.type === "Polygon" ? shape.coordinates[0]?.[0] : undefined;
      return top === undefined ? "-" : (haversineM([20 + i, 55 + i], top) / NM).toFixed(2);
    })
    .join();
}
const JOINTS = [" ", ", ", ". ", "; ", "\n", ".\n", " AND "];

test("a radius after other words is that of the position before them, not of the one after it", () => {
  const words = [
    ...["UNLIT", "(WRECK)", "MARKED BY BUOY", "WITH SAFETY", "RACON (K)", "FL (2) 10S", "MO (A)"],
    ...["IN DEPTH 20 M", "IN DEPTH 20.5 M", "NEAR BUOY NO. 5 WEST", "(BUOY NO 7)"]
  ];
  const wrong: string[] = [];
  for (const between of words) {
    for (const form of ["RADIUS #", "# RADIUS", "RADIUS OF #", "WITHIN #"]) {
      for (const mark of [" ", ", ", "\n", " - "]) {
        for (const joint of JOINTS) {
          const rig = (centre: string, nm: number): string =>
            `${centre}${mark}${between} ${form.replace("#", `${nm} NM`)}`;
          const text = `RIGS ${rig(C, 2)}${joint}${rig(NEXT, 3)}`;
          if (radii(text) !== "2.00,3.00") {
            wrong.push(`${text}: ${radii(text)}`);
          }
        }
      }
    }
  }
  // Before the fix the first circle was drawn around the second position, and the other named.
  expect(wrong).toEqual([]);
  // One that stands between two stops, or after the last of several and more words, may be another's.
  for (const text of [
    `WRECKS IN ${C} AND ${NEXT}, UNLIT, RADIUS 2 NM, ${LAST}`,
    `WRECKS IN ${C}, ${NEXT}. RADIUS 2 NM. ${LAST}`,
    `WRECK ${C}. KEEP CLEAR WITHIN 2 NM. ${NEXT}`
  ]) {
    expect([text, radii(text).replace(/[-,]/g, "")]).toEqual([text, ""]);
    expect(locateText(text, "en", AREA).unlocatedReason).toContain(
      "is a distance that is not drawn"
    );
  }
});

test("each radius of a series is that of its own position, whatever words the items start with", () => {
  const wrong: string[] = [];
  const check = (text: string, want: string): void => {
    if (radii(text) !== want) {
      wrong.push(`${text}: ${radii(text)}`);
    }
  };
  for (const joint of JOINTS.slice(1)) {
    for (const start of ["IN POSITION", "AT", "CENTRE", "CENTRED ON", "WITH CENTRE IN", "PSN"]) {
      check(`${start} ${C}, RADIUS 2 NM${joint}${start} ${NEXT}, RADIUS 3 NM`, "2.00,3.00");
    }
    check(`IN ${C}, RADIUS 2 NM${joint}IN ${NEXT} LIGHT UNLIT`, "2.00,-");
    // `a, RADIUS 2 NM AND b` may give it to either.
    if (joint !== " AND ") {
      check(
        `RADIUS 1 NM: ${C}${joint}RADIUS 2 NM: ${NEXT}${joint}RADIUS 3 NM: ${LAST}`,
        "1.00,2.00,3.00"
      );
    }
  }
  // `FROM THE POSITION` is the one before it, however the next item starts.
  for (const words of [
    "WITHIN 2 NM FROM THE POINT",
    "2 NM RADIUS OF POSITION",
    "2 NM AROUND POSITION"
  ]) {
    for (const next of [
      ". IN",
      ".\nAT",
      "\nCENTRE",
      ", PSN",
      ".\n2. PSN",
      "\n2. PSN",
      "\n(2)",
      "; "
    ]) {
      check(`1. WRECK IN ${C}. PROHIBITED ${words}${next} ${NEXT}`, "2.00,-");
    }
  }
  // Before the fix each circle moved to the next position.
  expect(wrong).toEqual([]);
});

test.each([
  [`WRECK IN ${C}. CIRCLE WITH RADIUS 5 NM AND CENTRE IN ${NEXT}`, "-,5.00"],
  [`WRECK IN ${C}. RADIUS 2 NM APPROXIMATE POSITION ${NEXT}`, "-,2.00"],
  [`KEEP CLEAR WITHIN 2 NM OF APPROXIMATE POSITION ${C}`, "2.00"],
  [
    `MOORINGS OF A 2 NM RADIUS EACH,\nCENTRED IN THE FOLLOWING POSITIONS: A- ${C} B- ${NEXT}`,
    "2.00,2.00"
  ],
  [`GUNNERY IN ${C}, RADIUS 2 NM, FROM 120800 UTC TO 121600 UTC DEC`, "2.00"],
  [`GUNNERY IN ${C}, RADIUS 2 NM, AT 0800 UTC`, "2.00"],
  [`WRECK ${C}, RADIUS 2 NM, IN 20 M OF WATER`, "2.00"],
  // `RADIUS` between two distances is that of the one with no other word.
  [`WRECK ${C} 2 NM RADIUS\n3 NM EITHER SIDE`, "2.00"],
  [`WRECK ${C} 2 NM RADIUS 4 NM BERTH REQUESTED`, "2.00"],
  [`WRECK ${C} IN DEPTH 20 M RADIUS 2 NM AROUND THE POSITION`, "2.00"],
  [`WRECK ${C} RADIUS 2 NM\nRADIUS 3 NM AROUND ${NEXT}`, "2.00,3.00"]
])("%s: %s", (text, want) => {
  expect(radii(text)).toBe(want);
});

test("a list number or letter before a stop is none when a digit follows the stop", () => {
  // `51.` of `WITHIN 51.5 NM` was taken for a list number, so the words cut there kept
  // `WITHIN` for the next list. Before the fix 49 of these 50 texts were read wrong.
  const labels = (texts: readonly string[]): (string | undefined)[] =>
    texts.map((text) => readGap(text).label);
  const amounts = ["1", "5", "51", "A", "B"].flatMap((n) =>
    ["5", "05", "50"].flatMap((decimal) =>
      ["", "WITHIN ", "ALONG LINES "].map((lead) => `${lead}${n}.${decimal} NM`)
    )
  );
  expect(labels(amounts)).toEqual(amounts.map(() => undefined));
  expect(
    labels(["A. WITHIN 51.5 NM", "2)", "1. WRECK 2. BUOY 3.5 NM", "(B) 51.5 NM", "X 1) 0.5 NM"])
  ).toEqual(["A", "2", "2", "B", "1"]);
});
