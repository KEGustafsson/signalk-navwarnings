import fc from "fast-check";
import {
  afterRead,
  decoration,
  failed,
  initialAreas,
  toggled,
  warningAreaIds
} from "../../public/plotterext/area-display.js";

/**
 * What became of a step's calls: answered, or failed after reaching the host (a timeout of
 * a call the host carried out), before reaching it, or with only the release reaching it.
 */
type Outcome = "ok" | "reached" | "lost" | "hideOnly";

type Event =
  | { kind: "read"; listed: string[]; outcome: Outcome }
  | { kind: "toggle"; outcome: Outcome }
  | { kind: "userHides"; id: string };

const IDS = ["A-1", "B-1", "C-1", "D-1"];
const outcome: fc.Arbitrary<Outcome> = fc.oneof(
  { weight: 6, arbitrary: fc.constant("ok" as const) },
  { weight: 1, arbitrary: fc.constantFrom("reached" as const, "lost" as const, "hideOnly" as const) }
);
const event: fc.Arbitrary<Event> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc
      .record({ listed: fc.subarray(IDS), outcome })
      .map((r) => ({ kind: "read" as const, ...r }))
  },
  { weight: 1, arbitrary: outcome.map((o) => ({ kind: "toggle" as const, outcome: o })) },
  { weight: 1, arbitrary: fc.constantFrom(...IDS).map((id) => ({ kind: "userHides" as const, id })) }
);

/**
 * Plan §7.4, against a host whose selection the steps change as Freeboard-SK's does, a user
 * who hides areas in its region list, and calls that fail with or without effect. The rules
 * are checked against the host's selection after every step whose calls were answered; the
 * violations are collected and asserted once.
 */
test("warning areas: each shown once when it appears, the user's hide kept, released when it ends", () => {
  const wrong: string[] = [];
  fc.assert(
    fc.property(fc.array(event, { maxLength: 40 }), (events) => {
      let state = initialAreas();
      const selected = new Set<string>();
      const userHidden = new Set<string>();
      for (const e of events) {
        if (e.kind === "userHides") {
          selected.delete(e.id);
          userHidden.add(e.id);
          continue;
        }
        const before = state;
        const step = e.kind === "read" ? afterRead(state, e.listed) : toggled(state);
        for (const id of step.hide) {
          if (!before.shown.has(id)) {
            wrong.push(`released ${id}, which it did not select`);
          }
          if (e.outcome !== "lost") {
            selected.delete(id);
          }
        }
        for (const id of step.show) {
          if (e.kind === "read" && userHidden.has(id) && before.seen.has(id)) {
            wrong.push(`selected ${id} again after the user hid it`);
          }
          if (e.outcome === "ok" || e.outcome === "reached") {
            selected.add(id);
            userHidden.delete(id);
          }
        }
        state = e.outcome === "ok" ? step.state : failed(before, step);
        if ([...selected].some((id) => !state.shown.has(id))) {
          wrong.push("an area is selected that the runtime does not hold");
        }
        if (e.outcome !== "ok") {
          continue;
        }
        if (!state.on && (selected.size > 0 || state.shown.size > 0)) {
          wrong.push("areas selected or held while turned off");
        }
        if (e.kind === "read") {
          const ended = [...selected].filter((id) => !e.listed.includes(id));
          if (ended.length > 0) {
            wrong.push(`${ended.join(", ")} ended and is still selected`);
          }
          if (before.on && e.listed.some((id) => !before.seen.has(id) && !selected.has(id))) {
            wrong.push(`a new area of [${e.listed.join(", ")}] was not selected`);
          }
        }
        if (e.kind === "toggle" && state.on && [...state.seen].some((id) => !selected.has(id))) {
          wrong.push("turning on did not select every listed area");
        }
      }
    }),
    { numRuns: 500 }
  );
  expect([...new Set(wrong)]).toEqual([]);
});

test("an area whose selection timed out is released when the areas are turned off", () => {
  // The review's case: the first read selects B-1, and the call times out after the host
  // selected it.
  const s = initialAreas();
  const read = afterRead(s, ["B-1"]);
  const after = failed(s, read);
  expect(after.shown).toEqual(new Set(["B-1"]));
  expect(toggled(after).hide).toEqual(["B-1"]);
  // The next read selects it again, as it was not seen.
  expect(afterRead(after, ["B-1"]).show).toEqual(["B-1"]);
});

test("an area that ends and comes back is selected again", () => {
  let s = initialAreas();
  s = afterRead(s, ["A-1"]).state;
  const ended = afterRead(s, []);
  expect(ended.hide).toEqual(["A-1"]);
  expect(afterRead(ended.state, ["A-1"]).show).toEqual(["A-1"]);
});

test("while turned off, new areas are not selected, and turning on selects them", () => {
  let s = toggled(initialAreas()).state;
  const read = afterRead(s, ["A-1", "B-1"]);
  expect(read.show).toEqual([]);
  s = read.state;
  expect(toggled(s).show).toEqual(["A-1", "B-1"]);
});

test("invariants 2 and 3: the button warns when a source that is on is not current, or unread", () => {
  const s = afterRead(initialAreas(), ["A-1", "B-1"]).state;
  const current = [{ state: "current" }, { state: "off" }];
  expect(decoration(s, current)).toEqual({ style: "active", badge: 2 });
  expect(decoration(toggled(s).state, current)).toEqual({ style: "normal", badge: 2 });
  expect(decoration(s, [{ state: "current" }, { state: "stale" }]).style).toBe("warning");
  expect(decoration(s, [{ state: "failing" }]).style).toBe("warning");
  expect(decoration(s, undefined).style).toBe("warning");
});

test("the warning areas of a regions listing are those with navWarning, and nothing else", () => {
  expect(
    warningAreaIds({
      "TRAFICOM-LC-652-2026-1": { feature: { properties: { navWarning: { key: "x" } } } },
      mine: { feature: { properties: {} } },
      odd: null,
      text: "x"
    })
  ).toEqual(["TRAFICOM-LC-652-2026-1"]);
  expect(warningAreaIds(undefined)).toEqual([]);
  expect(warningAreaIds("x")).toEqual([]);
});
