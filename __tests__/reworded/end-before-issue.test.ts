import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { context, fixture } from "../helpers/make";

const READ_AT = Date.UTC(2026, 11, 6, 21, 36);
const NAVTEX = fixture("sjofartsverket/2026-12-06/Navtex.html");
const KEY = "LITHUANIANNAVWARN-94-2026";

/** LITHUANIAN NAV WARN 094/26 as the store shows it at the read, from `page`. */
async function shown(page: string) {
  const answer = (async () => new Response(page)) as typeof fetch;
  const read = await sjofartsverketNavtex.read(context(answer, READ_AT));
  const state = applyRead(emptyState(), read, sjofartsverketNavtex.descriptor);
  const w = projectAll(state, READ_AT).find((x) => x.key === KEY);
  return [w?.issued, w?.validUntil, w?.state.status];
}

describe("an end time with a written year that puts it before the issue", () => {
  // Recorded: issued "040947 UTC DEC", text "... CANCEL THIS MSG 091500 UTC DEC 26."
  test("as recorded, the warning is in force until 9 December 2026", async () => {
    expect(await shown(NAVTEX)).toEqual([
      "2026-12-04T09:47:00.000Z",
      "2026-12-09T15:00:00.000Z",
      "inForce"
    ]);
  });

  test("the year mistyped as 25 does not end the warning a year before it was issued", async () => {
    expect(NAVTEX).toContain("CANCEL THIS MSG 091500 UTC DEC 26.");
    const page = NAVTEX.replace(
      "CANCEL THIS MSG 091500 UTC DEC 26.",
      "CANCEL THIS MSG 091500 UTC DEC 25."
    );
    // Before the fix: validUntil 2025-12-09T15:00Z, state expired.
    expect((await shown(page))[2]).toBe("inForce");
  });

  test("a day number after the month is not read as the year 2009", async () => {
    const page = NAVTEX.replace(
      "CANCEL THIS MSG 091500 UTC DEC 26.",
      "CANCEL THIS MSG 091500 UTC DEC 09 DEC 0800-1400 UTC EXERCISE."
    );
    // Before the fix: validUntil 2009-12-09T15:00Z, state expired.
    expect(await shown(page)).toEqual([
      "2026-12-04T09:47:00.000Z",
      "2026-12-09T15:00:00.000Z",
      "inForce"
    ]);
  });
});
