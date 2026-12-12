/**
 * A small reader for the XML of a warning service (plan §2.9): elements,
 * attributes, text and CDATA, the five predefined entities and character
 * references. Fetched XML is untrusted: a document type declaration is refused,
 * so no entity is ever expanded, and the depth and the number of elements are
 * bounded. Nothing in the document is evaluated or fetched.
 */
export interface XmlElement {
  /** The qualified name as written, e.g. `S124:NavwarnPart`. */
  readonly name: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  /** The element's own text, CDATA included, child elements' text not. */
  readonly text: string;
}

export interface XmlLimits {
  readonly maxDepth: number;
  readonly maxElements: number;
}

export const XML_LIMITS: XmlLimits = { maxDepth: 64, maxElements: 200_000 };

export class XmlError extends Error {}

const PREDEFINED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'"
};

function decode(text: string, at: number): string {
  return text.replace(/&([^;&\s]{1,10});/g, (_whole, ref: string) => {
    if (Object.hasOwn(PREDEFINED, ref)) {
      return PREDEFINED[ref] ?? "";
    }
    const code = /^#x[0-9a-fA-F]{1,6}$/.test(ref)
      ? parseInt(ref.slice(2), 16)
      : /^#\d{1,7}$/.test(ref)
        ? Number(ref.slice(1))
        : NaN;
    if (
      Number.isInteger(code) &&
      code > 0 &&
      code <= 0x10ffff &&
      (code < 0xd800 || code > 0xdfff)
    ) {
      return String.fromCodePoint(code);
    }
    throw new XmlError(`unknown entity &${ref}; near offset ${at}`);
  });
}

const NAME = /^[A-Za-z_][\w.:-]*/;
const ATTR = /\s+([A-Za-z_][\w.:-]*)\s*=\s*("([^"<]*)"|'([^'<]*)')/y;

interface Open {
  readonly name: string;
  readonly attrs: Record<string, string>;
  readonly children: XmlElement[];
  readonly text: string[];
}

/** One pass over a document; each `read*` step starts at `at` on its markup. */
class Reader {
  private readonly stack: Open[] = [];
  private root: XmlElement | undefined;
  private count = 0;
  private at = 0;

  constructor(
    private readonly xml: string,
    private readonly limits: XmlLimits
  ) {}

  private fail(why: string): never {
    throw new XmlError(`${why} at offset ${this.at}`);
  }

  private top(): Open | undefined {
    return this.stack[this.stack.length - 1];
  }

  /** Text up to `end`, which only an open element may hold. */
  private text(end: number): void {
    const chunk = this.xml.slice(this.at, end);
    const top = this.top();
    if (top !== undefined) {
      top.text.push(decode(chunk, this.at));
    } else if (chunk.trim() !== "") {
      this.fail("text outside the root element");
    }
    this.at = end;
  }

  /** The offset after `close`, searched from `from`. */
  private past(close: string, from: number, what: string): number {
    const i = this.xml.indexOf(close, from);
    return i === -1 ? this.fail(`unclosed ${what}`) : i + close.length;
  }

  private done(el: XmlElement): void {
    const parent = this.top();
    if (parent === undefined) {
      this.root = el;
    } else {
      parent.children.push(el);
    }
  }

  private cdata(): void {
    const end = this.past("]]>", this.at + 9, "CDATA");
    const top = this.top() ?? this.fail("CDATA outside the root element");
    top.text.push(this.xml.slice(this.at + 9, end - 3));
    this.at = end;
  }

  private endTag(): void {
    const end = this.past(">", this.at + 2, "end tag");
    const name = this.xml.slice(this.at + 2, end - 1).trim();
    const open = this.stack.pop();
    if (open === undefined || open.name !== name) {
      this.fail(`end tag ${name} does not close ${open?.name ?? "anything"}`);
    }
    this.done({ name, attrs: open.attrs, children: open.children, text: open.text.join("") });
    this.at = end;
  }

  private attributes(from: number): { attrs: Record<string, string>; end: number } {
    const attrs: Record<string, string> = {};
    let j = from;
    for (;;) {
      ATTR.lastIndex = j;
      const m = ATTR.exec(this.xml);
      if (m === null) {
        return { attrs, end: j };
      }
      const key = m[1] ?? "";
      if (Object.hasOwn(attrs, key)) {
        this.fail(`attribute ${key} given twice`);
      }
      attrs[key] = decode(m[3] ?? m[4] ?? "", j);
      j = ATTR.lastIndex;
    }
  }

  private startTag(): void {
    const name =
      NAME.exec(this.xml.slice(this.at + 1, this.at + 257))?.[0] ?? this.fail("bad tag name");
    if (this.root !== undefined) {
      this.fail("a second root element");
    }
    this.count += 1;
    if (this.count > this.limits.maxElements) {
      this.fail(`over ${this.limits.maxElements} elements`);
    }
    if (this.stack.length >= this.limits.maxDepth) {
      this.fail(`nested deeper than ${this.limits.maxDepth}`);
    }
    const { attrs, end } = this.attributes(this.at + 1 + name.length);
    const rest = /^\s*(\/?)>/.exec(this.xml.slice(end, end + 64)) ?? this.fail(`bad tag ${name}`);
    this.at = end + rest[0].length;
    if (rest[1] === "/") {
      this.done({ name, attrs, children: [], text: "" });
    } else {
      this.stack.push({ name, attrs, children: [], text: [] });
    }
  }

  private markup(): void {
    const { xml, at } = this;
    if (xml.startsWith("<!--", at)) {
      this.at = this.past("-->", at + 4, "comment");
    } else if (xml.startsWith("<![CDATA[", at)) {
      this.cdata();
    } else if (xml.startsWith("<!", at)) {
      this.fail("a document type or declaration is not read");
    } else if (xml.startsWith("<?", at)) {
      this.at = this.past("?>", at + 2, "processing instruction");
    } else if (xml.startsWith("</", at)) {
      this.endTag();
    } else {
      this.startTag();
    }
  }

  read(): XmlElement {
    while (this.at < this.xml.length) {
      const lt = this.xml.indexOf("<", this.at);
      this.text(lt === -1 ? this.xml.length : lt);
      if (lt !== -1) {
        this.markup();
      }
    }
    const open = this.top();
    if (open !== undefined) {
      this.fail(`unclosed element ${open.name}`);
    }
    return this.root ?? this.fail("no root element");
  }
}

/** The document's root element. Throws `XmlError` for anything it does not read. */
export function parseXml(xml: string, limits: XmlLimits = XML_LIMITS): XmlElement {
  return new Reader(xml, limits).read();
}

/** The part of a qualified name after its prefix: `NavwarnPart` for `S124:NavwarnPart`. */
export function localName(name: string): string {
  return name.slice(name.indexOf(":") + 1);
}

/** The children named `local`, whatever their prefix. */
export function childrenNamed(el: XmlElement, local: string): XmlElement[] {
  return el.children.filter((c) => localName(c.name) === local);
}

/** The first element at the end of `path` of local names, or undefined. */
export function find(el: XmlElement | undefined, path: readonly string[]): XmlElement | undefined {
  let at = el;
  for (const step of path) {
    at = at === undefined ? undefined : childrenNamed(at, step)[0];
  }
  return at;
}

/** Every element below `el`, at any depth, named `local`. */
export function descendants(el: XmlElement, local: string): XmlElement[] {
  const out: XmlElement[] = [];
  const walk = (e: XmlElement): void => {
    for (const c of e.children) {
      if (localName(c.name) === local) {
        out.push(c);
      }
      walk(c);
    }
  };
  walk(el);
  return out;
}

/** The trimmed text at the end of `path`, or undefined when there is none. */
export function textAt(el: XmlElement | undefined, ...path: readonly string[]): string | undefined {
  const t = find(el, path)?.text.trim();
  return t === undefined || t === "" ? undefined : t;
}
