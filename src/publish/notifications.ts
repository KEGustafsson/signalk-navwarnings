import { NOT_A_SUBSTITUTE } from "../foundation/ids";
import type { WarningKey } from "../foundation/key";
import type { NavWarning } from "../foundation/model";
import {
  isJudged,
  restated,
  silent,
  type Notice,
  type NoticeState,
  type Vessel
} from "./relevance";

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
  readonly value: NotificationValue | null;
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

function raise(
  key: WarningKey,
  warning: NavWarning | undefined,
  notice: Notice
): NotificationValue {
  return {
    state: notice.state,
    // An alert sounds; a warning ahead is shown.
    method: notice.state === "alert" ? ["visual", "sound"] : ["visual"],
    message: `Navigational warning ${notice.reason}. ${sentence(title(warning, key))} ${UNOFFICIAL}`,
    ...(warning === undefined ? {} : { data: dataOf(key, warning) })
  };
}

/**
 * The `normal` that ends a notice, saying whether the warning ended or the boat
 * is clear of it. Without the warning, it keeps the data last sent for the key.
 */
function ended(
  key: WarningKey,
  warning: NavWarning | undefined,
  before: NotificationValue | undefined
): NotificationValue {
  // A warning that is not listed ends its notice when its sources are switched off (plan §6.5):
  // it may well be in force.
  const why =
    warning === undefined
      ? "no longer shown: no source that is read reports it"
      : warning.state.status === "inForce"
        ? "no longer near the boat or its route"
        : "no longer in force";
  const data = warning === undefined ? before?.data : dataOf(key, warning);
  return {
    state: "normal",
    method: [],
    message: `Navigational warning ${why}. ${title(warning, key)}`,
    ...(data === undefined ? {} : { data })
  };
}

function same(a: NotificationValue, b: NotificationValue): boolean {
  return (
    a.state === b.state &&
    a.message === b.message &&
    JSON.stringify(a.data?.sources) === JSON.stringify(b.data?.sources)
  );
}

/**
 * Turns the notices of each evaluation into notification deltas (plan §7.2).
 * Only a change is sent: a new notice, a changed state or message, or a notice
 * that ended, which is sent as `normal`. The paths it set are removed by
 * `clear`, which the plugin calls when it stops.
 */
export class Notifier {
  /** What the server was last sent for each key, when the send returned. */
  private readonly sent = new Map<WarningKey, NotificationValue>();
  /**
   * What a send that threw tried to set, by key. It may have reached the server
   * or not, so the key is sent again until a send returns: its current notice,
   * or its end, with the data tried when the warning is gone.
   */
  private readonly unsure = new Map<WarningKey, NotificationValue>();
  /** Every key this instance may have set, for `clear`. */
  private readonly touched = new Set<WarningKey>();
  /** The notice of each key's last send that returned, while it is raised. */
  private readonly sentNotices = new Map<WarningKey, Notice>();
  /** The latest notice tried and not confirmed, kept until a send for its key returns: when its
   *  end is not confirmed either, it is still the one last raised. */
  private readonly unsureNotices = new Map<WarningKey, Notice>();
  /** The warnings in force that had a notice when a position last judged them, whatever was sent
   *  or has ended since, also by `clear`; with the shapes they then had. */
  private readonly judged = new Map<WarningKey, string>();
  /** The boat as last known. The plugin keeps it, with the notices it gave, while it is stopped. */
  last: Vessel | undefined;

  constructor(private readonly send: (values: PathValue[]) => void) {}

  /** The notice each warning was last raised with: the `previous` of the next evaluation. */
  raised(): Map<WarningKey, Notice> {
    const out = new Map<WarningKey, Notice>();
    for (const [key, value] of this.sent) {
      if (value.state !== "normal") {
        const notice = this.sentNotices.get(key);
        out.set(key, notice?.state === value.state ? notice : { state: value.state, reason: "" });
      }
    }
    return out;
  }

  /** Sends what changed in the notices that the boat's position gives. */
  update(notices: ReadonlyMap<WarningKey, Notice>, warnings: readonly NavWarning[]): void {
    for (const w of warnings.filter(isJudged)) {
      setOrDelete(this.judged, w.key, notices.has(w.key) ? shapesOf(w) : undefined);
    }
    this.sendChanged(notices, warnings);
  }

  /** What `raised` gives, of the warnings with the shapes a position last judged them by. */
  raisedAsJudged(warnings: readonly NavWarning[]): Map<WarningKey, Notice> {
    const out = this.raised();
    for (const w of warnings) {
      if (out.has(w.key) && this.judged.get(w.key) !== shapesOf(w)) {
        out.delete(w.key);
      }
    }
    return out;
  }

  /**
   * Sends what changed. What it records as sent is kept only when `send`
   * returns, so a send that throws is tried again at the next update.
   */
  private sendChanged(
    notices: ReadonlyMap<WarningKey, Notice>,
    warnings: readonly NavWarning[]
  ): void {
    // One that has ended is another warning when its key is listed again.
    warnings.filter((w) => w.state.status !== "inForce").forEach((w) => this.judged.delete(w.key));
    const byKey = new Map(warnings.map((w) => [w.key, w]));
    const changed = new Map<WarningKey, NotificationValue>();
    for (const [key, notice] of notices) {
      const value = raise(key, byKey.get(key), notice);
      const before = this.sent.get(key);
      if (before === undefined || this.unsure.has(key) || !same(before, value)) {
        changed.set(key, value);
      }
    }
    this.ends(changed, (key) => notices.has(key), byKey);
    this.commit(changed, (key) => notices.get(key));
  }

  /**
   * For when the boat's position is not known: ends every notice whose key is not in `keep`, the
   * warnings in force. One of those that a position had given a notice, and that has a shape, has
   * what the last known position gives it as it now is (`byLast`), also when it had ended with its
   * shape, its source or the plugin and that is back. Any other that may still be shown stays,
   * since a `normal` would clear it without a position, and does not begin to sound. What changed
   * is sent, and what a send left uncertain is sent again.
   */
  endExcept(
    keep: ReadonlySet<WarningKey>,
    warnings: readonly NavWarning[],
    nowMs: number,
    byLast: ReadonlyMap<WarningKey, Notice>
  ): void {
    const notices = new Map<WarningKey, Notice>();
    for (const w of warnings) {
      const judged = this.judged.has(w.key) && isJudged(w);
      const given = judged ? byLast.get(w.key) : undefined;
      const shown = this.unsureNotices.get(w.key) ?? this.sentNotices.get(w.key);
      // Not judged, as without a shape: an alert goes on, and nothing begins to sound.
      const goesOn = !judged && shown?.state === "alert";
      const notice = given ?? (shown === undefined || goesOn ? shown : silent(shown));
      if (keep.has(w.key) && notice !== undefined) {
        notices.set(w.key, restated(w, notice, nowMs));
      }
    }
    this.sendChanged(notices, warnings);
  }

  /** Adds to `changed` the `normal` of each notice that may be set and is not kept. */
  private ends(
    changed: Map<WarningKey, NotificationValue>,
    kept: (key: WarningKey) => boolean,
    byKey: ReadonlyMap<WarningKey, NavWarning>
  ): void {
    for (const key of new Set([...this.sent.keys(), ...this.unsure.keys()])) {
      const tried = this.unsure.get(key);
      const before = this.sent.get(key);
      if (!kept(key) && (tried !== undefined || before?.state !== "normal")) {
        changed.set(key, ended(key, byKey.get(key), tried ?? before));
      }
    }
  }

  /**
   * Sends `changed`. `noticeOf` gives the notice each raised value was made
   * for; it becomes the key's reported notice only when the send returns, so a
   * send that throws leaves `raised()` with the reason last delivered.
   */
  private commit(
    changed: ReadonlyMap<WarningKey, NotificationValue>,
    noticeOf: (key: WarningKey) => Notice | undefined
  ): void {
    if (changed.size === 0) {
      return;
    }
    for (const [key, value] of changed) {
      if (value.state !== "normal") {
        this.touched.add(key);
        setOrDelete(this.unsureNotices, key, noticeOf(key));
      }
      this.unsure.set(key, value);
    }
    this.send([...changed].map(([key, value]) => ({ path: `${NOTIFICATION_ROOT}.${key}`, value })));
    for (const [key, value] of changed) {
      this.sent.set(key, value);
      setOrDelete(this.sentNotices, key, value.state === "normal" ? undefined : noticeOf(key));
      this.unsure.delete(key);
      this.unsureNotices.delete(key);
    }
  }

  /**
   * Removes every notification this instance set. When the send throws, the
   * paths are kept and sent again at the next `clear`, or ended by the next
   * `update`; the plugin keeps the notifier across a restart for that. A notice
   * the removal may have reached is uncertain, so the next `update` sends it
   * again when it is still raised. What the boat's position last gave is kept,
   * for a start after this without a position.
   */
  clear(): void {
    if (this.touched.size === 0) {
      return;
    }
    for (const key of this.touched) {
      const before = this.sent.get(key);
      if (before !== undefined && before.state !== "normal" && !this.unsure.has(key)) {
        this.unsure.set(key, before);
        setOrDelete(this.unsureNotices, key, this.sentNotices.get(key));
      }
    }
    const values = [...this.touched].map((key) => ({
      path: `${NOTIFICATION_ROOT}.${key}`,
      value: null
    }));
    this.send(values);
    this.touched.clear();
    this.sent.clear();
    this.unsure.clear();
    this.sentNotices.clear();
    this.unsureNotices.clear();
  }
}

function shapesOf(warning: NavWarning): string {
  return JSON.stringify(warning.geometry.map((g) => g.shape));
}

function setOrDelete<V>(map: Map<WarningKey, V>, key: WarningKey, value: V | undefined): void {
  if (value === undefined) {
    map.delete(key);
  } else {
    map.set(key, value);
  }
}
