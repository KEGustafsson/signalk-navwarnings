import type { NavWarning } from "../../src/foundation/model";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { context, fixture } from "../helpers/make";

const NAVTEX = fixture("sjofartsverket/2026-12-06/Navtex.html");

/** The recorded NAVTEX page read with the plugin's clock at `nowMs`, as the store shows it then. */
async function shownAt(nowMs: number): Promise<Map<string, NavWarning>> {
  const answer = (async () => new Response(NAVTEX)) as typeof fetch;
  const read = await sjofartsverketNavtex.read(context(answer, nowMs));
  const state = applyRead(emptyState(), read, sjofartsverketNavtex.descriptor);
  return new Map(projectAll(state, nowMs).map((w) => [w.key as string, w]));
}

describe("the year of an issue time written DDHHMM UTC MON", () => {
  // Page: "040713 UTC DEC" <b>POLISH NAV WARN 337/26</b> ... CANCEL THIS MSG 091100 UTC DEC
  test("a clock four days behind does not date a /26 warning to 2025 and expire it", async () => {
    const w = (await shownAt(Date.UTC(2026, 11, 3, 0, 0))).get("POLISHNAVWARN-337-2026");
    // Before the fix: issued 2025-12-04T07:13Z, validUntil 2025-12-09T11:00Z, state expired.
    expect([w?.issued, w?.validUntil, w?.state.status]).toEqual([
      "2026-12-04T07:13:00.000Z",
      "2026-12-09T11:00:00.000Z",
      "inForce"
    ]);
  });

  // Page: "120912 UTC OCT" <b>BALTIC SEA NAV WARN 030/26</b>
  test("a /26 warning still listed a year later keeps its issue year", async () => {
    const w = (await shownAt(Date.UTC(2027, 9, 13, 0, 0))).get("BALTICSEANAVWARN-30-2026");
    // Before the fix: issued 2027-10-12T09:12Z.
    expect(w?.issued).toBe("2026-10-12T09:12:00.000Z");
  });
});
