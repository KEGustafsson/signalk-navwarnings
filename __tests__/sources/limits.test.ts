import type { Position } from "../../src/foundation/geometry";
import type { SourceAdapter } from "../../src/sources/adapter";
import { mapOne, safeRead, shown, wellFormed } from "../../src/sources/adapter";
import { READ_LIMITS } from "../../src/sources/limits";
import { complete, context, incompleteRead, key, observation, source, T0 } from "../helpers/make";

/** Plan §10: what one read may bring into the store. */

const adapter = (read: SourceAdapter["read"]): SourceAdapter => ({ descriptor: source("a"), read });
const fetchNothing = (async () => new Response("")) as typeof fetch;
const many = (count: number) => Array.from({ length: count }, (_, i) => observation(key(i + 1)));

describe("safeRead keeps a read within READ_LIMITS", () => {
  test("a complete read of more warnings than the limit is cut and incomplete, so it withdraws nothing", async () => {
    const read = await safeRead(
      adapter(async () => complete("a", T0, many(READ_LIMITS.warnings + 5))),
      context(fetchNothing)
    );
    expect([
      read.outcome,
      read.warnings.length,
      read.outcome === "incomplete" && read.failure
    ]).toEqual([
      "incomplete",
      READ_LIMITS.warnings,
      {
        kind: "tooLarge",
        detail: `5 of ${READ_LIMITS.warnings + 5} warnings left out, more than ${READ_LIMITS.warnings} in one read`
      }
    ]);
  });

  test("an incomplete read that is cut keeps its own failure first", async () => {
    const read = await safeRead(
      adapter(async () => incompleteRead("a", T0, many(READ_LIMITS.warnings + 1))),
      context(fetchNothing)
    );
    expect(read.outcome === "incomplete" && read.failure.detail).toBe(
      `HTTP 503 from test; 1 of ${READ_LIMITS.warnings + 1} warnings left out, more than ${READ_LIMITS.warnings} in one read`
    );
  });

  test("a warning past the position or shape limit keeps its text and is shown unlocated (invariant 4)", async () => {
    const line = (n: number): Position[] => Array.from({ length: n }, (_, i) => [20 + i / 1e5, 60]);
    const big = observation(key(1), {
      geometry: [
        {
          provenance: "source",
          shape: { type: "LineString", coordinates: line(READ_LIMITS.positions + 1) }
        }
      ]
    });
    const point = {
      provenance: "source",
      shape: { type: "Point", coordinates: [20, 60] }
    } as const;
    const scattered = observation(key(2), {
      geometry: Array.from({ length: READ_LIMITS.shapes + 1 }, () => point)
    });
    const fine = observation(key(3), {
      geometry: [
        {
          provenance: "source",
          shape: { type: "LineString", coordinates: line(READ_LIMITS.positions) }
        }
      ]
    });
    const read = await safeRead(
      adapter(async () => complete("a", T0, [big, scattered, fine])),
      context(fetchNothing)
    );
    expect(read.warnings.map((w) => [w.text.en, w.geometry.length, w.unlocatedReason])).toEqual([
      [
        big.text.en,
        0,
        `the source gives 1 shapes of 10001 positions, more than 500 shapes or 10000 positions are read`
      ],
      [
        scattered.text.en,
        0,
        `the source gives 501 shapes of 501 positions, more than 500 shapes or 10000 positions are read`
      ],
      [fine.text.en, 1, undefined]
    ]);
    expect(read.outcome).toBe("complete");
  });
});

describe("one item an adapter cannot map", () => {
  test("mapOne gives the reason it threw", () => {
    expect(
      mapOne(() => {
        throw new Error("boom");
      })
    ).toBe("an item could not be read: boom");
    expect(mapOne(() => 1)).toBe(1);
  });

  test("shown never runs an object's own toString", () => {
    const hostile = {
      toString() {
        throw new Error("no");
      }
    };
    expect([
      shown("x"),
      shown(5),
      shown(hostile),
      shown(null),
      shown(undefined),
      shown("\ud800a")
    ]).toEqual(["x", "5", "(object)", "(null)", "(undefined)", "�a"]);
  });

  test("wellFormed keeps surrogate pairs and replaces lone halves", () => {
    expect(wellFormed("a😀b\udc00\ud800")).toBe("a😀b��");
    expect(() => encodeURIComponent(wellFormed("\ud800"))).not.toThrow();
  });
});
