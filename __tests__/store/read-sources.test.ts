import fc from "fast-check";
import type { WarningKey } from "../../src/foundation/key";
import type { NavWarning } from "../../src/foundation/model";
import { HOUR_MS, toIso } from "../../src/foundation/time";
import { projectAll } from "../../src/store/project";
import { readState, type IsRead } from "../../src/store/read-sources";
import { applyRead } from "../../src/store/reduce";
import { emptyState, type StoreState } from "../../src/store/state";
import { complete, incompleteRead, key, observation, source, T0, emptied } from "../helpers/make";

/**
 * Plan §6.5: what is shown comes from the sources that are read. The store
 * keeps every report (invariant 1); `readState` is only the view of it.
 */

const SOURCES = [source("a"), source("b"), source("c")] as const;
const KEYS = [1, 2, 3, 4].map((n) => key(n));

const only =
  (...ids: string[]): IsRead =>
  (sourceId) =>
    ids.includes(sourceId);

function shown(state: StoreState, isRead: IsRead, nowMs = T0): NavWarning[] {
  return projectAll(readState(state, isRead), nowMs);
}

/** A state in plain values, to tell whether two states hold the same. */
function plain(state: StoreState): unknown {
  return JSON.parse(
    JSON.stringify({
      warnings: [...state.warnings.values()].map((r) => ({ ...r, reports: [...r.reports] })),
      sources: [...state.sources]
    })
  );
}

describe("readState (plan §6.5)", () => {
  const A = SOURCES[0];
  const B = SOURCES[1];
  const [k1, k2, k3] = KEYS as [WarningKey, WarningKey, WarningKey, WarningKey];

  test("a warning only a source that is not read reports is not shown, and stays in the store", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(k1)]), A);
    state = applyRead(state, complete("b", T0, [observation(k2)]), B);
    const before = plain(state);
    expect(shown(state, only("a")).map((w) => w.key)).toEqual([k1]);
    expect(shown(state, only("b")).map((w) => w.key)).toEqual([k2]);
    expect(shown(state, only())).toEqual([]);
    expect(plain(state)).toEqual(before);
    expect([...state.warnings.keys()]).toEqual([k1, k2]);
  });

  test("with every source read the state itself is returned", () => {
    const state = applyRead(emptyState(), complete("a", T0, [observation(k1)]), A);
    expect(readState(state, only("a"))).toBe(state);
    expect(readState(state, only("a", "b"))).toBe(state);
  });

  test("a warning two sources report is shown by the report of the one that is read", () => {
    const fromA = observation(k1, { text: { en: "A TEXT" }, validUntil: toIso(T0 + HOUR_MS) });
    const fromB = observation(k1, {
      text: { en: "B TEXT", da: "B TEKST" },
      validUntil: toIso(T0 + 5 * HOUR_MS),
      geometry: []
    });
    let state = applyRead(emptyState(), complete("a", T0, [fromA]), A);
    state = applyRead(state, complete("b", T0, [fromB]), B);
    const [warning] = shown(state, only("a"), T0 + 2 * HOUR_MS);
    // B's later end time and its Danish text take no part: no read of B would ever correct them.
    expect(warning).toMatchObject({
      text: { en: "A TEXT" },
      state: { status: "expired", at: toIso(T0 + HOUR_MS) }
    });
    expect(warning?.reports.map((r) => r.sourceId)).toEqual(["a"]);
    expect(shown(state, only("a", "b"), T0 + 2 * HOUR_MS)[0]).toMatchObject({
      text: { en: "A TEXT", da: "B TEKST" },
      state: { status: "inForce" }
    });
  });

  test("invariant 1 holds for the source that is read: its withdrawal shows, the other's does not", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(k1)]), A);
    state = applyRead(state, complete("b", T0, [observation(k1)]), B);
    // B, not read, last listed the warning. A's complete read without it withdraws it.
    state = emptied("a", T0 + HOUR_MS).reduce((s, r) => applyRead(s, r, A), state);
    expect(shown(state, only("a"), T0 + HOUR_MS)[0]?.state).toEqual({
      status: "cancelled",
      reason: "withdrawn",
      at: toIso(T0 + HOUR_MS)
    });
    // With both read, B's listing keeps it in force.
    expect(shown(state, only("a", "b"), T0 + HOUR_MS)[0]?.state).toEqual({ status: "inForce" });
    // A failed read of A changes nothing that is shown.
    const failed = applyRead(state, incompleteRead("a", T0 + 2 * HOUR_MS), A);
    expect(shown(failed, only("a"), T0 + 2 * HOUR_MS)).toEqual(
      shown(state, only("a"), T0 + 2 * HOUR_MS)
    );
  });

  test("a cancellation stays when the warning that made it is from a source that is not read", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(k1)]), A);
    state = applyRead(state, complete("b", T0 + HOUR_MS, [observation(k3, { cancels: [k1] })]), B);
    expect(shown(state, only("a"), T0 + HOUR_MS).map((w) => [w.key, w.state])).toEqual([
      [k1, { status: "cancelled", reason: "cancellation", at: toIso(T0 + HOUR_MS), by: k3 }]
    ]);
  });
});

interface Event {
  readonly s: 0 | 1 | 2;
  readonly complete: boolean;
  readonly listed: { k: number; until?: number; cancels?: number }[];
  readonly dt: number;
}

const event = (withCancels: boolean): fc.Arbitrary<Event> =>
  fc.record({
    s: fc.constantFrom(0 as const, 1 as const, 2 as const),
    complete: fc.boolean(),
    listed: fc.uniqueArray(
      fc.record(
        {
          k: fc.nat(KEYS.length - 1),
          until: fc.integer({ min: 1, max: 60 }),
          ...(withCancels ? { cancels: fc.nat(KEYS.length - 1) } : {})
        },
        { requiredKeys: ["k"] }
      ),
      { selector: (l) => l.k, maxLength: KEYS.length }
    ),
    dt: fc.integer({ min: 0, max: 12 * HOUR_MS })
  });

const readSet = fc.subarray(SOURCES.map((s) => s.id));

/** The store after the events of the sources `takes` lets through, and the time it ends at. */
function run(events: readonly Event[], takes: IsRead): [StoreState, number] {
  let state = emptyState();
  let now = T0;
  for (const e of events) {
    now += e.dt;
    const descriptor = SOURCES[e.s];
    if (!takes(descriptor.id)) {
      continue;
    }
    const seen = e.listed.map((l) =>
      observation(KEYS[l.k] as WarningKey, {
        text: { en: `${descriptor.id} ${l.k} AT ${now}` },
        cancels: l.cancels === undefined ? [] : [KEYS[l.cancels] as WarningKey],
        ...(l.until === undefined ? {} : { validUntil: toIso(T0 + l.until * HOUR_MS) })
      })
    );
    state = applyRead(
      state,
      e.complete ? complete(descriptor.id, now, seen) : incompleteRead(descriptor.id, now, seen),
      descriptor
    );
  }
  return [state, now];
}

describe("readState properties (plan §6.5)", () => {
  test("what is shown is what a store that only ever heard the read sources would show", () => {
    // Without cancellations, which stay whichever source made them (the next property).
    fc.assert(
      fc.property(fc.array(event(false), { maxLength: 25 }), readSet, (events, ids) => {
        const isRead = only(...ids);
        const [all, now] = run(events, () => true);
        const [heard] = run(events, isRead);
        expect(shown(all, isRead, now)).toEqual(projectAll(heard, now));
      })
    );
  });

  test("shown warnings carry only reports of read sources, none is lost, and the store is not changed", () => {
    fc.assert(
      fc.property(fc.array(event(true), { maxLength: 25 }), readSet, (events, ids) => {
        const isRead = only(...ids);
        const [state, now] = run(events, () => true);
        const before = plain(state);
        const view = shown(state, isRead, now);
        const full = new Map(projectAll(state, now).map((w) => [w.key, w]));
        const wrong: string[] = [];
        for (const w of view) {
          if (w.reports.length === 0 || w.reports.some((r) => !isRead(r.sourceId))) {
            wrong.push(`${w.key}: reports ${w.reports.map((r) => r.sourceId).join()}`);
          }
          // A cancellation the store holds shows whichever source's warning made it.
          const whole = full.get(w.key)?.state;
          if (whole?.status === "cancelled" && whole.reason === "cancellation") {
            if (JSON.stringify(w.state) !== JSON.stringify(whole)) {
              wrong.push(`${w.key}: cancellation lost`);
            }
          }
        }
        // Every warning a read source reports is shown.
        const expected = [...full.values()]
          .filter((w) => w.reports.some((r) => isRead(r.sourceId)))
          .map((w) => w.key);
        expect({ wrong, keys: view.map((w) => w.key) }).toEqual({ wrong: [], keys: expected });
        expect(plain(state)).toEqual(before);
        // Read again, every report counts at once.
        expect(shown(state, () => true, now)).toEqual([...full.values()]);
      })
    );
  });
});
