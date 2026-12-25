/**
 * Characters written for a space, a hyphen, a degree sign or a minute mark, by what they stand for.
 * A grave accent after the minutes (AMSA NAVAREA X 129/26) and an acute accent (SHN Q-0172/26,
 * `35-20,680\u00b4(S)`) are minute marks too. A curly quotation mark is a second mark (`38\u00b019\u201930\u201dN`).
 * U+0092 to U+0094 are the curly marks of Windows-1252 text read as Latin-1 (CCG N-1145-2019).
 */
const AS_WRITTEN: Readonly<Record<string, string>> = {
  "\u00a0": " ",
  "\u2007": " ",
  "\u202f": " ",
  "\u2010": "-",
  "\u2011": "-",
  "\u2012": "-",
  "\u2013": "-",
  "\u2014": "-",
  "\u2212": "-",
  "\u2044": "/",
  "\u2215": "/",
  "\u00ba": "\u00b0",
  "\u02da": "\u00b0",
  "\u2019": "'",
  "\u02b9": "'",
  "`": "'",
  "\u00b4": "'",
  "\u0092": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u0093": '"',
  "\u0094": '"'
};

const NOT_PLAIN =
  /[a-z\u00a0\u2007\u202f\u2010-\u2014\u2212\u2044\u2215\u00ba\u02da\u2019\u02b9`\u00b4\u0092-\u0094\u201c\u201d]/g;

/**
 * `text` as the grammar of plan §5 reads it: the letters a to z in upper case,
 * and each look-alike of a space, a hyphen, a degree sign and a minute mark as
 * that character. Every character is replaced by one character, so an offset
 * into the result is the same offset into `text`, and a span read from the
 * result quotes the text as it was written.
 */
export function plainText(text: string): string {
  return text.replace(NOT_PLAIN, (c) =>
    c >= "a" && c <= "z" ? c.toUpperCase() : (AS_WRITTEN[c] ?? c)
  );
}
