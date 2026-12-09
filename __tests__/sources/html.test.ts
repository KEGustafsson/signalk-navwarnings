import { decodeHtml, htmlText, slices } from "../../src/sources/html";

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

  test("an unknown name stays as written; a reference to no character is U+FFFD", () => {
    expect(decodeHtml("&nosuch; &#0; &#xD800; &#x110000;")).toBe("&nosuch; � � �");
  });

  test("slices end at the first closing tag and stop where one is missing", () => {
    expect(slices("<p>a</p> <p>b</p> <p>c", "<p>", "</p>").map((s) => s.inner)).toEqual(["a", "b"]);
  });
});
