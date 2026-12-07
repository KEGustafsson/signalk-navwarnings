const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: String.fromCharCode(0xa0),
  deg: String.fromCharCode(0xb0),
  ndash: String.fromCharCode(0x2013),
  mdash: String.fromCharCode(0x2014),
  aelig: String.fromCharCode(0xe6),
  AElig: String.fromCharCode(0xc6),
  oslash: String.fromCharCode(0xf8),
  Oslash: String.fromCharCode(0xd8),
  aring: String.fromCharCode(0xe5),
  Aring: String.fromCharCode(0xc5),
  auml: String.fromCharCode(0xe4),
  Auml: String.fromCharCode(0xc4),
  ouml: String.fromCharCode(0xf6),
  Ouml: String.fromCharCode(0xd6)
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
  return text.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,6});/g, (whole, ref: string) => {
    if (ref.startsWith("#x") || ref.startsWith("#X")) {
      return codePoint(parseInt(ref.slice(2), 16));
    }
    if (ref.startsWith("#")) {
      return codePoint(Number(ref.slice(1)));
    }
    return NAMED[ref] ?? whole;
  });
}

/** Tags that end a line of text. */
const LINE_END = /<\/(?:p|li|tr|div|table|ul|ol|h[1-6])\s*>|<br\s*\/?>/gi;

/**
 * The text of an HTML fragment as a reader sees it: white space collapsed as
 * HTML collapses it, a line break for each paragraph, list item, table row and
 * `<br>`, `- ` before a list item, a space between table cells, the other tags
 * dropped and character references decoded. Nothing is evaluated.
 */
export function htmlText(html: string): string {
  const flat = html
    .replace(/\s+/g, " ")
    .replace(LINE_END, "\n")
    .replace(/<li(?:\s[^>]*)?>/gi, "- ")
    .replace(/<\/td\s*>/gi, " ")
    .replace(/<[^>]*>/g, "");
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
