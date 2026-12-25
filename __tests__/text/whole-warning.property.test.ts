import fc from "fast-check";
import { haversineM } from "../../src/foundation/distance";
import type { Position } from "../../src/foundation/geometry";
import { locateText } from "../../src/text/warning-text";

/**
 * Plan §5, all rules together: warnings put together from parts whose shapes are known are read as
 * those shapes and no others, and something is said exactly when a part is not drawn.
 */

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
interface Place {
  readonly at: Position;
  readonly written: string;
}
/** A part of a warning, the shapes it states, and whether it states more than them. */
interface Part {
  readonly text: string;
  readonly shapes: readonly string[];
  readonly more?: boolean;
}

/** The corners `n` of part `i`, no two of whose sides cross. */
const places = (i: number, n: number): Place[] =>
  [
    [0, 0],
    [1, 0],
    [2, 1],
    [1, 2]
  ]
    .slice(0, n)
    .map(([x = 0, y = 0]) => ({
      at: [10 + i * 4 + x + 0.5, 20 + i * 4 + y],
      written: `${20 + i * 4 + y}-00.0N 0${10 + i * 4 + x}-30.0E`
    }));
const name = (kind: string, ats: readonly Position[], nm = ""): string =>
  `${kind} ${nm} ${ats.map(([lon, lat]) => `${lat.toFixed(2)},${lon.toFixed(2)}`).join(" ")}`;
const points = (list: readonly Place[]): string[] => list.map((p) => name("point", [p.at]));

/** The shapes of `text`, each by its kind, its radius and its positions, and whether it says more. */
function read(text: string): [string[], boolean] {
  const { geometry, unlocatedReason } = locateText(text, "en", WORLD);
  const shapes = geometry.map(({ shape }) => {
    if (shape.type === "Point") {
      return name("point", [shape.coordinates]);
    }
    if (shape.type === "LineString") {
      return name("line", shape.coordinates);
    }
    const ring = shape.coordinates[0] ?? [];
    const [north, south] = [ring[0], ring[18]];
    if (ring.length !== 37 || north === undefined || south === undefined) {
      return name("area", ring.slice(0, -1));
    }
    const nm = (haversineM(north, south) / 2 / 1852).toFixed(1);
    return name("circle", [[north[0], (north[1] + south[1]) / 2]], nm);
  });
  return [shapes.sort(), unlocatedReason !== undefined];
}

/** `parts` in one text, with what is read of it, when that is not what they state. */
function misread(parts: readonly Part[], joints: readonly string[]): string[] {
  const text = parts.map((p, i) => (i === 0 ? "" : (joints[i] ?? ". ")) + p.text).join("");
  const shapes = parts.flatMap((p) => p.shapes).sort();
  // A text with no position says so.
  const want = JSON.stringify([shapes, shapes.length === 0 || parts.some((p) => p.more)]);
  const got = JSON.stringify(read(text));
  return got === want ? [] : [`${JSON.stringify(text)}: ${got}, not ${want}`];
}

/** A position mistyped so that it cannot be read. */
const DAMAGE: readonly ((written: string) => string)[] = [
  (w) => w.replace("N ", " "),
  (w) => w.replace("E", ""),
  (w) => w.replace("-", "X"),
  (w) => w.replace("-00", "-75"),
  (w) => w.replace(/(\S+)N (\S+)E/, "N$1 E$2")
];
const damaged = fc.option(fc.constantFrom(...DAMAGE), { nil: undefined, freq: 4 });

test("each radius is that of the position it is written with, and of no other when that is not read", () => {
  // Each starts with a word: positions with none between them are one list.
  const forms = [
    ...["WITHIN # OF @", "WITHIN # OF PSN @", "AREA WITHIN # RADIUS OF @", "RADIUS OF # FROM @"],
    ...[
      "RADIUS # CENTRED ON @",
      "DANGER # RADIUS OF PSN @",
      "DANGER # AROUND @",
      "WRECK @ # RADIUS"
    ],
    ...["BUOY @, RADIUS #", "RIG @ (RADIUS #)", "SHOAL @ WITH RADIUS #", "RIG @. RADIUS #"]
  ];
  const others = ["WRECK @", "WITHIN # EITHER SIDE OF @", "WITHIN # CLEAR OF @", "KEEP # OFF @"];
  const wrong: string[] = [];
  fc.assert(
    fc.property(
      fc.array(fc.tuple(fc.constantFrom(...forms, ...others), damaged), {
        minLength: 1,
        maxLength: 4
      }),
      fc.array(fc.constantFrom(". ", "\n", ", ", " AND ", "; ", " - "), { minLength: 4 }),
      fc.constantFrom("", "A", "1"),
      (items, joints, first) => {
        const parts = items.map(([form, damage], i): Part => {
          const [place] = places(i, 1) as [Place];
          const label = first === "A" ? `${"ABCD"[i]}. ` : first === "1" ? `(${i + 1}) ` : "";
          const written = damage === undefined ? place.written : damage(place.written);
          const circle = name("circle", [place.at], `${i + 1}.0`);
          const shape = forms.includes(form) ? circle : name("point", [place.at]);
          return {
            text: label + form.replace("#", `${i + 1} NM`).replace("@", written),
            shapes: damage === undefined ? [shape] : [],
            more: damage !== undefined || (!forms.includes(form) && form.includes("#"))
          };
        });
        wrong.push(...misread(parts, joints));
      }
    ),
    { numRuns: 3000 }
  );
  expect(wrong).toEqual([]);
});

test("areas, lines, boxes, circles, points and distances stand beside each other", () => {
  const LABELS: readonly ((i: number) => string)[] = [
    () => "",
    (i) => `${"ABCD"[i]}. `,
    (i) => `${i + 1}. `,
    (i) => `(${i + 1}) `
  ];
  const kinds = ["AREA BOUNDED BY ", "DANGER AREA: ", "AREA BOUNDED BY LINES JOINING "];
  const lines = ["ALONG TRACKLINE JOINING ", "CABLE LAYING ALONG LINE JOINING ", "BETWEEN "];
  const wrong: string[] = [];
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          what: fc.constantFrom(
            ...[...kinds, ...lines, "WRECKS IN ", "RIGS: ", "BOX", "CIRCLES", "BERTH", "UNLIT"]
          ),
          corners: fc.integer({ min: 3, max: 4 }),
          label: fc.constantFrom(...LABELS),
          separator: fc.constantFrom(", ", " ", "\n", " TO ", "; "),
          damage: damaged
        }),
        { minLength: 1, maxLength: 4 }
      ),
      fc.array(fc.constantFrom(". ", ".\n", "\n", "\n\n", ";\n", ".\n2. ", "\n3. "), {
        minLength: 4
      }),
      (items, joints) => {
        const parts = items.map(({ what, corners, label, separator, damage }, i): Part => {
          const list = places(i, corners);
          const [first] = list as [Place];
          const write = (all: readonly Place[], mark = label): string =>
            all.map((p, k) => mark(k) + p.written).join(separator);
          if (what === "UNLIT") {
            return { text: "UNLIT", shapes: [] };
          }
          if (what === "BERTH") {
            return { text: "2 NM BERTH REQUESTED", shapes: [], more: true };
          }
          if (what === "CIRCLES") {
            const mark = label(0) === "" ? (k: number) => `${"ABCD"[k]}. ` : label;
            const circles = list.map((p) => name("circle", [p.at], "2.0"));
            return { text: `AREAS WITHIN 2 NM OF: ${write(list, mark)}`, shapes: circles };
          }
          if (what === "BOX") {
            const [s, w] = [Math.round(first.at[1]), Math.floor(first.at[0])];
            const sides = `${s}-00N TO ${s + 1}-00N AND 0${w}-00E TO 0${w + 1}-00E`;
            const ring: Position[] = [
              [w, s],
              [w + 1, s],
              [w + 1, s + 1],
              [w, s + 1]
            ];
            return { text: `AREA BOUNDED BY ${sides}`, shapes: [name("area", ring)] };
          }
          const area = kinds.includes(what);
          if (!area && !lines.includes(what)) {
            return { text: what + write(list), shapes: points(list) };
          }
          if (damage === undefined) {
            const all = list.map((p) => p.at);
            return { text: what + write(list), shapes: [name(area ? "area" : "line", all)] };
          }
          // The last corner is not read: the others are points.
          const read = list.slice(0, -1);
          const last = { at: first.at, written: damage(list.at(-1)?.written ?? "") };
          return { text: what + write([...read, last]), shapes: points(read), more: true };
        });
        wrong.push(...misread(parts, joints));
      }
    ),
    { numRuns: 3000 }
  );
  expect(wrong).toEqual([]);
});
