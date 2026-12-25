import { locateText } from "../../src/text/warning-text";
import { circleRadiiNm } from "../helpers/circles";

/** Plan §5: a wording that states more than the shapes draw is named, whatever its unit. */

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
const A = "10-00.0N 020-00.0E";
const UNITS = "NM NMI MILES CABLES METRES METER MTRS M KM YARDS YDS FEET FT N.M.".split(" ");
const AMOUNTS = ["5", "0.125", ".5", "2 1/2", "1-1/2", "5-10", "2,500", "ELEVEN", "ONE HUNDRED"];
/** The radius drawn, or whether the reason names the wording that `text` states. */
const answer = (text: string): [number | undefined, string | undefined] => {
  const located = locateText(text, "en", WORLD);
  return [circleRadiiNm(located)[0], located.unlocatedReason];
};

test("a radius in any unit and any amount is a circle or is named, never neither", () => {
  const wrong: string[] = [];
  for (const amount of [...AMOUNTS, "HALF A", "HALF", "ONE AND A HALF", "ONE HUNDRED AND TEN"]) {
    for (const unit of UNITS) {
      for (const text of [
        `WITHIN ${amount} ${unit} OF ${A}`,
        `WITHIN APPROX ${amount} ${unit} OF ${A}`,
        `WITHIN A DISTANCE OF ${amount} ${unit} FROM ${A}`,
        `RADIUS OF ${amount} ${unit} CENTRED ON ${A}`,
        `RADIUS OF ABOUT ${amount} ${unit} FROM ${A}`,
        `${amount} ${unit} RADIUS ${A}`,
        `DIAMETER OF ${amount} ${unit} CENTRED ON ${A}`,
        `CIRCLE OF ${amount} ${unit} CENTRED ON ${A}`,
        `WRECK ${A}. KEEP ${amount} ${unit} CLEAR.`,
        `RIG ${A}, SAFETY ZONE ${amount} ${unit}`
      ]) {
        const [radius, reason] = answer(text);
        if (radius === undefined && !/not drawn|not read/.test(reason ?? "")) {
          wrong.push(text);
        }
      }
    }
  }
  // Before the fix: 1 593 of these 1 820 were a point with no reason.
  expect(wrong).toEqual([]);
});

test("a width, a berth and a distance to keep clear are named in each of their wordings", () => {
  const phrases = [
    ...["ON EITHER SIDE", "TO EACH SIDE", "FROM EITHER SIDE", "FROM BOTH SIDES", "EITHER SIDE"].map(
      (side) => `# ${side}`
    ),
    ...["THE STERN", "THE BOW", "EITHER BOW", "SIDES"].map((part) => `# FROM ${part}`),
    ...["", ".", " OF", ". WIDE", " SECURITY"].flatMap((joint) =>
      ["BERTH", "RECEIPT", "CLEARANCE", "SAFETY ZONE"].map((word) => `#${joint} ${word}`)
    ),
    ...["BERTH", "SAFETY DISTANCE OF", "EXCLUSION ZONE", "TRACK WIDTH:", "WIDTH UP TO"].map(
      (word) => `${word} #`
    ),
    ...["KEEP # CLEAR", "REMAIN AT LEAST # AWAY", "STAY # OFF", "EXTENDING NORTH-EAST FOR #"],
    ...["WITHIN # EITHER SIDE", "WITHIN # CLEAR"]
  ];
  const silent = phrases.flatMap((phrase) =>
    UNITS.map(
      (unit) => `RIG ${A}. ${phrase.replace("#", `5 ${unit}`)} REQUESTED UNTIL 24 DEC`
    ).filter((text) => !answer(text)[1]?.includes("is a distance that is not drawn"))
  );
  // `FROM EITHER SIDE` and `5 NM. CLEARANCE` were not named by the first version of the six rules.
  expect(silent).toEqual([]);
});

test.each([
  // AVINAV BREST 243/2023, and two of IHM's own translations.
  ["AVOID TRAWLING AT LEAST 500 M FROM THIS POSITION.", "500 M FROM"],
  ["10 NM. AMPLE BERTHING SPACE IS REQUESTED.", "10 NM. AMPLE BERTHING"],
  ["10 MN OF REQUIRED BACKUP.", "10 MN OF REQUIRED BACKUP"]
])("a distance to keep is named: %s", (words, named) => {
  // Before the fix: a point, and no word of the distance.
  expect(answer(`WORKS IN ${A}. ${words}`)).toEqual([
    undefined,
    `the shapes do not show all the text states: "${named}" is a distance that is not drawn`
  ]);
});

test.each([
  [`CENTRELINE JOINING ${A} (WIDTH 2 NM) 11-00.0N 021-00.0E`, "LineString", "WIDTH 2 NM"],
  [`LINE JOINING ${A} (5 NM EITHER SIDE), 11-00.0N 021-00.0E`, "LineString", "5 NM EITHER SIDE"],
  [
    `AREA BOUNDED BY ${A}, 11-00.0N 020-00.0E (SAFETY ZONE 500 M), 11-00.0N 021-00.0E`,
    "Polygon",
    "ZONE 500 M"
  ]
])("a distance between the corners of a line or an area is named: %s", (text, type, named) => {
  // Before the fix: the shape, and no word of the distance, since the shape's text went over it.
  const { geometry, unlocatedReason } = locateText(text, "en", WORLD);
  expect([geometry.map((g) => g.shape.type), unlocatedReason]).toEqual([
    [type],
    `the shapes do not show all the text states: "${named}" is a distance that is not drawn`
  ]);
});

test.each(["55-00.0N 020-00.0E", "5500N 02000E", "55 00.0N 020 00.0E", "55° 00.0' N 020° 00.0' E"])(
  "`n NM OF` right before a position is a distance in any notation that is read: %s",
  (position) => {
    // NGA NAVAREA IV 1194/26 writes it so. Before the fix a space after the degree sign hid it.
    expect(answer(`RIG 51 NM OF ${position}`)[1]).toBe(
      'the shapes do not show all the text states: "51 NM" is a distance that is not drawn'
    );
    expect(answer(`KEEP CLEAR 2 NM OF ${position}`)).toEqual([2, undefined]);
  }
);

test("a distance is named also when no position of the text is used", () => {
  const { geometry, unlocatedReason } = locateText(
    `RIG ${A}. KEEP 5 NM CLEAR.`,
    "en",
    [0, 0, 1, 1]
  );
  expect([geometry, unlocatedReason]).toEqual([
    [],
    `a position in the text is not used: "${A}" lies outside the source's service area; ` +
      'the shapes do not show all the text states: "KEEP 5 NM CLEAR" is a distance that is not drawn'
  ]);
});

test("a distance is read after any mark, and one with a sign is no radius", () => {
  for (const mark of [",", ".", "-", "/", ":", "(", '"', "\n", " -", " +"]) {
    const [, reason] = answer(`RIG ${A}. CAUTION${mark}3 NM FROM EITHER SIDE`);
    expect([mark, reason?.includes('3 NM FROM EITHER SIDE" is a distance')]).toEqual([mark, true]);
    const signed = mark === " -" || mark === " +";
    const [radius, named] = answer(`WRECK ${A}${mark}3 NM RADIUS`);
    expect([mark, radius, named !== undefined]).toEqual([mark, signed ? undefined : 3, signed]);
  }
});

test.each([
  [`WITHIN 5 NM RADIUS OF ${A}`, 5],
  [`WITHIN A 5 NM RADIUS OF ${A}`, 5],
  [`WITHIN ABOUT\n0.7 MILES OF ${A}`, 0.7],
  [`WITHIN A DISTANCE OF 5 NM FROM ${A}`, 5],
  [`IN A RADIUS OF APPROX. 5 NM FROM ${A}`, 5],
  [`500 METRE RADIUS OF ${A}`, 0.27]
])("a circle that is drawn is not named as not drawn: %s", (text, nm) => {
  // Before the fix, `WITHIN 5 NM RADIUS OF a` drew the circle and said it did not.
  expect(answer(text)).toEqual([nm, undefined]);
});

test("a length of something else is no radius", () => {
  for (const text of [
    `PUMPED THROUGH 4,400 FT OF 12-INCH PIPE AT ${A}`,
    `110 METRES OF CABLE AT ${A}`,
    `LOG, 7 METRE LONG, ADRIFT IN ${A}`,
    `YELLOW BUOY, ABOUT 10 METRES IN DIAMETER, IN ${A}`
  ]) {
    expect([text, answer(text)]).toEqual([text, [undefined, undefined]]);
  }
});

test("a stretch that goes out from a position, and the ice behind an iceberg limit, are named", () => {
  // JCG NAVAREA XI 326/21 and NGA NAVAREA IV 2041/26, which named only its sea ice limit.
  const jcg = `DISCOLOURED WATER OBSERVED IN EXTENDING\nSOUTH FOR 5 MILES, 2 MILE WIDE, FROM\n${A} AT 120643Z OCT.`;
  expect(locateText(jcg, "en", WORLD).unlocatedReason).toBe(
    'the shapes do not show all the text states: "EXTENDING SOUTH FOR 5 MILES" is a distance that is not drawn'
  );
  const ice = locateText(
    `ESTIMATED ICEBERG LIMIT ALONG TRACKLINE JOINING ${A}, 11-00N 021-00E.`,
    "en",
    WORLD
  );
  expect([ice.geometry.map((g) => g.shape.type), ice.unlocatedReason]).toEqual([
    ["LineString"],
    'the shapes do not show all the text states: "ICEBERG LIMIT" is the sea on one side of a line, which is not drawn'
  ]);
});

test.each([
  // USCG MSI 42857/2026 and 58040/2026.
  ["THENCE RETURNING ALONG THE MANHATTAN SHORELINE TO THE BEGINNING POINT"],
  ["AND NORTH ALONG THE SHORELINE TO THE POINT OF ORIGIN"]
])("a shore that closes an area is named: %s", (words) => {
  const text = `AREA BOUNDED BY ${A}, 11-00.0N 020-00.0E, 11-00.0N 021-00.0E ${words}`;
  // Before the fix: the area, closed with a straight side, and no word of the shore.
  expect(locateText(text, "en", WORLD).unlocatedReason).toContain(
    'SHORELINE" is a coast that bounds the area, which is not drawn'
  );
});
