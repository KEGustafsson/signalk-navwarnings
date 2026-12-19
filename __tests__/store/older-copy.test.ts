import { HOUR_MS, toIso } from "../../src/foundation/time";
import type { CompleteRead } from "../../src/foundation/model";
import { decodeState, encodeState } from "../../src/store/codec";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState, type StoreState } from "../../src/store/state";
import { complete, incompleteRead, key, observation, source, T0 } from "../helpers/make";

/**
 * Plan §6.1: a complete read of a page older than one already read is a copy a cache or mirror
 * kept, and withdraws nothing.
 */

const A = source("a");
const read = (atMs: number, asOfMs: number | undefined, keys: number[]): CompleteRead => ({
  ...complete(
    "a",
    atMs,
    keys.map((n) => observation(key(n)))
  ),
  ...(asOfMs === undefined ? {} : { asOf: toIso(asOfMs) })
});
const inForce = (state: StoreState, atMs: number) =>
  projectAll(state, atMs)
    .filter((w) => w.state.status === "inForce")
    .map((w) => w.key);

describe("a copy older than one read before", () => {
  test("withdraws nothing, and a copy as new or newer does", () => {
    let state = applyRead(emptyState(), read(T0, T0 - HOUR_MS, [1, 2]), A);
    state = applyRead(state, read(T0 + HOUR_MS, T0 - 2 * HOUR_MS, [1]), A);
    expect(inForce(state, T0 + HOUR_MS)).toEqual([key(1), key(2)]);
    expect(state.sources.get("a")?.lastFailure?.failure.kind).toBe("completenessMarker");
    state = applyRead(state, read(T0 + 2 * HOUR_MS, T0 - HOUR_MS, [1]), A);
    expect(inForce(state, T0 + 2 * HOUR_MS)).toEqual([key(1)]);
  });

  test("a failed read between keeps the time to compare with", () => {
    let state = applyRead(emptyState(), read(T0, T0, [1, 2]), A);
    state = applyRead(state, incompleteRead("a", T0 + HOUR_MS), A);
    state = applyRead(state, read(T0 + 2 * HOUR_MS, T0 - HOUR_MS, [1]), A);
    expect(inForce(state, T0 + 2 * HOUR_MS)).toEqual([key(1), key(2)]);
  });

  test("a page time after the read, from a wrong clock, is not kept to compare with", () => {
    let state = applyRead(emptyState(), read(T0, T0 + 24 * HOUR_MS, [1, 2]), A);
    expect(state.sources.get("a")?.lastAsOf).toBeUndefined();
    state = applyRead(state, read(T0 + HOUR_MS, T0, [1]), A);
    expect(inForce(state, T0 + HOUR_MS)).toEqual([key(1)]);
  });

  test("a read with no page time is compared with nothing and keeps the last one", () => {
    let state = applyRead(emptyState(), read(T0, T0, [1, 2]), A);
    state = applyRead(state, read(T0 + HOUR_MS, undefined, [1, 2]), A);
    expect(state.sources.get("a")?.lastAsOf).toBe(toIso(T0));
    state = applyRead(state, read(T0 + 2 * HOUR_MS, T0 - HOUR_MS, [1]), A);
    expect(inForce(state, T0 + 2 * HOUR_MS)).toEqual([key(1), key(2)]);
  });

  test("the time to compare with is kept across a restart", () => {
    const state = applyRead(emptyState(), read(T0, T0, [1, 2]), A);
    const decoded = decodeState(JSON.parse(JSON.stringify(encodeState(state, toIso(T0)))));
    if (!decoded.ok) {
      throw new Error(decoded.problem);
    }
    expect(decoded.state.sources.get("a")?.lastAsOf).toBe(toIso(T0));
    const after = applyRead(decoded.state, read(T0 + HOUR_MS, T0 - HOUR_MS, [1]), A);
    expect(inForce(after, T0 + HOUR_MS)).toEqual([key(1), key(2)]);
  });
});
