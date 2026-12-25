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

/** Throws with what is read of `parts` in one text when that is not what they state. */
function readsAsMeant(parts: readonly Part[], joints: readonly string[], heading = ""): void {
  const text = parts.map((p, i) => (i === 0 ? heading : (joints[i] ?? ". ")) + p.text).join("");
  const shapes = parts.flatMap((p) => p.shapes).sort();
  // A text with no position says so.
  const want = JSON.stringify([shapes, shapes.length === 0 || parts.some((p) => p.more)]);
  const got = JSON.stringify(read(text));
  if (got !== want) {
    throw new Error(`${JSON.stringify(text)}: ${got}, not ${want}`);
  }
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
    ...["BUOY @, RADIUS #", "RIG @ (RADIUS #)", "SHOAL @ WITH RADIUS #", "RIG @. RADIUS #"],
    ...["RIG @ UNLIT, RADIUS #", "LIGHT @ FL (2) 10S # RADIUS", "WRECK @ (MARKED) WITHIN #"],
    // Words between the radius and its centre, a depth beside it, and the position named again.
    ...["PROHIBITED WITHIN # OF RIG X-1 IN @", "DANGER # AROUND BUOY NO. 5 IN @"],
    ...["DANGER # RADIUS SAFETY ZONE CENTRED ON @ UNLIT", "RADIUS OF ABOUT # FROM @ IN DEPTH 20 M"],
    ...["WRECK @ IN DEPTH 20 M RADIUS #", "WRECK @ IN DEPTH 20 M. RADIUS # FROM THE POSITION."]
  ];
  const others = ["WRECK @", "WITHIN # EITHER SIDE OF @", "WITHIN # CLEAR OF @", "KEEP # OFF @"];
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
        readsAsMeant(parts, joints);
      }
    ),
    { numRuns: 3000 }
  );
});

test("lettered positions are the corners of one shape, or each an item when one is a circle or a list", () => {
  const areas = [
    ...["IN AREAS ", "AREAS BOUNDED BY ", "DANGER AREAS: ", "WITHIN THE LIMITS "],
    ...["AREAS BOUNDED BY RHUMB LINES JOINING ", "WITHIN SECTORS 5 AND 6: "]
  ];
  const lines = [
    "DOTTED LINES THROUGH ",
    "ALONG LINES ",
    "BETWEEN ",
    "CABLES: ",
    "LINES JOINING ",
    "ALONG THE ROUTES FROM "
  ];
  const circles = [
    ...["WITHIN # OF PSN @", "RADIUS # PSN @", "RADIUS OF # FROM CENTRE @", "# RADIUS OF @"],
    ...["AREA WITH RADIUS: #, PSN @", "WITHIN # CENTRED ON @", "CIRCLE OF RADIUS # CENTRED ON @"],
    ...["@ # RADIUS", "@, RADIUS #", "@ (RADIUS #)", "@ # AROUND"]
  ];
  const marks = ["A. ", "(A) ", "A) ", "A: ", "1. ", "1) ", "(1) "];
  fc.assert(
    fc.property(
      fc.constantFrom(...areas, ...lines),
      fc.array(
        fc.tuple(
          fc.constantFrom(1, 1, 1, 2, 3, 4),
          fc.option(fc.constantFrom(...circles)),
          damaged
        ),
        {
          minLength: 1,
          maxLength: 4
        }
      ),
      fc.constantFrom(...marks),
      fc.constantFrom(" ", ", ", " TO ", "\n"),
      fc.array(fc.constantFrom(" ", "\n", "; ", ", ", ". "), { minLength: 4 }),
      fc.boolean(),
      (heading, items, mark, separator, joints, behind) => {
        const area = areas.includes(heading);
        const apart = items.some(([n, form]) => n > 1 || form !== null);
        // After a first corner that is not read, two at the end may be the last and the first again.
        const [first] = items as [(typeof items)[number]];
        fc.pre(first[2] === undefined || first[1] !== null || items.every(([n]) => n !== 2));
        const parts = items.map(([n, form, damage], i): Part => {
          const label = mark.replace(/[A1]/, (first) =>
            (first === "A" ? "ABCD" : "1234").charAt(i)
          );
          const list = places(i, n);
          const read = damage === undefined ? list : list.slice(0, -1);
          const written = list.map((p, k) => (k < read.length ? p.written : damage?.(p.written)));
          if (n > 1) {
            const drawn = read.length === n && (!area || n > 2);
            const whole = name(
              area ? "area" : "line",
              list.map((p) => p.at)
            );
            const text = label + written.join(separator);
            return { text, shapes: drawn ? [whole] : points(read), more: !drawn };
          }
          const text = (form ?? "@").replace("#", "2 NM").replace("@", written[0] ?? "");
          const circle = read.map((p) => name("circle", [p.at], "2.0"));
          return {
            // The letters of corners may stand after them.
            text: behind && !apart ? `${text} ${label.trim()}` : label + text,
            shapes: form === null ? points(read) : circle,
            more: damage !== undefined
          };
        });
        // Beside a circle, letters may number corners all the same: that no shape joins them is said.
        const runs: (typeof items)[] = [[]];
        for (const item of items) {
          const circle = item[0] === 1 ? item[1] : null;
          if (circle?.startsWith("@") === false) {
            runs.push([]);
          }
          runs.at(-1)?.push(item);
          if (circle?.startsWith("@")) {
            runs.push([]);
          }
        }
        const unsure = runs.some(
          (run) => run.every(([n]) => n === 1) && run.filter(([, form]) => form === null).length > 1
        );
        const own = parts.map((p, i): Part => (i === 0 && unsure ? { ...p, more: true } : p));
        // All together the corners of one shape, if each is read and they are enough for one.
        const ats = items.flatMap((_, i) => places(i, 1).map((p) => p.at));
        const read = parts.every((p) => p.more !== true);
        const whole = read && items.length > (area ? 2 : 1);
        const one: Part = {
          text: "",
          shapes: whole ? [name(area ? "area" : "line", ats)] : parts.flatMap((p) => p.shapes),
          more: !read || (area && items.length === 2)
        };
        const corners = parts.map((p, i): Part => ({
          ...(i === 0 ? one : { shapes: [] }),
          text: p.text
        }));
        readsAsMeant(apart ? own : corners, joints, heading);
      }
    ),
    { numRuns: 3000 }
  );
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
        // Beside a word for an area or a line, positions side by side may be one: that is said.
        const unsure = items.some(({ what }) => [...kinds, ...lines, "CIRCLES"].includes(what));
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
            // The radius they share is of each, and of none when one is not read.
            const mark = label(0) === "" ? (k: number) => `${"ABCD"[k]}. ` : label;
            const last = { at: first.at, written: damage?.(list.at(-1)?.written ?? "") ?? "" };
            const read = damage === undefined ? list : list.slice(0, -1);
            const all = damage === undefined ? list : [...read, last];
            const circles = read.map((p) => name("circle", [p.at], "2.0"));
            return {
              text: `AREAS WITHIN 2 NM OF: ${write(all, mark)}`,
              shapes: damage === undefined ? circles : points(read),
              more: damage !== undefined
            };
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
            return { text: what + write(list), shapes: points(list), more: unsure };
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
        readsAsMeant(parts, joints);
      }
    ),
    { numRuns: 3000 }
  );
});
