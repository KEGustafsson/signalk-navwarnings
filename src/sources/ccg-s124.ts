import type {
  ReadFailure,
  SourceDescriptor,
  SourceRead,
  WarningObservation
} from "../foundation/model";
import { MINUTE_MS, toIso } from "../foundation/time";
import { incomplete, type ReadContext, type SourceAdapter } from "./adapter";
import { fetchText } from "./bounded-fetch";
import { isObject } from "./geojson";
import { readS124 } from "./s124";
import { signedData } from "./secom";
import { XmlError } from "./xml";

/**
 * The Canadian Coast Guard's S-124 trial over SECOM (plan §2.9): local navigational
 * warnings in Canadian waters as S-124 v2.0.0 datasets. A trial, not an official
 * service. Read on 2026-12-12; `fixtures/ccg-s124/` holds part of that read.
 *
 * The summary lists every warning the service holds with its `dataReference` and
 * the time it last changed, in 0.8 MB; the datasets of all of them are 15 MB. So
 * the summary is read every time and is the complete list (invariant 1 counts on
 * it), and a dataset is fetched only when its reference is new or has changed:
 * one by one when few have, by pages of the full list when many have, as at the
 * first read.
 */
export const CCG_S124: SourceDescriptor = {
  id: "ccg-s124",
  name: "Canadian Coast Guard S-124 (trial)",
  area: "Canadian waters: local warnings of the Canadian Coast Guard's S-124 trial, not an official service",
  serviceArea: [-145, 38, -40, 90],
  attribution: "Canadian Coast Guard",
  licence: "terms not stated by the trial service; the CCG Open Information Licence is the closest",
  licenceUrl:
    "https://www.canada.ca/en/canadian-coast-guard/corporate/publications/open-information-licence.html",
  region: "north-america",
  defaultIntervalMs: 30 * MINUTE_MS
};

/** The MCP MRN the Canadian Coast Guard's signing certificate is issued to. */
export const CCG_SIGNER = "urn:mrn:mcp:org:mcc:ccg";

export const CCG_BASE = "https://s124.ccg-gcc.gc.ca/api/secom/v1";
const PAGE_SIZE = 2000;
const BULK_PAGE = 200;
/** More changed datasets than this are fetched by pages of the full list. */
const ONE_BY_ONE = 40;
const PARALLEL = 4;
/** A summary longer than this reads as incomplete. The read of 2026-12-12 had 1547. */
const MAX_ITEMS = 10_000;

export interface SummaryItem {
  readonly dataReference: string;
  readonly identifier: string;
  readonly modified: string;
}

export const summaryUrl = (page: number): string =>
  `${CCG_BASE}/object/summary?dataProductType=S124&page=${page}&pageSize=${PAGE_SIZE}`;
export const objectUrl = (ref: string): string =>
  `${CCG_BASE}/object?dataReference=${encodeURIComponent(ref)}`;
export const bulkUrl = (page: number): string =>
  `${CCG_BASE}/object?dataProductType=S124&page=${page}&pageSize=${BULK_PAGE}`;

type Step<T> = { ok: true; value: T } | { ok: false; failure: ReadFailure };

const fail = <T>(kind: ReadFailure["kind"], detail: string): Step<T> => ({
  ok: false,
  failure: { kind, detail }
});

async function json(
  url: string,
  ctx: ReadContext,
  label: string
): Promise<Step<Record<string, unknown>>> {
  const fetched = await fetchText(url, ctx, label);
  if (!fetched.ok) {
    return { ok: false, failure: fetched.failure };
  }
  try {
    const body: unknown = JSON.parse(fetched.body);
    return isObject(body)
      ? { ok: true, value: body }
      : fail("parse", `${label} is not a JSON object`);
  } catch {
    return fail("parse", `${label} is not JSON`);
  }
}

/**
 * Reads a paged list to its end, handing each page's `field` to `onPage`. The server
 * may give fewer per page than asked (1000 for 2000 on 2026-12-12): the list is
 * whole only when every page states the total the first did and the items counted
 * equal it (invariant 1). A total that changes means the list changed between pages,
 * and offset pages may then have skipped an item still listed.
 */
async function readPages(
  ctx: ReadContext,
  urlOf: (page: number) => string,
  label: string,
  field: string,
  onPage: (list: readonly unknown[]) => ReadFailure | undefined
): Promise<ReadFailure | undefined> {
  let counted = 0;
  let first: number | undefined;
  for (let page = 1; page <= MAX_ITEMS; page += 1) {
    const got = await json(urlOf(page), ctx, `${label} page ${page}`);
    if (!got.ok) {
      return got.failure;
    }
    const list = got.value[field];
    const total = isObject(got.value.pagination) ? got.value.pagination.totalItems : undefined;
    if (!Array.isArray(list) || typeof total !== "number" || !Number.isSafeInteger(total)) {
      return { kind: "parse", detail: `${label} page ${page} has no list or no total` };
    }
    if (total > MAX_ITEMS) {
      return {
        kind: "completenessMarker",
        detail: `${label} lists ${total}, more than ${MAX_ITEMS}`
      };
    }
    if (first !== undefined && total !== first) {
      return {
        kind: "completenessMarker",
        detail: `${label} page ${page} lists ${total}, page 1 listed ${first}; the list changed while read`
      };
    }
    first = total;
    const failure = onPage(list);
    if (failure !== undefined) {
      return failure;
    }
    counted += list.length;
    if (counted >= total || list.length === 0) {
      return counted === total
        ? undefined
        : {
            kind: "completenessMarker",
            detail: `${label} gave ${counted} items of the ${total} it lists; the list changed while read`
          };
    }
  }
  return { kind: "completenessMarker", detail: `${label} did not end` };
}

/**
 * A summary item, `null` for one not published, or undefined when it does not read.
 * An item without a status does not read: taken as not published, it would withdraw
 * the warning held for it (invariant 1).
 */
function summaryItem(item: unknown): SummaryItem | null | undefined {
  if (
    !isObject(item) ||
    typeof item.dataReference !== "string" ||
    typeof item.info_lastModifiedDate !== "string" ||
    typeof item.info_status !== "string"
  ) {
    return undefined;
  }
  if (item.info_status !== "PUBLISHED") {
    return null;
  }
  const id = typeof item.info_identifier === "string" ? item.info_identifier : item.dataReference;
  return {
    dataReference: item.dataReference,
    identifier: id,
    modified: item.info_lastModifiedDate
  };
}

interface Summary {
  readonly items: SummaryItem[];
  /** Why the items are not all the summary lists: one of them does not read. */
  readonly unread?: ReadFailure;
}

/** Every published item of the summary that reads, or why the list is not whole. */
async function readSummary(ctx: ReadContext): Promise<Step<Summary>> {
  const items: SummaryItem[] = [];
  let unread: ReadFailure | undefined;
  const failure = await readPages(
    ctx,
    summaryUrl,
    "the CCG S-124 summary",
    "summaryObject",
    (list) => {
      for (const raw of list) {
        const item = summaryItem(raw);
        if (item === undefined) {
          unread ??= {
            kind: "parse",
            detail: "a CCG S-124 summary item has no reference, change time or status"
          };
        } else if (item !== null) {
          items.push(item);
        }
      }
      return undefined;
    }
  );
  if (failure !== undefined) {
    return { ok: false, failure };
  }
  if (new Set(items.map((i) => i.dataReference)).size !== items.length) {
    return fail(
      "completenessMarker",
      "a CCG S-124 item was listed twice; the list changed while read"
    );
  }
  return { ok: true, value: unread === undefined ? { items } : { items, unread } };
}

/** `NW-C-5079-26`, as the summary names a warning, from a dataset's own identifier. */
export function summaryIdentifier(warning: WarningObservation): string | undefined {
  const m = /\.([A-Z0-9]+)\.(\d+)\.(\d{2})(?:\d{2})?$/.exec(warning.identifier);
  return m === null ? undefined : `NW-${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * The summary's name for the one warning of a parsed dataset; undefined unless it holds
 * exactly one. Each dataset of the service is one warning: held under one reference, a
 * second would stay in complete reads after the summary stopped listing it.
 */
const datasetIdentifier = (warnings: readonly WarningObservation[]): string | undefined =>
  warnings.length === 1 && warnings[0] !== undefined ? summaryIdentifier(warnings[0]) : undefined;

const describeDataset = (warnings: readonly WarningObservation[]): string =>
  warnings.length === 1
    ? `a dataset for ${datasetIdentifier(warnings) ?? warnings[0]?.identifier}`
    : `a dataset of ${warnings.length} warnings`;

/** The warnings of one object of `label`, read after its signature checks (plan §2.9). */
function readObject(
  object: unknown,
  label: string,
  signer: string,
  link: string
): Step<WarningObservation[]> {
  const signed = signedData(object, signer);
  if (!signed.ok) {
    return fail("parse", `a dataset of ${label} ${signed.reason}`);
  }
  try {
    const xml = signed.bytes.toString("utf8");
    const { warnings, problems } = readS124(xml, link, CCG_S124.serviceArea);
    return problems.length === 0
      ? { ok: true, value: warnings }
      : fail("unmappedItems", `a CCG S-124 dataset not understood: ${problems[0]}`);
  } catch (e) {
    const why = e instanceof XmlError ? e.message : String(e);
    return fail("parse", `a CCG S-124 dataset is not XML it reads: ${why}`);
  }
}

/** Parsed datasets by reference, kept between reads so only changes are fetched. */
type Held = Map<
  string,
  { readonly modified: string; readonly warnings: readonly WarningObservation[] }
>;

/** Failures of the service or the network, not of one dataset: the next would fail as well. */
const SERVICE_FAILURES: ReadonlySet<ReadFailure["kind"]> = new Set([
  "timeout",
  "network",
  "stopped"
]);

/**
 * Fetches each changed dataset by its reference, a few at a time. One that does not read does
 * not stop the others: they would else wait behind it on every read.
 */
async function oneByOne(
  held: Held,
  changed: readonly SummaryItem[],
  ctx: ReadContext,
  signer: string
): Promise<ReadFailure | undefined> {
  let next = 0;
  let down = false;
  let failure: ReadFailure | undefined;
  const fetchOne = async (item: SummaryItem): Promise<ReadFailure | undefined> => {
    const url = objectUrl(item.dataReference);
    const got = await json(url, ctx, `CCG S-124 ${item.identifier}`);
    if (!got.ok) {
      return got.failure;
    }
    const list = got.value.dataResponseObject;
    if (!Array.isArray(list) || list.length !== 1) {
      return { kind: "parse", detail: `CCG S-124 ${item.identifier} has no dataset` };
    }
    const parsed = readObject(list[0], `CCG S-124 ${item.identifier}`, signer, url);
    if (!parsed.ok) {
      return parsed.failure;
    }
    // Held under the reference only when it is that item's warning: an empty dataset or
    // another warning's would mark the item current without it (invariant 1).
    const id = datasetIdentifier(parsed.value);
    if (id !== item.identifier) {
      return {
        kind: "parse",
        detail: `CCG S-124 ${item.identifier} answered with ${describeDataset(parsed.value)}`
      };
    }
    held.set(item.dataReference, { modified: item.modified, warnings: parsed.value });
    return undefined;
  };
  const worker = async (): Promise<void> => {
    while (!down && next < changed.length) {
      const f = await fetchOne(changed[next++] as SummaryItem);
      // The first failure stands: a fetch that ends later does not clear it.
      failure ??= f;
      down ||= f !== undefined && SERVICE_FAILURES.has(f.kind);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return failure;
}

/**
 * Fetches the full list by pages, keeping each dataset the summary names under its reference.
 * One that does not read leaves the others of its page, and the pages after it, read.
 */
async function byPages(
  held: Held,
  items: readonly SummaryItem[],
  ctx: ReadContext,
  signer: string
): Promise<ReadFailure | undefined> {
  const wanted = new Map(items.map((i) => [i.identifier, i]));
  const label = "the CCG S-124 list";
  let unread: ReadFailure | undefined;
  const failure = await readPages(ctx, bulkUrl, label, "dataResponseObject", (list) => {
    for (const object of list) {
      const parsed = readObject(object, label, signer, "");
      if (!parsed.ok) {
        unread ??= parsed.failure;
        continue;
      }
      const id = datasetIdentifier(parsed.value);
      const item = id === undefined ? undefined : wanted.get(id);
      if (item !== undefined) {
        const link = objectUrl(item.dataReference);
        held.set(item.dataReference, {
          modified: item.modified,
          warnings: parsed.value.map((w) => ({ ...w, link }))
        });
      }
    }
    return undefined;
  });
  return unread ?? failure;
}

/**
 * Whether a summary read again lists exactly `items`. One with an item that does not read does
 * not say so: that item may be the warning the first read missed.
 */
function sameList(again: Summary, items: readonly SummaryItem[]): boolean {
  const listed = new Set(items.map((i) => i.dataReference));
  return (
    again.unread === undefined &&
    again.items.length === items.length &&
    again.items.every((i) => listed.has(i.dataReference))
  );
}

/** The items whose dataset is not held as the summary dates it. */
const staleOf = (held: Held, items: readonly SummaryItem[]): SummaryItem[] =>
  items.filter((i) => held.get(i.dataReference)?.modified !== i.modified);

/** Fetches the datasets of `items` that are not held: at most `limit` one by one, more by pages. */
function fetchStale(
  held: Held,
  items: readonly SummaryItem[],
  ctx: ReadContext,
  limit: number,
  signer: string
): Promise<ReadFailure | undefined> {
  const stale = staleOf(held, items);
  return stale.length <= limit
    ? oneByOne(held, stale, ctx, signer)
    : byPages(held, items, ctx, signer);
}

/**
 * `oneByOne`: the most changed datasets fetched one by one; more are fetched by pages.
 * `signer`: the MRN each dataset's signing certificate must be issued to; tests sign with
 * their own. There is no way to read a dataset without a signature that checks.
 */
export function makeCcgS124(
  options: { readonly oneByOne?: number; readonly signer?: string } = {}
): SourceAdapter {
  const limit = options.oneByOne ?? ONE_BY_ONE;
  const signer = options.signer ?? CCG_SIGNER;
  const held: Held = new Map();
  /**
   * Whether a read has been complete. Until one has, the store may hold warnings from
   * before a restart that `held` lacks, after a first read that was partial too.
   */
  let completeOnce = false;
  const heldFor = (items: readonly SummaryItem[]): WarningObservation[] =>
    items.flatMap((i) => held.get(i.dataReference)?.warnings ?? []);
  const allHeld = (): WarningObservation[] => [...held.values()].flatMap((h) => h.warnings);

  async function read(ctx: ReadContext): Promise<SourceRead> {
    const summary = await readSummary(ctx);
    if (!summary.ok) {
      return incomplete(CCG_S124.id, ctx.now(), summary.failure, allHeld());
    }
    const { items, unread } = summary.value;
    if (unread !== undefined) {
      // What the other items name is read; what is held stays, as any of it may be the one unread.
      await fetchStale(held, items, ctx, limit, signer);
      return incomplete(CCG_S124.id, ctx.now(), unread, allHeld());
    }
    const listed = new Set(items.map((i) => i.dataReference));
    // The summary is read by offset pages. An item withdrawn and another added between
    // pages keeps the total and shifts a still-listed item off every page. A read that
    // could withdraw (any before the first complete one, when the store may hold warnings
    // `held` lacks, or one missing a reference held) reads the summary again and goes on
    // only when both list the same references (invariant 1).
    if (!completeOnce || [...held.keys()].some((r) => !listed.has(r))) {
      const again = await readSummary(ctx);
      if (!again.ok || !sameList(again.value, items)) {
        return incomplete(
          CCG_S124.id,
          ctx.now(),
          again.ok
            ? (again.value.unread ?? {
                kind: "completenessMarker",
                detail:
                  "the CCG S-124 summary listed other warnings when read again; it changed while read"
              })
            : again.failure,
          allHeld()
        );
      }
    }
    for (const ref of [...held.keys()].filter((r) => !listed.has(r))) {
      held.delete(ref);
    }
    const failure = await fetchStale(held, items, ctx, limit, signer);
    const missing = staleOf(held, items);
    if (failure === undefined && missing.length === 0) {
      completeOnce = true;
      return {
        outcome: "complete",
        sourceId: CCG_S124.id,
        at: toIso(ctx.now()),
        warnings: heldFor(items)
      };
    }
    return incomplete(
      CCG_S124.id,
      ctx.now(),
      failure ?? {
        kind: "completenessMarker",
        detail: `${missing.length} CCG S-124 warnings listed in the summary were not in its datasets, first ${missing[0]?.identifier}`
      },
      heldFor(items)
    );
  }

  return { descriptor: CCG_S124, read };
}

export const ccgS124: SourceAdapter = makeCcgS124();
