import type { SourceAdapter } from "../../src/sources/adapter";
import { niord } from "../../src/sources/niord";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { T0 } from "../helpers/make";

async function readMs(adapter: SourceAdapter, body: string): Promise<number> {
  const t = process.hrtime.bigint();
  await adapter.read({
    fetch: (async () => new Response(body)) as typeof fetch,
    now: () => T0,
    signal: new AbortController().signal
  });
  return Number(process.hrtime.bigint() - t) / 1e6;
}

const niordBody = (n: number): string =>
  JSON.stringify([
    {
      id: "1",
      messageSeries: { seriesId: "dma-nw" },
      mainType: "NW",
      status: "PUBLISHED",
      shortId: "NW-001-26",
      number: 1,
      descs: [{ lang: "en", title: "Kattegat" }],
      parts: [{ descs: [{ lang: "en", details: "<".repeat(n) }] }]
    }
  ]);

const sjoBody = (n: number): string =>
  `<div id="display-area-0" class="x"><h5>Kattegat</h5><p>${"<".repeat(n)}</p></div>`;

it.each([
  ["Niord details", niord, niordBody],
  ["Sjöfartsverket paragraph", sjofartsverketNavtex, sjoBody]
] as const)(
  "%s of '<' repeated is read in time in proportion to its length",
  async (_name, adapter, body) => {
    // Before the fix, 80 000 took 3 s: each '<' scanned to the end of the text.
    const ms = [await readMs(adapter, body(20_000)), await readMs(adapter, body(80_000))];
    expect(ms.filter((t) => t >= 250)).toEqual([]);
  }
);
