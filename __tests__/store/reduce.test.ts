import { HOUR_MS, toIso } from "../../src/foundation/time";
import { projectAll } from "../../src/store/project";
import { applyRead, prune, RETENTION_MS } from "../../src/store/reduce";
import { emptyState, type StoreState } from "../../src/store/state";
import { complete, incompleteRead, key, observation, source, T0 } from "../helpers/make";

const A = source("a");
const B = source("b");
const K1 = key(1);
const K2 = key(2);
const K3 = key(3);

function statuses(state: StoreState, nowMs: number): Record<string, string> {
  return Object.fromEntries(projectAll(state, nowMs).map((w) => [w.key, w.state.status]));
}

describe("applyRead", () => {
  test("a complete read adds its warnings and marks the source current", () => {
    const state = applyRead(emptyState(), complete("a", T0, [observation(K1)]), A);
    expect(statuses(state, T0)).toEqual({ [K1]: "inForce" });
    expect(state.sources.get("a")).toEqual({
      lastAttempt: toIso(T0),
      lastCompleteRead: toIso(T0),
      consecutiveFailures: 0
    });
  });

  test("invariant 1: an incomplete read with nothing in it withdraws nothing", () => {
    const before = applyRead(
      emptyState(),
      complete("a", T0, [observation(K1), observation(K2)]),
      A
    );
    const after = applyRead(before, incompleteRead("a", T0 + HOUR_MS), A);
    expect(statuses(after, T0 + HOUR_MS)).toEqual({ [K1]: "inForce", [K2]: "inForce" });
    expect(after.sources.get("a")).toEqual({
      lastAttempt: toIso(T0 + HOUR_MS),
      lastCompleteRead: toIso(T0),
      lastFailure: {
        at: toIso(T0 + HOUR_MS),
        failure: { kind: "httpStatus", detail: "HTTP 503 from test" }
      },
      consecutiveFailures: 1
    });
  });

  test("invariant 1: an incomplete read adds what it got and withdraws nothing", () => {
    const before = applyRead(emptyState(), complete("a", T0, [observation(K1)]), A);
    const after = applyRead(before, incompleteRead("a", T0 + 1, [observation(K2)]), A);
    expect(statuses(after, T0 + 1)).toEqual({ [K1]: "inForce", [K2]: "inForce" });
  });

  test("a warning absent from a complete read is withdrawn, with the time", () => {
    const before = applyRead(
      emptyState(),
      complete("a", T0, [observation(K1), observation(K2)]),
      A
    );
    const after = applyRead(before, complete("a", T0 + HOUR_MS, [observation(K2)]), A);
    const [w1, w2] = projectAll(after, T0 + HOUR_MS);
    expect(w1?.state).toEqual({
      status: "cancelled",
      reason: "withdrawn",
      at: toIso(T0 + HOUR_MS)
    });
    expect(w1?.text).toEqual({ en: `TEXT OF ${K1}` });
    expect(w2?.state).toEqual({ status: "inForce" });
  });

  test("a warning two sources report stays in force until both have withdrawn it", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(K1)]), A);
    state = applyRead(state, complete("b", T0, [observation(K1)]), B);
    state = applyRead(state, complete("a", T0 + 1, []), A);
    expect(statuses(state, T0 + 1)).toEqual({ [K1]: "inForce" });
    state = applyRead(state, complete("b", T0 + 2, []), B);
    expect(projectAll(state, T0 + 2)[0]?.state).toEqual({
      status: "cancelled",
      reason: "withdrawn",
      at: toIso(T0 + 2)
    });
  });

  test("one source's complete read does not withdraw another source's warning", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(K1)]), A);
    state = applyRead(state, complete("b", T0 + 1, [observation(K2)]), B);
    expect(statuses(state, T0 + 1)).toEqual({ [K1]: "inForce", [K2]: "inForce" });
  });

  test("a withdrawn warning that is listed again is in force again, first seen kept", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(K1)]), A);
    state = applyRead(state, complete("a", T0 + 1, []), A);
    state = applyRead(state, complete("a", T0 + 2, [observation(K1)]), A);
    const [w] = projectAll(state, T0 + 2);
    expect(w?.state).toEqual({ status: "inForce" });
    expect(w?.reports[0]).toMatchObject({ firstSeen: toIso(T0), lastSeen: toIso(T0 + 2) });
    expect(w?.reports[0]?.withdrawnAt).toBeUndefined();
  });

  test("a warning cancels a warning of its own authority, named by key", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(K1)]), A);
    state = applyRead(
      state,
      incompleteRead("b", T0 + 5, [observation(K2, { cancels: [K1, K3] })]),
      B
    );
    expect(projectAll(state, T0 + 5)[0]?.state).toEqual({
      status: "cancelled",
      reason: "cancellation",
      at: toIso(T0 + 5),
      by: K2
    });
    expect(statuses(state, T0 + 5)[K2]).toBe("inForce");
  });

  test("a cancellation read before the warning it names cancels that warning when it arrives", () => {
    const canceller = observation(K2, { cancels: [K1] });
    let early = applyRead(emptyState(), incompleteRead("b", T0, [canceller]), B);
    expect([...early.pendingCancellations]).toEqual([[K1, [{ by: K2, at: toIso(T0) }]]]);
    early = applyRead(early, complete("a", T0 + 5, [observation(K1)]), A);
    let late = applyRead(emptyState(), complete("a", T0, [observation(K1)]), A);
    late = applyRead(late, incompleteRead("b", T0 + 5, [canceller]), B);
    expect(statuses(early, T0 + 5)).toEqual(statuses(late, T0 + 5));
    expect(projectAll(early, T0 + 5)[0]?.state).toEqual({
      status: "cancelled",
      reason: "cancellation",
      at: toIso(T0),
      by: K2
    });
    expect(early.pendingCancellations.size).toBe(0);
  });

  test("a waiting cancellation goes when the warning that made it has left the store", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(K2, { cancels: [K1] })]), A);
    expect(prune(state, T0 + 10 * RETENTION_MS)).toBe(state);
    state = applyRead(state, complete("a", T0 + 1, []), A);
    state = prune(state, T0 + 1 + RETENTION_MS);
    expect([state.warnings.size, state.pendingCancellations.size]).toEqual([0, 0]);
    state = applyRead(state, complete("a", T0 + 2 + RETENTION_MS, [observation(K1)]), A);
    expect(statuses(state, T0 + 2 + RETENTION_MS)).toEqual({ [K1]: "inForce" });
  });

  test("of two cancellations waiting for one warning, the earliest applies when it arrives", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(K2, { cancels: [K1] })]), A);
    state = applyRead(state, complete("b", T0 + 5, [observation(K3, { cancels: [K1] })]), B);
    state = applyRead(state, incompleteRead("b", T0 + 9, [observation(K1)]), B);
    expect(projectAll(state, T0 + 9).find((w) => w.key === K1)?.state).toEqual({
      status: "cancelled",
      reason: "cancellation",
      at: toIso(T0),
      by: K2
    });
    expect(state.pendingCancellations.size).toBe(0);
  });

  test("of two cancellations waiting for one warning, one outlives the other's cancelling warning", () => {
    const first = observation(K2, { cancels: [K1] });
    const second = observation(K3, { cancels: [K1] });
    let state = applyRead(emptyState(), complete("a", T0, [first]), A);
    state = applyRead(state, complete("b", T0 + 5, [second]), B);
    state = applyRead(state, complete("b", T0 + 6, [second]), B);
    expect([...state.pendingCancellations]).toEqual([
      [
        K1,
        [
          { by: K2, at: toIso(T0) },
          { by: K3, at: toIso(T0 + 5) }
        ]
      ]
    ]);
    // Source a stops listing the first cancelling warning, which then leaves the store.
    state = applyRead(state, complete("a", T0 + 10, []), A);
    state = prune(state, T0 + 10 + RETENTION_MS);
    expect([...state.warnings.keys()]).toEqual([K3]);
    expect([...state.pendingCancellations]).toEqual([[K1, [{ by: K3, at: toIso(T0 + 5) }]]]);
    const later = T0 + 11 + RETENTION_MS;
    state = applyRead(state, complete("a", later, [observation(K1)]), A);
    expect(projectAll(state, later).find((w) => w.key === K1)?.state).toEqual({
      status: "cancelled",
      reason: "cancellation",
      at: toIso(T0 + 5),
      by: K3
    });
    expect(state.pendingCancellations.size).toBe(0);
  });

  test("a warning cancels neither itself nor another authority's warning", () => {
    const other = key(9, "OTHER NAV WARN");
    let state = applyRead(emptyState(), complete("a", T0, [observation(other)]), A);
    state = applyRead(state, complete("b", T0, [observation(K1, { cancels: [K1, other] })]), B);
    expect(statuses(state, T0)).toEqual({ [other]: "inForce", [K1]: "inForce" });
    const absent = key(8, "OTHER NAV WARN");
    state = applyRead(state, complete("b", T0, [observation(K1, { cancels: [absent] })]), B);
    expect(state.pendingCancellations.size).toBe(0);
  });

  test("a warning past its end time is expired; the later of two stated end times counts", () => {
    const until = toIso(T0 + HOUR_MS);
    const later = toIso(T0 + 2 * HOUR_MS);
    let state = applyRead(
      emptyState(),
      complete("a", T0, [observation(K1, { validUntil: until })]),
      A
    );
    expect(statuses(state, T0 + HOUR_MS - 1)).toEqual({ [K1]: "inForce" });
    expect(projectAll(state, T0 + HOUR_MS)[0]?.state).toEqual({ status: "expired", at: until });
    state = applyRead(state, complete("b", T0, [observation(K1, { validUntil: later })]), B);
    expect(statuses(state, T0 + HOUR_MS)).toEqual({ [K1]: "inForce" });
    expect(projectAll(state, T0 + 2 * HOUR_MS)[0]?.state).toEqual({ status: "expired", at: later });
  });

  test("a read applied under another source's descriptor is refused", () => {
    expect(() => applyRead(emptyState(), complete("a", T0, []), B)).toThrow("applied as b");
  });
});

describe("prune (plan §6.3)", () => {
  test("a withdrawn warning stays 24 h and then goes", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(K1), observation(K2)]), A);
    state = applyRead(state, complete("a", T0 + 1, [observation(K2)]), A);
    expect(prune(state, T0 + RETENTION_MS)).toBe(state);
    expect([...prune(state, T0 + 1 + RETENTION_MS).warnings.keys()]).toEqual([K2]);
  });

  test("a warning in force is never pruned", () => {
    const state = applyRead(emptyState(), complete("a", T0, [observation(K1)]), A);
    expect(prune(state, T0 + 1000 * RETENTION_MS)).toBe(state);
  });

  test("an expired or cancelled warning that its source still lists is kept", () => {
    const until = toIso(T0 + 1);
    let state = applyRead(
      emptyState(),
      complete("a", T0, [
        observation(K1, { validUntil: until }),
        observation(K2, { cancels: [K3] }),
        observation(K3)
      ]),
      A
    );
    expect(statuses(state, T0 + 2)).toEqual({
      [K1]: "expired",
      [K2]: "inForce",
      [K3]: "cancelled"
    });
    expect(prune(state, T0 + 10 * RETENTION_MS)).toBe(state);
    state = applyRead(state, complete("a", T0 + 3, [observation(K2)]), A);
    expect([...prune(state, T0 + 3 + RETENTION_MS).warnings.keys()]).toEqual([K2]);
  });
});

describe("merge across sources (plan §6.2)", () => {
  test("geometry from the source wins over parsed geometry; each report keeps its own", () => {
    const parsed = observation(K1, {
      text: { en: "PSN 60-00.0N 020-00.0E", sv: "POS 60-00.0N 020-00.0E" },
      geometry: [
        {
          provenance: "parsed",
          shape: { type: "Point", coordinates: [20, 60] },
          span: { lang: "en", start: 4, end: 22 }
        }
      ]
    });
    const given = observation(K1, {
      text: { en: "STRUCTURED TEXT" },
      geometry: [{ provenance: "source", shape: { type: "Point", coordinates: [20.01, 60.01] } }]
    });
    let state = applyRead(emptyState(), complete("a", T0, [parsed]), A);
    state = applyRead(state, complete("b", T0, [given]), B);
    const [w] = projectAll(state, T0);
    expect(w?.geometry).toEqual(given.geometry.map((g) => ({ ...g, sourceId: "b" })));
    expect(w?.text).toEqual({ en: "PSN 60-00.0N 020-00.0E", sv: "POS 60-00.0N 020-00.0E" });
    expect(w?.reports.map((r) => [r.sourceId, r.observation.geometry[0]?.provenance])).toEqual([
      ["a", "parsed"],
      ["b", "source"]
    ]);
    expect(w?.reports.map((r) => r.attribution)).toEqual(["a authority", "b authority"]);
  });

  test("parsed geometry names its report, whose text its span indexes, not the merged text", () => {
    const first = observation(K1, { text: { en: "SHORT" }, geometry: [] });
    const parsed = observation(K1, {
      text: { en: "A LONGER TEXT WITH PSN 60-00.0N 020-00.0E" },
      geometry: [
        {
          provenance: "parsed",
          shape: { type: "Point", coordinates: [20, 60] },
          span: { lang: "en", start: 23, end: 41 }
        }
      ]
    });
    let state = applyRead(emptyState(), complete("a", T0, [first]), A);
    state = applyRead(state, complete("b", T0, [parsed]), B);
    const [w] = projectAll(state, T0);
    const shape = w?.geometry[0];
    expect(w?.text).toEqual({ en: "SHORT" });
    expect(shape).toMatchObject({ provenance: "parsed", sourceId: "b" });
    const report = w?.reports.find((r) => r.sourceId === shape?.sourceId);
    const span = shape?.provenance === "parsed" ? shape.span : undefined;
    expect(report?.observation.text.en?.slice(span?.start, span?.end)).toBe("60-00.0N 020-00.0E");
  });

  test("the reason for a shape that was not used stays with the geometry of its report", () => {
    const partial = observation(K1, { unlocatedReason: "the line could not be read" });
    const other = observation(K1, { geometry: [], unlocatedReason: "no position in the text" });
    let state = applyRead(emptyState(), complete("a", T0, [partial]), A);
    state = applyRead(state, complete("b", T0, [other]), B);
    const [w] = projectAll(state, T0);
    expect(w?.geometry).toHaveLength(1);
    expect(w?.unlocatedReason).toBe("the line could not be read");
  });

  test("invariant 4: a warning without geometry is kept, unlocated, with its text and reason", () => {
    const unlocated = observation(K1, { geometry: [], unlocatedReason: "no position in the text" });
    const state = applyRead(emptyState(), complete("a", T0, [unlocated]), A);
    const [w] = projectAll(state, T0);
    expect(w).toMatchObject({
      geometry: [],
      unlocatedReason: "no position in the text",
      text: { en: `TEXT OF ${K1}` },
      state: { status: "inForce" }
    });
  });
});
