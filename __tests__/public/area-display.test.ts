import fc from "fast-check";
import {
  afterRead,
  decoration,
  initialAreas,
  toggled,
  warningAreaIds
} from "../../public/plotterext/area-display.js";

type Event =
  | { kind: "read"; listed: string[] }
  | { kind: "toggle" }
  | { kind: "userHides"; id: string };

const IDS = ["A-1", "B-1", "C-1", "D-1"];
const event: fc.Arbitrary<Event> = fc.oneof(
  { weight: 4, arbitrary: fc.subarray(IDS).map((listed) => ({ kind: "read" as const, listed })) },
  { weight: 1, arbitrary: fc.constant({ kind: "toggle" as const }) },
  { weight: 1, arbitrary: fc.constantFrom(...IDS).map((id) => ({ kind: "userHides" as const, id })) }
);

/**
 * Plan §7.4, against a host whose selection the steps change as Freeboard-SK's does, and a
 * user who hides areas in its region list. Every rule is checked after every event; the
 * violations are collected and asserted once.
 */
test("warning areas: each shown once when it appears, the user's hide kept, released when it ends", () => {
  const wrong: string[] = [];
  fc.assert(
    fc.property(fc.array(event, { maxLength: 40 }), (events) => {
      let state = initialAreas();
      const selected = new Set<string>();
      const userHidden = new Set<string>();
      let listed: string[] = [];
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
          selected.delete(id);
        }
        for (const id of step.show) {
          if (e.kind === "read" && userHidden.has(id) && before.seen.has(id)) {
            wrong.push(`selected ${id} again after the user hid it`);
          }
          selected.add(id);
          userHidden.delete(id);
        }
        state = step.state;
        if (e.kind === "read") {
          listed = e.listed;
          for (const id of selected) {
            if (!listed.includes(id) && state.shown.has(id)) {
              wrong.push(`${id} ended and is still held as shown`);
            }
          }
          if (before.on && listed.some((id) => !before.seen.has(id) && !selected.has(id))) {
            wrong.push(`a new area of [${listed.join(", ")}] was not selected`);
          }
        }
        if (!state.on && state.shown.size > 0) {
          wrong.push("areas held as shown while turned off");
        }
        if (e.kind === "toggle" && state.on && listed.some((id) => !selected.has(id))) {
          wrong.push("turning on did not select every listed area");
        }
      }
    }),
    { numRuns: 500 }
  );
  expect([...new Set(wrong)]).toEqual([]);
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
