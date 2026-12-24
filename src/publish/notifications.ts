import { NOT_A_SUBSTITUTE } from "../foundation/ids";
import type { WarningKey } from "../foundation/key";
import type { NavWarning } from "../foundation/model";
import { parseIso } from "../foundation/time";
import type { Notice, NoticeState, Vessel } from "./relevance";

/** Invariant 8: the plugin's own path, never `notifications.grounding` or another plugin's. */
export const NOTIFICATION_ROOT = "notifications.navigation.navWarnings";

/**
 * What a raised notice's message ends with: a client may show the notification and nothing else
 * of the warning (invariant 6). The whole notice is in `data.notice`.
 */
export const UNOFFICIAL = "Unofficial copy: keep NAVTEX and VHF.";

/** Who issued the warning and which sources report it, and the notice (invariant 6). */
export interface NotificationData {
  readonly notice: string;
  readonly key: string;
  readonly authority: string;
  readonly identifier: string;
  readonly sources: readonly { readonly sourceId: string; readonly attribution: string }[];
}

export interface NotificationValue {
  readonly state: NoticeState | "normal";
  readonly method: readonly ("visual" | "sound")[];
  readonly message: string;
  readonly data?: NotificationData;
}

export interface PathValue {
  readonly path: string;
  readonly value: NotificationValue;
}

/**
 * Lines that open a message and say nothing of the warning: the safety call, the sender, and the
 * time sent (`SECURITE`, `FM JRCC AUSTRALIA 170230Z DEC 26`, `301327Z JUN 26`).
 */
const PREAMBLE = /^(?:SECURITE\b.{0,20}|FM\b.*|\d{6} ?(?:Z|UTC)? [A-Z]{3} \d{2,4}\.?)$/i;

/** Letters and digits alone, to tell a line that only repeats the identifier. */
const bare = (text: string): string => text.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** The first line that says something of the warning, or the first line when none does. */
function firstLine(warning: NavWarning): string {
  const text = warning.text.en ?? Object.values(warning.text)[0] ?? "";
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const own = bare(warning.identifier);
  return lines.find((line) => !PREAMBLE.test(line) && bare(line) !== own) ?? lines[0] ?? "";
}

function title(warning: NavWarning | undefined, key: WarningKey): string {
  if (warning === undefined) {
    return key;
  }
  const line = firstLine(warning);
  return line === "" ? warning.identifier : `${warning.identifier}: ${line}`;
}

/** `text` ended as a sentence, with one full stop. */
function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function dataOf(key: WarningKey, warning: NavWarning): NotificationData {
  return {
    notice: NOT_A_SUBSTITUTE,
    key,
    authority: warning.authority,
    identifier: warning.identifier,
    // By source id: the order of the reports changes when a source stops listing the
    // warning, and that alone is no reason to send, and sound, an alert again.
    sources: warning.reports
      .map((r) => ({ sourceId: r.sourceId, attribution: r.attribution }))
      .sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0))
  };
}

/** The notification of a notice. One for a warning that starts after `nowMs` is an `alert`, which
 *  does not sound, and says from when. */
function raise(warning: NavWarning, notice: Notice, nowMs: number): NotificationValue {
  const { key, validFrom } = warning;
  const later = validFrom !== undefined && (parseIso(validFrom) ?? 0) > nowMs;
  const state = later ? "alert" : notice.state;
  const from = later ? `, from ${validFrom.slice(0, 16).replace("T", " ")} UTC` : "";
  return {
    state,
    method: state === "warn" ? ["visual", "sound"] : ["visual"],
    message: `Navigational warning ${notice.reason}${from}. ${sentence(title(warning, key))} ${UNOFFICIAL}`,
    data: dataOf(key, warning)
  };
}

/** Why a warning has no notification any more. */
function whyEnded(warning: NavWarning | undefined): string {
  if (warning === undefined) {
    // It is not listed when its sources are switched off (plan §6.5), and may well be in force.
    return "no longer shown: no source that is read reports it";
  }
  return warning.state.status === "inForce"
    ? "no longer near the boat or its route"
    : "no longer in force";
}

/** The `normal` that ends a notification, with the data last sent. */
function ended(before: NotificationValue, why: string, what: string): NotificationValue {
  const message = `Navigational warning ${why}. ${what}`;
  return { ...before, state: "normal", method: [], message };
}

/** Whether `a` and `b` say the same: their state, text and sources. */
function same(a: NotificationValue, b: NotificationValue): boolean {
  return (
    a.state === b.state &&
    a.message === b.message &&
    JSON.stringify(a.data?.sources) === JSON.stringify(b.data?.sources)
  );
}

/** What a warning shows: its notice, for the margins of the next evaluation, and the value sent. */
interface Shown {
  readonly notice: Notice;
  readonly value: NotificationValue;
}

/**
 * Turns the notices of each evaluation into notifications (plan §7.2). What is new, says something
 * else or has ended is handed to `deliver`, which sees that it arrives.
 */
export class Notifier {
  private readonly shown = new Map<WarningKey, Shown>();
  /** The boat as last known. The plugin keeps it while it is stopped. */
  last: Vessel | undefined;

  constructor(private readonly deliver: (values: readonly PathValue[]) => void) {}

  /** What each warning shows: the `previous` of the next evaluation. */
  notices(): Map<WarningKey, Notice> {
    return new Map([...this.shown].map(([key, { notice }]) => [key, notice]));
  }

  /** `notices` are what `warnings`, all that are listed, give the boat at `nowMs`. */
  update(
    notices: ReadonlyMap<WarningKey, Notice>,
    warnings: readonly NavWarning[],
    nowMs: number
  ): void {
    const changed: PathValue[] = [];
    const listed = new Map(warnings.map((w) => [w.key, w]));
    for (const [key, warning] of listed) {
      const notice = notices.get(key);
      if (notice === undefined) {
        continue;
      }
      const value = raise(warning, notice, nowMs);
      const before = this.shown.get(key);
      if (before === undefined || !same(before.value, value)) {
        changed.push({ path: pathOf(key), value });
      }
      this.shown.set(key, { notice, value });
    }
    for (const [key, { value }] of [...this.shown]) {
      if (!notices.has(key)) {
        const warning = listed.get(key);
        const end = ended(value, whyEnded(warning), title(warning, key));
        changed.push({ path: pathOf(key), value: end });
        this.shown.delete(key);
      }
    }
    this.deliver(changed);
  }

  /** Ends every notification, when the plugin stops. */
  clear(): void {
    const why = "no longer shown: the plugin has stopped";
    this.deliver(
      [...this.shown].map(([key, { value }]) => ({
        path: pathOf(key),
        value: ended(value, why, key)
      }))
    );
    this.shown.clear();
  }
}

const pathOf = (key: WarningKey): string => `${NOTIFICATION_ROOT}.${key}`;
