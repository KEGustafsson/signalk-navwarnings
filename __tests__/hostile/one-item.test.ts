import { safeRead, type SourceAdapter } from "../../src/sources/adapter";
import { niord } from "../../src/sources/niord";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { traficom } from "../../src/sources/traficom";
import { T0 } from "../helpers/make";

async function readOf(adapter: SourceAdapter, respond: (url: string) => string): Promise<string> {
  const read = await safeRead(adapter, {
    fetch: (async (input: Parameters<typeof fetch>[0]) =>
      new Response(respond(String(input)))) as typeof fetch,
    now: () => T0,
    signal: new AbortController().signal
  });
  const why = read.outcome === "incomplete" ? read.failure.detail : "";
  return `${read.warnings.length} warnings; ${read.outcome} ${why}`;
}

const message = (n: number, extra: object = {}): object => ({
  id: `id-${n}`,
  messageSeries: { seriesId: "dma-nw" },
  mainType: "NW",
  status: "PUBLISHED",
  shortId: `NW-00${n}-26`,
  number: n,
  descs: [{ lang: "en", title: "Kattegat. Buoy unlit." }],
  ...extra
});

const feature = (n: number): object => ({
  type: "Feature",
  id: `navigational_warnings_p.${n}`,
  geometry: { type: "Point", coordinates: [25, 60] },
  properties: {
    WARNINGINFORMATION_EN: "RACON IS OUT OF ORDER",
    MESSAGESERIESIDENTIFIERINTEROPERABILITYIDENTIFIER: `urn:mrn:fin:navwarn:FI05:LC:2026:${n}`,
    MESSAGESERIESIDENTIFIERWARNINGNUMBER: n,
    MESSAGESERIESIDENTIFIERYEAR: 2026
  }
});

const sjoPage = (texts: string[]): string =>
  `<b>Latest Update of Navigational Warnings:<br />2026-12-06 20:18</b>` +
  `<a id="cb-0-link" href="#display-area-0"> Kattegat (${texts.length}) </a>` +
  `<div id="display-area-0" class="x"><h5>Kattegat</h5>` +
  texts
    .map(
      (t, i) =>
        `<p> 061906 UTC DEC <br /> <b> DANISH NAV WARN ${i + 1}/26 </b> ` +
        `<span style="white-space: pre-line">${t}</span> </p>`
    )
    .join("") +
  `</div>`;

describe("the warnings of a read survive one item the adapter cannot map", () => {
  it("Niord: a third message whose id is a lone surrogate", async () => {
    const body = JSON.stringify([message(1), message(2), message(3, { id: "\ud800" })]);
    expect(await readOf(niord, () => body)).toMatch(/^[23] warnings/);
  });

  it("Niord: a third message of an unread series whose id is {toString: 1}", async () => {
    const odd = message(3, { id: { toString: 1 }, messageSeries: { seriesId: "new" } });
    const body = JSON.stringify([message(1), message(2), odd]);
    expect(await readOf(niord, () => body)).toMatch(/^2 warnings/);
  });

  it("Traficom: a third feature without an identifier whose id is {toString: 1}", async () => {
    const features = [
      feature(1),
      feature(2),
      { type: "Feature", id: { toString: 1 }, properties: {} }
    ];
    const respond = (url: string): string => {
      const list = url.includes("navigational_warnings_p") ? features : [];
      return JSON.stringify({ features: list, numberMatched: list.length });
    };
    expect(await readOf(traficom, respond)).toMatch(/^2 warnings/);
  });

  it("Sjöfartsverket: a second warning with 150 000 cancel times, 3.3 MB", async () => {
    const page = sjoPage([
      "BUOY UNLIT 55-31.1N 012-44.7E",
      "CANCEL 071300 UTC DEC ".repeat(150_000)
    ]);
    expect(await readOf(sjofartsverketNavtex, () => page)).toMatch(/^2 warnings/);
  });

  it("Sjöfartsverket: a second warning with 150 000 positions, 2.9 MB", async () => {
    const page = sjoPage(["BUOY UNLIT 55-31.1N 012-44.7E", "55-31.1N 012-44.7E ".repeat(150_000)]);
    expect(await readOf(sjofartsverketNavtex, () => page)).toMatch(/^2 warnings/);
  });
});
