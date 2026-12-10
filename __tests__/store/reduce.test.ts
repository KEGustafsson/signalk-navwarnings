import { selectWarnings } from "../../src/api/query";
import { decodeState, encodeState } from "../../src/store/codec";
import { HOUR_MS, toIso } from "../../src/foundation/time";
import { projectAll } from "../../src/store/project";
import { applyRead, prune, RETENTION_MS } from "../../src/store/reduce";
import { emptyState, type StoreState } from "../../src/store/state";
import {
  complete,
  incompleteRead,
  key,
  observation,
  source,
  T0,
  withdrawAll,
  emptyLists
} from "../helpers/make";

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
    state = withdrawAll(state, A, T0 + 1);
    expect(statuses(state, T0 + 1)).toEqual({ [K1]: "inForce" });
    state = withdrawAll(state, B, T0 + 2);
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
    state = withdrawAll(state, A, T0 + 1);
    state = applyRead(state, complete("a", T0 + 2, [observation(K1)]), A);
    const [w] = projectAll(state, T0 + 2);
    expect(w?.state).toEqual({ status: "inForce" });
    expect(w?.reports[0]).toMatchObject({ firstSeen: toIso(T0), lastSeen: toIso(T0 + 2) });
    expect(w?.reports[0]?.withdrawnAt).toBeUndefined();
  });

  test("a withdrawn warning that is listed again stays cancelled, or is cancelled by the read that lists it", () => {
    // Withdrawn, then listed again by the read that brings the warning cancelling it.
    let state = applyRead(emptyState(), complete("a", T0, [observation(K1)]), A);
    state = withdrawAll(state, A, T0 + 1);
    state = applyRead(
      state,
      complete("a", T0 + 2, [observation(K1), observation(K2, { cancels: [K1] })]),
      A
    );
    const cancelled = { status: "cancelled", reason: "cancellation", at: toIso(T0 + 2), by: K2 };
    expect(projectAll(state, T0 + 2)[0]?.state).toEqual(cancelled);
    // Withdrawn after it was cancelled, then listed again: the cancellation stands.
    state = applyRead(state, complete("a", T0 + 3, [observation(K2, { cancels: [K1] })]), A);
    expect(projectAll(state, T0 + 3)[0]?.state).toEqual(cancelled);
    state = applyRead(state, complete("a", T0 + 4, [observation(K1), observation(K2)]), A);
    expect(projectAll(state, T0 + 4)[0]?.state).toEqual(cancelled);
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
    early = applyRead(early, complete("a", T0 + 5, [observation(K1)]), A);
    let late = applyRead(emptyState(), complete("a", T0, [observation(K1)]), A);
    late = applyRead(late, incompleteRead("b", T0 + 5, [canceller]), B);
    expect(statuses(early, T0 + 5)).toEqual(statuses(late, T0 + 5));
    // Cancelled as of the read in which the cancelling report first named it.
    expect(projectAll(early, T0 + 5)[0]?.state).toEqual({
      status: "cancelled",
      reason: "cancellation",
      at: toIso(T0),
      by: K2
    });
  });

  test("a cancellation no longer applies when the warning that made it has left the store", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(K2, { cancels: [K1] })]), A);
    expect(prune(state, T0 + 10 * RETENTION_MS)).toBe(state);
    state = withdrawAll(state, A, T0 + 1);
    state = prune(state, T0 + 1 + RETENTION_MS);
    expect(state.warnings.size).toBe(0);
    state = applyRead(state, complete("a", T0 + 2 + RETENTION_MS, [observation(K1)]), A);
    expect(statuses(state, T0 + 2 + RETENTION_MS)).toEqual({ [K1]: "inForce" });
  });

  test("of two held warnings that cancel one, the report that named it first cancels it when it arrives", () => {
    let state = applyRead(emptyState(), complete("b", T0, [observation(K3, { cancels: [K1] })]), B);
    state = applyRead(state, complete("a", T0 + 5, [observation(K2, { cancels: [K1] })]), A);
    // Seeing a cancelling report again does not move its time.
    state = applyRead(state, complete("a", T0 + 6, [observation(K2, { cancels: [K1] })]), A);
    state = applyRead(state, incompleteRead("b", T0 + 9, [observation(K1)]), B);
    expect(projectAll(state, T0 + 9).find((w) => w.key === K1)?.state).toEqual({
      status: "cancelled",
      reason: "cancellation",
      at: toIso(T0),
      by: K3
    });
  });

  test("a cancellation is never dated before the read in which its report first made it", () => {
    // K2 is first seen without a cancellation. The read that adds the cancellation also brings K1.
    let same = applyRead(emptyState(), complete("a", T0, [observation(K2)]), A);
    same = applyRead(
      same,
      complete("a", T0 + 5, [observation(K2, { cancels: [K1] }), observation(K1)]),
      A
    );
    // Here K1 arrives from another source after the cancellation was added.
    let after = applyRead(emptyState(), complete("a", T0, [observation(K2)]), A);
    after = applyRead(after, complete("a", T0 + 5, [observation(K2, { cancels: [K1] })]), A);
    after = applyRead(after, complete("b", T0 + 9, [observation(K1)]), B);
    const cancelled = { status: "cancelled", reason: "cancellation", at: toIso(T0 + 5), by: K2 };
    expect(projectAll(same, T0 + 5).find((w) => w.key === K1)?.state).toEqual(cancelled);
    expect(projectAll(after, T0 + 9).find((w) => w.key === K1)?.state).toEqual(cancelled);
    // A report that stops naming a warning and names it again starts over; an older report wins.
    after = applyRead(emptyState(), complete("a", T0, [observation(K2, { cancels: [K1] })]), A);
    after = applyRead(after, complete("b", T0 + 2, [observation(K3, { cancels: [K1] })]), B);
    after = applyRead(after, complete("a", T0 + 3, [observation(K2)]), A);
    after = applyRead(after, complete("a", T0 + 4, [observation(K2, { cancels: [K1] })]), A);
    after = applyRead(after, incompleteRead("b", T0 + 9, [observation(K1)]), B);
    expect(projectAll(after, T0 + 9).find((w) => w.key === K1)?.state).toEqual({
      ...cancelled,
      at: toIso(T0 + 2),
      by: K3
    });
  });

  test("a clock set back between reads changes which cancelling warning is named, not the state", () => {
    // K3 names K1 at T0 + 60. K2 is seen at T0 + 120 and names K1 after the clock went back to T0.
    let state = applyRead(
      emptyState(),
      complete("b", T0 + 60, [observation(K3, { cancels: [K1] })]),
      B
    );
    state = applyRead(state, complete("a", T0 + 120, [observation(K2)]), A);
    state = applyRead(state, complete("a", T0, [observation(K2, { cancels: [K1] })]), A);
    state = applyRead(state, incompleteRead("b", T0 + 1, [observation(K1)]), B);
    expect(projectAll(state, T0 + 1).find((w) => w.key === K1)?.state).toEqual({
      status: "cancelled",
      reason: "cancellation",
      at: toIso(T0),
      by: K2
    });
  });

  test("a held warning keeps its first cancellation; of two in one read the lower key is named", () => {
    let state = applyRead(emptyState(), complete("a", T0 + 60, [observation(K1)]), A);
    const both = [observation(K3, { cancels: [K1] }), observation(K2, { cancels: [K1] })];
    state = applyRead(state, complete("b", T0 + 60, both), B);
    const cancelled = { status: "cancelled", reason: "cancellation", at: toIso(T0 + 60), by: K2 };
    expect(projectAll(state, T0 + 60).find((w) => w.key === K1)?.state).toEqual(cancelled);
    // Another warning names it in a later read, here with an earlier time: nothing changes.
    const K4 = key(4);
    state = applyRead(
      state,
      complete("a", T0, [observation(K1), observation(K4, { cancels: [K1] })]),
      A
    );
    expect(projectAll(state, T0 + 60).find((w) => w.key === K1)?.state).toEqual(cancelled);
    // Nor when the warnings that cancelled it have left the store.
    state = withdrawAll(state, B, T0 + 61);
    state = prune(state, T0 + 61 + RETENTION_MS);
    expect([...state.warnings.keys()].sort()).toEqual([K1, K4]);
    expect(projectAll(state, T0 + 61 + RETENTION_MS).find((w) => w.key === K1)?.state).toEqual(
      cancelled
    );
  });

  test("of two reports that first named a warning in the same read, the lower key cancels", () => {
    const both = [observation(K3, { cancels: [K1] }), observation(K2, { cancels: [K1] })];
    let state = applyRead(emptyState(), complete("a", T0, both), A);
    state = applyRead(state, complete("b", T0 + 9, [observation(K1)]), B);
    expect(projectAll(state, T0 + 9).find((w) => w.key === K1)?.state).toMatchObject({ by: K2 });
  });

  test("of two held warnings that cancel one, one still cancels it after the other has left", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(K2, { cancels: [K1] })]), A);
    state = applyRead(state, complete("b", T0 + 5, [observation(K3, { cancels: [K1] })]), B);
    // Source a stops listing the first cancelling warning, which then leaves the store.
    state = withdrawAll(state, A, T0 + 10);
    state = prune(state, T0 + 10 + RETENTION_MS);
    expect([...state.warnings.keys()]).toEqual([K3]);
    const later = T0 + 11 + RETENTION_MS;
    state = applyRead(state, complete("a", later, [observation(K1)]), A);
    expect(projectAll(state, later).find((w) => w.key === K1)?.state).toEqual({
      status: "cancelled",
      reason: "cancellation",
      at: toIso(T0 + 5),
      by: K3
    });
  });

  test("a cancelled warning that left the store is cancelled again when a source lists it again", () => {
    // Source a lists K1, source b lists K2, which cancels K1. Source a withdraws K1.
    let state = applyRead(emptyState(), complete("a", T0, [observation(K1)]), A);
    state = applyRead(state, complete("b", T0 + 5, [observation(K2, { cancels: [K1] })]), B);
    state = withdrawAll(state, A, T0 + 10);
    state = prune(state, T0 + 5 + RETENTION_MS);
    expect([...state.warnings.keys()]).toEqual([K2]);
    // Source a lists K1 again before source b is read again; K2 is still held.
    const later = T0 + 6 + RETENTION_MS;
    state = applyRead(state, complete("a", later, [observation(K1)]), A);
    expect(statuses(state, later)).toEqual({ [K1]: "cancelled", [K2]: "inForce" });
    expect(projectAll(state, later)[0]?.state).toMatchObject({ reason: "cancellation", by: K2 });
  });

  test("a warning cancels neither itself nor another authority's warning", () => {
    const other = key(9, "OTHER NAV WARN");
    let state = applyRead(emptyState(), complete("a", T0, [observation(other)]), A);
    state = applyRead(state, complete("b", T0, [observation(K1, { cancels: [K1, other] })]), B);
    expect(statuses(state, T0)).toEqual({ [other]: "inForce", [K1]: "inForce" });
    // Nor when the other authority's warning arrives after it.
    const absent = key(8, "OTHER NAV WARN");
    state = applyRead(state, complete("b", T0, [observation(K1, { cancels: [absent] })]), B);
    state = applyRead(state, complete("a", T0 + 1, [observation(other), observation(absent)]), A);
    expect(statuses(state, T0 + 1)).toEqual({
      [absent]: "inForce",
      [other]: "inForce",
      [K1]: "inForce"
    });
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

  test("plan §6.3: a source that lists a warning with no end time leaves it open", () => {
    const until = toIso(T0 + HOUR_MS);
    let state = applyRead(
      emptyState(),
      complete("a", T0, [observation(K1, { validUntil: until })]),
      A
    );
    state = applyRead(state, complete("b", T0, [observation(K1)]), B);
    const at = T0 + 2 * HOUR_MS;
    const shown = (s: StoreState) => {
      const w = projectAll(s, at)[0];
      return [w?.state.status, w?.validUntil];
    };
    expect(shown(state)).toEqual(["inForce", undefined]);
    // Once b no longer lists it, the end time a stated counts again.
    expect(shown(withdrawAll(state, B, at))).toEqual(["expired", until]);
    // A report that was withdrawn and stated none does not hold it open either way round.
    expect(shown(withdrawAll(state, A, at))).toEqual(["inForce", undefined]);
  });

  test("a read applied under another source's descriptor is refused", () => {
    expect(() => applyRead(emptyState(), complete("a", T0, []), B)).toThrow("applied as b");
  });
});

describe("an empty list is held back once (plan §6.1, invariant 1)", () => {
  const listing = applyRead(emptyState(), complete("a", T0, [observation(K1), observation(K2)]), A);
  const empty = (state: StoreState, atMs: number) => applyRead(state, complete("a", atMs, []), A);
  const HELD = {
    kind: "emptyList",
    detail:
      "an empty list where 2 warnings were listed; they are withdrawn if the next read is empty too"
  };

  test("the first withdraws nothing and the source shows the reason; the next one withdraws", () => {
    const held = empty(listing, T0 + HOUR_MS);
    expect([statuses(held, T0 + HOUR_MS), held.sources.get("a")]).toEqual([
      { [K1]: "inForce", [K2]: "inForce" },
      {
        lastAttempt: toIso(T0 + HOUR_MS),
        lastCompleteRead: toIso(T0),
        lastFailure: { at: toIso(T0 + HOUR_MS), failure: HELD },
        consecutiveFailures: 1
      }
    ]);
    const after = empty(held, T0 + 2 * HOUR_MS);
    expect(statuses(after, T0 + 2 * HOUR_MS)).toEqual({ [K1]: "cancelled", [K2]: "cancelled" });
    expect(after.sources.get("a")?.lastCompleteRead).toBe(toIso(T0 + 2 * HOUR_MS));
  });

  test("a list between them, or a failed read, starts the count again", () => {
    const listed = applyRead(empty(listing, T0 + 1), complete("a", T0 + 2, [observation(K1)]), A);
    expect(statuses(empty(listed, T0 + 3), T0 + 3)).toEqual({ [K1]: "inForce", [K2]: "cancelled" });
    const failed = applyRead(empty(listing, T0 + 1), incompleteRead("a", T0 + 2), A);
    expect(statuses(empty(failed, T0 + 3), T0 + 3)).toEqual({ [K1]: "inForce", [K2]: "inForce" });
  });

  test("a source that lists nothing yet, or no longer, takes an empty list as complete", () => {
    expect(empty(emptyState(), T0).sources.get("a")?.lastFailure).toBeUndefined();
    const gone = withdrawAll(listing, A, T0 + 1);
    expect(empty(gone, T0 + 2).sources.get("a")).toEqual({
      lastAttempt: toIso(T0 + 2),
      lastCompleteRead: toIso(T0 + 2),
      consecutiveFailures: 0
    });
  });

  test("a hold is kept across a restart: the next empty list after it withdraws", () => {
    const held = empty(listing, T0 + 1);
    const decoded = decodeState(JSON.parse(JSON.stringify(encodeState(held, toIso(T0 + 1)))));
    if (!decoded.ok) {
      throw new Error(decoded.problem);
    }
    expect(decoded.state.sources.get("a")?.lastFailure?.failure.kind).toBe("emptyList");
    expect(statuses(empty(decoded.state, T0 + 2), T0 + 2)).toEqual({
      [K1]: "cancelled",
      [K2]: "cancelled"
    });
  });
});

describe("an incomplete read takes no shape away (plan §6.1, invariant 1)", () => {
  const at = (lon: number) =>
    ({ provenance: "source", shape: { type: "Point", coordinates: [lon, 60] } }) as const;
  const whole = observation(K1, { text: { en: "WHOLE" }, geometry: [at(20), at(21)] });
  const stored = applyRead(emptyState(), complete("a", T0, [whole, observation(K2)]), A);
  const report = (state: StoreState) => state.warnings.get(K1)?.reports.get("a");
  const held = (state: StoreState) => [
    report(state)?.observation.text.en,
    report(state)?.observation.geometry.length
  ];

  // A part is what a Traficom read with a failed layer gives: the same text, fewer shapes.
  test("a report with fewer shapes from an incomplete read does not replace the stored one", () => {
    const part = observation(K1, { text: { en: "WHOLE" }, geometry: [at(20)] });
    const after = applyRead(stored, incompleteRead("a", T0 + HOUR_MS, [part]), A);
    expect(held(after)).toEqual(["WHOLE", 2]);
    expect(report(after)).toMatchObject({ firstSeen: toIso(T0), lastSeen: toIso(T0 + HOUR_MS) });
    const none = observation(K1, { text: { en: "WHOLE" }, geometry: [] });
    expect(held(applyRead(stored, incompleteRead("a", T0 + HOUR_MS, [none]), A))).toEqual([
      "WHOLE",
      2
    ]);
  });

  test("one with as many shapes replaces it, and so does any report of a complete read", () => {
    const moved = observation(K1, { text: { en: "MOVED" }, geometry: [at(22), at(23)] });
    expect(held(applyRead(stored, incompleteRead("a", T0 + HOUR_MS, [moved]), A))).toEqual([
      "MOVED",
      2
    ]);
    const fewer = observation(K1, { text: { en: "FEWER" }, geometry: [at(20)] });
    expect(held(applyRead(stored, complete("a", T0 + HOUR_MS, [fewer]), A))).toEqual(["FEWER", 1]);
  });

  test("a report the source had withdrawn is replaced by what is seen", () => {
    const withdrawn = withdrawAll(stored, A, T0 + HOUR_MS);
    const part = observation(K1, { text: { en: "PART" }, geometry: [at(20)] });
    const after = applyRead(withdrawn, incompleteRead("a", T0 + 2 * HOUR_MS, [part]), A);
    expect(held(after)).toEqual(["PART", 1]);
    expect(report(after)?.withdrawnAt).toBeUndefined();
  });

  test("amended text with fewer shapes replaces it: the old shapes are not shown with the new text", () => {
    const amended = observation(K1, { text: { en: "AMENDED" }, geometry: [at(20)] });
    expect(held(applyRead(stored, incompleteRead("a", T0 + HOUR_MS, [amended]), A))).toEqual([
      "AMENDED",
      1
    ]);
  });

  test("a part with fewer languages, each as stored, keeps the stored text and shapes", () => {
    const both = observation(K1, { text: { en: "WHOLE", fi: "KOKO" }, geometry: [at(20), at(21)] });
    const first = applyRead(emptyState(), complete("a", T0, [both]), A);
    const part = observation(K1, { text: { fi: "KOKO" }, geometry: [at(20)] });
    const after = applyRead(first, incompleteRead("a", T0 + HOUR_MS, [part]), A);
    expect([report(after)?.observation.text, report(after)?.observation.geometry.length]).toEqual([
      { en: "WHOLE", fi: "KOKO" },
      2
    ]);
  });

  test("a cancellation the part names is kept, also for a warning that arrives later", () => {
    const first = applyRead(emptyState(), complete("a", T0, [whole]), A);
    const part = observation(K1, { text: { en: "WHOLE" }, geometry: [at(20)], cancels: [K2] });
    const after = applyRead(first, incompleteRead("a", T0 + HOUR_MS, [part]), A);
    expect([...held(after), report(after)?.observation.cancels]).toEqual(["WHOLE", 2, [K2]]);
    const arrived = applyRead(after, complete("b", T0 + 2 * HOUR_MS, [observation(K2)]), B);
    expect(arrived.warnings.get(K2)?.cancelled).toEqual({ by: K1, at: toIso(T0 + HOUR_MS) });
  });

  test("the part's end time is taken with the stored text and shapes", () => {
    const end = toIso(T0 + 5 * HOUR_MS);
    const part = observation(K1, { text: { en: "WHOLE" }, geometry: [at(20)], validUntil: end });
    const after = applyRead(stored, incompleteRead("a", T0 + HOUR_MS, [part]), A);
    expect([...held(after), report(after)?.observation.validUntil]).toEqual(["WHOLE", 2, end]);
  });

  test("a cancellation the part names still applies", () => {
    const part = observation(K1, { text: { en: "WHOLE" }, geometry: [], cancels: [K2] });
    const after = applyRead(stored, incompleteRead("a", T0 + HOUR_MS, [part]), A);
    expect(held(after)).toEqual(["WHOLE", 2]);
    expect(projectAll(after, T0 + HOUR_MS).map((w) => w.state.status)).toEqual([
      "inForce",
      "cancelled"
    ]);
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

  test("invariant 4: a shape one source lacks is said of the warning whichever report its shapes come from", () => {
    const whole = observation(K1);
    const partial = observation(K1, { unlocatedReason: "the line could not be read" });
    // Source a's report comes first and gives the shapes; source b's says a line is missing.
    let state = applyRead(emptyState(), complete("a", T0, [whole]), A);
    state = applyRead(state, complete("b", T0, [partial]), B);
    const [w] = projectAll(state, T0);
    expect(w?.geometry.map((g) => g.sourceId)).toEqual(["a"]);
    expect(w?.unlocatedReason).toBe("the line could not be read");
    expect(selectWarnings(projectAll(state, T0), { bbox: [-10, -10, -5, -5] })).toHaveLength(1);
    // Once source b no longer lists the warning, its report no longer speaks for it.
    state = withdrawAll(state, B, T0 + 1);
    expect(projectAll(state, T0 + 1)[0]?.unlocatedReason).toBeUndefined();
    expect(selectWarnings(projectAll(state, T0 + 1), { bbox: [-10, -10, -5, -5] })).toEqual([]);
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
