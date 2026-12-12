import type { SourceRead } from "../../src/foundation/model";
import { CCG_S124, ccgS124, makeCcgS124 } from "../../src/sources/ccg-s124";
import { ADAPTERS } from "../../src/sources/registry";
import { context, fixture } from "../helpers/make";

/**
 * Plan §2.9, against a SECOM server made of the summary and datasets recorded on
 * 2026-12-12 (fixtures/ccg-s124/): 8 of the 1547 warnings the trial listed.
 */

type Item = { dataReference: string; info_identifier: string; info_lastModifiedDate: string };
type Obj = { data: string };

const READ_AT = Date.UTC(2026, 11, 12, 10);
const SUMMARY = JSON.parse(fixture("ccg-s124/2026-12-12/summary.json")) as {
  summaryObject: Item[];
};
const OBJECTS = JSON.parse(fixture("ccg-s124/2026-12-12/objects.json")) as {
  dataResponseObject: Obj[];
};

interface Server {
  items: Item[];
  /** Objects by reference. */
  objects: Map<string, Obj>;
  /** The most items the server gives per page, whatever is asked. */
  cap: number;
  /** URLs that answer HTTP 503. */
  failing: (url: string) => boolean;
  urls: string[];
}

function server(): Server {
  const items = SUMMARY.summaryObject.map((i) => ({ ...i }));
  return {
    items,
    objects: new Map(items.map((i, n) => [i.dataReference, OBJECTS.dataResponseObject[n] as Obj])),
    cap: 1000,
    failing: () => false,
    urls: []
  };
}

function fetchFrom(s: Server): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(String(input));
    s.urls.push(url.pathname.replace("/api/secom/v1", "") + url.search);
    if (s.failing(url.toString())) {
      return new Response("unavailable", { status: 503 });
    }
    const page = Number(url.searchParams.get("page") ?? 1);
    const size = Math.min(Number(url.searchParams.get("pageSize") ?? 1000), s.cap);
    const pageOf = <T>(list: T[]) => list.slice((page - 1) * size, page * size);
    const pagination = { totalItems: s.items.length, maxItemsPerPage: size };
    if (url.pathname.endsWith("/object/summary")) {
      return Response.json({ summaryObject: pageOf(s.items), pagination });
    }
    const ref = url.searchParams.get("dataReference");
    const objects =
      ref === null
        ? pageOf(s.items)
            .map((i) => s.objects.get(i.dataReference))
            .filter(Boolean)
        : [s.objects.get(ref)].filter(Boolean);
    return Response.json({ dataResponseObject: objects, pagination });
  }) as typeof fetch;
}

const readOnce = (adapter: ReturnType<typeof makeCcgS124>, s: Server): Promise<SourceRead> =>
  adapter.read(context(fetchFrom(s), READ_AT));

const keys = (r: SourceRead): string[] => r.warnings.map((w) => w.key).sort();
const outcome = (r: SourceRead): string =>
  r.outcome === "complete" ? "complete" : `${r.failure.kind}: ${r.failure.detail}`;

test("the source is registered, off by default like every source, and says it is a trial", () => {
  expect([ADAPTERS.includes(ccgS124), CCG_S124.id, CCG_S124.area]).toEqual([
    true,
    "ccg-s124",
    expect.stringContaining("not an official service")
  ]);
});

test("the first read fetches every dataset; the next fetches only the summary", async () => {
  const s = server();
  const adapter = makeCcgS124();
  const first = await readOnce(adapter, s);
  const firstUrls = [...s.urls];
  s.urls.length = 0;
  const second = await readOnce(adapter, s);
  expect([outcome(first), first.warnings.length, outcome(second), keys(second)]).toEqual([
    "complete",
    8,
    "complete",
    keys(first)
  ]);
  expect([firstUrls.length, s.urls]).toEqual([
    9,
    ["/object/summary?dataProductType=S124&page=1&pageSize=2000"]
  ]);
  // Each warning links to its own dataset at the source (invariant 5).
  expect(
    first.warnings.every((w) =>
      w.link.startsWith("https://s124.ccg-gcc.gc.ca/api/secom/v1/object?dataReference=")
    )
  ).toBe(true);
});

test("many datasets to fetch are read by pages of the full list, matched to the summary by identifier", async () => {
  const s = server();
  s.cap = 3;
  const adapter = makeCcgS124({ oneByOne: 2 });
  const r = await readOnce(adapter, s);
  expect([outcome(r), r.warnings.length]).toEqual(["complete", 8]);
  expect(s.urls.filter((u) => u.includes("dataProductType=S124&page=")).length).toBe(3 + 3);
});

test("a changed dataset is fetched again; one gone from the summary leaves the complete read", async () => {
  const s = server();
  const adapter = makeCcgS124();
  await readOnce(adapter, s);
  const [changed, gone] = s.items;
  changed!.info_lastModifiedDate = "20261212T120000Z";
  s.items.splice(s.items.indexOf(gone!), 1);
  s.urls.length = 0;
  const r = await readOnce(adapter, s);
  expect([outcome(r), r.warnings.length, s.urls.length]).toEqual(["complete", 7, 2]);
  expect(s.urls[1]).toBe(`/object?dataReference=${changed!.dataReference}`);
});

describe("invariant 1: a read that is not whole withdraws nothing", () => {
  test("a summary that gives fewer items than its total, as the live server did with pageSize 2000", async () => {
    const s = server();
    const adapter = makeCcgS124();
    await readOnce(adapter, s);
    // The server drops the last item from every page but still counts it.
    const f = fetchFrom(s);
    const short = (async (input: Parameters<typeof fetch>[0]) => {
      const res = await f(input);
      const url = String(input);
      if (!url.includes("/object/summary")) {
        return res;
      }
      const body = (await res.json()) as { summaryObject: Item[] };
      return Response.json({ ...body, summaryObject: body.summaryObject.slice(0, -1) });
    }) as typeof fetch;
    const r = await adapter.read(context(short, READ_AT));
    expect([outcome(r), r.warnings.length]).toEqual([
      "completenessMarker: the CCG S-124 summary gave 7 items of the 8 it lists; the list changed while read",
      8
    ]);
  });

  test("a summary spread over pages is read to its end", async () => {
    const s = server();
    s.cap = 3;
    const r = await readOnce(makeCcgS124(), s);
    expect([
      outcome(r),
      r.warnings.length,
      s.urls.filter((u) => u.includes("summary")).length
    ]).toEqual(["complete", 8, 3]);
  });

  test("a summary that fails keeps every warning read before", async () => {
    const s = server();
    const adapter = makeCcgS124();
    await readOnce(adapter, s);
    s.failing = (u) => u.includes("summary");
    const r = await readOnce(adapter, s);
    expect([outcome(r), r.warnings.length]).toEqual([
      "httpStatus: HTTP 503 from the CCG S-124 summary page 1",
      8
    ]);
  });

  test("a dataset that fails keeps the version read before", async () => {
    const s = server();
    const adapter = makeCcgS124();
    await readOnce(adapter, s);
    const [changed] = s.items;
    changed!.info_lastModifiedDate = "20261212T120000Z";
    s.failing = (u) => u.includes("dataReference=");
    const r = await readOnce(adapter, s);
    expect([outcome(r).split(":")[0], r.warnings.length]).toEqual(["httpStatus", 8]);
  });

  test("a page of the full list shorter than its total", async () => {
    const s = server();
    s.objects.delete(s.items[4]!.dataReference);
    const r = await readOnce(makeCcgS124({ oneByOne: 0 }), s);
    expect(outcome(r)).toBe(
      "completenessMarker: the CCG S-124 list gave 7 items of the 8 it lists; the list changed while read"
    );
  });

  test("a full list whose datasets do not include one the summary names", async () => {
    const s = server();
    s.objects.set(s.items[4]!.dataReference, s.objects.get(s.items[0]!.dataReference)!);
    const r = await readOnce(makeCcgS124({ oneByOne: 0 }), s);
    expect([outcome(r), r.warnings.length]).toEqual([
      `completenessMarker: 1 CCG S-124 warnings listed in the summary were not in its datasets, first ${s.items[4]!.info_identifier}`,
      7
    ]);
  });

  test("one failing fetch among parallel ones fails the read, whichever ends last", async () => {
    const s = server();
    s.objects.set(s.items[0]!.dataReference, { data: Buffer.from("<x>").toString("base64") });
    const r = await readOnce(makeCcgS124(), s);
    expect(outcome(r)).toMatch(
      /^parse: a CCG S-124 dataset is not XML it reads: unclosed element x/
    );
  });

  test("an item listed twice", async () => {
    const s = server();
    s.items.push({ ...s.items[0]! });
    const r = await readOnce(makeCcgS124(), s);
    expect(outcome(r)).toBe(
      "completenessMarker: a CCG S-124 item was listed twice; the list changed while read"
    );
  });

  test("a dataset that is not XML it reads", async () => {
    const s = server();
    s.objects.set(s.items[0]!.dataReference, {
      data: Buffer.from("<!DOCTYPE x><x/>").toString("base64")
    });
    const r = await readOnce(makeCcgS124(), s);
    expect(outcome(r)).toMatch(/^parse: a CCG S-124 dataset is not XML it reads: a document type/);
  });
});
