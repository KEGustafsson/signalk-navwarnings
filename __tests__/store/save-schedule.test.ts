import fc from "fast-check";
import type { SourceRead } from "../../src/foundation/model";
import { MINUTE_MS, toIso } from "../../src/foundation/time";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { SAVE_READ_TIMES_MS, SaveSchedule } from "../../src/store/save-schedule";
import { emptyState, type StoreState } from "../../src/store/state";
import { complete, incompleteRead, key, observation, source, T0 } from "../helpers/make";

/** Plan §6.4: when the store is written. */

const A = source("a");
const one = observation(key(1));
const two = observation(key(2));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function recording(loaded: StoreState = emptyState()) {
  const written: StoreState[] = [];
  const schedule = new SaveSchedule(loaded, (state) => written.push(state));
  let state = loaded;
  return {
    schedule,
    written,
    read: (r: SourceRead): StoreState => {
      state = applyRead(state, r, A);
      schedule.changed(state);
      return state;
    }
  };
}

describe("SaveSchedule", () => {
  test("a change of what is known is written at once; read times wait, and stop writes them", () => {
    const t = recording();
    const at = (minutes: number): number => T0 + minutes * MINUTE_MS;
    t.read(complete("a", at(0), [one]));
    expect(t.written).toHaveLength(1);
    // The same list twice more: only the times it was seen change.
    t.read(complete("a", at(5), [one]));
    const same = t.read(complete("a", at(10), [one]));
    expect(t.written).toHaveLength(1);
    jest.advanceTimersByTime(SAVE_READ_TIMES_MS);
    expect(t.written.slice(1)).toEqual([same]);
    const changes: SourceRead[] = [
      complete("a", at(40), [one, two]),
      complete("a", at(45), [{ ...one, text: { en: "CHANGED" } }, two]),
      complete("a", at(50), [one, { ...two, cancels: [key(1)] }]),
      complete("a", at(55), [two]),
      incompleteRead("a", at(60), []),
      incompleteRead("a", at(65), [], "HTTP 500 from test"),
      complete("a", at(70), [two])
    ];
    for (const change of changes) {
      const before = t.written.length;
      t.read(change);
      expect(t.written).toHaveLength(before + 1);
    }
    const last = t.read(complete("a", at(75), [two]));
    t.schedule.flush();
    expect(t.written.at(-1)).toBe(last);
    const count = t.written.length;
    t.schedule.flush();
    jest.advanceTimersByTime(2 * SAVE_READ_TIMES_MS);
    expect(t.written).toHaveLength(count);
  });

  test("after a write that failed the next read is written at once, whatever it changes", () => {
    const t = recording();
    t.read(complete("a", T0, [one]));
    t.schedule.result(false);
    t.read(complete("a", T0 + 1, [one]));
    expect(t.written).toHaveLength(2);
    t.schedule.result(true);
    t.read(complete("a", T0 + 2, [one]));
    expect(t.written).toHaveLength(2);
  });

  test("a read that waits is written at once when the write under way fails", () => {
    const t = recording();
    t.read(complete("a", T0, [one]));
    const waits = t.read(complete("a", T0 + 1, [one]));
    expect(t.written).toHaveLength(1);
    // Before: it waited on, up to 30 min, with the warning not on the disk.
    t.schedule.result(false);
    expect(t.written.slice(1)).toEqual([waits]);
    // Nothing waits when that fails too: the next read is written at once, as above.
    t.schedule.result(false);
    jest.advanceTimersByTime(2 * SAVE_READ_TIMES_MS);
    expect(t.written).toHaveLength(2);
  });

  test("property: the file never lacks a warning, a text, an end or a cancellation of the store", () => {
    const seen = fc.record({
      n: fc.integer({ min: 1, max: 4 }),
      text: fc.constantFrom("A", "B"),
      ends: fc.boolean(),
      cancels: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined })
    });
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(fc.boolean(), fc.uniqueArray(seen, { selector: (s) => s.n, maxLength: 4 })),
          { maxLength: 10 }
        ),
        (reads) => {
          const t = recording();
          const known = (state: StoreState): string =>
            JSON.stringify(
              projectAll(state, T0).map((w) => [
                w.key,
                w.text,
                w.validUntil,
                w.cancels,
                w.state,
                w.reports.map((r) => r.withdrawnAt)
              ])
            );
          return reads.every(([whole, list], i) => {
            const warnings = list.map((s) =>
              observation(key(s.n), {
                text: { en: s.text },
                cancels: s.cancels === undefined || s.cancels === s.n ? [] : [key(s.cancels)],
                ...(s.ends ? { validUntil: toIso(T0 + 1000 * MINUTE_MS) } : {})
              })
            );
            const at = T0 + i * MINUTE_MS;
            const state = t.read(
              whole ? complete("a", at, warnings) : incompleteRead("a", at, warnings)
            );
            return known(t.written.at(-1) ?? emptyState()) === known(state);
          });
        }
      ),
      { numRuns: 300 }
    );
  });
});
