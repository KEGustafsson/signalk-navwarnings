import { elements, htmlText } from "./html";

/**
 * An ASP.NET GridView page as Kystverket's report pages serve it: one `<table
 * id="GridView1">`, a heading row, a row per item, and the server's own row count in the
 * page's `__VIEWSTATE`. Read by plain search; nothing in the page is evaluated.
 */

/** One `<tr>` of the grid that is not inside a cell's own table: its opening tag and markup. */
export interface GridRow {
  readonly tag: string;
  readonly inner: string;
}

const WHITE = /^\s*$/;
const DATA_ROW = /^<tr class="A?Item">$/;
const NOT_ROWS = "the warning table holds something besides its rows";
/** The name of a `<table>`, `</table>`, `<tr>` or `</tr>` tag, at the `<` it is tested at. */
const TAG_NAME = /<\/?(?:table|tr)\b/iy;

interface Scan {
  readonly html: string;
  readonly rows: GridRow[];
  depth: number;
  /** The open row: its tag and where its markup starts. */
  row?: { readonly tag: string; readonly start: number };
  /** Where the markup after the last row starts. */
  gap: number;
}

/** One `<table>`, `</table>`, `<tr>` or `</tr>` tag at `at`: the rows when the grid closes, a
 *  reason when it cannot be read, or `undefined` to go on. */
function step(scan: Scan, tag: string, at: number): GridRow[] | string | undefined {
  const closing = tag.startsWith("</");
  // Only at depth 0, and so once for each gap: the tags of a cell's own table are not
  // measured from the last row.
  const between = (): boolean => WHITE.test(scan.html.slice(scan.gap, at));
  if (/^<\/?table\b/i.test(tag)) {
    if (closing && scan.depth === 0) {
      return scan.row === undefined && between() ? scan.rows : NOT_ROWS;
    }
    scan.depth += closing ? -1 : 1;
    return undefined;
  }
  if (scan.depth > 0) {
    return undefined;
  }
  if (!closing) {
    if (scan.row !== undefined || !between()) {
      return NOT_ROWS;
    }
    scan.row = { tag, start: at + tag.length };
    return undefined;
  }
  if (scan.row === undefined) {
    return NOT_ROWS;
  }
  scan.rows.push({ tag: scan.row.tag, inner: scan.html.slice(scan.row.start, at) });
  scan.row = undefined;
  scan.gap = at + tag.length;
  return undefined;
}

/**
 * The rows of the GridView table, read by its tags: a cell's own `<table>` (the NAVAREA page
 * puts one in each row) is passed over by depth, so only the grid's rows are taken. Anything
 * between them besides white space, a row that does not close, or a table that does not close
 * is a reason, never a shorter list.
 */
export function gridRows(html: string): GridRow[] | string {
  const id = html.indexOf('id="GridView1"');
  const from = id < 0 ? 0 : html.indexOf(">", id) + 1;
  if (id < 0 || from === 0 || html.lastIndexOf("<table", id) < 0) {
    return "the page has no warning table";
  }
  // Only the first grid is read: a second one, closed or not, would leave its rows out of the
  // read without a reason.
  if (html.indexOf('id="GridView1"', from) >= 0) {
    return "the page has more than one warning table";
  }
  const scan: Scan = { html, rows: [], depth: 0, gap: from };
  // Each `<` once, forward: a tag that does not close at a `>` ends the search, since no tag
  // after it can close either, so the rest of the page is never searched again for each one.
  for (let at = html.indexOf("<", from); at >= 0;) {
    TAG_NAME.lastIndex = at;
    if (!TAG_NAME.test(html)) {
      at = html.indexOf("<", at + 1);
      continue;
    }
    const end = html.indexOf(">", at);
    if (end < 0) {
      break;
    }
    const done = step(scan, html.slice(at, end + 1), at);
    if (done !== undefined) {
      return done;
    }
    at = html.indexOf("<", end + 1);
  }
  return "the warning table does not close";
}

/** The item rows (`Item` or `AItem`) of `rows`, wherever they stand. */
export function gridItems(rows: readonly GridRow[]): GridRow[] {
  return rows.filter((r) => DATA_ROW.test(r.tag));
}

/**
 * The number of rows the server says the grid holds: the GridView's `_!ItemCount` in the
 * page's `__VIEWSTATE`, which is base64 of ASP.NET's state format. The name is the string
 * token 0x1E with its length 0x0B; the count follows as an Int32 token (0x02 and a 7-bit
 * encoded number) or as the zero token 0x66. The bytes are searched for that name only.
 * `undefined` when the page states no such count, or states it twice.
 */
export function stateItemCount(html: string): number | undefined {
  const m = /id="__VIEWSTATE" value="([A-Za-z0-9+/=]*)"/.exec(html);
  const state = Buffer.from(m?.[1] ?? "", "base64");
  const name = Buffer.from("\x1e\x0b_!ItemCount", "latin1");
  const at = state.indexOf(name);
  if (at < 0 || state.indexOf(name, at + 1) >= 0) {
    return undefined;
  }
  const token = state[at + name.length];
  if (token === 0x66) {
    return 0;
  }
  let count = 0;
  for (let i = 0; token === 0x02 && i < 5; i++) {
    const byte = state[at + name.length + 1 + i];
    if (byte === undefined) {
      return undefined;
    }
    count += (byte & 0x7f) * 2 ** (7 * i);
    if ((byte & 0x80) === 0) {
      return count;
    }
  }
  return undefined;
}

/**
 * Why the page is not whole as a page, before its rows are read, or `undefined`: it ends with
 * `</html>`, the first row is the heading `header`, and every other row is an item row
 * (`Item` or `AItem`), so a pager or footer row is not passed over.
 */
export function gridShape(
  html: string,
  rows: readonly GridRow[],
  header: readonly string[]
): string | undefined {
  if (!/<\/html>\s*$/i.test(html)) {
    return "the page does not end with </html>";
  }
  const head = rows[0];
  const cells = head === undefined ? [] : elements(head.inner, "th").map((c) => htmlText(c.inner));
  if (head?.tag !== "<tr>" || JSON.stringify(cells) !== JSON.stringify(header)) {
    return `the table's heading is not ${header.join(", ")}`;
  }
  const other = rows.slice(1).find((r) => !DATA_ROW.test(r.tag));
  return other === undefined ? undefined : `the table has a row ${other.tag}`;
}

/**
 * The page's own count against the rows read (plan §6.1). The count is written before the
 * table, so a page cut off inside the table, or a row the reader passed over, shows here.
 */
export function gridCountCheck(html: string, read: number): string | undefined {
  const stated = stateItemCount(html);
  if (stated === undefined) {
    return "the page states no row count";
  }
  return stated === read ? undefined : `the page states ${stated} rows and ${read} were read`;
}
