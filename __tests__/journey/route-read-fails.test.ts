import { destination } from "../../src/foundation/distance";
import type { Position } from "../../src/foundation/geometry";
import { toIso } from "../../src/foundation/time";
import { NOTIFICATION_ROOT, type PathValue } from "../../src/publish/notifications";
import {
  ROUTE_EVERY_MS,
  ROUTE_TIMEOUT_MS,
  startWatch,
  type WatchHost
} from "../../src/publish/watch";
import { answerAt, complete, key, observation, T0 } from "../helpers/make";

const NM = 1852;
const BUOY: Position = [20, 60];
const PATH = `${NOTIFICATION_ROOT}.${key(1)}`;
const IN_FORCE = answerAt(T0, [complete("a", T0, [observation(key(1))])]).warnings;

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test("a route read that fails once does not clear the alert of a warning on the active route", async () => {
  const far = destination(BUOY, Math.PI, 20 * NM);
  const route = { activeRoute: { waypoints: [far, destination(BUOY, 0, 5 * NM)] } };
  let courseDown = false;
  let silent = false;
  let active: unknown = route;
  const sent: PathValue[] = [];
  const problems: (string | undefined)[] = [];
  const h: WatchHost = {
    warnings: () => IN_FORCE,
    read: (p) =>
      p === "navigation.position"
        ? { value: { longitude: far[0], latitude: far[1] }, timestamp: toIso(T0) }
        : undefined,
    course: () => {
      if (silent) {
        return new Promise(() => undefined);
      }
      return courseDown ? Promise.reject(new Error("course down")) : Promise.resolve(active);
    },
    route: undefined,
    send: (values) => sent.push(...values),
    boat: { last: undefined },
    problem: (text) => problems.push(text),
    onError: (e) => {
      throw e;
    },
    now: () => T0,
    settings: { alertDistanceM: NM, lookAheadS: 1800 }
  };
  const watch = startWatch(h);
  await jest.advanceTimersByTimeAsync(0);
  const notices = () => sent.filter((v) => v.path === PATH).map((v) => v.value);
  expect(notices().map((v) => v?.state)).toEqual(["alert"]);

  // One read of the Course API fails; the route itself has not changed.
  courseDown = true;
  await jest.advanceTimersByTimeAsync(ROUTE_EVERY_MS);
  expect(problems.at(-1)).toBe(
    "the active route could not be read: course down; the route last read is checked"
  );
  expect(notices().map((v) => v?.state)).toEqual(["alert"]);
  courseDown = false;
  await jest.advanceTimersByTimeAsync(ROUTE_EVERY_MS);
  expect(problems.at(-1)).toBeUndefined();

  // Before the fix: alert, normal ("no longer near the boat or its route"), alert.
  expect(notices().map((v) => `${v?.state}: ${v?.message}`)).toEqual([
    "alert: Navigational warning on the active route. TEST NAV WARN TESTNAVWARN-1-2026: TEXT OF TESTNAVWARN-1-2026. Unofficial copy: keep NAVTEX and VHF."
  ]);

  // A read that gives a waypoint that is not a position: the route last read is still checked.
  active = { activeRoute: { waypoints: [far, [999, 0]] } };
  await jest.advanceTimersByTimeAsync(ROUTE_EVERY_MS);
  expect(problems.at(-1)).toBe(
    "the active route read cannot be used: the active route has a waypoint that is not a position; " +
      "the route last read is checked"
  );
  expect(notices().map((v) => v?.state)).toEqual(["alert"]);
  active = route;
  await jest.advanceTimersByTimeAsync(ROUTE_EVERY_MS);
  expect(problems.at(-1)).toBeUndefined();

  // A read with no answer is given up: the route last read is still checked.
  silent = true;
  await jest.advanceTimersByTimeAsync(ROUTE_TIMEOUT_MS + ROUTE_EVERY_MS);
  expect(problems.at(-1)).toBe(
    "the active route could not be read: no answer within 30 s; the route last read is checked"
  );
  expect(notices().map((v) => v?.state)).toEqual(["alert"]);

  // A read that succeeds and gives no active route ends the alert.
  silent = false;
  active = { activeRoute: null };
  await jest.advanceTimersByTimeAsync(ROUTE_TIMEOUT_MS);
  expect(problems.at(-1)).toBeUndefined();
  expect(notices().map((v) => v?.state)).toEqual(["alert", "normal"]);
  watch.stop();
});
