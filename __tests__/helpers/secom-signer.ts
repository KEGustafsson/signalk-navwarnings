import { generateKeyPairSync, sign } from "crypto";

/**
 * A SECOM signer for tests: a P-384 key made at run time and a self-signed certificate
 * issued to `mrn`, built here in DER since Node parses certificates but does not issue
 * them. No key is stored in the repository.
 */

const der = (tag: number, body: Buffer): Buffer => {
  const n = body.length;
  const len =
    n < 0x80
      ? Buffer.from([n])
      : n < 0x100
        ? Buffer.from([0x81, n])
        : Buffer.from([0x82, n >> 8, n & 0xff]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
};
const seq = (...parts: Buffer[]): Buffer => der(0x30, Buffer.concat(parts));
const set = (...parts: Buffer[]): Buffer => der(0x31, Buffer.concat(parts));
const utf8 = (s: string): Buffer => der(0x0c, Buffer.from(s, "utf8"));
const utc = (s: string): Buffer => der(0x17, Buffer.from(s, "ascii"));

function oid(dotted: string): Buffer {
  const [a = 0, b = 0, ...rest] = dotted.split(".").map(Number);
  const bytes = [a * 40 + b];
  for (const n of rest) {
    const groups = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) {
      groups.unshift((v & 0x7f) | 0x80);
    }
    bytes.push(...groups);
  }
  return der(0x06, Buffer.from(bytes));
}

const ECDSA_SHA384 = seq(oid("1.2.840.10045.4.3.3"));
const name = (cn: string, mrn: string): Buffer =>
  seq(set(seq(oid("2.5.4.3"), utf8(cn))), set(seq(oid("0.9.2342.19200300.100.1.1"), utf8(mrn))));

export interface TestSigner {
  /** The certificate, base64 DER, as SECOM's `publicCertificate`. */
  readonly certificate: string;
  /** The signature of `bytes`, hex DER, as SECOM's `digitalSignature`. */
  signature(bytes: Buffer): string;
  /** A SECOM data object holding `xml`, signed. */
  object(xml: string): { data: string; exchangeMetadata: Record<string, unknown> };
}

export function makeSigner(mrn: string): TestSigner {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
  const subject = name("Test signer", mrn);
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([1])),
    ECDSA_SHA384,
    subject,
    seq(utc("250101000000Z"), utc("491231235959Z")),
    subject,
    publicKey.export({ type: "spki", format: "der" })
  );
  const tbsSignature = sign("sha384", tbs, privateKey);
  const cert = seq(tbs, ECDSA_SHA384, der(0x03, Buffer.concat([Buffer.from([0]), tbsSignature])));
  const signature = (bytes: Buffer): string => sign("sha384", bytes, privateKey).toString("hex");
  const certificate = cert.toString("base64");
  return {
    certificate,
    signature,
    object(xml) {
      const bytes = Buffer.from(xml, "utf8");
      return {
        data: bytes.toString("base64"),
        exchangeMetadata: {
          dataProtection: false,
          protectionScheme: "SECOM",
          digitalSignatureReference: "ecdsa-384-sha2",
          digitalSignatureValue: {
            publicRootCertificateThumbprint: "",
            publicCertificate: certificate,
            digitalSignature: signature(bytes)
          },
          compressionFlag: false
        }
      };
    }
  };
}
