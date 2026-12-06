import type { SourceRead } from "../../src/foundation/model";
import { HOUR_MS, MINUTE_MS } from "../../src/foundation/time";
import { safeRead, type SourceAdapter } from "../../src/sources/adapter";
import { MAX_BACKOFF_MS, nextDelay, startPolling } from "../../src/sources/poller";
import { complete, context, incompleteRead, source, T0 } from "../helpers/make";

const A = source("a");

function adapter(read: SourceAdapter["read"]): SourceAdapter {
  return { descriptor: A, read };
}

describe("safeRead (invariant 1)", () => {
  const ctx = context(fetch);

  test("an adapter that throws gives an incomplete read", async () => {
    const read = await safeRead(
      adapter(async () => {
        throw new Error("boom");
      }),
      ctx
    );
    expect(read).toMatchObject({
      outcome: "incomplete",
      sourceId: "a",
      warnings: [],
      failure: { kind: "parse", detail: "adapter error: boom" }
    });
  });

  test("an adapter that answers for another source gives an incomplete read", async () => {
    const read = await safeRead(
      adapter(async () => complete("b", T0, [])),
      ctx
    );
    expect(read).toMatchObject({
      outcome: "incomplete",
      sourceId: "a",
      failure: { detail: "the a adapter answered as b" }
    });
  });
});

describe("nextDelay (plan §10)", () => {
  const interval = 15 * MINUTE_MS;

  test("the interval, doubled per failure in a row, up to 2 h", () => {
    expect([0, 1, 2, 3, 4, 50].map((failures) => nextDelay(interval, failures, 0))).toEqual([
      interval,
      2 * interval,
      4 * interval,
      MAX_BACKOFF_MS,
      MAX_BACKOFF_MS,
      MAX_BACKOFF_MS
    ]);
  });

  test("an interval over 2 h is not shortened by a failure", () => {
    expect(nextDelay(3 * HOUR_MS, 4, 0)).toBe(3 * HOUR_MS);
  });

  test("jitter adds up to 10 %", () => {
    expect(nextDelay(interval, 0, 0.999)).toBeGreaterThan(interval * 1.09);
    expect(nextDelay(interval, 0, 0.999)).toBeLessThan(interval * 1.1);
  });
});

describe("startPolling", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  /** Lets the read under way finish. */
  const settle = async (): Promise<void> => {
    await jest.advanceTimersByTimeAsync(0);
  };

  test("reads at once, then on the interval, backing off while reads fail", async () => {
    const outcomes = ["complete", "incomplete", "incomplete", "complete"];
    const reads: SourceRead[] = [];
    let calls = 0;
    const poller = startPolling({
      adapter: adapter(async () => {
        const outcome = outcomes[calls] ?? "complete";
        calls += 1;
        return outcome === "complete" ? complete("a", T0, []) : incompleteRead("a", T0);
      }),
      intervalMs: 1000,
      onRead: (read) => reads.push(read),
      random: () => 0
    });
    await settle();
    expect(calls).toBe(1);
    await jest.advanceTimersByTimeAsync(999);
    expect(calls).toBe(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    await jest.advanceTimersByTimeAsync(2000);
    expect(calls).toBe(3);
    await jest.advanceTimersByTimeAsync(3999);
    expect(calls).toBe(3);
    await jest.advanceTimersByTimeAsync(1);
    expect(calls).toBe(4);
    await jest.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(5);
    expect(reads.map((r) => r.outcome)).toEqual([...outcomes, "complete"]);
    poller.stop();
  });

  test("stop cancels the timer", async () => {
    let calls = 0;
    const poller = startPolling({
      adapter: adapter(async () => {
        calls += 1;
        return complete("a", T0, []);
      }),
      intervalMs: 1000,
      onRead: () => undefined
    });
    await settle();
    poller.stop();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("stop aborts the read under way and its result is not delivered", async () => {
    const reads: SourceRead[] = [];
    let aborted = false;
    const poller = startPolling({
      adapter: adapter(
        (ctx) =>
          new Promise((resolve) => {
            ctx.signal.addEventListener("abort", () => {
              aborted = true;
              resolve(incompleteRead("a", T0));
            });
          })
      ),
      intervalMs: 1000,
      onRead: (read) => reads.push(read)
    });
    await settle();
    poller.stop();
    await settle();
    expect(aborted).toBe(true);
    expect(reads).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a listener that stops the poller leaves no timer behind", async () => {
    let calls = 0;
    const poller = startPolling({
      adapter: adapter(async () => {
        calls += 1;
        return complete("a", T0, []);
      }),
      intervalMs: 1000,
      onRead: () => poller.stop()
    });
    await settle();
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(1);
  });

  test("a listener that throws is reported and polling goes on", async () => {
    const errors: unknown[] = [];
    let calls = 0;
    const poller = startPolling({
      adapter: adapter(async () => {
        calls += 1;
        return complete("a", T0, []);
      }),
      intervalMs: 1000,
      onRead: () => {
        throw new Error("listener");
      },
      onError: (e) => errors.push(e),
      random: () => 0
    });
    await settle();
    await jest.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(2);
    expect(errors).toHaveLength(2);
    poller.stop();
  });
});
