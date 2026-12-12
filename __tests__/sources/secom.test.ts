import fc from "fast-check";
import { signedData } from "../../src/sources/secom";
import { fixture } from "../helpers/make";
import { makeSigner } from "../helpers/secom-signer";

/** Plan §2.9: the SECOM signature of each S-124 dataset. */

type Obj = { data: string; exchangeMetadata: { digitalSignatureValue: Record<string, string> } };

const CCG = "urn:mrn:mcp:org:mcc:ccg";
const RECORDED = (
  JSON.parse(fixture("ccg-s124/2026-12-12/objects.json")) as { dataResponseObject: Obj[] }
).dataResponseObject;
const FIRST = RECORDED[0]!;
const reason = (o: unknown, signer = CCG): string => {
  const r = signedData(o, signer);
  return r.ok ? "ok" : r.reason;
};
const withValue = (o: Obj, value: Record<string, string>): Obj => ({
  ...o,
  exchangeMetadata: {
    ...o.exchangeMetadata,
    digitalSignatureValue: { ...o.exchangeMetadata.digitalSignatureValue, ...value }
  }
});

test("every recorded dataset checks against the Canadian Coast Guard's certificate, and gives its bytes", () => {
  const out = RECORDED.map((o) => {
    const r = signedData(o, CCG);
    return r.ok && r.bytes.equals(Buffer.from(o.data, "base64"));
  });
  expect(out).toEqual(RECORDED.map(() => true));
});

test("a dataset with any one byte changed after it was signed is refused", () => {
  const bytes = Buffer.from(FIRST.data, "base64");
  fc.assert(
    fc.property(fc.nat(bytes.length - 1), fc.integer({ min: 1, max: 255 }), (at, flip) => {
      const changed = Buffer.from(bytes);
      changed[at] = (changed[at] ?? 0) ^ flip;
      return (
        reason({ ...FIRST, data: changed.toString("base64") }) ===
        "has a signature that does not match it"
      );
    }),
    { numRuns: 100 }
  );
});

test("a signature by another key under a certificate for the right MRN is refused", () => {
  const right = makeSigner(CCG);
  const other = makeSigner(CCG);
  const o = right.object("<x/>");
  const forged = {
    ...o,
    exchangeMetadata: {
      ...o.exchangeMetadata,
      digitalSignatureValue: {
        publicCertificate: right.certificate,
        digitalSignature: other.signature(Buffer.from("<x/>"))
      }
    }
  };
  expect([reason(o), reason(forged)]).toEqual(["ok", "has a signature that does not match it"]);
});

test("what is refused before the signature is checked", () => {
  const meta = FIRST.exchangeMetadata;
  expect([
    reason(null),
    reason({ data: 1 }),
    reason({ data: FIRST.data }),
    reason({ ...FIRST, exchangeMetadata: { ...meta, digitalSignatureReference: "dsa" } }),
    reason({ ...FIRST, exchangeMetadata: { ...meta, digitalSignatureReference: undefined } }),
    reason(withValue(FIRST, { publicCertificate: "bm90IGEgY2VydGlmaWNhdGU=" })),
    reason(FIRST, "urn:mrn:mcp:org:mcc:other"),
    reason(withValue(FIRST, { digitalSignature: "30zz" })),
    reason(withValue(FIRST, { digitalSignature: "306" })),
    reason(withValue(FIRST, { digitalSignature: "00" }))
  ]).toEqual([
    "holds no data",
    "holds no data",
    "is not signed",
    "is signed by a scheme not checked: dsa",
    "is signed by a scheme not checked: undefined",
    "has no signing certificate that reads",
    "is signed for urn:mrn:mcp:org:mcc:ccg, not urn:mrn:mcp:org:mcc:other",
    "has a signature that is not hex",
    "has a signature that is not hex",
    "has a signature that does not match it"
  ]);
});
