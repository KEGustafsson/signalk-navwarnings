import fc from "fast-check";
import type { WarningKey } from "../../src/foundation/key";
import type { WarningObservation } from "../../src/foundation/model";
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
 * with the store. A warning is in force unless it was cancelled, is past its
 * end time, or every source that reported it has since given a complete read
 * without it. It leaves 24 h after it ended, once no source lists it.
 */

const SOURCES = [source("a"), source("b")] as const;
const KEYS = [1, 2, 3, 4, 5].map((n) => key(n));
/** Keys 4 and 5 state an end time; the others state none. */
const UNTIL = new Map<WarningKey, number>([
  [KEYS[3] as WarningKey, T0 + 10 * HOUR_MS],
  [KEYS[4] as WarningKey, T0 + 40 * HOUR_MS]
]);
/** Plan §6.3. */
const RETENTION = 24 * HOUR_MS;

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

function observations(listedNow: readonly Listed[]): WarningObservation[] {
  return listedNow.map((l) => {
    const k = KEYS[l.k] as WarningKey;
    const until = UNTIL.get(k);
    return observation(k, {
      cancels: l.cancels === undefined ? [] : [KEYS[l.cancels] as WarningKey],
      ...(until === undefined ? {} : { validUntil: toIso(until) })
    });
  });
}

interface ModelWarning {
  /** Source id to the time that source withdrew the warning, or `undefined` while it lists it. */
  readonly sources: Map<string, number | undefined>;
  /** Source id to the warnings its report cancels now, each with the read that first said so. */
  readonly said: Map<string, Map<WarningKey, number>>;
  cancelledAt?: number;
}

class Model {
  readonly warnings = new Map<WarningKey, ModelWarning>();
  /** The sources whose last read was an empty list held until the next read (plan §6.1). */
  readonly emptyHeld = new Set<string>();

  /** Whether a complete read counts as one: an empty list of a source that lists warnings
   *  counts only when the read before it was such a list too. */
  counts(sourceId: string, seen: readonly WarningObservation[], isComplete: boolean): boolean {
    const listing = [...this.warnings.values()].some(
      (w) => w.sources.has(sourceId) && w.sources.get(sourceId) === undefined
    );
    const held = isComplete && seen.length === 0 && listing && !this.emptyHeld.has(sourceId);
    if (held) {
      this.emptyHeld.add(sourceId);
    } else {
      this.emptyHeld.delete(sourceId);
    }
    return isComplete && !held;
  }

  /** The first read in which a held warning other than `target` said it cancels `target`,
   *  counting only reports that have gone on saying so. */
  cancelledSince(target: WarningKey): number | undefined {
    let since: number | undefined;
    for (const [k, w] of this.warnings) {
      for (const said of w.said.values()) {
        const at = said.get(target);
        if (k !== target && at !== undefined && at < (since ?? Infinity)) {
          since = at;
        }
      }
    }
    return since;
  }

  read(sourceId: string, seen: readonly WarningObservation[], given: boolean, now: number) {
    const isComplete = this.counts(sourceId, seen, given);
    const arrived: ModelWarning[] = [];
    for (const o of seen) {
      let w = this.warnings.get(o.key);
      if (w === undefined) {
        w = { sources: new Map(), said: new Map() };
        this.warnings.set(o.key, w);
        arrived.push(w);
      }
      w.sources.set(sourceId, undefined);
      const before = w.said.get(sourceId);
      w.said.set(sourceId, new Map(o.cancels.map((t) => [t, before?.get(t) ?? now])));
    }
    // A warning that arrives is cancelled if a held warning says so, as of the read in
    // which it first said so; one already held is cancelled by what this read says.
    for (const [k, w] of this.warnings) {
      if (arrived.includes(w)) {
        const since = this.cancelledSince(k);
        if (since !== undefined) {
          w.cancelledAt = since;
        }
      }
    }
    for (const o of seen) {
      for (const target of o.cancels.filter((t) => t !== o.key)) {
        const w = this.warnings.get(target);
        if (w !== undefined) {
          w.cancelledAt ??= now;
        }
      }
    }
    if (isComplete) {
      const listedKeys = new Set(seen.map((o) => o.key));
      for (const [k, w] of this.warnings) {
        if (
          w.sources.has(sourceId) &&
          w.sources.get(sourceId) === undefined &&
          !listedKeys.has(k)
        ) {
          w.sources.set(sourceId, now);
        }
      }
    }
  }

  isListed(w: ModelWarning): boolean {
    return [...w.sources.values()].includes(undefined);
  }

  /** When the warning ended, or `undefined` while it is in force. */
  endedAt(k: WarningKey, w: ModelWarning, now: number): number | undefined {
    const until = UNTIL.get(k);
    if (w.cancelledAt !== undefined) {
      return w.cancelledAt;
    }
    if (until !== undefined && until <= now) {
      return until;
    }
    return this.isListed(w) ? undefined : Math.max(...[...w.sources.values()].map((t) => t ?? 0));
  }

  /** The keys that leave at `now`. */
  prune(now: number): WarningKey[] {
    const gone: WarningKey[] = [];
    for (const [k, w] of this.warnings) {
      const ended = this.endedAt(k, w, now);
      if (ended !== undefined && !this.isListed(w) && now - ended >= RETENTION) {
        gone.push(k);
      }
    }
    for (const k of gone) {
      this.warnings.delete(k);
    }
    return gone;
  }

  inForce(now: number): WarningKey[] {
    return [...this.warnings]
      .filter(([k, w]) => this.endedAt(k, w, now) === undefined)
      .map(([k]) => k)
      .sort();
  }
}

function inForceKeys(state: StoreState, nowMs: number): WarningKey[] {
  return projectAll(state, nowMs)
    .filter((w) => w.state.status === "inForce")
    .map((w) => w.key);
}

function run(events: readonly Event[]): string[] {
  const violations: string[] = [];
  const model = new Model();
  let state = emptyState();
  let now = T0;

  events.forEach((e, i) => {
    now += e.dt;
    const before = state;
    const inForceBefore = inForceKeys(before, now);

    if (e.type === "tick") {
      state = prune(state, now);
      const expected = model.prune(now).sort();
      const gone = [...before.warnings.keys()].filter((k) => !state.warnings.has(k)).sort();
      // Both ways: nothing leaves before its 24 h or while listed, and nothing overstays.
      if (JSON.stringify(gone) !== JSON.stringify(expected)) {
        violations.push(
          `event ${i}: pruned ${gone.join(" ")}; plan §6.3 gives ${expected.join(" ")}`
        );
      }
    } else {
      const src = SOURCES[e.s];
      const seen = observations(e.listed);
      state = applyRead(
        state,
        e.type === "complete" ? complete(src.id, now, seen) : incompleteRead(src.id, now, seen),
        src
      );
      model.read(src.id, seen, e.type === "complete", now);

      // Invariant 1, stated without the model: a read never removes a warning from the
      // store, and an incomplete read ends none unless a cancellation it carries does.
      // (A held warning's cancellation ends only a warning the read brings, which was
      // not in force before it.)
      for (const k of before.warnings.keys()) {
        if (!state.warnings.has(k)) {
          violations.push(`event ${i}: a read removed ${k}`);
        }
      }
      const cancelsNothing = e.listed.every((l) => l.cancels === undefined);
      if (e.type === "incomplete" && cancelsNothing) {
        const after = new Set(inForceKeys(state, now));
        for (const k of inForceBefore) {
          if (!after.has(k)) {
            violations.push(`event ${i}: an incomplete read ended ${k}`);
          }
        }
      }
    }

    // A cancellation carries the time the model gives it, never an earlier one.
    for (const w of projectAll(state, now)) {
      const at = model.warnings.get(w.key)?.cancelledAt;
      const expectedAt = at === undefined ? undefined : toIso(at);
      const shownAt =
        w.state.status === "cancelled" && w.state.reason === "cancellation"
          ? w.state.at
          : undefined;
      if (shownAt !== expectedAt) {
        violations.push(
          `event ${i}: ${w.key} is cancelled at ${shownAt}; plan §6.3 gives ${expectedAt}`
        );
      }
    }

    const expected = model.inForce(now);
    const actual = inForceKeys(state, now);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      violations.push(
        `event ${i}: in force ${actual.join(" ")}; plan §6 gives ${expected.join(" ")}`
      );
    }
    if (state.warnings.size !== model.warnings.size) {
      violations.push(
        `event ${i}: store holds ${state.warnings.size}, model ${model.warnings.size}`
      );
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
            if (prune(state, now).warnings.size < state.warnings.size) {
              seen.add("pruned");
            }
            state = prune(state, now);
            continue;
          }
          const src = SOURCES[e.s];
          const obs = observations(e.listed);
          const before = state;
          state = applyRead(
            state,
            e.type === "complete" ? complete(src.id, now, obs) : incompleteRead(src.id, now, obs),
            src
          );
          for (const w of projectAll(state, now)) {
            // Cancelled by a warning that was held before the read that brought it.
            if (
              !before.warnings.has(w.key) &&
              "by" in w.state &&
              w.state.by !== undefined &&
              before.warnings.has(w.state.by)
            ) {
              seen.add("cancelled on arrival");
            }
            seen.add(w.state.status === "cancelled" ? w.state.reason : w.state.status);
          }
        }
      }),
      { numRuns: 300 }
    );
    expect([...seen].sort()).toEqual([
      "cancellation",
      "cancelled on arrival",
      "expired",
      "inForce",
      "pruned",
      "withdrawn"
    ]);
  });
});
