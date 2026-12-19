import { HOUR_MS, toIso } from "../../src/foundation/time";
import type { CompleteRead } from "../../src/foundation/model";
import { decodeState, encodeState } from "../../src/store/codec";
import { projectAll } from "../../src/store/project";
import { applyRead, OLDER_COPY_HOLD_MS } from "../../src/store/reduce";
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

  test("changes no report: an older end time or a warning since ended is not taken", () => {
    const ending = (untilMs: number) => ({ validUntil: toIso(untilMs) });
    const newer = {
      ...read(T0, T0, []),
      warnings: [observation(key(1), ending(T0 + 48 * HOUR_MS))]
    };
    const older = {
      ...read(T0 + HOUR_MS, T0 - HOUR_MS, []),
      warnings: [observation(key(1), ending(T0 + HOUR_MS / 2)), observation(key(3))]
    };
    let state = applyRead(emptyState(), newer, A);
    state = applyRead(state, older, A);
    expect(inForce(state, T0 + 2 * HOUR_MS)).toEqual([key(1)]);
    expect(state.warnings.get(key(1))?.reports.get("a")?.observation.validUntil).toBe(
      toIso(T0 + 48 * HOUR_MS)
    );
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

  test("older copies read for a day after the newest are lists again", () => {
    // A misdated page as of T0, then the source's own pages, stamped an hour earlier.
    let state = applyRead(emptyState(), read(T0, T0, [1, 2]), A);
    state = applyRead(state, read(T0 + HOUR_MS, T0 - HOUR_MS, [1]), A);
    state = applyRead(state, read(T0 + OLDER_COPY_HOLD_MS - 1, T0 - HOUR_MS, [1]), A);
    expect(inForce(state, T0 + OLDER_COPY_HOLD_MS)).toEqual([key(1), key(2)]);
    state = applyRead(state, read(T0 + OLDER_COPY_HOLD_MS, T0 - HOUR_MS, [1]), A);
    expect(inForce(state, T0 + OLDER_COPY_HOLD_MS)).toEqual([key(1)]);
    expect(state.sources.get("a")?.lastAsOf).toBe(toIso(T0 - HOUR_MS));
  });

  test("reading the newest copy again starts the day again", () => {
    let state = applyRead(emptyState(), read(T0, T0, [1, 2]), A);
    state = applyRead(state, read(T0 + 20 * HOUR_MS, T0, [1, 2]), A);
    state = applyRead(state, read(T0 + 30 * HOUR_MS, T0 - HOUR_MS, [1]), A);
    expect(inForce(state, T0 + 30 * HOUR_MS)).toEqual([key(1), key(2)]);
  });

  test("the time to compare with is kept across a restart", () => {
    const state = applyRead(emptyState(), read(T0, T0, [1, 2]), A);
    const decoded = decodeState(JSON.parse(JSON.stringify(encodeState(state, toIso(T0)))));
    if (!decoded.ok) {
      throw new Error(decoded.problem);
    }
    expect(decoded.state.sources.get("a")).toMatchObject({
      lastAsOf: toIso(T0),
      lastAsOfRead: toIso(T0)
    });
    const after = applyRead(decoded.state, read(T0 + HOUR_MS, T0 - HOUR_MS, [1]), A);
    expect(inForce(after, T0 + HOUR_MS)).toEqual([key(1), key(2)]);
  });
});
