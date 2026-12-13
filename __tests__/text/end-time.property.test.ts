import fc from "fast-check";
import { readIdentifier } from "../../src/text/identifier";
import { readTextEnd } from "../../src/text/warning-text";

const pad = (n: number): string => String(n).padStart(2, "0");

const ENGLISH = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC"
];
/** Each month in the Spanish of DHN NAVAREA XVI where it differs from the English. */
const SPANISH: Readonly<Record<number, string>> = {
  1: "ENE",
  4: "ABR",
  8: "AGO",
  9: "SET",
  12: "DIC"
};

const OWN = readIdentifier("GERMAN NAV WARN 580/26");
if (OWN === undefined) {
  throw new Error("GERMAN NAV WARN 580/26 is not an identifier");
}
const HOUR_MS = 3_600_000;

interface EndTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly spanish: boolean;
  /** Where the zone is written: before the month, after the year, or not at all. */
  readonly zone: "before" | "after" | "none";
  readonly zoneWord: "UTC" | "Z" | "GMT";
  readonly zoneGap: "" | " ";
  readonly yearAs: "none" | "two" | "twoGlued" | "four" | "fourGlued";
  readonly lead: string;
}

const endTime: fc.Arbitrary<EndTime> = fc.record({
  year: fc.integer({ min: 2000, max: 2098 }),
  month: fc.integer({ min: 1, max: 12 }),
  day: fc.integer({ min: 1, max: 28 }),
  hour: fc.integer({ min: 0, max: 23 }),
  minute: fc.integer({ min: 0, max: 59 }),
  spanish: fc.boolean(),
  zone: fc.constantFrom("before" as const, "after" as const, "none" as const),
  zoneWord: fc.constantFrom("UTC" as const, "Z" as const, "GMT" as const),
  zoneGap: fc.constantFrom("" as const, " " as const),
  yearAs: fc.constantFrom(
    "none" as const,
    "two" as const,
    "twoGlued" as const,
    "four" as const,
    "fourGlued" as const
  ),
  lead: fc.constantFrom("CANCEL ", "CANCEL THIS MSG ", "2. CANCEL THIS MESSAGE AT ", "CANCEL ON ")
});

function yearWritten(t: EndTime): string {
  const two = pad(t.year % 100);
  const four = String(t.year);
  return { none: "", two: ` ${two}`, twoGlued: two, four: ` ${four}`, fourGlued: four }[t.yearAs];
}

/**
 * The end time as the cancellations write it: `152200 DEC 26 UTC` (Kystverket NAVAREA XIX
 * 144/26), `122059Z JAN 27` (IHM NAVAREA III 0179/26), `072200 UTC JAN27` (0178/26),
 * `282059 JAN 27` (0170/26) and `120100 UTC DIC 26` (DHN NAVAREA XVI 108/26).
 */
function format(t: EndTime): string {
  const month = (t.spanish ? SPANISH[t.month] : undefined) ?? ENGLISH[t.month - 1] ?? "";
  const group = `${pad(t.day)}${pad(t.hour)}${pad(t.minute)}`;
  // `Z` is written before the month only; after the year it would be read as a word.
  const after = t.zoneWord === "Z" ? "UTC" : t.zoneWord;
  const before = t.zone === "before" ? `${t.zoneGap}${t.zoneWord} ` : " ";
  const tail = t.zone === "after" ? ` ${after}` : "";
  return `${t.lead}${group}${before}${month}${yearWritten(t)}${tail}.`;
}

test("an end time in each written form is read back, a time with no zone at UTC-12", () => {
  fc.assert(
    fc.property(endTime, (t) => {
      const issued = Date.UTC(t.year, 0, 1);
      const written = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute);
      const late = t.zone === "none" ? 12 * HOUR_MS : 0;
      const { validUntil } = readTextEnd(format(t), OWN, issued, issued);
      return validUntil === new Date(written + late).toISOString();
    }),
    { numRuns: 3000 }
  );
});

test("an end time with no zone is never read earlier than the same time in UTC", () => {
  fc.assert(
    fc.property(endTime, (t) => {
      const issued = Date.UTC(t.year, 0, 1);
      const zoned = readTextEnd(format({ ...t, zone: "before" }), OWN, issued, issued).validUntil;
      const bare = readTextEnd(format({ ...t, zone: "none" }), OWN, issued, issued).validUntil;
      return zoned !== undefined && bare !== undefined && Date.parse(bare) >= Date.parse(zoned);
    }),
    { numRuns: 1000 }
  );
});

/**
 * Issued in the twelve hours after the written time read in UTC: the end at UTC-12 is still after
 * the issue, so it stays in the year written or the issue's year, not the next one (NAVAREA III
 * 0170/26, `282059 JAN 27`, issued at 2027-01-29T00:00Z, ends 2027-01-29T08:59Z).
 */
test("an end time with no zone takes its year with the zone applied", () => {
  fc.assert(
    fc.property(endTime, fc.integer({ min: 0, max: 12 * HOUR_MS }), (t, after) => {
      const written = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute);
      const issued = written + after;
      const { validUntil } = readTextEnd(format({ ...t, zone: "none" }), OWN, issued, issued);
      return validUntil === new Date(written + 12 * HOUR_MS).toISOString();
    }),
    { numRuns: 3000 }
  );
});
