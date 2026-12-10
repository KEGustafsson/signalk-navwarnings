import { mapMessage } from "../../src/sources/niord";
import { htmlText } from "../../src/sources/html";
import { fixture } from "../helpers/make";

const READ_AT = Date.UTC(2026, 11, 9, 18, 47);
type Message = Record<string, unknown> & {
  shortId?: string;
  parts: { descs: Record<string, unknown>[] }[];
};

// The `details` of NW-474-26 as niord.dma.dk sent it on 2026-12-09 18:47 UTC.
const DETAILS =
  "The bridge\n&raquo;Kong Frederik IX's Bro&laquo;\nin pos.\n\n" +
  "54° 45.5'N - 011° 52.0'E        \n    is closed for passage that requires opening of the bridge.";

test("Niord's &raquo; and &laquo; are decoded like its other character references", () => {
  // Before the fix: "The bridge &raquo;Kong Frederik IX's Bro&laquo; in pos. ..."
  expect(htmlText(DETAILS)).toBe(
    "The bridge »Kong Frederik IX's Bro« in pos. 54° 45.5'N - 011° 52.0'E is closed for " +
      "passage that requires opening of the bridge."
  );
});

test("a recorded message with those details keeps no markup in its text", () => {
  const messages = JSON.parse(fixture("niord/2026-12-07/messages.json")) as Message[];
  const message = messages.find((m) => m.shortId === "NW-473-26");
  const desc = message?.parts[0]?.descs[0];
  if (message === undefined || desc === undefined) {
    throw new Error("NW-473-26 is not in the fixture");
  }
  desc.details = DETAILS;
  const mapped = mapMessage(message, READ_AT);
  if (mapped === null || typeof mapped === "string" || mapped.text.en === undefined) {
    throw new Error(`NW-473-26 was not mapped: ${String(mapped)}`);
  }
  // Before the fix: the text holds "&raquo;Kong Frederik IX's Bro&laquo;".
  expect(mapped.text.en).toContain("»Kong Frederik IX's Bro«");
  expect(mapped.text.en).not.toMatch(/&[a-z]+;/);
});
