import { shapePositions } from "../../src/foundation/geometry";
import { locateText } from "../../src/text/warning-text";

/** Plan §5: curly marks are read, and a notation that is not read is named as a position. */

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
const read = (text: string) => locateText(text, "en", WORLD);

test("curly second marks, and those of Windows-1252 text read as Latin-1, are second marks", () => {
  // USCG MSI 5507/2024 writes `38°19’30”N 76°16’40”W`. Before: "the text gives no position".
  const want = [[-(76 + 16 / 60 + 40 / 3600), 38 + 19 / 60 + 30 / 3600]];
  for (const [minute, second] of [
    ["’", "”"],
    ["'", '"'],
    ["’", "“"],
    ["\u0092", "\u0094"],
    ["′", "″"]
  ]) {
    const text = `MOORING AREA (38°19${minute}30${second}N 76°16${minute}40${second}W)`;
    const { geometry, unlocatedReason } = read(text);
    expect([text, geometry.flatMap((g) => shapePositions(g.shape)), unlocatedReason]).toEqual([
      text,
      want,
      undefined
    ]);
    const span = geometry[0]?.provenance === "parsed" ? geometry[0].span : undefined;
    expect(text.slice(span?.start, span?.end)).toBe(text.slice(14, -1));
  }
});

test.each([
  ["WRECK IN 55-31.1 NORTH 012-44.7 EAST", "55-31.1 NORTH"],
  ["WRECK IN 55.5167N 012.7450E", "55.5167N"],
  ["WRECK IN 55.5167° N, 12.7450° E", "55.5167° N"],
  ["WRECK IN 553106N 0124442E", "553106N"],
  ["WRECK IN 55 - 31.1 N 012 - 44.7 E", "55 - 31.1 N"],
  ["BOUNDED BY 40 DEGREES 21 MINUTES NORTH, 39 DEGREES", "40 DEGREES 21 MINUTES NORTH"],
  ["OBSTRUCTION 45 15 619N 066 05 285W", "45 15 619N"],
  // USCG MSI 57898/2026.
  ["DREDGING IN 29.22316, -81.0176", "29.22316, -81.0176"],
  ["WRECK IN -29.22316 151.0176", "-29.22316 151.0176"],
  // USCG MSI 50655/2026.
  ["VESSEL IN 70.5676°,-149.9409°", "70.5676°,-149.9409"],
  // A latitude that lost a digit: before, a point at 5-31.1N.
  ["WRECK IN *5-31.1N 012-44.7E", "5-31.1N"],
  ["WRECK IN 5 5-31.1N 012-44.7E", "5-31.1N"]
])("%s: the position is named, not denied", (text, named) => {
  // Before: "the text gives no position", but for the last two.
  const { geometry, unlocatedReason } = read(text);
  expect(geometry).toEqual([]);
  expect(unlocatedReason).toContain(
    `no position could be read from the text: "${named}" is a position in a notation that is not read`
  );
});

test("a time before a word that starts with a hemisphere letter or an O is no position", () => {
  const { geometry, unlocatedReason } = read("ENDED AT 11:59 ON 12 DEC. WRECK 55-31.1N 012-44.7E");
  expect([geometry.length, unlocatedReason]).toEqual([1, undefined]);
});

test.each([
  "38O-52-55.884N/077-01-54.876W",
  "4S-49-23.160N/074-02-03.552W",
  "41'-39-18.108N/070-06-56.808W",
  "3--48-53.280N 122-24-16.320W",
  "29\n-10-00.012N/079-49-59.988W",
  "3*-46-06N 128-50-31E",
  "49:29.763N 000°31.601W",
  // And a latitude not written as its longitude is: one part of it was not read.
  "41 20-10N 142-29-47E",
  "28- 15-15N 146-29-47E",
  "51 0255N 118 52.34W"
])("a coordinate with figures parted from it is none, and it is named: %s", (written) => {
  // Before the fix each but `49:29.763N` was a position at what is left of it, 52-55.884N for the
  // first.
  const { geometry, unlocatedReason } = read(`WRECK IN ${written}`);
  expect(geometry).toEqual([]);
  expect(unlocatedReason).toMatch(/^no position could be read from the text: /);
});

test("a position with too few or too many figures is named, and no area is drawn without it", () => {
  // USCG MSI 36100/2026: before the fix its second position was lost without a word.
  const { geometry, unlocatedReason } = read(
    "IN POSITION 41-59-01.284N 073-57-06.408W, IN POSITION 41-59-1.240N, 073-57-9.794W"
  );
  expect([geometry.length, unlocatedReason]).toEqual([
    1,
    'part of the text was not read as a position: "41-59-1.240N" is a position in a notation that ' +
      "is not read, and 1 more"
  ]);
  const corners = "51-10N 011-20E, 52-10N 012-20E, 53-10N 013-20E";
  for (const typo of [
    ...["54-1N014-20E", "54-1N 014-2E", "54-100N 0144-20E", "54-10014-20E", "54-10 014-20"],
    ...["54410N014-20E", "54-E0N014-20E", "54 1.5N014 2.5E", "54-10.N 2014-20E"]
  ]) {
    for (const list of [`${corners}, ${typo}`, `${typo}, ${corners}`]) {
      const area = read(`AREA BOUNDED BY ${list}`);
      const kinds = area.geometry.map((g) => g.shape.type);
      expect([list, kinds, area.unlocatedReason?.includes("was not read")]).toEqual([
        list,
        ["Point", "Point", "Point"],
        true
      ]);
    }
  }
});

test("a quotation mark may close a position; figures and a hemisphere more may not", () => {
  // Before the fix the first was not read, and the second a corner at 19 degrees west.
  for (const [text, want] of [
    ["WRECK IN '55-04.0N 021-04.0E'", ["Point"]],
    [
      "AREA BOUNDED BY '55-04.0N 021-04.0E', '56-04.0N 021-04.0E', '56-04.0N 022-04.0E'.",
      ["Polygon"]
    ],
    [
      "AREA BOUNDED BY 55-04.0N 021-04.0E, 56-04.0N 021-04.0E, 56-04.0N 019-11W83E",
      ["Point", "Point"]
    ]
  ] as const) {
    const { geometry, unlocatedReason } = read(text);
    const said = unlocatedReason?.includes("was not read") ?? false;
    expect([text, geometry.map((g) => g.shape.type), said]).toEqual([
      text,
      want,
      want.length === 2
    ]);
  }
});

test("a longitude alone is named with what is left of its latitude, but not with a distance", () => {
  const reason = (text: string): string | undefined => read(text).unlocatedReason;
  expect(reason("WRECK IN 55X04.0N 021-04.0E")).toBe(
    'no position could be read from the text: "55X04.0N 021-04.0E" is a longitude with no latitude'
  );
  for (const distance of ["RADIUS 500M", "RADIUS 500 M", "WITHIN 500 M OF"]) {
    const text = `WRECK IN 55-04.0N 021-04.0E. ${distance} 022-04.0E`;
    const named = distance.replace(" OF", "");
    expect([distance, reason(text)]).toEqual([
      distance,
      'part of the text was not read as a position: "022-04.0E" is a longitude with no latitude; ' +
        `the shapes do not show all the text states: "${named}" is a distance that is not drawn`
    ]);
  }
});

test("a comma with no space may part the positions of a list in any notation", () => {
  const lists = [
    "5531N,01244E,5631N,01244E,5631N,01444E",
    "5531.1N,01244.7E,5631.1N,01244.7E,5631.1N,01444.7E",
    "55-31N,012-44E,56-31N,012-44E,56-31N,014-44E",
    "55-31-06N,012-44-42E,56-31-06N,012-44-42E,56-31-06N,014-44-42E"
  ];
  // Before the fix the first two gave no position: the next figures looked written on to each.
  expect(
    lists.map((list) => {
      const { geometry, unlocatedReason } = read(`AREA BOUNDED BY ${list}`);
      return [list, geometry.map((g) => g.shape.type).join(), unlocatedReason];
    })
  ).toEqual(lists.map((list) => [list, "Polygon", undefined]));
});

test("a name and its bracket may be written on to a position", () => {
  for (const name of ["NO.3(", "BUOY P1(", "BUOY 12(", "1.(", "1)("]) {
    const { geometry, unlocatedReason } = read(`M-NAVIBUOY ${name}55-31.0N 012-45.0E) UNLIT`);
    // Before the fix: the figures of the name looked written on to the latitude.
    expect([name, geometry.flatMap((g) => shapePositions(g.shape)), unlocatedReason]).toEqual([
      name,
      [[12.75, 55 + 31 / 60]],
      undefined
    ]);
  }
});

test("a name and its colon may be written on to a position", () => {
  // PING AVINAV CHERBOURG 200/2025.
  const { geometry, unlocatedReason } = read("O10:49°29.763N - 000°31.601W");
  expect([geometry.length, unlocatedReason]).toEqual([1, undefined]);
});

test.each([
  "BOUNDED BY 10°S AND 131°W, SOUTHWARDS OF PARALLEL 60°S",
  "WARNINGS IN FORCE: 247/26, 248/26. TEL +44 1923 956574 OR 24 S",
  "SPEED 5 KNOTS, WIND 15 N 20 E"
])("a text without a position still says so: %s", (text) => {
  expect(read(text).unlocatedReason).toBe("the text gives no position");
});
