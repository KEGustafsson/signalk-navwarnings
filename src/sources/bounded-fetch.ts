import type { ReadFailure } from "../foundation/model";
import type { ReadContext } from "./adapter";

export interface FetchLimits {
  readonly timeoutMs: number;
  /** A longer body is cut off and the read fails (plan §10). */
  readonly maxBytes: number;
}

/** Plan §10: a read over 5 MB counts as incomplete. */
export const DEFAULT_LIMITS: FetchLimits = { timeoutMs: 30_000, maxBytes: 5 * 1024 * 1024 };

export type FetchResult =
  | { readonly ok: true; readonly body: string }
  | { readonly ok: false; readonly failure: ReadFailure };

/** An HTML form posted as `application/x-www-form-urlencoded`, as a service's own page posts it. */
export interface FormPost {
  /** The encoded form, `YEAR=2026&TYPE=NAVAREA11&LANG=EG`. */
  readonly form: string;
}

/**
 * GETs `url` as text within `limits`, or POSTs `post.form` to it. Never rejects:
 * every way a fetch can go wrong comes back as a `ReadFailure` that names `label`.
 */
export async function fetchText(
  url: string,
  ctx: Pick<ReadContext, "fetch" | "signal">,
  label: string,
  limits: FetchLimits = DEFAULT_LIMITS,
  post?: FormPost
): Promise<FetchResult> {
  if (ctx.signal.aborted) {
    return failed("stopped", `the read of ${label} was stopped`);
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, limits.timeoutMs);
  const onStop = (): void => controller.abort();
  ctx.signal.addEventListener("abort", onStop, { once: true });
  try {
    const response = await ctx.fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      ...(post === undefined
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: post.form
          })
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return failed("httpStatus", `HTTP ${response.status} from ${label}`);
    }
    const body = await readCapped(response, limits.maxBytes);
    return body === undefined
      ? failed("tooLarge", `${label} is over ${limits.maxBytes} bytes`)
      : { ok: true, body };
  } catch (error) {
    if (timedOut) {
      return failed("timeout", `${label} did not answer in ${limits.timeoutMs / 1000} s`);
    }
    if (ctx.signal.aborted) {
      return failed("stopped", `the read of ${label} was stopped`);
    }
    return failed("network", `${label}: ${describe(error)}`);
  } finally {
    clearTimeout(timer);
    ctx.signal.removeEventListener("abort", onStop);
  }
}

function failed(kind: ReadFailure["kind"], detail: string): FetchResult {
  return { ok: false, failure: { kind, detail } };
}

/** The body as UTF-8, or `undefined` once it passes `maxBytes`. */
async function readCapped(response: Response, maxBytes: number): Promise<string | undefined> {
  if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  if (response.body === null) {
    return "";
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const cause = (error as { cause?: { code?: unknown } }).cause;
  return typeof cause?.code === "string" ? `${error.message} (${cause.code})` : error.message;
}
