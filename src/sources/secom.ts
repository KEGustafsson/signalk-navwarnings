import { X509Certificate, verify } from "crypto";
import { isObject } from "./geojson";

/**
 * The SECOM signature of one data object (IEC 63173-2, SECOM 1.0.0 `exchangeMetadata`), as
 * the Canadian Coast Guard's S-124 trial sends it (plan §2.9): the signature, in hex DER,
 * is over the decoded bytes of `data`, with the signing certificate attached.
 *
 * The check refuses an object that is not signed, whose signature does not match its
 * bytes, or whose certificate names another signer than the one expected. It does not
 * check the certificate's chain to the MCP root (§13) or its validity dates: the trial
 * signs with a certificate that expired on 2026-05-05.
 */
export type Signed =
  { readonly ok: true; readonly bytes: Buffer } | { readonly ok: false; readonly reason: string };

/** The schemes checked, by SECOM's `digitalSignatureReference`. */
const HASHES: Readonly<Record<string, string>> = { "ecdsa-384-sha2": "sha384" };

const HEX = /^(?:[0-9A-Fa-f]{2})+$/;

/** The `UID` of a certificate's subject: the MCP MRN of the organisation it was issued to. */
function uidOf(cert: X509Certificate): string | undefined {
  const line = cert.subject.split("\n").find((l) => l.startsWith("UID="));
  return line?.slice("UID=".length);
}

function certificate(base64: string): X509Certificate | undefined {
  try {
    return new X509Certificate(Buffer.from(base64, "base64"));
  } catch {
    return undefined;
  }
}

/** What `exchangeMetadata` gives to check a signature with, or the reason it gives none. */
type Signature =
  { readonly hash: string; readonly cert: X509Certificate; readonly signature: Buffer } | string;

function signatureOf(meta: unknown, signer: string): Signature {
  const value = isObject(meta) ? meta.digitalSignatureValue : undefined;
  if (!isObject(meta) || !isObject(value) || typeof value.digitalSignature !== "string") {
    return "is not signed";
  }
  const scheme = meta.digitalSignatureReference;
  const hash = typeof scheme === "string" ? HASHES[scheme] : undefined;
  if (hash === undefined) {
    return `is signed by a scheme not checked: ${String(scheme)}`;
  }
  const cert =
    typeof value.publicCertificate === "string" ? certificate(value.publicCertificate) : undefined;
  if (cert === undefined) {
    return "has no signing certificate that reads";
  }
  const uid = uidOf(cert);
  if (uid !== signer) {
    return `is signed for ${uid ?? "no MRN"}, not ${signer}`;
  }
  if (!HEX.test(value.digitalSignature)) {
    return "has a signature that is not hex";
  }
  return { hash, cert, signature: Buffer.from(value.digitalSignature, "hex") };
}

/**
 * Returns a data object's decoded bytes when its signature checks, or the reason it does
 * not. `signer` is the MRN the certificate must be issued to.
 */
export function signedData(object: unknown, signer: string): Signed {
  if (!isObject(object) || typeof object.data !== "string") {
    return { ok: false, reason: "holds no data" };
  }
  const sig = signatureOf(object.exchangeMetadata, signer);
  if (typeof sig === "string") {
    return { ok: false, reason: sig };
  }
  const bytes = Buffer.from(object.data, "base64");
  let matches: boolean;
  try {
    matches = verify(sig.hash, bytes, sig.cert.publicKey, sig.signature);
  } catch {
    matches = false;
  }
  return matches
    ? { ok: true, bytes }
    : { ok: false, reason: "has a signature that does not match it" };
}
