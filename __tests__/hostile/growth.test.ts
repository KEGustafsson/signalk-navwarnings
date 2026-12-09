import { toIso } from "../../src/foundation/time";
import { traficom, TRAFICOM } from "../../src/sources/traficom";
import { encodeState } from "../../src/store/codec";
import { projectAll } from "../../src/store/project";
import { applyRead, prune, STORE_BUDGET } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { T0 } from "../helpers/make";

const QUARTER = 15 * 60_000;
const PER_READ = 2000;

function feature(n: number): unknown {
  return {
    type: "Feature",
    id: `navigational_warnings_p.${n}`,
    geometry: { type: "Point", coordinates: [25, 60] },
    properties: {
      WARNINGINFORMATION_EN: `RADAR MARK NR ${n} RACON IS OUT OF ORDER`,
      MESSAGESERIESIDENTIFIERINTEROPERABILITYIDENTIFIER: `urn:mrn:fin:navwarn:FI05:LC:2026:${n}`,
      MESSAGESERIESIDENTIFIERWARNINGNUMBER: n,
      MESSAGESERIESIDENTIFIERYEAR: 2026
    }
  };
}

it("a source that lists 2 000 warnings under new numbers at every read does not fill the store", async () => {
  let state = emptyState();
  for (let r = 0; r < 96; r += 1) {
    const now = T0 + r * QUARTER;
    const features = Array.from({ length: PER_READ }, (_, i) => feature(1 + r * PER_READ + i));
    const respond = (async (input: Parameters<typeof fetch>[0]) => {
      const list = String(input).includes("navigational_warnings_p") ? features : [];
      return new Response(JSON.stringify({ features: list, numberMatched: list.length }));
    }) as typeof fetch;
    const read = await traficom.read({
      fetch: respond,
      now: () => now,
      signal: new AbortController().signal
    });
    expect(read.outcome).toBe("complete");
    state = prune(applyRead(state, read, TRAFICOM), now);
  }
  const end = T0 + 96 * QUARTER;
  const inForce = projectAll(state, end).filter((w) => w.state.status === "inForce").length;
  const fileBytes = JSON.stringify(encodeState(state, toIso(end))).length;
  // Plan §10: the store is sized for 5 000 warnings under 20 MB.
  expect([state.warnings.size, inForce, fileBytes < 20e6]).toEqual([STORE_BUDGET, PER_READ, true]);
}, 120_000);
