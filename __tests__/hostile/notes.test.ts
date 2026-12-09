import { NOT_A_SUBSTITUTE } from "../../src/foundation/ids";
import { warningResources } from "../../src/publish/resources";
import {
  sjofartsverketNavtex,
  SJOFARTSVERKET_NAVTEX as SOURCE
} from "../../src/sources/sjofartsverket";
import { coverage } from "../../src/store/coverage";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { T0 } from "../helpers/make";

function page(positions: number): string {
  const text = "WRECKS IN " + "55-31.1N 012-44.7E ".repeat(positions);
  return (
    `<b>Latest Update of Navigational Warnings:<br />2026-12-06 20:18</b>` +
    `<a id="cb-0-link" href="#display-area-0"> Kattegat (1) </a>` +
    `<div id="display-area-0" class="x"><h5>Kattegat</h5>` +
    `<p> 061906 UTC DEC <br /> <b> DANISH NAV WARN 1/26 </b> ` +
    `<span style="white-space: pre-line">${text}</span> </p></div>`
  );
}

it("one warning that lists N positions costs at most 25 notes of bounded text, whatever N", async () => {
  const sizes: [number, number][] = [];
  for (const n of [500, 1000, 2000]) {
    const body = page(n);
    const read = await sjofartsverketNavtex.read({
      fetch: (async () => new Response(body)) as typeof fetch,
      now: () => T0,
      signal: new AbortController().signal
    });
    const state = applyRead(emptyState(), read, SOURCE);
    const warnings = projectAll(state, T0);
    const settings = [{ descriptor: SOURCE, enabled: true, staleAfterMs: 1e9 }];
    const answer = {
      warnings,
      coverage: coverage(state, settings, warnings, T0),
      notice: NOT_A_SUBSTITUTE
    };
    const resources = warningResources(answer);
    const bytes = resources.reduce((sum, r) => sum + r.value.description.length, 0);
    sizes.push([resources.length, bytes < 2_000_000 ? 0 : bytes]);
  }
  expect(sizes).toEqual([
    [25, 0],
    [25, 0],
    [25, 0]
  ]);
});
