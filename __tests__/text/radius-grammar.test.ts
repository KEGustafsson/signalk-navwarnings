import { haversineM } from "../../src/foundation/distance";
import { shapePositions, type Position, type WarningGeometry } from "../../src/foundation/geometry";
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
  // A circle starts where its radius does, so one of several items may come before the others.
  const south = (g: WarningGeometry): number => shapePositions(g.shape)[0]?.[1] ?? 0;
  return [...locateText(text, "en", AREA).geometry]
    .sort((a, b) => south(a) - south(b))
    .map(({ shape }, i) => {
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

test("a radius is that of the position after the words for what it is around", () => {
  const wrong: string[] = [];
  const check = (text: string, want: string): void => {
    const { unlocatedReason = "" } = locateText(text, "en", AREA);
    // One that is not drawn is named.
    if (radii(text) !== want || unlocatedReason.includes("NM") === want.includes("2.00")) {
      wrong.push(`${text}: ${radii(text)} ${unlocatedReason}`);
    }
  };
  for (const thing of ["THE WRECK", "M/V SHARK", "PLATFORM X-1", "BUOY NO. 5", "BUOY NO.5"]) {
    for (const words of [
      `KEEP CLEAR WITHIN 2 NM OF ${thing}`,
      `RADIUS OF 2 NM AROUND ${thing}`,
      `2 NM RADIUS SAFETY ZONE AROUND ${thing}`,
      `2 NM RADIUS EXCLUSION ZONE CENTRED ON ${thing}`
    ]) {
      for (const lead of [" ", " IN ", " IN POSITION ", "\n"]) {
        check(`${words}${lead}${C}`, "2.00");
        for (const joint of JOINTS) {
          check(`BUOY ${C} UNLIT${joint}${words}${lead}${NEXT}`, "-,2.00");
        }
      }
      if (!/\d$/.test(thing)) {
        check(`${words}: A. ${C} B. ${NEXT}`, "2.00,2.00");
      }
      // The number or letter of the next item parts them.
      for (const label of ["B. ", "(B) ", "2) "]) {
        check(`BUOY ${C} UNLIT. ${words}\n${label}${NEXT}`, "-,-");
      }
    }
  }
  // Before the fix the first of the two had the circle, or it was only named.
  expect(wrong).toEqual([]);
});

test("a radius before the first number or letter is that of each item, whatever its words", () => {
  const lead = "IN AREAS WITHIN 2 NM OF: ";
  // As HYDROPAC 3734/26, with words after its positions.
  for (const words of ["", ", 22 DEC", ". WIDE BERTH REQUESTED", ", UNLIT", ", SITE NORTH"]) {
    expect([words, radii(`${lead}A. ${C}${words}. B. ${NEXT}${words}.`)]).toEqual([
      words,
      "2.00,2.00"
    ]);
    expect(radii(`${lead}1) ${C}${words}\n2) WRECK ${NEXT}\n3) ${LAST}`)).toBe("2.00,2.00,2.00");
  }
  expect(radii(`${lead}A. ${C}, 22 DEC. B. ${NEXT}, RADIUS 3 NM. C. ${LAST}`)).toBe(
    "2.00,3.00,2.00"
  );
  expect(radii(`A. WITHIN 2 NM OF ${C}, UNLIT. B. ${NEXT}`)).toBe("2.00,-");
  // One that an item cannot have, as it has two positions or one that was not read, is named.
  for (const items of [
    `A. ${C}, 22 DEC. B. ${NEXT} AND ${LAST}`,
    `A. ${C} B. 5X-00.0N 021-00.0E, 22 DEC. C. ${LAST}`,
    `A. ${C}, UNLIT. B. AREA BOUNDED BY ${C}, ${NEXT}, ${LAST}`,
    `PLATFORMS A ${C}, B ${NEXT}`
  ]) {
    // Before the fix the first item had the circle, and nothing was said of the others.
    expect([items, locateText(lead + items, "en", AREA).unlocatedReason]).toEqual([
      items,
      expect.stringContaining('"WITHIN 2 NM" is a distance that is not drawn')
    ]);
  }
});

test.each([
  [`WRECK IN ${C}. 500 METRES RADIUS EXCLUSION ZONE CENTRED ON ${NEXT}`, "-,0.27"],
  [`EXERCISES IN ${C}. WITHIN A 3 NM RADIUS CIRCLE CENTRED ON ${NEXT}`, "-,3.00"],
  [`WRECK IN ${C}. IN A CIRCLE, RADIUS 3 NM, WITH ITS CENTRE IN ${NEXT}`, "-,3.00"],
  [`BUOY UNLIT IN ${C}.\n2 NM RADIUS EXCLUSION ZONE ESTABLISHED IN ${NEXT}.`, "-,2.00"],
  [`BUOY ${C} MISSING, 2 NM RADIUS SAFETY ZONE AROUND PLATFORM ${NEXT}`, "-,2.00"],
  [`WRECK IN ${C}. RADIUS 2 NM EXCLUSION ZONE CENTRED ON 5X-00.0N 021-00.0E`, "-"],
  [`BUOY ${C} UNLIT, KEEP CLEAR WITHIN 2 NM OF PLATFORM ALPHA`, "-"],
  // A centre named on the same line is that one, also when another radius stands after it.
  [`BUOY ${C}; 2 NM RADIUS CENTRED ON ${NEXT} UNLIT, 3 NM RADIUS ${LAST}`, "-,2.00,3.00"],
  [`WITHIN 2 NM CENTRED ON ${C} IN DEPTH 20 M; RADIUS OF 3 NM ${NEXT}`, "2.00,3.00"],
  [`RADIUS: 3 NM, CENTRE: ${C}, AREA, SAFETY RADIUS 1 NM: ${NEXT} UNLIT`, "3.00,1.00"],
  [`WRECK ${C}. 2 NM RADIUS EXCLUSION ZONE\nCENTRED ON ${NEXT}`, "-,2.00"],
  [`WRECK ${C} AND 2 NM RADIUS\nCENTRE LINE A. ${NEXT}`, "2.00,-"],
  [`WRECK ${C} 2 NM AROUND 1) ${NEXT}`, "2.00,-"],
  // The depth is no radius.
  [`WRECK ${C} IN DEPTH 20 M\nRADIUS 2 NM FROM POSITION`, "2.00"],
  [`WRECK ${C} IN DEPTH 20 M RADIUS OF ABOUT 2 NM FROM ${NEXT}`, "-,2.00"],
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
