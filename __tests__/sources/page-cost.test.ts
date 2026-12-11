import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { context } from "../helpers/make";

const READ_AT = Date.parse("2026-12-06T21:36:00Z");

/** A NAVTEX page in the recorded form: one area, its warnings `[identifier, text]`. */
function page(warnings: readonly (readonly [string, string])[]): string {
  const paragraphs = warnings
    .map(
      ([id, text]) =>
        `<p>061200 UTC DEC<br><b>${id}</b><span style="white-space: pre-line">${text}</span></p>`
    )
    .join("");
  return (
    "<html>Latest Update of Navigational Warnings:<br>2026-12-06 21:36 " +
    `<a id="cb-1-link" href="#display-area-1">Skagerrak (${warnings.length})</a>` +
    `<div id="display-area-1"><h5>Skagerrak</h5>${paragraphs}</div></html>`
  );
}

/**
 * Copies of one warning with different texts: each copy is checked against the copies
 * already seen in a set, not against each of them in turn.
 */
test("many copies of one warning on a page are grouped in time linear in the page", async () => {
  const timed = async (n: number): Promise<[number, number]> => {
    const shared = "Y".repeat(1000);
    const html = page(
      Array.from({ length: n }, (_, i) => ["BALTIC SEA NAV WARN 001/26", `${shared}${i}`])
    );
    const fetcher = (async () => new Response(html)) as unknown as typeof fetch;
    const started = performance.now();
    const read = await sjofartsverketNavtex.read(context(fetcher, READ_AT));
    return [performance.now() - started, read.warnings.length];
  };
  await timed(10);
  const [ms, count] = await timed(4000);
  expect(count).toBe(1);
  // About 115 ms here. Before the fix: 940 ms, and four times as long for each doubling.
  expect(ms).toBeLessThan(400);
});
