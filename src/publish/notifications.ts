import type { WarningKey } from "../foundation/key";
import type { NavWarning } from "../foundation/model";
import type { Notice, NoticeState } from "./relevance";

/** Invariant 8: the plugin's own path, never `notifications.grounding` or another plugin's. */
export const NOTIFICATION_ROOT = "notifications.navigation.navWarnings";

export interface NotificationValue {
  readonly state: NoticeState | "normal";
  readonly method: readonly ("visual" | "sound")[];
  readonly message: string;
  readonly data?: { readonly key: string; readonly authority: string; readonly identifier: string };
}

export interface PathValue {
  readonly path: string;
  readonly value: NotificationValue | null;
}

function firstLine(warning: NavWarning): string {
  const text = warning.text.en ?? Object.values(warning.text)[0] ?? "";
  return (
    text
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? ""
  );
}

function title(warning: NavWarning | undefined, key: WarningKey): string {
  if (warning === undefined) {
    return key;
  }
  const line = firstLine(warning);
  return line === "" ? warning.identifier : `${warning.identifier}: ${line}`;
}

function raised(
  key: WarningKey,
  warning: NavWarning | undefined,
  notice: Notice
): NotificationValue {
  return {
    state: notice.state,
    // An alert sounds; a warning ahead is shown.
    method: notice.state === "alert" ? ["visual", "sound"] : ["visual"],
    message: `Navigational warning ${notice.reason}. ${title(warning, key)}`,
    ...(warning === undefined
      ? {}
      : {
          data: { key, authority: warning.authority, identifier: warning.identifier }
        })
  };
}

/** The `normal` that ends a notice, saying whether the warning ended or the boat is clear of it. */
function ended(key: WarningKey, warning: NavWarning | undefined): NotificationValue {
  const why =
    warning?.state.status === "inForce"
      ? "no longer near the boat or its route"
      : "no longer in force";
  return {
    state: "normal",
    method: [],
    message: `Navigational warning ${why}. ${title(warning, key)}`
  };
}

/**
 * Turns the notices of each evaluation into notification deltas (plan §7.2).
 * Only a change is sent: a new notice, a changed state or message, or a notice
 * that ended, which is sent as `normal`. The paths it set are removed by
 * `clear`, which the plugin calls when it stops.
 */
export class Notifier {
  private readonly sent = new Map<WarningKey, NotificationValue>();
  private readonly touched = new Set<WarningKey>();

  constructor(private readonly send: (values: PathValue[]) => void) {}

  /** The state each warning was last raised with: the `previous` of the next evaluation. */
  states(): Map<WarningKey, NoticeState> {
    const out = new Map<WarningKey, NoticeState>();
    for (const [key, value] of this.sent) {
      if (value.state !== "normal") {
        out.set(key, value.state);
      }
    }
    return out;
  }

  /**
   * Sends what changed. What it records as sent is kept only when `send`
   * returns, so a send that throws is tried again at the next update.
   */
  update(notices: ReadonlyMap<WarningKey, Notice>, warnings: readonly NavWarning[]): void {
    const byKey = new Map(warnings.map((w) => [w.key, w]));
    const changed = new Map<WarningKey, NotificationValue>();
    for (const [key, notice] of notices) {
      const value = raised(key, byKey.get(key), notice);
      const before = this.sent.get(key);
      if (
        before === undefined ||
        before.state !== value.state ||
        before.message !== value.message
      ) {
        changed.set(key, value);
      }
    }
    for (const [key, before] of this.sent) {
      if (!notices.has(key) && before.state !== "normal") {
        changed.set(key, ended(key, byKey.get(key)));
      }
    }
    if (changed.size === 0) {
      return;
    }
    // Recorded as touched first: a send that throws may still have reached the server.
    for (const [key, value] of changed) {
      if (value.state !== "normal") {
        this.touched.add(key);
      }
    }
    this.send([...changed].map(([key, value]) => ({ path: `${NOTIFICATION_ROOT}.${key}`, value })));
    for (const [key, value] of changed) {
      this.sent.set(key, value);
    }
  }

  /** Removes every notification this instance set. Kept for a retry when sending throws. */
  clear(): void {
    if (this.touched.size === 0) {
      return;
    }
    const values = [...this.touched].map((key) => ({
      path: `${NOTIFICATION_ROOT}.${key}`,
      value: null
    }));
    this.send(values);
    this.touched.clear();
    this.sent.clear();
  }
}
