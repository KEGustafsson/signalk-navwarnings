import fc from "fast-check";
import type { Position } from "../../src/foundation/geometry";
import type { WarningsAnswer } from "../../src/foundation/model";
import { chartView, RANGE_HOLD } from "../../src/publish/range";
import { answerAt, complete, key, observation, T0 } from "../helpers/make";

/** Plan §7.1: the chart has the warnings in force within the range set. */

const NM = 1852;
const BOAT: Position = [20, 60];
/** A point `nm` nautical miles north of the boat. */
const north = (nm: number): Position => [20, 60 + nm / 60];

function answer(points: readonly (Position | undefined)[]): WarningsAnswer {
  const warnings = points.map((p, i) =>
    observation(key(i + 1), {
      geometry:
        p === undefined ? [] : [{ provenance: "source", shape: { type: "Point", coordinates: p } }]
    })
  );
  return answerAt(T0, [complete("a", T0, warnings)]);
}

const shown = (a: WarningsAnswer): string[] => a.warnings.map((w) => w.key);

describe("chartView", () => {
  const a = answer([BOAT, north(60), undefined]);
  const [near, far, unlocated] = shown(a);

  test("a range of 0 puts every warning on the chart and says nothing", () => {
    const view = chartView(a, { position: BOAT }, 0, new Set());
    expect([view.answer, [...view.kept], view.note]).toEqual([a, [near, far], undefined]);
  });

  test("within the range: the warnings near the boat, and every unlocated one, with a note on the rest", () => {
    const view = chartView(a, { position: BOAT }, 10 * NM, new Set());
    expect([shown(view.answer), [...view.kept], view.note]).toEqual([
      [near, unlocated],
      [near],
      "chart shows 1 of 2 warnings, those within 10 NM of the boat"
    ]);
    expect(view.answer.coverage).toBe(a.coverage);
  });

  test("a warning on the active route is on the chart, and nothing left off means no note", () => {
    const route: Position[] = [north(30), north(90)];
    const view = chartView(a, { position: BOAT, route }, 10 * NM, new Set());
    expect([shown(view.answer), view.note]).toEqual([[near, far, unlocated], undefined]);
    const off = chartView(
      a,
      { position: BOAT, route: [north(-30), north(-90)] },
      10 * NM,
      new Set()
    );
    expect(off.note).toBe(
      "chart shows 1 of 2 warnings, those within 10 NM of the boat or its active route"
    );
  });

  test("without a boat position every warning is on the chart, and the note says why", () => {
    const view = chartView(a, "no vessel position", 10 * NM, new Set());
    expect([view.answer, view.note]).toEqual([
      a,
      "chart shows every warning, not only those within 10 NM: no vessel position"
    ]);
    expect(chartView(answer([]), "no vessel position", 10 * NM, new Set()).note).toBeUndefined();
  });

  test("a warning not in force is never left off, whatever its distance", () => {
    const ended: WarningsAnswer = {
      ...a,
      warnings: a.warnings.map((w) =>
        w.key === far
          ? { ...w, state: { status: "expired" as const, at: "2026-12-06T09:00:00.000Z" } }
          : w
      )
    };
    const view = chartView(ended, { position: BOAT }, 10 * NM, new Set());
    expect([shown(view.answer), view.note]).toEqual([[near, far, unlocated], undefined]);
  });

  test("a warning at the edge stays on the chart until it is RANGE_HOLD times the range away", () => {
    const edge = answer([north(10.5)]);
    const [k] = shown(edge);
    const around = { position: BOAT };
    const outside = (nm: number, held: boolean): boolean =>
      chartView(answer([north(nm)]), around, 10 * NM, new Set(held ? [k ?? ""] : [])).kept.size ===
      0;
    expect(RANGE_HOLD).toBe(1.1);
    expect([
      chartView(edge, around, 10 * NM, new Set()).kept.size,
      outside(10.5, true),
      outside(11.5, true)
    ]).toEqual([0, false, true]);
  });

  test("property: a wider range leaves off no more, and only warnings in force with a shape are left off", () => {
    const position = fc.tuple(
      fc.double({ min: 15, max: 25, noNaN: true }),
      fc.double({ min: 55, max: 65, noNaN: true })
    );
    const bad: unknown[] = [];
    fc.assert(
      fc.property(
        fc.array(fc.option(position, { nil: undefined }), { maxLength: 8 }),
        position,
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 0, max: 200 }),
        (points, boat, range, more) => {
          const all = answer(points);
          const narrow = chartView(all, { position: boat }, range * NM, new Set());
          const wide = chartView(all, { position: boat }, (range + more) * NM, new Set());
          const left = all.warnings.filter((w) => !shown(narrow.answer).includes(w.key));
          const ok =
            [...narrow.kept].every((k) => wide.kept.has(k)) &&
            left.every((w) => w.state.status === "inForce" && w.geometry.length > 0) &&
            (left.length === 0) === (narrow.note === undefined);
          if (!ok) {
            bad.push({ points, boat, range, more });
          }
          return true;
        }
      ),
      { numRuns: 300, seed: 20261210 }
    );
    expect(bad).toEqual([]);
  });
});
