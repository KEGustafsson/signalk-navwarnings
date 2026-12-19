import type { SourceAdapter } from "../../src/sources/adapter";
import { amsa, currentAtMs, MAX_PAGE_AGE_MS as AMSA_MAX } from "../../src/sources/amsa";
import {
  latestUpdateMs,
  MAX_PAGE_AGE_MS as SJOFARTSVERKET_MAX,
  sjofartsverketNavtex
} from "../../src/sources/sjofartsverket";
import { inForceAtMs, MAX_PAGE_AGE_MS as UKHO_MAX, ukhoRnw } from "../../src/sources/ukho";
import { HOUR_MS, toIso } from "../../src/foundation/time";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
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
  ["AMSA", amsa, "amsa/2026-12-17/Home.html", currentAtMs, AMSA_MAX]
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

describe.each(cases)("%s: a copy older than one read before", (_name, adapter, file, stampOf) => {
  const page = fixture(file);
  const stampMs = stampOf(page) as number;
  const answering = (async () => new Response(page)) as typeof fetch;

  test("the read gives the page's own time as asOf", async () => {
    const read = await adapter.read(context(answering, stampMs + HOUR_MS));
    expect(read).toMatchObject({ outcome: "complete", asOf: toIso(stampMs) });
  });

  test("a newer copy withdraws as any complete list does; an older one withdraws nothing", async () => {
    const read = await adapter.read(context(answering, stampMs + HOUR_MS));
    const newer = { ...read, asOf: toIso(stampMs + 30 * 60_000), warnings: [] };
    let state = applyRead(emptyState(), read, adapter.descriptor);
    const listed = read.warnings.length;
    state = applyRead(state, newer, adapter.descriptor);
    state = applyRead(state, newer, adapter.descriptor);
    expect(projectAll(state, stampMs + HOUR_MS).filter(inForce)).toHaveLength(0);
    state = applyRead(emptyState(), read, adapter.descriptor);
    state = applyRead(state, { ...read, asOf: toIso(stampMs + 30 * 60_000) }, adapter.descriptor);
    const older = { ...read, at: toIso(stampMs + 2 * HOUR_MS), warnings: [] };
    state = applyRead(state, older, adapter.descriptor);
    state = applyRead(state, older, adapter.descriptor);
    expect(projectAll(state, stampMs + 2 * HOUR_MS).filter(inForce)).toHaveLength(listed);
    expect(state.sources.get(adapter.descriptor.id)?.lastFailure?.failure.detail).toBe(
      `the page is as of ${toIso(stampMs)}, older than the copy as of ` +
        `${toIso(stampMs + 30 * 60_000)} read before; older copies have been read since ` +
        `${toIso(stampMs + 2 * HOUR_MS)} and are taken as lists 24 h after that`
    );
  });
});

const inForce = (w: { state: { status: string } }): boolean => w.state.status === "inForce";
