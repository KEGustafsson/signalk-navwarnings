import { fetchText } from "../../src/sources/bounded-fetch";

const never = new AbortController().signal;

function ctx(fetchImpl: (url: string, init: RequestInit) => Promise<Response>, signal = never) {
  return { fetch: fetchImpl as unknown as typeof fetch, signal };
}

/** A fetch that answers only by rejecting when its signal aborts. */
const hanging = (_url: string, init: RequestInit): Promise<Response> =>
  new Promise((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
  });

describe("fetchText (fetched content is untrusted)", () => {
  test("a 200 answer comes back as text", async () => {
    const result = await fetchText(
      "https://x.invalid/",
      ctx(async () => new Response("häll")),
      "x"
    );
    expect(result).toEqual({ ok: true, body: "häll" });
  });

  test("a form is POSTed url-encoded; without one the request is a plain GET", async () => {
    const seen: RequestInit[] = [];
    const record = async (_url: string, init: RequestInit): Promise<Response> => {
      seen.push(init);
      return new Response("ok");
    };
    const posted = await fetchText("https://x.invalid/", ctx(record), "x", undefined, {
      form: "YEAR=2026&TYPE=NAVAREA11&LANG=EG"
    });
    await fetchText("https://x.invalid/", ctx(record), "x");
    expect(posted).toEqual({ ok: true, body: "ok" });
    expect(seen.map((s) => [s.method, s.headers, s.body])).toEqual([
      [
        "POST",
        { "content-type": "application/x-www-form-urlencoded" },
        "YEAR=2026&TYPE=NAVAREA11&LANG=EG"
      ],
      [undefined, undefined, undefined]
    ]);
  });

  test("an answer with no body is empty text", async () => {
    const result = await fetchText(
      "https://x.invalid/",
      ctx(async () => new Response(null)),
      "x"
    );
    expect(result).toEqual({ ok: true, body: "" });
  });

  test("any status but 200 is a failure that names the status and the source", async () => {
    const results = await Promise.all(
      [503, 404, 204, 304].map((status) =>
        fetchText(
          "https://x.invalid/",
          ctx(async () => new Response(null, { status })),
          "layer"
        )
      )
    );
    expect(results.map((r) => (r.ok ? "ok" : r.failure.detail))).toEqual([
      "HTTP 503 from layer",
      "HTTP 404 from layer",
      "HTTP 204 from layer",
      "HTTP 304 from layer"
    ]);
  });

  test("a body over the limit is cut off, with or without a content-length", async () => {
    const limits = { timeoutMs: 1000, maxBytes: 10 };
    const declared = await fetchText(
      "https://x.invalid/",
      ctx(async () => new Response("x", { headers: { "content-length": "11" } })),
      "x",
      limits
    );
    const streamed = await fetchText(
      "https://x.invalid/",
      ctx(async () => new Response("01234567890")),
      "x",
      limits
    );
    const within = await fetchText(
      "https://x.invalid/",
      ctx(async () => new Response("0123456789")),
      "x",
      limits
    );
    expect([declared, streamed].map((r) => (r.ok ? "ok" : r.failure))).toEqual([
      { kind: "tooLarge", detail: "x is over 10 bytes" },
      { kind: "tooLarge", detail: "x is over 10 bytes" }
    ]);
    expect(within.ok).toBe(true);
  });

  test("a source that does not answer in time is a timeout", async () => {
    const result = await fetchText("https://x.invalid/", ctx(hanging), "x", {
      timeoutMs: 20,
      maxBytes: 10
    });
    expect(result).toEqual({
      ok: false,
      failure: { kind: "timeout", detail: "x did not answer in 0.02 s" }
    });
  });

  test("a read under way when the plugin stops is stopped, not a network failure", async () => {
    const stopper = new AbortController();
    const pending = fetchText("https://x.invalid/", ctx(hanging, stopper.signal), "x");
    stopper.abort();
    expect(await pending).toEqual({
      ok: false,
      failure: { kind: "stopped", detail: "the read of x was stopped" }
    });
    let called = false;
    const after = await fetchText(
      "https://x.invalid/",
      ctx(async () => {
        called = true;
        return new Response("");
      }, stopper.signal),
      "x"
    );
    expect(after.ok).toBe(false);
    expect(called).toBe(false);
  });

  test("a network error is a failure with its cause code", async () => {
    const dns = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    const results = await Promise.all(
      [dns, new Error("socket hang up"), "odd"].map((error) =>
        fetchText(
          "https://x.invalid/",
          ctx(async () => {
            throw error;
          }),
          "x"
        )
      )
    );
    expect(results.map((r) => (r.ok ? "ok" : r.failure))).toEqual([
      { kind: "network", detail: "x: fetch failed (ENOTFOUND)" },
      { kind: "network", detail: "x: socket hang up" },
      { kind: "network", detail: "x: odd" }
    ]);
  });
});
