import { destination } from "../../src/foundation/distance";
import { shapePositions, type Position } from "../../src/foundation/geometry";
import { toIso } from "../../src/foundation/time";
import { NOTIFICATION_ROOT, type PathValue } from "../../src/publish/notifications";
import { EVALUATE_EVERY_MS, startWatch } from "../../src/publish/watch";
import { NIORD, niord } from "../../src/sources/niord";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState, type StoreState } from "../../src/store/state";
import { context, fixture } from "../helpers/make";

/**
 * Plan §12, W4 exit: a track raises and clears each notification state in
 * order. The warning is DANISH NAV WARN 473/26, an unlit buoy on Sjællands
 * Rev, from the Niord list recorded on 2026-12-07 (fixtures/niord/). The track
 * is synthetic, written here: no recorded boat track passes the buoy.
 */

const NM = 1852;
const READ_AT = Date.UTC(2026, 11, 7, 1, 43);
const KEY = "DANISHNAVWARN-473-2026";
const PATH = `${NOTIFICATION_ROOT}.${KEY}`;
const BODY = fixture("niord/2026-12-07/messages.json");
const NORTH = 0;
const SOUTH = Math.PI;
/** 3 m/s, about 5.8 kn: the 30 min look-ahead reaches 5 400 m, about 2.9 NM. */
const SOG = 3;

async function readNiord(messages: unknown[], nowMs: number) {
  const answering = (async () => new Response(JSON.stringify(messages))) as unknown as typeof fetch;
  return niord.read(context(answering, nowMs));
}

interface Fix {
  /** Nautical miles north of the buoy's latitude, on a line 0.2 NM east of it. */
  readonly northNm: number;
  readonly cogRad: number;
}

/** Out from 8 NM south to 4 NM north, then back south to 2 NM north, in 0.1 NM steps. */
function track(): Fix[] {
  const fixes: Fix[] = [];
  for (let n = -80; n <= 40; n += 1) {
    fixes.push({ northNm: n / 10, cogRad: NORTH });
  }
  for (let n = 40; n >= 20; n -= 1) {
    fixes.push({ northNm: n / 10, cogRad: SOUTH });
  }
  return fixes;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test("a track past NW-473-26 raises and clears alert and warn in order, and a cancellation clears", async () => {
  const messages = JSON.parse(BODY) as { shortId: string }[];
  let state: StoreState = applyRead(emptyState(), await readNiord(messages, READ_AT), NIORD);
  let nowMs = READ_AT;
  const warning = projectAll(state, nowMs).find((w) => w.key === KEY);
  const shape = warning?.geometry[0]?.shape;
  expect(shape?.type).toBe("Point");
  const buoy = shapePositions(shape ?? { type: "Point", coordinates: [0, 0] })[0] as Position;
  const line = destination(buoy, Math.PI / 2, 0.2 * NM);

  const self = new Map<string, unknown>();
  const sent: PathValue[] = [];
  const watch = startWatch({
    warnings: (at) => projectAll(state, at),
    read: (p) => self.get(p),
    course: undefined,
    route: undefined,
    send: (values) => sent.push(...values),
    boat: { last: undefined },
    problem: () => undefined,
    onError: (e) => {
      throw e;
    },
    now: () => nowMs,
    settings: { alertDistanceM: NM, lookAheadS: 30 * 60 }
  });

  /** Each fix and the state on the buoy's path after it. */
  const states: [number, string][] = [];
  const at = async (fix: Fix): Promise<void> => {
    nowMs += 60_000;
    const p = destination(line, fix.northNm < 0 ? SOUTH : NORTH, Math.abs(fix.northNm) * NM);
    const stamp = toIso(nowMs);
    self.set("navigation.position", {
      value: { longitude: p[0], latitude: p[1] },
      timestamp: stamp
    });
    self.set("navigation.courseOverGroundTrue", { value: fix.cogRad, timestamp: stamp });
    self.set("navigation.speedOverGround", { value: SOG, timestamp: stamp });
    const before = sent.length;
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    for (const v of sent.slice(before)) {
      if (v.path === PATH) {
        states.push([fix.northNm, v.value.state]);
      }
    }
  };
  for (const fix of track()) {
    await at(fix);
  }

  // The line is 0.2 NM east of the buoy, so a fix n NM north is √(n² + 0.04) NM
  // from it. Inbound: alert when the look-ahead's end first comes within 1 NM
  // (3.8 − 2.92 → 0.90 NM), warn within 1 NM (0.9 → 0.92 NM; 1.0 → 1.02 NM is
  // not). Outbound: the warn is kept to 1.1 NM (1.0 → 1.02 NM), normal past it
  // (1.1 → 1.12 NM). Turning back south at 4 NM: alert again at 3.8 NM.
  expect(states).toEqual([
    [-3.8, "alert"],
    [-0.9, "warn"],
    [1.1, "normal"],
    [3.8, "alert"]
  ]);

  // DMA stops listing it: the complete read withdraws it and the notice ends.
  nowMs += 60_000;
  const without = await readNiord(
    messages.filter((m) => m.shortId !== "NW-473-26"),
    nowMs
  );
  expect(without.outcome).toBe("complete");
  state = applyRead(state, without, NIORD);
  await at({ northNm: 2, cogRad: SOUTH });
  expect(states.at(-1)).toEqual([2, "normal"]);
  expect(projectAll(state, nowMs).find((w) => w.key === KEY)?.state.status).toBe("cancelled");

  // It has ended already, so the stop has nothing to end.
  const before = sent.length;
  watch.stop();
  expect(sent).toHaveLength(before);
});
