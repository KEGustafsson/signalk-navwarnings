import { SJOFARTSVERKET_NAVTEX, sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { context, fixture } from "../helpers/make";

/** The NAVTEX page as recorded on 2026-12-06 21:36 UTC. */
const NAVTEX = fixture("sjofartsverket/2026-12-06/Navtex.html");
const REAL_NOW = Date.UTC(2026, 11, 6, 21, 36);
const fetchPage = (async () => new Response(NAVTEX)) as typeof fetch;

/** The warnings of one read made with the clock at `readClockMs`, as the store shows them at `shownAtMs`. */
async function shown(readClockMs: number, shownAtMs: number) {
  const read = await sjofartsverketNavtex.read(context(fetchPage, readClockMs));
  expect(read.outcome).toBe("complete");
  return projectAll(applyRead(emptyState(), read, SJOFARTSVERKET_NAVTEX), shownAtMs);
}

test("a page read while the clock is 16 days behind shows the same warnings in force once the clock is right", async () => {
  const inForce = (ws: Awaited<ReturnType<typeof shown>>) =>
    ws.filter((w) => w.state.status === "inForce").map((w) => w.key);
  const right = await shown(REAL_NOW, REAL_NOW);
  // The Pi was switched off on 20 November and starts with that time. The page is read before
  // GPS sets the clock; then the network is gone, so no later read corrects it.
  const behind = await shown(Date.UTC(2026, 10, 20, 12, 0), REAL_NOW);

  const one = (ws: typeof right) => {
    const w = ws.find((x) => x.key === "POLISHNAVWARN-337-2026");
    return { issued: w?.issued, validUntil: w?.validUntil, status: w?.state.status };
  };
  // Before the fix, for the read with the clock behind: issued and validUntil in December 2025, expired.
  expect(one(behind)).toEqual(one(right));
  // Before the fix: 13 of the 25 warnings on the page are missing from the warnings in force.
  expect(inForce(right).filter((k) => !inForce(behind).includes(k))).toEqual([]);
});
