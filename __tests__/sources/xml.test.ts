import fc from "fast-check";
import {
  descendants,
  find,
  parseXml,
  textAt,
  XmlError,
  type XmlElement
} from "../../src/sources/xml";

/** Plan §2.9: the XML reader for fetched S-124 datasets. */

test("elements, attributes, text, CDATA, references, comments and instructions are read", () => {
  const root = parseXml(
    '<?xml version="1.0"?><!-- c --><a:Root x="1" y=\'two &amp; &#x33;\'>' +
      "<b>one &lt;2&gt; &quot;&apos; &#233;</b><b/><c><![CDATA[<raw> & ]]>tail</c><?pi?></a:Root>"
  );
  expect([
    root.name,
    root.attrs,
    root.children.map((c) => c.name),
    textAt(root, "b"),
    find(root, ["c"])?.text,
    descendants(root, "b").length
  ]).toEqual([
    "a:Root",
    { x: "1", y: "two & 3" },
    ["b", "b", "c"],
    "one <2> \"' é",
    "<raw> & tail",
    2
  ]);
});

test("a document type, an unknown entity or broken markup is refused, never expanded", () => {
  const bad = [
    '<!DOCTYPE r [<!ENTITY a "aaaa">]><r>&a;</r>',
    "<r>&nbsp;</r>",
    "<r><a></b></r>",
    "<r>",
    "text<r/>",
    "<r/><r/>",
    '<r a="1" a="2"/>',
    "<r><![CDATA[x</r>",
    "<r a=1/>",
    ""
  ];
  expect(
    bad.map((xml) => {
      try {
        parseXml(xml);
        return "read";
      } catch (e) {
        return e instanceof XmlError ? "refused" : String(e);
      }
    })
  ).toEqual(bad.map(() => "refused"));
});

test("depth and element count are bounded", () => {
  const deep = "<a>".repeat(70) + "</a>".repeat(70);
  const wide = `<r>${"<e/>".repeat(50)}</r>`;
  expect(() => parseXml(deep)).toThrow("nested deeper than 64");
  expect(() => parseXml(wide, { maxDepth: 64, maxElements: 20 })).toThrow("over 20 elements");
  expect(parseXml(wide).children).toHaveLength(50);
});

const nameArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{0,5}(:[A-Za-z][A-Za-z0-9]{0,5})?$/);
const textArb = fc.string({ maxLength: 12 });

function treeAt(depth: number): fc.Arbitrary<XmlElement> {
  return fc.record({
    name: nameArb,
    attrs: fc.dictionary(fc.stringMatching(/^[a-z]{1,4}$/), textArb, { maxKeys: 3 }),
    children: depth === 0 ? fc.constant([]) : fc.array(treeAt(depth - 1), { maxLength: 3 }),
    text: textArb
  });
}
const tree = treeAt(3);

function escape(s: string, quote = false): string {
  const text = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return quote ? text.replace(/"/g, "&quot;") : text;
}

function write(el: XmlElement): string {
  const attrs = Object.entries(el.attrs)
    .map(([k, v]) => ` ${k}="${escape(v, true)}"`)
    .join("");
  return `<${el.name}${attrs}>${escape(el.text)}${el.children.map(write).join("")}</${el.name}>`;
}

test("any tree written as XML reads back as the same tree", () => {
  const wrong: string[] = [];
  fc.assert(
    fc.property(tree, (t) => {
      const back = parseXml(write(t));
      if (JSON.stringify(back) !== JSON.stringify(t)) {
        wrong.push(write(t));
      }
    }),
    { numRuns: 300 }
  );
  expect(wrong.slice(0, 3)).toEqual([]);
});
