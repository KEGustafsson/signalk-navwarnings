import type { Position } from "../../src/foundation/geometry";
import { toIso } from "../../src/foundation/time";
import type { PathValue } from "../../src/publish/notifications";
import { EVALUATE_EVERY_MS, startWatch, type WatchHost } from "../../src/publish/watch";
import { answerAt, complete, key, observation, T0 } from "../helpers/make";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test("a boat lying on the edge of a warning area is alerted once, not at every fix that crosses the edge", async () => {
  const area = observation(key(1), {
    geometry: [
      {
        provenance: "source",
        shape: {
          type: "Polygon",
          coordinates: [
            [
              [20, 60],
              [20.1, 60],
              [20.1, 60.1],
              [20, 60.1],
              [20, 60]
            ]
          ]
        }
      }
    ]
  });
  const warnings = answerAt(T0, [complete("a", T0, [area])]).warnings;
  // About 1 m inside and 1 m outside the western edge: less than the scatter of a GPS at anchor.
  const inside: Position = [20.00002, 60.05];
  const outside: Position = [19.99998, 60.05];
  let at = inside;
  const sent: PathValue[] = [];
  const h: WatchHost = {
    warnings: () => warnings,
    read: (p) =>
      p === "navigation.position"
        ? { value: { longitude: at[0], latitude: at[1] }, timestamp: toIso(T0) }
        : undefined,
    course: undefined,
    route: undefined,
    send: (values) => sent.push(...values),
    boat: { last: undefined },
    problem: () => undefined,
    onError: (e) => {
      throw e;
    },
    now: () => T0,
    settings: { alertDistanceM: 1852, lookAheadS: 0 }
  };
  const watch = startWatch(h);
  for (let fix = 0; fix < 10; fix += 1) {
    at = fix % 2 === 0 ? outside : inside;
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
  }
  // Before the fix: 11 notifications, each with method ["visual", "sound"], the message going back and forth
  // between "the boat is inside it" and "near the boat".
  expect(sent.map((v) => `${v.value.state} ${v.value.method.join("+")}`)).toEqual([
    "warn visual+sound"
  ]);
  watch.stop();
});
