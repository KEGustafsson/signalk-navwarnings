import type { Position } from "../../src/foundation/geometry";
import { relevance } from "../../src/publish/relevance";
import { answerAt, complete, key, observation, T0 } from "../helpers/make";

/** A sliver along 54.5N from 4E to 15E with a spike to 58N at 4E: the boat and its route
 *  are inside the box around it and far outside the shape. */
function sliver(positions: number): Position[] {
  const half = Math.floor(positions / 2);
  const ring: Position[] = [];
  for (let i = 0; i <= half; i += 1) {
    ring.push([4 + (11 * i) / half, 54.5]);
  }
  for (let i = half; i >= 0; i -= 1) {
    ring.push([4 + (11 * i) / half, 54.5001]);
  }
  ring.push([4, 58], [4.0001, 58], [4, 54.5]);
  return ring;
}

const VESSEL = { position: [10, 56.5] as Position, cogRad: 1, sogMs: 3 };
const ROUTE: Position[] = [
  [10, 56.5],
  [11, 57.5],
  [8, 57.8],
  [5, 55.5]
];
const SETTINGS = { alertDistanceM: 1852, lookAheadS: 1800 };

function evaluateMs(positions: number, route: Position[] | undefined): number {
  const shape = { type: "Polygon", coordinates: [sliver(positions)] } as const;
  const seen = observation(key(1), { geometry: [{ provenance: "source", shape }] });
  const { warnings } = answerAt(T0, [complete("a", T0, [seen])]);
  relevance(warnings, VESSEL, route, SETTINGS);
  const t = process.hrtime.bigint();
  const notices = relevance(warnings, VESSEL, route, SETTINGS);
  expect(notices.size).toBe(0);
  return Number(process.hrtime.bigint() - t) / 1e6;
}

it("one evaluation, which runs every second, stays well within the second for one large shape", () => {
  const ms = [
    evaluateMs(5000, undefined),
    evaluateMs(250_000, undefined),
    evaluateMs(5000, ROUTE),
    evaluateMs(20_000, ROUTE)
  ];
  // Measured on the development container on 2026-12-09: 2, 7, 9 and 34 ms.
  expect(ms.filter((t) => t >= 200)).toEqual([]);
});
