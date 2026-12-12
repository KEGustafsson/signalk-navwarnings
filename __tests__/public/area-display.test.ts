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
 * What became of a step's calls. The release is made first and the selection only after it
 * is answered. A call that fails may have reached the host (a timeout of a call it carried
 * out) or not.
 */
type Outcome = "ok" | "hideReached" | "hideLost" | "showReached" | "showLost";

type Event =
  | { kind: "read"; listed: string[]; outcome: Outcome }
  | { kind: "toggle"; outcome: Outcome }
  | { kind: "userHides"; id: string };

const IDS = ["A-1", "B-1", "C-1", "D-1"];
const outcome: fc.Arbitrary<Outcome> = fc.oneof(
  { weight: 6, arbitrary: fc.constant("ok" as const) },
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      "hideReached" as const,
      "hideLost" as const,
      "showReached" as const,
      "showLost" as const
    )
  }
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
 * who hides areas in its region list, and calls that fail with or without effect, as
 * `areas.js` makes them. The rules are checked against the host's selection after every step
 * whose calls were answered; the violations are collected and asserted once.
 */
test("warning areas: each shown once when it appears, the user's hide kept, released when it ends", () => {
  const wrong: string[] = [];
  fc.assert(
    fc.property(fc.array(event, { maxLength: 40 }), (events) => {
      let state = initialAreas();
      const selected = new Set<string>();
      const userHidden = new Set<string>();
      // Areas the runtime asked the host to select and has not had a release of answered.
      const asked = new Set<string>();
      for (const e of events) {
        if (e.kind === "userHides") {
          selected.delete(e.id);
          userHidden.add(e.id);
          continue;
        }
        const before = state;
        const step = e.kind === "read" ? afterRead(state, e.listed) : toggled(state);
        // A failure is of the release when there is one, else of the selection.
        let o = e.outcome;
        if (step.hide.length === 0 && o.startsWith("hide")) {
          o = o === "hideReached" ? "showReached" : "showLost";
        }
        if (step.show.length === 0 && o.startsWith("show")) {
          o = "ok";
        }
        for (const id of step.hide) {
          if (!before.shown.has(id)) {
            wrong.push(`released ${id}, which it did not select`);
          }
          if (o !== "hideLost") {
            selected.delete(id);
          }
        }
        const released = !o.startsWith("hide");
        for (const id of released ? step.hide : []) {
          asked.delete(id);
        }
        for (const id of released ? step.show : []) {
          asked.add(id);
          if (e.kind === "read" && userHidden.has(id) && before.seen.has(id)) {
            wrong.push(`selected ${id} again after the user hid it`);
          }
          if (o === "ok" || o === "showReached") {
            selected.add(id);
            userHidden.delete(id);
          }
        }
        state = o === "ok" ? step.state : failed(before, step, released);
        if ([...selected].some((id) => !state.shown.has(id))) {
          wrong.push("an area is selected that the runtime does not hold");
        }
        if ([...state.shown].some((id) => !asked.has(id))) {
          wrong.push("the runtime holds an area it never asked to select");
        }
        if (e.kind === "read" && state.listed.size !== new Set(e.listed).size) {
          wrong.push("the count is not that of the last listing");
        }
        if (o !== "ok") {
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
          const missing = e.listed.filter((id) => !selected.has(id) && !userHidden.has(id));
          if (state.on && missing.length > 0) {
            wrong.push(`${missing.join(", ")} is in force and not selected`);
          }
        }
        if (e.kind === "toggle" && state.on && [...state.listed].some((id) => !selected.has(id))) {
          wrong.push("turning on did not select every listed area");
        }
      }
    }),
    { numRuns: 50000 }
  );
  expect([...new Set(wrong)]).toEqual([]);
});

test("an area whose selection timed out is released when the areas are turned off", () => {
  // The first read selects B-1, and the call times out after the host selected it.
  const s = initialAreas();
  const read = afterRead(s, ["B-1"]);
  const after = failed(s, read, true);
  expect(after.shown).toEqual(new Set(["B-1"]));
  expect(toggled(after).hide).toEqual(["B-1"]);
  // The next read selects it again, and the button counts it meanwhile.
  expect(afterRead(after, ["B-1"]).show).toEqual(["B-1"]);
  expect(decoration(after, []).badge).toBe(1);
});

test("an area released before a selection failed is selected again when it comes back", () => {
  // A-1 is selected; a read lists only B-1: A-1 is released, then selecting B-1 fails.
  const s = afterRead(initialAreas(), ["A-1"]).state;
  const read = afterRead(s, ["B-1"]);
  expect([read.hide, read.show]).toEqual([["A-1"], ["B-1"]]);
  const after = failed(s, read, true);
  expect(afterRead(after, ["A-1", "B-1"]).show.sort()).toEqual(["A-1", "B-1"]);
});

test("turning on releases areas a failed call left held that are no longer listed", () => {
  // Turned off; turning on fails after the host selected A-1; a read of [B-1] while off
  // cannot release A-1. Turning on then selects B-1 and releases A-1.
  const off = toggled(afterRead(initialAreas(), ["A-1"]).state).state;
  const on = toggled(off);
  const held = afterRead(failed(off, on, true), ["B-1"]);
  expect(held.hide).toEqual(["A-1"]);
  const after = failed(failed(off, on, true), held, false);
  expect([toggled(after).show, toggled(after).hide]).toEqual([["B-1"], ["A-1"]]);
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
