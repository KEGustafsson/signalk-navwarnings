/** The text a published resource carries (plan §7.1, §10). */

/**
 * Characters of each language of the text that every resource of a warning
 * carries, so that one warning's resources stay within about
 * `WARNING_TEXT_BUDGET` characters of text (plan §10). Never fewer than
 * `MIN_TEXT`: every resource shows the start of the text.
 */
export const WARNING_TEXT_BUDGET = 400_000;
export const MAX_TEXT = 20_000;
export const MIN_TEXT = 2_000;

export function textLimit(resources: number): number {
  return Math.max(MIN_TEXT, Math.min(MAX_TEXT, Math.floor(WARNING_TEXT_BUDGET / resources)));
}

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;"
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/** Paragraphs of lines. */
export type Paragraphs = readonly (readonly string[])[];

export function asPlainText(paragraphs: Paragraphs): string {
  return paragraphs.map((lines) => lines.join("\n")).join("\n\n");
}

export function asHtml(paragraphs: Paragraphs): string {
  return paragraphs.map((lines) => `<p>${lines.map(escapeHtml).join("<br>")}</p>`).join("");
}

/** English first, then the other languages in order. */
export function texts(text: Readonly<Record<string, string>>): string[] {
  const langs = Object.keys(text).sort();
  const ordered = langs.includes("en") ? ["en", ...langs.filter((l) => l !== "en")] : langs;
  return ordered.flatMap((lang) => {
    const t = text[lang];
    return t === undefined ? [] : [t];
  });
}

/** The text, each language cut to `limit` characters; `cut` when one is. */
export function cutText(
  text: Readonly<Record<string, string>>,
  limit: number
): { text: Record<string, string>; cut: boolean } {
  let cut = false;
  const out: Record<string, string> = {};
  for (const [lang, t] of Object.entries(text)) {
    cut ||= t.length > limit;
    out[lang] = t.length > limit ? `${t.slice(0, limit)}...` : t;
  }
  return { text: out, cut };
}
