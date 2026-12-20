import { HOUR_MS, toIso } from "../../src/foundation/time";
import { projectAll } from "../../src/store/project";
import { applyRead, prune } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { complete, key, observation, source, T0 } from "../helpers/make";

/**
 * Plan §6.3: an end time that is not after the time a warning was issued or starts is misread,
 * often its year. While a source lists the warning it is taken as no end, so a warning in force
 * is not expired by it; once none does, it counts as given.
 */

const DAY_MS = 24 * HOUR_MS;

function stateOf(extra: Parameters<typeof observation>[1]) {
  const read = complete("a", T0, [observation(key(1), extra)]);
  const [w] = projectAll(applyRead(emptyState(), read, source("a")), T0);
  return { status: w?.state.status, validUntil: w?.validUntil };
}

describe("an end time before the warning's start", () => {
  test("a year before the issue leaves the warning in force, with no end", () => {
    expect(stateOf({ issued: toIso(T0 - DAY_MS), validUntil: toIso(T0 - 366 * DAY_MS) })).toEqual({
      status: "inForce",
      validUntil: undefined
    });
  });

  test("before the time it starts leaves it in force", () => {
    expect(
      stateOf({ validFrom: toIso(T0 - DAY_MS), validUntil: toIso(T0 - 2 * DAY_MS) }).status
    ).toBe("inForce");
  });

  test("an end after the issue that has passed still expires it", () => {
    expect(stateOf({ issued: toIso(T0 - 2 * DAY_MS), validUntil: toIso(T0 - DAY_MS) }).status).toBe(
      "expired"
    );
  });

  test("an end with no issue or start known is taken as stated", () => {
    expect(stateOf({ validUntil: toIso(T0 - DAY_MS) }).status).toBe("expired");
  });

  test("once no source lists it, the stated end counts again, and the store lets it go", () => {
    const misread = observation(key(1), {
      issued: toIso(T0 - DAY_MS),
      validUntil: toIso(T0 - 366 * DAY_MS)
    });
    let state = applyRead(emptyState(), complete("a", T0, [misread]), source("a"));
    state = applyRead(state, complete("a", T0 + HOUR_MS, [observation(key(2))]), source("a"));
    const [w] = projectAll(state, T0 + HOUR_MS).filter((x) => x.key === key(1));
    expect(w?.state).toEqual({ status: "expired", at: toIso(T0 - 366 * DAY_MS) });
    expect(prune(state, T0 + HOUR_MS).warnings.has(key(1))).toBe(false);
  });
});
