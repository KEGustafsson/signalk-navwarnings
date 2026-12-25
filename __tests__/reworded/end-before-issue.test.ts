import { mapPageWarning, sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { context, fixture } from "../helpers/make";

const READ_AT = Date.UTC(2026, 11, 6, 21, 36);
const NAVTEX = fixture("sjofartsverket/2026-12-06/Navtex.html");
const KEY = "LITHUANIANNAVWARN-94-2026";

/** LITHUANIAN NAV WARN 094/26 as the store shows it at the read, from `page`. */
async function shown(page: string) {
  const answer = (async () => new Response(page)) as typeof fetch;
  const read = await sjofartsverketNavtex.read(context(answer, READ_AT));
  const state = applyRead(emptyState(), read, sjofartsverketNavtex.descriptor);
  const w = projectAll(state, READ_AT).find((x) => x.key === KEY);
  return [w?.issued, w?.validUntil, w?.state.status];
}

describe("an end time with a written year that puts it before the issue", () => {
  // Recorded: issued "040947 UTC DEC", text "... CANCEL THIS MSG 091500 UTC DEC 26."
  test("as recorded, the warning is in force until 9 December 2026", async () => {
    expect(await shown(NAVTEX)).toEqual([
      "2026-12-04T09:47:00.000Z",
      "2026-12-09T15:00:00.000Z",
      "inForce"
    ]);
  });

  test("the year mistyped as 25 does not end the warning a year before it was issued", async () => {
    expect(NAVTEX).toContain("CANCEL THIS MSG 091500 UTC DEC 26.");
    const page = NAVTEX.replace(
      "CANCEL THIS MSG 091500 UTC DEC 26.",
      "CANCEL THIS MSG 091500 UTC DEC 25."
    );
    // Before the fix: validUntil 2025-12-09T15:00Z, state expired.
    expect((await shown(page))[2]).toBe("inForce");
  });

  test("a day number after the month is not read as the year 2009", async () => {
    const page = NAVTEX.replace(
      "CANCEL THIS MSG 091500 UTC DEC 26.",
      "CANCEL THIS MSG 091500 UTC DEC 09 DEC 0800-1400 UTC EXERCISE."
    );
    // Before the fix: validUntil 2009-12-09T15:00Z, state expired. A sentence that goes on after
    // its time may be no end at all, so none is read.
    expect(await shown(page)).toEqual(["2026-12-04T09:47:00.000Z", undefined, "inForce"]);
  });
});

describe("an end time with a written year when the issue time cannot be read", () => {
  // LITHUANIAN NAV WARN 094/26 as recorded, but issued "310800 UTC NOV", a day November
  // does not have, and read on a page updated on 10 December 2026, after the end.
  const warning = {
    identifier: "LITHUANIAN NAV WARN 094/26",
    dtg: "310800 UTC NOV",
    text:
      "SOUTH-EASTERN BALTIC\nMILITARY EXERCISES 9 DEC 0800-1400 UTC\n" +
      "IN AREA EYD-18, CENTERED IN 55-29.6N 020-51.0E.\nCANCEL THIS MSG 091500 UTC DEC 26."
  };
  const map = (anchorMs: number) =>
    mapPageWarning(warning, "SOUTH-EASTERN BALTIC", "", sjofartsverketNavtex.descriptor, anchorMs);

  test("keeps the year written: the warning ended on 9 December 2026", () => {
    const mapped = map(Date.UTC(2026, 11, 10, 6));
    expect(typeof mapped === "string" ? mapped : [mapped.issued, mapped.validUntil]).toEqual([
      undefined,
      "2026-12-09T15:00:00.000Z"
    ]);
    // Before the fix: 2027-12-09T15:00Z, the end moved a year past the page's time.
  });

  test("keeps a year under 100 as written, and 29 February of year 0000", () => {
    const ends = ["DEC 0050.", "FEB 0000.", "FEB 0001.", "DEC 26."].map((year) => {
      const text = warning.text
        .replace("DEC 26.", year)
        .replace("091500", year.startsWith("FEB") ? "291500" : "091500");
      const read = mapPageWarning(
        { ...warning, text },
        "SOUTH-EASTERN BALTIC",
        "",
        sjofartsverketNavtex.descriptor,
        Date.UTC(2026, 11, 10, 6)
      );
      return typeof read === "string" ? read : read.validUntil;
    });
    // Before the fix: 1950-12-09 for 0050, and no end for 0000-02-29.
    expect(ends).toEqual([
      "0050-12-09T15:00:00.000Z",
      "0000-02-29T15:00:00.000Z",
      undefined,
      "2026-12-09T15:00:00.000Z"
    ]);
  });

  test("an end time without a year still takes the year after the page's time", () => {
    const yearless = { ...warning, text: warning.text.replace("DEC 26.", "DEC.") };
    const mapped = mapPageWarning(
      yearless,
      "SOUTH-EASTERN BALTIC",
      "",
      sjofartsverketNavtex.descriptor,
      Date.UTC(2026, 11, 6, 20)
    );
    expect(typeof mapped === "string" ? mapped : mapped.validUntil).toBe(
      "2026-12-09T15:00:00.000Z"
    );
  });
});
