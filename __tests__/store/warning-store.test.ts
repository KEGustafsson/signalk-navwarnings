import { HOUR_MS, toIso } from "../../src/foundation/time";
import { RETENTION_MS } from "../../src/store/reduce";
import { WarningStore } from "../../src/store/warning-store";
import { complete, incompleteRead, key, observation, source, T0 } from "../helpers/make";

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
    // Two empty lists withdraw it (plan §6.1); each read is told.
    store.apply(complete("a", T0 + 2 * HOUR_MS, []), A);
    store.apply(complete("a", T0 + 2 * HOUR_MS, []), A);
    expect(calls).toBe(3);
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
