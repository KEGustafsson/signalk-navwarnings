import { selectForArea } from "../../src/api/service";
import type { Position } from "../../src/foundation/geometry";
import { warningKey } from "../../src/foundation/key";
import { answerAt, complete, observation, T0 } from "../helpers/make";

/** An ellipse of 12 by 6 degrees around 25E 60N; `star` puts every second position at the centre. */
function ring(positions: number, star = false): Position[] {
  const out: Position[] = [];
  for (let i = 0; i < positions; i += 1) {
    const a = (2 * Math.PI * i) / positions;
    out.push(star && i % 2 === 1 ? [25, 60] : [25 + 6 * Math.cos(a), 60 + 3 * Math.sin(a)]);
  }
  return [...out, out[0] as Position];
}

function answerWith(count: number) {
  const seen = Array.from({ length: count }, (_, i) => {
    const k = warningKey({ authority: "TEST NAV WARN", number: i + 1, year: 2026 });
    const shape = { type: "Point", coordinates: [20 + (i % 10), 58 + (i % 7)] } as const;
    return observation(k as NonNullable<typeof k>, { geometry: [{ provenance: "source", shape }] });
  });
  return answerAt(T0, [complete("a", T0, seen)]);
}

function queryMs(count: number, area: Position[]): number {
  const answer = answerWith(count);
  const t = process.hrtime.bigint();
  selectForArea(answer, { type: "Polygon", coordinates: [area] }, T0, T0 + 1);
  return Number(process.hrtime.bigint() - t) / 1e6;
}

it("a query is answered in well under a second", () => {
  const ms = [
    queryMs(200, ring(1000)),
    queryMs(5000, ring(100)),
    queryMs(30, ring(100_000)),
    queryMs(30, ring(1000, true)),
    queryMs(5000, ring(1000))
  ];
  // Measured on the development container on 2026-12-09: 8 to 57 ms each.
  expect(ms.filter((t) => t >= 500)).toEqual([]);
}, 60_000);
