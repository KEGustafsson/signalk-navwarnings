import {
  latestUpdateMs,
  mapPageWarning,
  SJOFARTSVERKET_NAVTEX
} from "../../src/sources/sjofartsverket";
import { fixture } from "../helpers/make";

/**
 * The year of an issue time written `DDHHMM UTC MON` is the identifier's `yy`
 * (plan §5), whatever the clock says. Two groups need an anchor (plan §2.7): one
 * of late December under a number of the new year, and one of January under a
 * number of the old year, whose end the old year would put a year ago.
 */

function mapped(
  dtg: string,
  identifier: string,
  anchorMs: number,
  end = ""
): ReturnType<typeof mapPageWarning> {
  return mapPageWarning(
    { dtg, identifier, text: `BUOY UNLIT 55-31.1N 012-44.7E${end}` },
    "THE SOUND",
    "https://example.invalid/#display-area-1",
    SJOFARTSVERKET_NAVTEX,
    anchorMs
  );
}

function issued(dtg: string, identifier: string, anchorMs: number): string | undefined {
  const w = mapped(dtg, identifier, anchorMs);
  return typeof w === "string" ? w : w.issued;
}

/** The issue time and the end of a warning whose text ends `CANCEL THIS MSG <end>`. */
function times(dtg: string, identifier: string, end: string, anchorMs: number): unknown[] {
  const w = mapped(dtg, identifier, anchorMs, `\nCANCEL THIS MSG ${end}`);
  return typeof w === "string" ? [w] : [w.issued, w.validUntil];
}

describe("the year of an issue time", () => {
  test.each([
    ["the clock right", Date.UTC(2026, 11, 6)],
    ["the clock sixteen days behind", Date.UTC(2026, 10, 20)],
    ["the clock at 1970", 0],
    ["the warning still listed a year later", Date.UTC(2027, 9, 13)]
  ])("is the identifier's, with %s", (_name, anchorMs) => {
    expect(issued("040713 UTC DEC", "POLISH NAV WARN 337/26", anchorMs)).toBe(
      "2026-12-04T07:13:00.000Z"
    );
  });

  test("31 December: numbered in the old year it is that year; in the new year, the year before", () => {
    const jan1 = Date.UTC(2027, 0, 1, 6, 0);
    expect(issued("311000 UTC DEC", "SWEDISH NAV WARN 400/26", jan1)).toBe(
      "2026-12-31T10:00:00.000Z"
    );
    expect(issued("312330 UTC DEC", "ESTONIAN NAV WARN 001/27", jan1)).toBe(
      "2026-12-31T23:30:00.000Z"
    );
    // Still on the page at the end of the new year: the group in its own year has passed.
    expect(issued("311000 UTC DEC", "SWEDISH NAV WARN 400/27", Date.UTC(2028, 0, 1, 6, 0))).toBe(
      "2027-12-31T10:00:00.000Z"
    );
  });

  test("late December: numbered in the new year it is of the year before, near the page's time only", () => {
    const jan1 = Date.UTC(2027, 0, 1, 6, 0);
    expect(times("301000 UTC DEC", "DANISH NAV WARN 002/27", "021200 UTC JAN", jan1)).toEqual([
      "2026-12-30T10:00:00.000Z",
      "2027-01-02T12:00:00.000Z"
    ]);
    // A clock 16 days or years behind does not move a warning of December to the year before.
    for (const clock of [Date.UTC(2027, 11, 14), 0]) {
      expect(issued("301000 UTC DEC", "DANISH NAV WARN 400/27", clock)).toBe(
        "2027-12-30T10:00:00.000Z"
      );
    }
  });

  test("numbered in the old year and dated in January: the end is of the new year", () => {
    const firing = ["040700 UTC JAN", "POLISH NAV WARN 350/26", "061500 UTC JAN"] as const;
    const wanted = ["2027-01-04T07:00:00.000Z", "2027-01-06T15:00:00.000Z"];
    // Before the firing, in it, and still listed after it. Read in 2026, it had ended a year ago.
    for (const at of [Date.UTC(2026, 11, 30, 7), Date.UTC(2027, 0, 5), Date.UTC(2027, 0, 7)]) {
      expect(times(...firing, at)).toEqual(wanted);
    }
    // In 2026 itself, listed or left over, it is of that year.
    for (const at of [Date.UTC(2026, 0, 5), Date.UTC(2026, 0, 7), Date.UTC(2026, 2, 1)]) {
      expect(times(...firing, at)).toEqual([
        "2026-01-04T07:00:00.000Z",
        "2026-01-06T15:00:00.000Z"
      ]);
    }
    // One with no end, or one that has not passed, keeps the identifier's year.
    expect(issued("040700 UTC JAN", "POLISH NAV WARN 350/26", Date.UTC(2027, 0, 5))).toBe(
      "2026-01-04T07:00:00.000Z"
    );
    expect(
      times("040700 UTC JAN", "POLISH NAV WARN 003/26", "011200 UTC MAR 27", Date.UTC(2027, 0, 5))
    ).toEqual(["2026-01-04T07:00:00.000Z", "2027-03-01T12:00:00.000Z"]);
  });

  test("a warning of the same year that has ended and is still listed stays ended", () => {
    expect(
      times("040713 UTC DEC", "POLISH NAV WARN 337/26", "091100 UTC DEC", Date.UTC(2026, 11, 12))
    ).toEqual(["2026-12-04T07:13:00.000Z", "2026-12-09T11:00:00.000Z"]);
  });

  test("a group that is no date in the identifier's year, nor near the anchor, gives no issue time", () => {
    // 29 February: not in 2026, nor in the years on either side of the anchor.
    expect(
      issued("290800 UTC FEB", "SWEDISH NAV WARN 050/26", Date.UTC(2026, 2, 1))
    ).toBeUndefined();
    // In 2028 it is a date, and the identifier's year decides.
    expect(issued("290800 UTC FEB", "SWEDISH NAV WARN 050/28", Date.UTC(2026, 2, 1))).toBe(
      "2028-02-29T08:00:00.000Z"
    );
  });
});

describe("the page's Latest Update time", () => {
  test("is read from the recorded page, and not from one without it or with no such date", () => {
    const page = fixture("sjofartsverket/2026-12-06/Navtex.html");
    expect(latestUpdateMs(page)).toBe(Date.UTC(2026, 11, 6, 20, 18));
    expect(latestUpdateMs(page.replace("Latest Update", "Updated"))).toBeUndefined();
    expect(latestUpdateMs(page.replace("2026-12-06 20:18", "2026-02-30 20:18"))).toBeUndefined();
    expect(latestUpdateMs(page.replace("2026-12-06 20:18", "2026-12-06 24:18"))).toBeUndefined();
  });

  test("is not read from a stamp with more figures or letters after its minutes", () => {
    // Before the fix `20:180` and `20:18xyz` were read as 20:18; the clock is the anchor for a
    // stamp not read, and the read is incomplete (sjofartsverket.test.ts).
    const page = fixture("sjofartsverket/2026-12-06/Navtex.html");
    const at = (written: string): number | undefined =>
      latestUpdateMs(page.replace("2026-12-06 20:18", written));
    const unread = ["20:180", "20:1800", "20:189", "20:18xyz", "20:18:3", "20:18 X", "20:18:301"];
    const read = ["20:18:30", "20:18 ", "20:18:30 ", "20:18\t"];
    expect([...unread, ...read].map((t) => at(`2026-12-06 ${t}`))).toEqual([
      ...unread.map(() => undefined),
      Date.UTC(2026, 11, 6, 20, 18, 30),
      Date.UTC(2026, 11, 6, 20, 18),
      Date.UTC(2026, 11, 6, 20, 18, 30),
      Date.UTC(2026, 11, 6, 20, 18)
    ]);
  });

  test("reads its seconds with the rest: an hour, minute or second out of range is no time", () => {
    // Before the fix the seconds were matched and dropped, so `20:18:99` read as 20:18 and
    // passed completeness: 8 316 of these 30 000 stamps read wrong. Hours 00-23, minutes and
    // seconds 00-59 are a time, with the seconds kept; any other is none.
    const at = (written: string): number | undefined =>
      latestUpdateMs(`Latest Update of Navigational Warnings:<br>2026-12-06 ${written}</b>`);
    const two = (n: number): string => String(n).padStart(2, "0");
    const wrong: string[] = [];
    const check = (h: number, m: number, s: number | undefined): void => {
      const written = `${two(h)}:${two(m)}${s === undefined ? "" : `:${two(s)}`}`;
      const time = h < 24 && m < 60 && (s ?? 0) < 60;
      const expected = time ? Date.UTC(2026, 11, 6, h, m, s ?? 0) : undefined;
      if (at(written) !== expected) {
        wrong.push(written);
      }
    };
    for (let a = 0; a < 100; a += 1) {
      for (let b = 0; b < 100; b += 1) {
        check(a, b, undefined);
        check(20, a, b);
        check(a, 18, b);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("keeps a year under 100 as written, and the calendar of years 0000 to 0099", () => {
    // Before the fix Date.UTC read 0050 as 1950, and refused 0000-02-29.
    const page = fixture("sjofartsverket/2026-12-06/Navtex.html");
    const at = (written: string): number | undefined =>
      latestUpdateMs(page.replace("2026-12-06 20:18", written));
    expect([
      at("0050-12-06 20:18"),
      at("0000-02-29 00:00"),
      at("0004-02-29 12:00"),
      at("0099-12-31 23:59"),
      at("0100-02-29 00:00"),
      at("0001-02-29 00:00")
    ]).toEqual([
      Date.parse("0050-12-06T20:18:00Z"),
      Date.parse("0000-02-29T00:00:00Z"),
      Date.parse("0004-02-29T12:00:00Z"),
      Date.parse("0099-12-31T23:59:00Z"),
      undefined,
      undefined
    ]);
  });
});
