import type { SourceRead } from "../../src/foundation/model";
import { HOUR_MS } from "../../src/foundation/time";
import { NIORD, niord } from "../../src/sources/niord";
import { coverage } from "../../src/store/coverage";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState, type StoreState } from "../../src/store/state";
import { context, fixture } from "../helpers/make";

/**
 * Plan §6.1: Niord answers 200 with an empty list, as it might while its index is rebuilt. The
 * adapter calls that list complete; the store holds every Danish warning until the next read
 * is empty too, and the source shows as failing with the reason in the meantime.
 */

const READ_AT = Date.UTC(2026, 11, 7, 1, 43);
const BODY = fixture("niord/2026-12-07/messages.json");

function answering(body: string): typeof fetch {
  return (async () => new Response(body)) as typeof fetch;
}

async function read(body: string, atMs: number): Promise<SourceRead> {
  return niord.read(context(answering(body), atMs));
}

function inForce(state: StoreState, atMs: number): number {
  return projectAll(state, atMs).filter((w) => w.state.status === "inForce").length;
}

function niordState(state: StoreState, atMs: number): string {
  const setting = { descriptor: NIORD, enabled: true, staleAfterMs: 3 * HOUR_MS };
  const [c] = coverage(state, [setting], projectAll(state, atMs), atMs);
  return `${c?.state}${c?.reason === undefined ? "" : `: ${c.reason}`}`;
}

test("an empty Niord list withdraws nothing until the next read is empty too", async () => {
  let state = applyRead(emptyState(), await read(BODY, READ_AT), NIORD);
  const listed = inForce(state, READ_AT);
  expect(listed).toBeGreaterThan(20);

  const first = READ_AT + HOUR_MS;
  const before = inForce(state, first);
  const empty = await read("[]", first);
  expect(empty.outcome).toBe("complete");
  state = applyRead(state, empty, NIORD);
  expect(inForce(state, first)).toBe(before);
  expect(niordState(state, first)).toBe(
    `failing: the source lists no warning where it listed ${listed}; the empty list is taken as complete when the next read is empty too`
  );

  const second = first + HOUR_MS;
  state = applyRead(state, await read("[]", second), NIORD);
  expect(inForce(state, second)).toBe(0);
  expect(niordState(state, second)).toBe("current");
});

test("a full list between two empty ones starts the wait again", async () => {
  let state = applyRead(emptyState(), await read(BODY, READ_AT), NIORD);
  for (const [body, offset] of [
    ["[]", 1],
    [BODY, 2],
    ["[]", 3]
  ] as const) {
    state = applyRead(state, await read(body, READ_AT + offset * HOUR_MS), NIORD);
  }
  const end = READ_AT + 3 * HOUR_MS;
  expect(inForce(state, end)).toBe(
    inForce(applyRead(emptyState(), await read(BODY, READ_AT), NIORD), end)
  );
  expect(inForce(state, end)).toBeGreaterThan(20);
});
