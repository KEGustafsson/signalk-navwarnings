import { decodeHtml, slices } from "../../src/sources/html";

describe("page text", () => {
  test("character references become their characters", () => {
    expect(
      decodeHtml("V&#xE4;nern&#xD;&#xA;&quot;4&quot; &amp; &lt;b&gt; &#8220;&#304;&#x10D;&apos;")
    ).toBe('Vänern\r\n"4" & <b> “İč\'');
    expect(decodeHtml("a&nbsp;b")).toBe("a b");
  });

  test("an unknown name stays as written; a reference to no character is U+FFFD", () => {
    expect(decodeHtml("&copy; &#0; &#xD800; &#x110000;")).toBe("&copy; � � �");
  });

  test("slices end at the first closing tag and stop where one is missing", () => {
    expect(slices("<p>a</p> <p>b</p> <p>c", "<p>", "</p>").map((s) => s.inner)).toEqual(["a", "b"]);
  });
});
