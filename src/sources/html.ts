/** The names of the characters U+00A0 to U+00FF, in that order (HTML 4, Latin-1). */
const LATIN_1 = (
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr " +
  "deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest " +
  "Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml " +
  "ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig " +
  "agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml " +
  "eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml"
).split(" ");

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  sbquo: String.fromCharCode(0x201a),
  bdquo: String.fromCharCode(0x201e),
  ndash: String.fromCharCode(0x2013),
  mdash: String.fromCharCode(0x2014),
  lsquo: String.fromCharCode(0x2018),
  rsquo: String.fromCharCode(0x2019),
  ldquo: String.fromCharCode(0x201c),
  rdquo: String.fromCharCode(0x201d),
  bull: String.fromCharCode(0x2022),
  hellip: String.fromCharCode(0x2026),
  prime: String.fromCharCode(0x2032),
  Prime: String.fromCharCode(0x2033),
  ...Object.fromEntries(LATIN_1.map((name, i) => [name, String.fromCharCode(0xa0 + i)]))
};

function codePoint(value: number): string {
  return Number.isInteger(value) &&
    value > 0 &&
    value <= 0x10ffff &&
    (value < 0xd800 || value > 0xdfff)
    ? String.fromCodePoint(value)
    : String.fromCharCode(0xfffd);
}

/** Text with the character references a page uses replaced by their characters. */
export function decodeHtml(text: string): string {
  return text.replace(
    /&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z][a-zA-Z0-9]{1,7});/g,
    (whole, ref: string) => {
      if (ref.startsWith("#x") || ref.startsWith("#X")) {
        return codePoint(parseInt(ref.slice(2), 16));
      }
      if (ref.startsWith("#")) {
        return codePoint(Number(ref.slice(1)));
      }
      return Object.hasOwn(NAMED, ref) ? (NAMED[ref] ?? whole) : whole;
    }
  );
}

/**
 * `<br>`, `<br />` or one with attributes (`<br clear="all">`), as the source of a pattern. An
 * attribute that holds a `<` or `>` is not read, so a `<br` with no `>` ends at the next `<` and
 * the rest of the page is not searched again for each one.
 */
export const BR_SOURCE = String.raw`<br(?:\s[^<>]*)?\/?>`;

/** Tags that end a line of text. */
const LINE_END = new RegExp(
  String.raw`<\/(?:p|li|tr|div|table|ul|ol|h[1-6])\s*>|${BR_SOURCE}`,
  "gi"
);

const LI = /<li(?=[\s>])/gi;

/**
 * `text` with each `<li>` or `<li attributes>` as `- `, as `/<li(?:\s[^>]*)?>/gi` would give,
 * read forward once: a `<li` with no `>` after it ends the search, since none after it can
 * close either, where the pattern would search the rest of the text again for each one.
 */
function listItems(text: string): string {
  const parts: string[] = [];
  let kept = 0;
  LI.lastIndex = 0;
  for (let m = LI.exec(text); m !== null; m = LI.exec(text)) {
    const end = text.indexOf(">", m.index);
    if (end < 0) {
      break;
    }
    parts.push(text.slice(kept, m.index), "- ");
    kept = end + 1;
    LI.lastIndex = kept;
  }
  parts.push(text.slice(kept));
  return parts.join("");
}

/** What follows the `<` of a tag. After any other character the `<` is text: `DEPTH < 5 M`. */
const TAG_START = /[a-z/!?]/i;

/**
 * `text` with each tag from a `<` to the first `>` after it replaced by `by`, as
 * `text.replace(/<[a-z/!?][^>]*>/gi, by)` would give, read forward once: from a tag with no `>`
 * after it the text is kept as it is.
 */
export function withoutTags(text: string, by = ""): string {
  const parts: string[] = [];
  let kept = 0;
  for (let at = text.indexOf("<"); at >= 0; at = text.indexOf("<", Math.max(kept, at + 1))) {
    if (!TAG_START.test(text.charAt(at + 1))) {
      continue;
    }
    const end = text.indexOf(">", at);
    if (end < 0) {
      break;
    }
    parts.push(text.slice(kept, at), by);
    kept = end + 1;
  }
  parts.push(text.slice(kept));
  return parts.join("");
}

/**
 * The text of an HTML fragment as a reader sees it: white space collapsed as
 * HTML collapses it, a line break for each paragraph, list item, table row and
 * `<br>`, `- ` before a list item, a space between table cells, the other tags
 * dropped and character references decoded. Nothing is evaluated.
 */
export function htmlText(html: string): string {
  const flat = withoutTags(
    listItems(html.replace(/\s+/g, " ").replace(LINE_END, "\n")).replace(/<\/td\s*>/gi, " ")
  );
  return decodeHtml(flat)
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** One element's inner markup, found by plain search: no pattern scans the page twice. */
export interface Slice {
  readonly start: number;
  readonly inner: string;
  /** Just after the closing tag. */
  readonly end: number;
}

/**
 * Each stretch of `html` that starts with `open` and ends at the first `close`
 * after it. Elements of the same name inside it are not counted, so it suits
 * only markup that does not nest them.
 */
export function slices(html: string, open: string, close: string): Slice[] {
  const found: Slice[] = [];
  let from = 0;
  for (;;) {
    const start = html.indexOf(open, from);
    if (start < 0) {
      return found;
    }
    const stop = html.indexOf(close, start + open.length);
    if (stop < 0) {
      return found;
    }
    found.push({ start, inner: html.slice(start + open.length, stop), end: stop + close.length });
    from = stop + close.length;
  }
}

/**
 * Each `<tag>` or `<tag attributes>` element of `html` up to the first closing
 * tag after it, with the markup inside it. Like `slices`, it suits only markup
 * that does not nest the element.
 */
export function elements(html: string, tag: string): Slice[] {
  const found: Slice[] = [];
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let from = 0;
  for (;;) {
    const start = html.indexOf(open, from);
    if (start < 0) {
      return found;
    }
    const after = html.charAt(start + open.length);
    if (after !== ">" && !/\s/.test(after)) {
      from = start + open.length;
      continue;
    }
    const opened = html.indexOf(">", start);
    const stop = opened < 0 ? -1 : html.indexOf(close, opened + 1);
    if (stop < 0) {
      return found;
    }
    found.push({ start, inner: html.slice(opened + 1, stop), end: stop + close.length });
    from = stop + close.length;
  }
}
