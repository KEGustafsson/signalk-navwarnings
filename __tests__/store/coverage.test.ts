import { HOUR_MS, toIso } from "../../src/foundation/time";
import { coverage, readSources, type SourceSetting } from "../../src/store/coverage";
import { projectAll } from "../../src/store/project";
import { readState } from "../../src/store/read-sources";
import { applyRead } from "../../src/store/reduce";
import { emptyState, type StoreState } from "../../src/store/state";
import { complete, incompleteRead, key, observation, source, T0, emptied } from "../helpers/make";

const A = source("a");
const B = source("b");
const settings: SourceSetting[] = [
  { descriptor: A, enabled: true, staleAfterMs: HOUR_MS },
  { descriptor: B, enabled: false, staleAfterMs: HOUR_MS }
];

/** The coverage as the plugin makes it: over the warnings shown, those of the sources read. */
function cover(state: StoreState, nowMs: number, s = settings) {
  return coverage(state, s, projectAll(readState(state, readSources(s)), nowMs), nowMs);
}

describe("coverage (invariant 2)", () => {
  test("a source that is not enabled is listed as off with the reason", () => {
    expect(cover(emptyState(), T0)[1]).toMatchObject({
      sourceId: "b",
      state: "off",
      reason: "not enabled",
      located: 0,
      unlocated: 0,
      held: 0,
      attribution: "b authority",
      licence: "test licence"
    });
  });

  test("plan §6.5: a source that is not read says how many warnings it holds that are not shown", () => {
    let state = applyRead(
      emptyState(),
      complete("b", T0, [
        observation(key(1)),
        observation(key(2), { geometry: [] }),
        observation(key(3)),
        observation(key(4), { validUntil: toIso(T0 + HOUR_MS) }),
        observation(key(5), { cancels: [key(3)] })
      ]),
      B
    );
    // Key 1 is also reported by a source that is read, so it is shown and not held.
    state = applyRead(state, complete("a", T0, [observation(key(1))]), A);
    const at = (nowMs: number) => cover(state, nowMs).map((c) => [c.located, c.unlocated, c.held]);
    // Held: 2, 4 and 5. Key 3 is cancelled.
    expect(at(T0)).toEqual([
      [1, 0, undefined],
      [0, 0, 3]
    ]);
    // Key 4 has passed its end time.
    expect(at(T0 + HOUR_MS)).toEqual([
      [1, 0, undefined],
      [0, 0, 2]
    ]);
    // Once a, which is read, withdraws key 1, it is no longer shown as in force: b holds it too.
    const withdrawn = emptied("a", T0 + 1).reduce((s, r) => applyRead(s, r, A), state);
    expect(cover(withdrawn, T0 + 1).map((c) => [c.located, c.unlocated, c.held])).toEqual([
      [0, 0, undefined],
      [0, 0, 4]
    ]);
    // So does a warning that a's report ends earlier than b's.
    const ends = applyRead(
      applyRead(
        emptyState(),
        complete("b", T0, [observation(key(1), { validUntil: toIso(T0 + 2 * HOUR_MS) })]),
        B
      ),
      complete("a", T0, [observation(key(1), { validUntil: toIso(T0 + HOUR_MS) })]),
      A
    );
    expect([T0, T0 + HOUR_MS, T0 + 2 * HOUR_MS].map((at) => cover(ends, at)[1]?.held)).toEqual([
      0, 1, 0
    ]);
    // Switched on again, its reports count at once.
    const on = settings.map((s) => ({ ...s, enabled: true }));
    expect(cover(state, T0, on).map((c) => [c.located, c.unlocated, c.held])).toEqual([
      [1, 0, undefined],
      [3, 1, undefined]
    ]);
  });

  test("an enabled source that has not been read is stale, not current", () => {
    expect(cover(emptyState(), T0)[0]).toMatchObject({ state: "stale", reason: "not read yet" });
  });

  test("current after a complete read, with located and unlocated counts", () => {
    const state = applyRead(
      emptyState(),
      complete("a", T0, [observation(key(1)), observation(key(2), { geometry: [] })]),
      A
    );
    expect(cover(state, T0 + HOUR_MS)[0]).toEqual({
      sourceId: "a",
      name: "A",
      area: "test water",
      serviceArea: [0, 0, 40, 70],
      region: { id: "baltic", title: "Baltic Sea and the Danish straits (NAVAREA I)" },
      state: "current",
      lastAttempt: toIso(T0),
      lastCompleteRead: toIso(T0),
      located: 1,
      unlocated: 1,
      attribution: "a authority",
      licence: "test licence",
      licenceUrl: "https://example.invalid/licence"
    });
  });

  test("stale once the last complete read is older than the stale time", () => {
    const state = applyRead(emptyState(), complete("a", T0, []), A);
    expect(cover(state, T0 + HOUR_MS + 1)[0]).toMatchObject({
      state: "stale",
      reason: `no complete read since ${toIso(T0)}`
    });
  });

  test("failing after an incomplete read, with its reason and the warnings it still holds", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(key(1))]), A);
    state = applyRead(state, incompleteRead("a", T0 + 1), A);
    expect(cover(state, T0 + 1)[0]).toMatchObject({
      state: "failing",
      reason: "HTTP 503 from test",
      lastCompleteRead: toIso(T0),
      lastAttempt: toIso(T0 + 1),
      located: 1
    });
  });

  test("failing with no complete read ever, then current after one", () => {
    let state = applyRead(emptyState(), incompleteRead("a", T0), A);
    const failing = cover(state, T0)[0];
    expect(failing).toMatchObject({ state: "failing" });
    expect(failing?.lastCompleteRead).toBeUndefined();
    state = emptied("a", T0 + 1).reduce((s, r) => applyRead(s, r, A), state);
    expect(cover(state, T0 + 1)[0]).toMatchObject({ state: "current" });
  });

  test("a withdrawn or cancelled warning is not counted", () => {
    let state = applyRead(
      emptyState(),
      complete("a", T0, [observation(key(1)), observation(key(2)), observation(key(3))]),
      A
    );
    state = applyRead(
      state,
      complete("a", T0 + 1, [observation(key(2)), observation(key(3), { cancels: [key(2)] })]),
      A
    );
    expect(cover(state, T0 + 1)[0]).toMatchObject({ located: 1, unlocated: 0 });
  });

  test("stored warnings of a source this version does not know still get a coverage entry", () => {
    const state = applyRead(emptyState(), complete("b", T0, [observation(key(1))]), B);
    const only = cover(state, T0, [settings[0] as SourceSetting]);
    expect(only.map((c) => c.sourceId)).toEqual(["a", "b"]);
    expect(only[1]).toMatchObject({
      state: "off",
      reason: "this version of the plugin does not read this source",
      located: 0,
      unlocated: 0,
      held: 1,
      attribution: "b authority"
    });
    expect(only[1]?.region).toBeUndefined();
  });
});
