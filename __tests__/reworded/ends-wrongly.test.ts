import { warningKey } from "../../src/foundation/key";
import type { SourceRead } from "../../src/foundation/model";
import {
  mapPageWarning,
  SJOFARTSVERKET_NAVTEX,
  sjofartsverketNavtex
} from "../../src/sources/sjofartsverket";
import { readIdentifier, type NavWarnIdentifier } from "../../src/text/identifier";
import { readTextEnd } from "../../src/text/warning-text";
import { context, fixture } from "../helpers/make";

/**
 * A warning leaves only on a cancellation that names it or on its own end
 * (invariant 1): texts that read as one, and are not, keep it.
 */

const DEC_6 = Date.UTC(2026, 11, 6, 12, 0);

function id(written: string): NavWarnIdentifier {
  const read = readIdentifier(written);
  if (read === undefined) {
    throw new Error(`bad identifier ${written}`);
  }
  return read;
}

const GERMAN = id("GERMAN NAV WARN 520/26");

describe("a cancellation of other warnings", () => {
  test.each([
    "THIS WARNING DOES NOT CANCEL NAV WARN 516/26.",
    "DO NOT CANCEL NAV WARN 516/26.",
    "NAV WARN 516/26 REMAINS IN FORCE. WE WILL CANCEL NAV WARN 516/26 WHEN WORK IS COMPLETED.",
    "CANCEL NAV WARN 516/26 ON 121200 UTC DEC.",
    "CANCEL NAV WARN 516/26 AT 121200 UTC DEC.",
    "CANCEL NAV WARN 516/26 WHEN WORK IS COMPLETED.",
    "CANCEL NAV WARN 516/26 IF THE BUOY IS RESTORED."
  ])("that is not now cancels nothing: %s", (text) => {
    expect(readTextEnd(text, GERMAN, DEC_6, DEC_6).cancels).toEqual([]);
  });

  test("ends its list at a number that is a distance", () => {
    expect(
      readTextEnd("CANCEL NAV WARN 516/26 AND 10/26 NM OF CABLE.", GERMAN, DEC_6, DEC_6).cancels
    ).toEqual(["GERMANNAVWARN-516-2026"]);
    expect(
      readTextEnd("CANCEL NAV WARNS 516/26, 517/26 AND 518/26.", GERMAN, DEC_6, DEC_6).cancels
    ).toEqual(["GERMANNAVWARN-516-2026", "GERMANNAVWARN-517-2026", "GERMANNAVWARN-518-2026"]);
  });

  test("by a bare number from a warning in a series of its own cancels nothing; a named authority does", () => {
    const base = { authority: "DANISH NAV WARN", series: "LOCAL", number: 20, year: 2026 };
    const key = warningKey(base);
    if (key === undefined) {
      throw new Error("bad key");
    }
    const local: NavWarnIdentifier = { ...base, key };
    expect([
      readTextEnd("Cancel nav warn 012/26.", local, DEC_6, DEC_6).cancels,
      readTextEnd("CANCEL DANISH NAV WARN 012/26.", local, DEC_6, DEC_6).cancels
    ]).toEqual([[], ["DANISHNAVWARN-12-2026"]]);
  });
});

describe("the end a text gives itself", () => {
  const end = (text: string, issued = true): string | undefined =>
    readTextEnd(text, GERMAN, issued ? DEC_6 : undefined, DEC_6).validUntil;

  test("is not taken from a time after another warning's number, nor after MAY or NOT", () => {
    expect([
      end("NAV WARN 516/26 CANCEL 101300 UTC DEC."),
      end("THE AREA MAY CANCEL 101300 UTC DEC."),
      end("DOES NOT CANCEL 101300 UTC DEC.")
    ]).toEqual([undefined, undefined, undefined]);
  });

  test("of two times written with OR, is the later", () => {
    expect(end("CANCEL THIS MSG 091100 UTC DEC OR 121200 UTC DEC.")).toBe(
      "2026-12-12T12:00:00.000Z"
    );
  });

  test("with no issue time, does not take a number after the month as a year before the warning's", () => {
    expect([
      end("CANCEL THIS MSG 091100 UTC DEC 09 DEC 0800-1400.", false),
      end("CANCEL THIS MSG 091100 UTC DEC 0800-1400.", false),
      end("CANCEL THIS MSG 091100 UTC DEC 25.", false)
    ]).toEqual([
      "2026-12-09T11:00:00.000Z",
      "2026-12-09T11:00:00.000Z",
      "2026-12-09T11:00:00.000Z"
    ]);
  });

  test("is none for a year far past the warning's: it stays until cancelled or no longer listed", () => {
    expect([
      end("CANCEL THIS MSG 091100 UTC DEC 2100-2300 UTC.", false),
      end("CANCEL THIS MSG 010000 UTC JAN 9999.")
    ]).toEqual([undefined, undefined]);
    // A year the warning can run to is used.
    expect(end("CANCEL THIS MSG 091100 UTC DEC 2027.", false)).toBe("2027-12-09T11:00:00.000Z");
  });
});

describe("a warning entered just after midnight on 1 January, numbered in the old year", () => {
  const mapped = (anchorMs: number) =>
    mapPageWarning(
      {
        dtg: "010030 UTC JAN",
        identifier: "SWEDISH NAV WARN 400/26",
        text: "BUOY UNLIT 55-31.1N 012-44.7E. CANCEL THIS MSG 051200 UTC JAN."
      },
      "THE SOUND",
      "https://example.invalid/#display-area-1",
      SJOFARTSVERKET_NAVTEX,
      anchorMs
    );

  test("is issued in the new year and ends then, not a year back", () => {
    const m = mapped(Date.UTC(2027, 0, 1, 6, 0));
    expect(typeof m === "string" ? m : [m.issued, m.validUntil]).toEqual([
      "2027-01-01T00:30:00.000Z",
      "2027-01-05T12:00:00.000Z"
    ]);
  });

  test("issued on 1 January of its own year, keeps it on that day and a year later", () => {
    const years = [Date.UTC(2026, 0, 1, 6, 0), Date.UTC(2027, 9, 13)].map((at) => {
      const m = mapped(at);
      return typeof m === "string" ? m : m.issued;
    });
    expect(years).toEqual(["2026-01-01T00:30:00.000Z", "2026-01-01T00:30:00.000Z"]);
  });
});

describe("two copies of one warning on the page", () => {
  const NAVTEX = fixture("sjofartsverket/2026-12-06/Navtex.html");
  const READ_AT = Date.UTC(2026, 11, 6, 21, 36);

  /** The page with the copies of BALTIC SEA NAV WARN 030/26 given `ends` in turn, the rest the last. */
  function page(ends: readonly string[]): string {
    let seen = 0;
    return NAVTEX.replace(
      /(BALTIC SEA NAV WARN\s+030\/26\s*<\/b>\s*<span style="white-space: pre-line">)([^<]*)/g,
      (_whole, head: string, text: string) => {
        const add = ends[Math.min(seen, ends.length - 1)] ?? "";
        seen += 1;
        return `${head}${text}${add}`;
      }
    );
  }

  async function endOf(ends: readonly string[]): Promise<string | undefined> {
    const read: SourceRead = await sjofartsverketNavtex.read(
      context((async () => new Response(page(ends))) as unknown as typeof fetch, READ_AT)
    );
    return read.warnings.find((w) => w.key === "BALTICSEANAVWARN-30-2026")?.validUntil;
  }

  test("ends at the latest of their ends, or at none when one gives none", async () => {
    const both = [" CANCEL THIS MSG 081200 UTC DEC.", " CANCEL THIS MSG 201200 UTC DEC."];
    expect([await endOf(both), await endOf([both[0] ?? "", ""])]).toEqual([
      "2026-12-20T12:00:00.000Z",
      undefined
    ]);
  });
});
