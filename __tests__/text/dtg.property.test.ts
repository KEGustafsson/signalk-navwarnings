import fc from "fast-check";
import { parseIso } from "../../src/foundation/time";
import { dateTimeGroupIn, type DateTimeGroup } from "../../src/text/dtg";

const pad = (n: number, width: number): string => String(n).padStart(width, "0");

/** The group in `year`, read through the ISO reader: the calendar `dateTimeGroupIn` must keep. */
function asIso(group: DateTimeGroup, year: number): number | undefined {
  return parseIso(
    `${pad(year, 4)}-${pad(group.month, 2)}-${pad(group.day, 2)}T${pad(group.hour, 2)}:${pad(group.minute, 2)}Z`
  );
}

const group = (month: number, day: number, hour: number, minute: number): DateTimeGroup => ({
  day,
  hour,
  minute,
  month,
  start: 0,
  end: 0
});

test("a date-time group in any year from 0000 to 9999 is the time the ISO reader reads", () => {
  fc.assert(
    fc.property(
      fc.oneof(fc.integer({ min: 0, max: 199 }), fc.integer({ min: 0, max: 9999 })),
      fc.integer({ min: 1, max: 12 }),
      fc.integer({ min: 1, max: 31 }),
      fc.integer({ min: 0, max: 24 }),
      fc.integer({ min: 0, max: 60 }),
      (year, month, day, hour, minute) => {
        const g = group(month, day, hour, minute);
        return dateTimeGroupIn(g, year) === asIso(g, year);
      }
    ),
    { numRuns: 3000 }
  );
});

test("29 February is a date in the leap years from 0000 to 0400 and in no other", () => {
  const wrong: string[] = [];
  for (let year = 0; year <= 400; year += 1) {
    const g = group(2, 29, 12, 0);
    if (dateTimeGroupIn(g, year) !== asIso(g, year)) {
      wrong.push(pad(year, 4));
    }
  }
  // Before the fix: the 25 leap years under 100, 0000 among them, were not dates.
  expect(wrong).toEqual([]);
});
