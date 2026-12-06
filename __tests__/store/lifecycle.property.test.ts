import fc from "fast-check";
import type { WarningKey } from "../../src/foundation/key";
import { HOUR_MS, toIso } from "../../src/foundation/time";
import { projectAll } from "../../src/store/project";
import { applyRead, prune } from "../../src/store/reduce";
import { emptyState, type StoreState } from "../../src/store/state";
import { complete, incompleteRead, key, observation, source, T0 } from "../helpers/make";

/**
 * Lifecycle properties (plan §11) over random sequences of complete reads,
 * incomplete reads, cancellations and clock steps from two sources.
 *
 * The reference model below is written from plan §6 alone and shares no code
 * with the store: a warning is in force unless it was cancelled, is past its
 * end time, or every source that reported it has since given a complete read
 * without it.
 */

const SOURCES = [source("a"), source("b")] as const;
const KEYS = [1, 2, 3, 4, 5].map((n) => key(n));
/** Keys 4 and 5 state an end time; the others state none. */
const UNTIL = new Map<WarningKey, number>([
  [KEYS[3] as WarningKey, T0 + 10 * HOUR_MS],
  [KEYS[4] as WarningKey, T0 + 40 * HOUR_MS]
]);

interface Listed {
  readonly k: number;
  /** Index of a key this warning cancels. */
  readonly cancels?: number;
}

type Event =
  | {
      readonly type: "complete" | "incomplete";
      readonly s: 0 | 1;
      readonly listed: Listed[];
      readonly dt: number;
    }
  | { readonly type: "tick"; readonly dt: number };

const listed = fc.uniqueArray(
  fc.record(
    { k: fc.nat(KEYS.length - 1), cancels: fc.nat(KEYS.length - 1) },
    { requiredKeys: ["k"] }
  ),
  { selector: (l) => l.k, maxLength: KEYS.length }
);
const dt = fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 30 * HOUR_MS }));
const event: fc.Arbitrary<Event> = fc.oneof(
  fc.record({
    type: fc.constantFrom("complete" as const, "incomplete" as const),
    s: fc.constantFrom(0 as const, 1 as const),
    listed,
    dt
  }),
  fc.record({ type: fc.constant("tick" as const), dt })
);

interface ModelWarning {
  /** Source id to whether that source still lists the warning. */
  readonly sources: Map<string, boolean>;
  cancelled: boolean;
}

function modelInForce(k: WarningKey, w: ModelWarning, nowMs: number): boolean {
  const until = UNTIL.get(k);
  return (
    !w.cancelled && (until === undefined || until > nowMs) && [...w.sources.values()].includes(true)
  );
}

function inForceKeys(state: StoreState, nowMs: number): WarningKey[] {
  return projectAll(state, nowMs)
    .filter((w) => w.state.status === "inForce")
    .map((w) => w.key);
}

function run(events: readonly Event[]): string[] {
  const violations: string[] = [];
  const model = new Map<WarningKey, ModelWarning>();
  let state = emptyState();
  let now = T0;

  events.forEach((e, i) => {
    now += e.dt;
    const before = state;
    const inForceBefore = inForceKeys(before, now);

    if (e.type === "tick") {
      state = prune(state, now);
      for (const k of before.warnings.keys()) {
        const m = model.get(k);
        if (state.warnings.has(k) || m === undefined) {
          continue;
        }
        if (modelInForce(k, m, now) || [...m.sources.values()].includes(true)) {
          violations.push(`event ${i}: ${k} pruned while a source lists it or it is in force`);
        }
        model.delete(k);
      }
    } else {
      const src = SOURCES[e.s];
      const observations = e.listed.map((l) => {
        const k = KEYS[l.k] as WarningKey;
        const until = UNTIL.get(k);
        return observation(k, {
          cancels: l.cancels === undefined ? [] : [KEYS[l.cancels] as WarningKey],
          ...(until === undefined ? {} : { validUntil: toIso(until) })
        });
      });
      const read =
        e.type === "complete"
          ? complete(src.id, now, observations)
          : incompleteRead(src.id, now, observations);
      state = applyRead(state, read, src);

      for (const o of observations) {
        const m = model.get(o.key) ?? { sources: new Map<string, boolean>(), cancelled: false };
        m.sources.set(src.id, true);
        model.set(o.key, m);
      }
      for (const o of observations) {
        for (const target of o.cancels) {
          const m = model.get(target);
          if (m !== undefined && target !== o.key) {
            m.cancelled = true;
          }
        }
      }
      if (e.type === "complete") {
        const seen = new Set(observations.map((o) => o.key));
        for (const [k, m] of model) {
          if (m.sources.has(src.id) && !seen.has(k)) {
            m.sources.set(src.id, false);
          }
        }
      }

      // Invariant 1, stated without the model: a read never removes a warning from the
      // store, and an incomplete read that carries no cancellation ends none.
      for (const k of before.warnings.keys()) {
        if (!state.warnings.has(k)) {
          violations.push(`event ${i}: a read removed ${k}`);
        }
      }
      if (e.type === "incomplete" && e.listed.every((l) => l.cancels === undefined)) {
        const after = new Set(inForceKeys(state, now));
        for (const k of inForceBefore) {
          if (!after.has(k)) {
            violations.push(`event ${i}: an incomplete read ended ${k}`);
          }
        }
      }
    }

    const expected = [...model]
      .filter(([k, m]) => modelInForce(k, m, now))
      .map(([k]) => k)
      .sort();
    const actual = inForceKeys(state, now);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      violations.push(
        `event ${i}: in force ${actual.join(" ")}; plan §6 gives ${expected.join(" ")}`
      );
    }
    if (state.warnings.size !== model.size) {
      violations.push(`event ${i}: store holds ${state.warnings.size}, model ${model.size}`);
    }
  });
  return violations;
}

describe("lifecycle properties (plan §11)", () => {
  test("the store agrees with plan §6 after every event, and reads never remove", () => {
    fc.assert(
      fc.property(fc.array(event, { maxLength: 40 }), (events) => {
        const violations = run(events);
        if (violations.length > 0) {
          throw new Error(violations.slice(0, 5).join("\n"));
        }
      }),
      { numRuns: 500 }
    );
  });

  test("the generator reaches every way a warning ends", () => {
    const seen = new Set<string>();
    fc.assert(
      fc.property(fc.array(event, { maxLength: 40 }), (events) => {
        let state = emptyState();
        let now = T0;
        for (const e of events) {
          now += e.dt;
          if (e.type === "tick") {
            if (prune(state, now) !== state) {
              seen.add("pruned");
            }
            state = prune(state, now);
            continue;
          }
          const src = SOURCES[e.s];
          const obs = e.listed.map((l) => {
            const k = KEYS[l.k] as WarningKey;
            const until = UNTIL.get(k);
            return observation(k, {
              cancels: l.cancels === undefined ? [] : [KEYS[l.cancels] as WarningKey],
              ...(until === undefined ? {} : { validUntil: toIso(until) })
            });
          });
          state = applyRead(
            state,
            e.type === "complete" ? complete(src.id, now, obs) : incompleteRead(src.id, now, obs),
            src
          );
          for (const w of projectAll(state, now)) {
            seen.add(w.state.status === "cancelled" ? w.state.reason : w.state.status);
          }
        }
      }),
      { numRuns: 300 }
    );
    expect([...seen].sort()).toEqual(["cancellation", "expired", "inForce", "pruned", "withdrawn"]);
  });
});
