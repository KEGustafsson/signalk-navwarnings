import { HOUR_MS, toIso } from "../../src/foundation/time";
import type { CompleteRead, WarningObservation } from "../../src/foundation/model";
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

  test("merges as a read that is not a whole list, keeping the newer end and cancellations", () => {
    const point = (lon: number): Partial<WarningObservation> => ({
      geometry: [{ provenance: "source", shape: { type: "Point", coordinates: [lon, 60] } }]
    });
    const newer = {
      ...read(T0, T0, []),
      warnings: [
        observation(key(1), { validUntil: toIso(T0 + 48 * HOUR_MS), cancels: [key(9)] }),
        observation(key(2), { geometry: [] })
      ]
    };
    const older = {
      ...read(T0 + HOUR_MS, T0 - HOUR_MS, []),
      warnings: [
        observation(key(1), { validUntil: toIso(T0 + HOUR_MS / 2) }),
        observation(key(2), point(21)),
        observation(key(3), { cancels: [key(4)] })
      ]
    };
    let state = applyRead(emptyState(), complete("b", T0, [observation(key(4))]), source("b"));
    state = applyRead(state, newer, A);
    state = applyRead(state, older, A);
    const at = T0 + 2 * HOUR_MS;
    expect(inForce(state, at)).toEqual([key(1), key(2), key(3)]);
    const report = (n: number) => state.warnings.get(key(n))?.reports.get("a")?.observation;
    expect(report(1)).toMatchObject({ validUntil: toIso(T0 + 48 * HOUR_MS), cancels: [key(9)] });
    expect(report(2)?.geometry).toEqual(point(21).geometry);
    expect(state.warnings.get(key(4))?.cancelled?.by).toBe(key(3));
  });

  test("lists again a warning the newer copy no longer listed", () => {
    let state = applyRead(emptyState(), read(T0, T0, [1, 2]), A);
    state = applyRead(state, read(T0 + HOUR_MS, T0 + HOUR_MS / 2, [1]), A);
    expect(inForce(state, T0 + HOUR_MS)).toEqual([key(1)]);
    state = applyRead(state, read(T0 + 2 * HOUR_MS, T0, [1, 2]), A);
    expect(inForce(state, T0 + 2 * HOUR_MS)).toEqual([key(1), key(2)]);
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

  test("older copies read for a day from the first are lists again", () => {
    // A misdated page as of T0, then the source's own pages, stamped an hour earlier.
    const first = T0 + HOUR_MS;
    let state = applyRead(emptyState(), read(T0, T0, [1, 2]), A);
    state = applyRead(state, read(first, T0 - HOUR_MS, [1]), A);
    state = applyRead(state, read(first + OLDER_COPY_HOLD_MS - 1, T0 - HOUR_MS, [1]), A);
    expect(inForce(state, first + OLDER_COPY_HOLD_MS)).toEqual([key(1), key(2)]);
    state = applyRead(state, read(first + OLDER_COPY_HOLD_MS, T0 - HOUR_MS, [1]), A);
    expect(inForce(state, first + OLDER_COPY_HOLD_MS)).toEqual([key(1)]);
    expect(state.sources.get("a")).toMatchObject({ lastAsOf: toIso(T0 - HOUR_MS) });
    expect(state.sources.get("a")?.olderSince).toBeUndefined();
  });

  test("after a day offline, or a day of failed reads, the first older copy is refused", () => {
    const after = (between: (s: StoreState) => StoreState) => {
      let state = applyRead(emptyState(), read(T0, T0, [1, 2]), A);
      state = between(state);
      state = applyRead(state, read(T0 + 25 * HOUR_MS, T0 - HOUR_MS, [1]), A);
      return inForce(state, T0 + 25 * HOUR_MS);
    };
    expect(after((s) => s)).toEqual([key(1), key(2)]);
    const failing = (s: StoreState) =>
      [1, 6, 12, 24].reduce((x, h) => applyRead(x, incompleteRead("a", T0 + h * HOUR_MS), A), s);
    expect(after(failing)).toEqual([key(1), key(2)]);
  });

  test("a list as new as the newest ends the run, and the next older copy starts another", () => {
    let state = applyRead(emptyState(), read(T0, T0, [1, 2]), A);
    state = applyRead(state, read(T0 + HOUR_MS, T0 - HOUR_MS, [1]), A);
    state = applyRead(state, read(T0 + 20 * HOUR_MS, T0, [1, 2]), A);
    expect(state.sources.get("a")?.olderSince).toBeUndefined();
    state = applyRead(state, read(T0 + 30 * HOUR_MS, T0 - HOUR_MS, [1]), A);
    expect(inForce(state, T0 + 30 * HOUR_MS)).toEqual([key(1), key(2)]);
    expect(state.sources.get("a")?.olderSince).toBe(toIso(T0 + 30 * HOUR_MS));
  });

  test("the time to compare with, and the start of a run, are kept across a restart", () => {
    let state = applyRead(emptyState(), read(T0, T0, [1, 2]), A);
    state = applyRead(state, read(T0 + HOUR_MS, T0 - HOUR_MS, [1]), A);
    const decoded = decodeState(JSON.parse(JSON.stringify(encodeState(state, toIso(T0)))));
    if (!decoded.ok) {
      throw new Error(decoded.problem);
    }
    expect(decoded.state.sources.get("a")).toMatchObject({
      lastAsOf: toIso(T0),
      olderSince: toIso(T0 + HOUR_MS)
    });
    const late = T0 + HOUR_MS + OLDER_COPY_HOLD_MS;
    const after = applyRead(decoded.state, read(late - 1, T0 - HOUR_MS, [1]), A);
    expect(inForce(after, late)).toEqual([key(1), key(2)]);
    expect(inForce(applyRead(after, read(late, T0 - HOUR_MS, [1]), A), late)).toEqual([key(1)]);
  });
});
