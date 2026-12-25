import fc from "fast-check";
import { decodeHtml, htmlText, slices } from "../../src/sources/html";
import { growth } from "../helpers/growth";

/** `htmlText` written with patterns: what reading its tags forward once must give. */
function htmlTextByPatterns(html: string): string {
  const flat = html
    .replace(/\s+/g, " ")
    .replace(/<\/(?:p|li|tr|div|table|ul|ol|h[1-6])\s*>|<br(?:\s[^<>]*)?\/?>/gi, "\n")
    .replace(/<li(?:\s[^>]*)?>/gi, "- ")
    .replace(/<\/td\s*>/gi, " ")
    .replace(/<[a-z/!?][^>]*>/gi, "");
  return decodeHtml(flat)
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

describe("page text", () => {
  test("character references become their characters", () => {
    expect(
      decodeHtml("V&#xE4;nern&#xD;&#xA;&quot;4&quot; &amp; &lt;b&gt; &#8220;&#304;&#x10D;&apos;")
    ).toBe('Vänern\r\n"4" & <b> “İč\'');
    expect(decodeHtml("a&nbsp;b")).toBe("a b");
  });

  test("Nordic letters, degree signs and dashes by name", () => {
    expect(
      decodeHtml("Hulleb&aelig;k &AElig;r&oslash; &Oslash; &aring;&Aring; &auml;&Auml;&ouml;&Ouml;")
    ).toBe("Hullebæk Ærø Ø åÅ äÄöÖ");
    expect(decodeHtml("55&deg; 01'N &ndash; &mdash;")).toBe("55° 01'N – —");
    // The Croatian quotation marks, low then high: HHI 182/2026 of 2026-06-18.
    expect(decodeHtml("&bdquo;PLOVPUT SPLIT&ldquo; &sbquo;x&lsquo;")).toBe("„PLOVPUT SPLIT“ ‚x‘");
  });

  test("HTML as text: words and line breaks kept, markup dropped", () => {
    expect(
      htmlText(
        "<p>In connection with firing,\n   an area:</p>\n<ul>\n<li>55&deg; 01'N - 014&deg; 55'E.</li>\n</ul>\n<p></p>\n<p>Two areas.</p>"
      )
    ).toBe("In connection with firing, an area:\n- 55° 01'N - 014° 55'E.\n\nTwo areas.");
    expect(htmlText("The light post\n   \nin pos.\n\n55° 40.6'N        \n is unlit.<br>")).toBe(
      "The light post in pos. 55° 40.6'N is unlit."
    );
    expect(htmlText("<table><tr><td>a</td><td>b</td></tr></table>x<br/>y")).toBe("a b\n\nx\ny");
  });

  test("a `<` that starts no tag is text, and the text after it is kept", () => {
    // `<` to the next `>` was dropped as one tag, and the position with it.
    expect(htmlText("<p>DEPTH < 5 M AT 60-10N 005-10E</p><p>WIDE BERTH</p>")).toBe(
      "DEPTH < 5 M AT 60-10N 005-10E\nWIDE BERTH"
    );
    expect(htmlText("<p>HEIGHT <12 M, <b>10 > 5</b></p>")).toBe("HEIGHT <12 M, 10 > 5");
  });

  test("a line break with attributes ends its line", () => {
    expect(htmlText('60-10.0N 005-00.0E<br clear="all">61-00.0N 005-00.0E<br class="x" />B')).toBe(
      "60-10.0N 005-00.0E\n61-00.0N 005-00.0E\nB"
    );
  });

  test("an unknown name stays as written; a reference to no character is U+FFFD", () => {
    expect(decodeHtml("&nosuch; &#0; &#xD800; &#x110000;")).toBe("&nosuch; � � �");
  });

  test("slices end at the first closing tag and stop where one is missing", () => {
    expect(slices("<p>a</p> <p>b</p> <p>c", "<p>", "</p>").map((s) => s.inner)).toEqual(["a", "b"]);
  });

  test("tags are dropped as the patterns dropped them, for any text", () => {
    const piece = fc.constantFrom(
      "<",
      ">",
      "<li",
      "<LI",
      "<li>",
      "<li class=x>",
      "<lix>",
      "</li>",
      "<td>",
      "</td>",
      "</TD >",
      "<br>",
      "<br/>",
      "<br class=x>",
      "<br ",
      "< ",
      "<5",
      "<!-- c -->",
      "<p>",
      "</p>",
      "<b",
      "a",
      "x y",
      " ",
      "\n",
      "\t",
      "&amp;",
      "&lt;li&gt;",
      "İ"
    );
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 40 }), (pieces) => {
        const html = pieces.join("");
        return htmlText(html) === htmlTextByPatterns(html);
      }),
      { numRuns: 3000 }
    );
  });

  test("a run of tags that never close is read in time linear in its length", async () => {
    // Before the fix each `<` or `<li ` with no `>` after it searched the rest of the text again.
    for (const unit of ["<", "<li ", "<br ", "< ", "<b"]) {
      const texts = new Map([5_000, 20_000].map((n) => [n, `a${unit.repeat(n)}b`]));
      expect(htmlText(texts.get(5_000) ?? "")).toBe(htmlTextByPatterns(texts.get(5_000) ?? ""));
      const g = await growth(async (n) => htmlText(texts.get(n) ?? ""), 5_000, 20_000);
      expect([unit, g < 8]).toEqual([unit, true]);
    }
  });
});
