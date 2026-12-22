import fc from "fast-check";
import { HOUR_MS, toIso } from "../../src/foundation/time";
import { projectAll } from "../../src/store/project";
import { readState } from "../../src/store/read-sources";
import { RETENTION_MS } from "../../src/store/reduce";
import { WarningStore } from "../../src/store/warning-store";
import { complete, incompleteRead, key, observation, source, T0, emptied } from "../helpers/make";

const A = source("a");

describe("WarningStore", () => {
  test("tells listeners after every read, complete or not, until they unsubscribe", () => {
    const store = new WarningStore();
    let calls = 0;
    const off = store.onChange(() => {
      calls += 1;
    });
    store.apply(complete("a", T0, [observation(key(1))]), A);
    store.apply(incompleteRead("a", T0 + 1), A);
    expect(calls).toBe(2);
    expect(store.warnings(T0 + 1).map((w) => w.state.status)).toEqual(["inForce"]);
    off();
    store.apply(complete("a", T0 + 2, []), A);
    expect(calls).toBe(2);
  });

  test("a clock step tells listeners only when a warning expires or is pruned", () => {
    const store = new WarningStore();
    store.apply(complete("a", T0, [observation(key(1), { validUntil: toIso(T0 + HOUR_MS) })]), A);
    let calls = 0;
    store.onChange(() => {
      calls += 1;
    });
    store.tick(T0 + HOUR_MS - 1);
    expect(calls).toBe(0);
    store.tick(T0 + HOUR_MS);
    expect(calls).toBe(1);
    expect(store.warnings(T0 + HOUR_MS).map((w) => w.state.status)).toEqual(["expired"]);
    store.tick(T0 + HOUR_MS + 1);
    expect(calls).toBe(1);
    for (const read of emptied("a", T0 + 2 * HOUR_MS)) {
      store.apply(read, A);
    }
    store.tick(T0 + 2 * HOUR_MS + RETENTION_MS);
    expect(calls).toBe(4);
    expect(store.snapshot().warnings.size).toBe(0);
  });

  test("a listener that throws is reported and does not stop the others", () => {
    const errors: unknown[] = [];
    const store = new WarningStore(undefined, (e) => errors.push(e));
    let reached = false;
    store.onChange(() => {
      throw new Error("first listener");
    });
    store.onChange(() => {
      reached = true;
    });
    store.apply(complete("a", T0, []), A);
    expect(reached).toBe(true);
    expect(String(errors[0])).toContain("first listener");
  });
});

describe("the list kept between reads", () => {
  const B = source("b");

  test("the same list is given until a read or an end time changes it", () => {
    const store = new WarningStore();
    store.apply(complete("a", T0, [observation(key(1), { validUntil: toIso(T0 + HOUR_MS) })]), A);
    const first = store.warnings(T0 + 1);
    expect(store.warnings(T0 + HOUR_MS - 1)).toBe(first);
    expect(store.warnings(T0 + HOUR_MS).map((w) => w.state.status)).toEqual(["expired"]);
    // A clock set back does not show the warning as ended.
    expect(store.warnings(T0).map((w) => w.state.status)).toEqual(["inForce"]);
  });

  test("property: after any reads and clock steps it is what the state gives, for any sources read", () => {
    const onlyA = (id: string): boolean => id === "a";
    const step = fc.record({
      source: fc.constantFrom(A, B),
      whole: fc.boolean(),
      keys: fc.uniqueArray(fc.integer({ min: 1, max: 4 }), { maxLength: 4 }),
      endsIn: fc.integer({ min: -2, max: 5 }),
      clock: fc.integer({ min: -3, max: 6 })
    });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
        const store = new WarningStore();
        return steps.every(({ source: from, whole, keys, endsIn, clock }, i) => {
          const at = T0 + i * HOUR_MS;
          const warnings = keys.map((n) =>
            observation(key(n), n % 2 === 0 ? {} : { validUntil: toIso(at + endsIn * HOUR_MS) })
          );
          store.apply(
            whole ? complete(from.id, at, warnings) : incompleteRead(from.id, at, warnings),
            from
          );
          return [at, at + clock * HOUR_MS, at].every(
            (now) =>
              JSON.stringify([store.warnings(now), store.warnings(now, onlyA)]) ===
              JSON.stringify([
                projectAll(store.snapshot(), now),
                projectAll(readState(store.snapshot(), onlyA), now)
              ])
          );
        });
      }),
      { numRuns: 300 }
    );
  });
});
