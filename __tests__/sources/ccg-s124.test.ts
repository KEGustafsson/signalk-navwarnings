import type { SourceRead } from "../../src/foundation/model";
import { CCG_S124, ccgS124, makeCcgS124, summaryIdentifier } from "../../src/sources/ccg-s124";
import { ADAPTERS } from "../../src/sources/registry";
import { context, fixture } from "../helpers/make";
import { makeSigner } from "../helpers/secom-signer";

/**
 * Plan §2.9, against a SECOM server made of the summary and datasets recorded on
 * 2026-12-12 (fixtures/ccg-s124/): 8 of the 1547 warnings the trial listed.
 */

type Item = {
  dataReference: string;
  info_identifier: string;
  info_lastModifiedDate: string;
  info_status?: string;
};
type Obj = { data: string; exchangeMetadata?: unknown };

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

const TEST_MRN = "urn:mrn:mcp:org:mcc:test";
const TEST_SIGNER = makeSigner(TEST_MRN);
const xmlOf = (o: Obj): string => Buffer.from(o.data, "base64").toString("utf8");

/** Signs every dataset again with the test signer, so a test can serve a dataset of its own. */
function resign(s: Server): void {
  for (const [ref, o] of s.objects) {
    s.objects.set(ref, TEST_SIGNER.object(xmlOf(o)));
  }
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

test("the first read checks the summary twice and fetches every dataset; the next fetches only the summary", async () => {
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
    10,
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
  // The summary twice in 3 pages, then the list in 3.
  expect(s.urls.filter((u) => u.includes("dataProductType=S124&page=")).length).toBe(2 * 3 + 3);
});

test("a changed dataset is fetched again; one gone from a summary that reads the same twice leaves the complete read", async () => {
  const s = server();
  const adapter = makeCcgS124();
  await readOnce(adapter, s);
  const [changed, gone] = s.items;
  changed!.info_lastModifiedDate = "20261212T120000Z";
  s.items.splice(s.items.indexOf(gone!), 1);
  s.urls.length = 0;
  const r = await readOnce(adapter, s);
  expect([outcome(r), r.warnings.length, s.urls.length]).toEqual(["complete", 7, 3]);
  expect(s.urls[2]).toBe(`/object?dataReference=${changed!.dataReference}`);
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

  test("a total that changes between pages, as when a warning is withdrawn while the summary is read", async () => {
    const s = server();
    const adapter = makeCcgS124();
    await readOnce(adapter, s);
    // Pages of 3: once page 1 is served the first warning is withdrawn, so page 2 starts
    // one later and the fifth warning, still listed, is on no page. 3 + 3 + 1 = 7, the new total.
    s.cap = 3;
    const f = fetchFrom(s);
    const shifting = (async (input: Parameters<typeof fetch>[0]) => {
      const res = await f(input);
      if (String(input).includes("/object/summary") && String(input).includes("page=1&")) {
        s.items.shift();
      }
      return res;
    }) as typeof fetch;
    const r = await adapter.read(context(shifting, READ_AT));
    expect([outcome(r), r.warnings.length]).toEqual([
      "completenessMarker: the CCG S-124 summary page 2 lists 7, page 1 listed 8; the list changed while read",
      8
    ]);
  });

  test("a warning withdrawn and another added between pages, the total the same, as the second summary read shows", async () => {
    const s = server();
    const adapter = makeCcgS124();
    await readOnce(adapter, s);
    // Pages of 3: once page 1 is served, A goes and X comes, so every page states 8 but
    // the fourth warning, still listed, is on no page: [A, B, C], [E, F, G], [H, X].
    s.cap = 3;
    let shifted = false;
    const f = fetchFrom(s);
    const shifting = (async (input: Parameters<typeof fetch>[0]) => {
      const res = await f(input);
      if (!shifted && String(input).includes("/object/summary")) {
        shifted = true;
        s.items.shift();
        s.items.push({ ...s.items[0]!, dataReference: "X", info_identifier: "NW-X-1-26" });
      }
      return res;
    }) as typeof fetch;
    const r = await adapter.read(context(shifting, READ_AT));
    expect([outcome(r), r.warnings.length]).toEqual([
      "completenessMarker: the CCG S-124 summary listed other warnings when read again; it changed while read",
      8
    ]);
  });

  test("until a read is complete, every read checks the summary twice, though some datasets are held", async () => {
    // After a restart the store holds Y from before. The first read fails at Y's dataset,
    // so it is incomplete, and the adapter holds the datasets fetched before that.
    const s = server();
    const adapter = makeCcgS124();
    const y = s.items[3]!;
    s.failing = (u) => u.includes(encodeURIComponent(y.dataReference));
    const partial = await readOnce(adapter, s);
    s.failing = () => false;
    // The next summary is shifted on its first read and misses Y, though Y is still listed.
    let shifted = false;
    const f = fetchFrom(s);
    const shifting = (async (input: Parameters<typeof fetch>[0]) => {
      const res = await f(input);
      if (shifted || !String(input).includes("/object/summary")) {
        return res;
      }
      shifted = true;
      const body = (await res.json()) as { summaryObject: Item[]; pagination: unknown };
      return Response.json({
        summaryObject: body.summaryObject.filter(
          (i) => i !== y && i.dataReference !== y.dataReference
        ),
        pagination: { totalItems: s.items.length - 1 }
      });
    }) as typeof fetch;
    const r = await adapter.read(context(shifting, READ_AT));
    expect([outcome(partial).split(":")[0], partial.warnings.length > 0]).toEqual([
      "httpStatus",
      true
    ]);
    expect(outcome(r)).toBe(
      "completenessMarker: the CCG S-124 summary listed other warnings when read again; it changed while read"
    );
  });

  test("a summary that fails when read again keeps every warning", async () => {
    const s = server();
    const adapter = makeCcgS124();
    await readOnce(adapter, s);
    s.items.pop();
    let reads = 0;
    s.failing = (u) => u.includes("summary") && ++reads === 2;
    const r = await readOnce(adapter, s);
    expect([outcome(r), r.warnings.length]).toEqual([
      "httpStatus: HTTP 503 from the CCG S-124 summary page 1",
      8
    ]);
  });

  test("a summary read again with an item that does not read withdraws nothing", async () => {
    // The first summary misses B; the second lists it, but without its change time. Before: the
    // two readable lists agreed, the read was complete and B was withdrawn.
    const s = server();
    const adapter = makeCcgS124();
    await readOnce(adapter, s);
    const [b] = s.items.splice(3, 1);
    let summaries = 0;
    const f = fetchFrom(s);
    const partial = (async (input: Parameters<typeof fetch>[0]) => {
      if (String(input).includes("/object/summary") && ++summaries === 2) {
        const { info_lastModifiedDate: _, ...unread } = b!;
        s.items.push(unread as Item);
        const res = await f(input);
        s.items.pop();
        return res;
      }
      return f(input);
    }) as typeof fetch;
    const r = await adapter.read(context(partial, READ_AT));
    expect([outcome(r), r.warnings.length]).toEqual([
      "parse: a CCG S-124 summary item has no reference, change time or status",
      8
    ]);
  });

  test("a summary item without a status keeps the warning held for it", async () => {
    const s = server();
    const adapter = makeCcgS124();
    await readOnce(adapter, s);
    delete s.items[0]!.info_status;
    const r = await readOnce(adapter, s);
    expect([outcome(r), r.warnings.length]).toEqual([
      "parse: a CCG S-124 summary item has no reference, change time or status",
      8
    ]);
  });

  test("a changed dataset fetched by its reference that is another warning's, or no warning's, keeps the version read before", async () => {
    const s = server();
    resign(s);
    const adapter = makeCcgS124({ signer: TEST_MRN });
    const first = await readOnce(adapter, s);
    const [a, b] = s.items;
    const own = s.objects.get(a!.dataReference)!;
    a!.info_lastModifiedDate = "20261212T120000Z";
    s.objects.set(a!.dataReference, s.objects.get(b!.dataReference)!);
    const other = await readOnce(adapter, s);
    s.objects.set(
      a!.dataReference,
      TEST_SIGNER.object(xmlOf(own).replace(/<S124:members>[\s\S]*<\/S124:members>/, ""))
    );
    const none = await readOnce(adapter, s);
    s.objects.set(a!.dataReference, own);
    s.urls.length = 0;
    const back = await readOnce(adapter, s);
    expect([outcome(other), keys(other), outcome(none), keys(none)]).toEqual([
      `parse: CCG S-124 ${a!.info_identifier} answered with a dataset for ${b!.info_identifier}`,
      keys(first),
      `parse: CCG S-124 ${a!.info_identifier} answered with a dataset of 0 warnings`,
      keys(first)
    ]);
    // Neither was held as current: the next read fetches the item again.
    expect([outcome(back), keys(back), s.urls[1]]).toEqual([
      "complete",
      keys(first),
      `/object?dataReference=${a!.dataReference}`
    ]);
  });

  test("a dataset of two warnings is held under neither reference, by either path", async () => {
    const s = server();
    resign(s);
    const [a, b] = s.items;
    const two = xmlOf(s.objects.get(a!.dataReference)!).replace(
      "</S124:members>",
      /<S124:members>([\s\S]*)<\/S124:members>/.exec(xmlOf(s.objects.get(b!.dataReference)!))![1]! +
        "</S124:members>"
    );
    // One by one, after a complete read: the changed item keeps the version read before.
    const adapter = makeCcgS124({ signer: TEST_MRN });
    const first = await readOnce(adapter, s);
    s.objects.set(a!.dataReference, TEST_SIGNER.object(two));
    a!.info_lastModifiedDate = "20261212T120000Z";
    const one = await readOnce(adapter, s);
    // By pages, at a first read: the item is not in the datasets read.
    const paged = await readOnce(makeCcgS124({ signer: TEST_MRN, oneByOne: 0 }), s);
    expect([outcome(one), keys(one), outcome(paged)]).toEqual([
      `parse: CCG S-124 ${a!.info_identifier} answered with a dataset of 2 warnings`,
      keys(first),
      `completenessMarker: 1 CCG S-124 warnings listed in the summary were not in its datasets, first ${a!.info_identifier}`
    ]);
  });

  test("a dataset fetch that times out keeps every warning; the next read recovers", async () => {
    const s = server();
    const adapter = makeCcgS124();
    const first = await readOnce(adapter, s);
    s.items[0]!.info_lastModifiedDate = "20261212T120000Z";
    const f = fetchFrom(s);
    const hanging = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(input).includes("dataReference=")
        ? new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          })
        : f(input)) as typeof fetch;
    jest.useFakeTimers();
    let r: SourceRead;
    try {
      const pending = adapter.read(context(hanging, READ_AT));
      await jest.advanceTimersByTimeAsync(30_000);
      r = await pending;
    } finally {
      jest.useRealTimers();
    }
    const back = await readOnce(adapter, s);
    expect([outcome(r), keys(r), outcome(back), keys(back)]).toEqual([
      `timeout: CCG S-124 ${s.items[0]!.info_identifier} did not answer in 30 s`,
      keys(first),
      "complete",
      keys(first)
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
    ]).toEqual(["complete", 8, 2 * 3]);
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
    resign(s);
    s.objects.set(s.items[0]!.dataReference, TEST_SIGNER.object("<x>"));
    const r = await readOnce(makeCcgS124({ signer: TEST_MRN }), s);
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
    resign(s);
    s.objects.set(s.items[0]!.dataReference, TEST_SIGNER.object("<!DOCTYPE x><x/>"));
    const r = await readOnce(makeCcgS124({ signer: TEST_MRN }), s);
    expect(outcome(r)).toMatch(/^parse: a CCG S-124 dataset is not XML it reads: a document type/);
  });
});

describe("a dataset that does not read leaves the others read", () => {
  const spoil = (s: Server, n: number, how: "signature" | "text"): void => {
    const ref = s.items[n]!.dataReference;
    const o = s.objects.get(ref)!;
    s.objects.set(
      ref,
      how === "signature"
        ? { ...o, data: Buffer.from("<x/>").toString("base64") }
        : TEST_SIGNER.object("<x>")
    );
  };

  // [the way datasets are fetched, the ones that do not read]
  test.each([
    ["by pages", 0, [0]],
    ["by pages", 0, [3]],
    ["by pages", 0, [0, 1, 2, 3]],
    ["one by one", 40, [0]],
    ["one by one", 40, [0, 1, 2, 3]]
  ])("%s (%i), with %j unread", async (_way, oneByOne, bad) => {
    const s = server();
    resign(s);
    s.cap = 2;
    bad.forEach((n, i) => spoil(s, n, i % 2 === 0 ? "signature" : "text"));
    const good = s.items.filter((_, n) => !bad.includes(n)).map((i) => i.info_identifier);
    const adapter = makeCcgS124({ signer: TEST_MRN, oneByOne });
    const r = await readOnce(adapter, s);
    expect([outcome(r).split(":")[0], r.warnings.map((w) => summaryIdentifier(w)).sort()]).toEqual([
      "parse",
      good.sort()
    ]);
    // The ones that did not read are asked for again, and the read is then whole.
    for (const [n, o] of OBJECTS.dataResponseObject.entries()) {
      s.objects.set(s.items[n]!.dataReference, TEST_SIGNER.object(xmlOf(o)));
    }
    const next = await readOnce(adapter, s);
    expect([outcome(next), next.warnings.length]).toEqual(["complete", 8]);
  });

  test("a summary item that does not read leaves the others read, and drops nothing held", async () => {
    const s = server();
    const [bad, gone] = s.items;
    const modified = bad!.info_lastModifiedDate;
    delete (bad as Partial<Item>).info_lastModifiedDate;
    const adapter = makeCcgS124();
    const first = await readOnce(adapter, s);
    bad!.info_lastModifiedDate = modified;
    const second = await readOnce(adapter, s);
    // One held is no longer listed while an item does not read: which one that is, is not known.
    delete (bad as Partial<Item>).info_lastModifiedDate;
    s.items.splice(s.items.indexOf(gone!), 1);
    const third = await readOnce(adapter, s);
    const unread = "parse: a CCG S-124 summary item has no reference, change time or status";
    expect([first, second, third].map((r) => [outcome(r), r.warnings.length])).toEqual([
      [unread, 7],
      ["complete", 8],
      [unread, 8]
    ]);
  });

  test("a service that is down is not asked for every changed dataset", async () => {
    const s = server();
    const f = fetchFrom(s);
    let asked = 0;
    const down = (async (input: Parameters<typeof fetch>[0]) => {
      if (String(input).includes("dataReference=")) {
        asked += 1;
        throw new TypeError("fetch failed");
      }
      return f(input);
    }) as typeof fetch;
    const r = await makeCcgS124().read(context(down, READ_AT));
    expect([outcome(r).split(":")[0], asked]).toEqual(["network", 4]);
  });
});

describe("invariant 1: a dataset whose signature does not check is refused and withdraws nothing", () => {
  /** The first dataset with one byte of its text changed after it was signed. */
  function altered(s: Server): Item {
    const [item] = s.items;
    const o = s.objects.get(item!.dataReference)!;
    const xml = xmlOf(o).replace("<S124:warningNumber>", "<S124:warningNumber> ");
    s.objects.set(item!.dataReference, { ...o, data: Buffer.from(xml).toString("base64") });
    return item!;
  }

  test("a changed dataset that was altered keeps the version read before", async () => {
    const s = server();
    const adapter = makeCcgS124();
    const first = await readOnce(adapter, s);
    const item = altered(s);
    item.info_lastModifiedDate = "20261212T120000Z";
    const r = await readOnce(adapter, s);
    expect([outcome(r), keys(r)]).toEqual([
      `parse: a dataset of CCG S-124 ${item.info_identifier} has a signature that does not match it`,
      keys(first)
    ]);
  });

  test("an altered dataset in the full list leaves the first read incomplete", async () => {
    const s = server();
    altered(s);
    const r = await readOnce(makeCcgS124({ oneByOne: 0 }), s);
    expect(outcome(r)).toBe(
      "parse: a dataset of the CCG S-124 list has a signature that does not match it"
    );
  });

  test("a dataset signed by another organisation, or not signed", async () => {
    const s = server();
    const [a, b] = s.items;
    s.objects.set(a!.dataReference, TEST_SIGNER.object(xmlOf(s.objects.get(a!.dataReference)!)));
    s.objects.set(b!.dataReference, { data: s.objects.get(b!.dataReference)!.data });
    const one = async (item: Item): Promise<string> => {
      const t = server();
      t.items = [item];
      t.objects = s.objects;
      return outcome(await readOnce(makeCcgS124(), t));
    };
    expect([await one(a!), await one(b!)]).toEqual([
      `parse: a dataset of CCG S-124 ${a!.info_identifier} is signed for ${TEST_MRN}, not urn:mrn:mcp:org:mcc:ccg`,
      `parse: a dataset of CCG S-124 ${b!.info_identifier} is not signed`
    ]);
  });
});
