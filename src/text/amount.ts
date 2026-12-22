/**
 * Whole numbers written as words (plan §5): `WITHIN ONE MILE OF` (NGA NAVAREA XII 843/26),
 * `TWENTY FIVE MILES`. radius.ts and extent.ts read them as they read figures.
 */
const ONES: Readonly<Record<string, number>> = {
  ONE: 1,
  TWO: 2,
  THREE: 3,
  FOUR: 4,
  FIVE: 5,
  SIX: 6,
  SEVEN: 7,
  EIGHT: 8,
  NINE: 9
};
const TEENS: Readonly<Record<string, number>> = {
  TEN: 10,
  ELEVEN: 11,
  TWELVE: 12,
  THIRTEEN: 13,
  FOURTEEN: 14,
  FIFTEEN: 15,
  SIXTEEN: 16,
  SEVENTEEN: 17,
  EIGHTEEN: 18,
  NINETEEN: 19
};
const TENS: Readonly<Record<string, number>> = {
  TWENTY: 20,
  THIRTY: 30,
  FORTY: 40,
  FIFTY: 50,
  SIXTY: 60,
  SEVENTY: 70,
  EIGHTY: 80,
  NINETY: 90
};
const oneOf = (words: Readonly<Record<string, number>>): string => Object.keys(words).join("|");

/** One or two words, `FIVE`, `TWELVE`, `TWENTY FIVE`, `TWENTY-FIVE`, ended where the word does. */
export const NUMBER_WORD = String.raw`(?:(?:${oneOf(TENS)})[\s-]{1,3}(?:${oneOf(ONES)})|${oneOf(TENS)}|${oneOf(TEENS)}|${oneOf(ONES)})(?![A-Z])`;

/**
 * What may stand between `WITHIN` or `RADIUS` and the amount: `WITHIN ABOUT 0.7 MILES OF` (JCG
 * NAVAREA XI 325/21), `WITHIN A DISTANCE OF 5 NM FROM`, `RADIUS OF APPROX. 5 NM`.
 */
export const QUALIFIER = String.raw`(?:AN?\s+)?(?:DISTANCE\s+OF\s+)?(?:(?:ABOUT|APPROX(?:IMATELY|\.)?)\s+)?`;

/**
 * Any amount of a distance, also one no circle takes: `.5`, `5 TO 10`, `2 1/2`, `HALF A`, `ONE AND A
 * HALF`, `ONE HUNDRED TEN`. extent.ts names what it finds with it; nothing is drawn from it.
 */
const ANY_AMOUNT = String.raw`(?:(?:\b\d+(?:[.,]\d+)?|(?<!\d)\.\d+)(?:[ \t]{0,3}(?:TO|OR|-|/|[ \t])[ \t]{0,3}\d+(?:[.,/]\d+)?)?|\b(?:HALF|QUARTER|${NUMBER_WORD})(?:[\s-]{1,3}(?:(?:AND|POINT|HUNDRED|THOUSAND|HALF|QUARTERS?|OF|AN?)\b|${NUMBER_WORD})){0,6}(?![A-Z]))`;
const ANY_UNIT = String.raw`(?:NMI?|MN|N\.[ \t]?M\b\.?|N\.?[ \t]MILES?|NAUTICAL\s+MILES?|MILES?|CABLES?|CBLS?|METRES?|METERS?|MTRS?|MTS|M|KM|KMS|KILOMET(?:RE|ER)S?|YARDS?|YDS?|FEET|FOOT|FT)(?![A-Z])`;
/** A distance: any amount and its unit, maybe parted by a hyphen (`5-CABLE`, `450-METRE`). */
export const DISTANCE = String.raw`${ANY_AMOUNT}[ \t]*(?:-[ \t]*|\n[ \t]*)?${ANY_UNIT}`;

/** The number `written` names in one or two words, or `undefined` when it is none. */
export function wordValue(written: string): number | undefined {
  const [first = "", second, ...more] = written.split(/[\s-]+/);
  if (more.length > 0) {
    return undefined;
  }
  if (second === undefined) {
    return TENS[first] ?? TEENS[first] ?? ONES[first];
  }
  const [tens, ones] = [TENS[first], ONES[second]];
  return tens === undefined || ones === undefined ? undefined : tens + ones;
}

/** The longest text `CONTINUED` matches: `THOUSAND`, `AND` and the white space after them. */
const CONTINUED_SPAN = 24;
/**
 * A word of the same number before a number word: `ONE HUNDRED TEN`, `ONE HUNDRED AND TEN`, `ONE
 * POINT FIVE`, `TWO FIVE`. The amount is then the end of a longer one, not a number of its own.
 */
const CONTINUED = new RegExp(
  String.raw`\b(?:(?:HUNDRED|THOUSAND)(?:\s+AND)?|POINT|DECIMAL|${NUMBER_WORD})[\s-]{1,3}$`
);

/** Whether the number word at `at` ends a longer number written in words. */
export function continuesNumber(text: string, at: number): boolean {
  return (
    /[A-Z]/.test(text.charAt(at)) &&
    CONTINUED.test(text.slice(Math.max(0, at - CONTINUED_SPAN), at))
  );
}
