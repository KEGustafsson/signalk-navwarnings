import type { SourceAdapter } from "../../src/sources/adapter";
import { amsa, currentAtMs, MAX_PAGE_AGE_MS as AMSA_MAX } from "../../src/sources/amsa";
import { hhiHr, inForceMs, MAX_PAGE_AGE_MS as HHI_MAX } from "../../src/sources/hhi";
import {
  latestUpdateMs,
  MAX_PAGE_AGE_MS as SJOFARTSVERKET_MAX,
  sjofartsverketNavtex
} from "../../src/sources/sjofartsverket";
import { inForceAtMs, MAX_PAGE_AGE_MS as UKHO_MAX, ukhoRnw } from "../../src/sources/ukho";
import { toIso } from "../../src/foundation/time";
import { context, fixture } from "../helpers/make";

/**
 * Plan §6.1: a page whose own time is older than its source allows is a stale copy, from a
 * cache or a page its service stopped updating. It withdraws nothing, and the source shows as
 * failing with the page's time.
 */

const cases: [string, SourceAdapter, string, (html: string) => number | undefined, number][] = [
  [
    "Sjöfartsverket NAVTEX",
    sjofartsverketNavtex,
    "sjofartsverket/2026-12-06/Navtex.html",
    latestUpdateMs,
    SJOFARTSVERKET_MAX
  ],
  ["UKHO", ukhoRnw, "ukho-rnw/2026-12-17/RadioNavigationalWarnings.html", inForceAtMs, UKHO_MAX],
  ["AMSA", amsa, "amsa/2026-12-17/Home.html", currentAtMs, AMSA_MAX],
  ["HHI", hhiHr, "hhi-hr/2026-12-12/radio-navigational-warnings.html", inForceMs, HHI_MAX]
];

describe.each(cases)("%s", (_name, adapter, file, stampOf, maxAgeMs) => {
  const page = fixture(file);
  const stampMs = stampOf(page) as number;
  const answering = (async () => new Response(page)) as typeof fetch;

  test("a page as old as allowed is complete", async () => {
    const read = await adapter.read(context(answering, stampMs + maxAgeMs));
    expect(read.outcome).toBe("complete");
  });

  test("an older page withdraws nothing and says how old it is", async () => {
    const read = await adapter.read(context(answering, stampMs + maxAgeMs + 1));
    expect(read).toMatchObject({
      outcome: "incomplete",
      failure: { kind: "completenessMarker" }
    });
    expect(read.outcome === "incomplete" && read.failure.detail).toContain(
      `the page is as of ${toIso(stampMs)}, more than ${maxAgeMs / 3_600_000} h before the read`
    );
    expect(read.warnings.length).toBeGreaterThan(0);
  });
});
