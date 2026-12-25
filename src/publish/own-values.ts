import { randomUUID } from "node:crypto";
import { PLUGIN_ID } from "../foundation/ids";
import { HOUR_MS } from "../foundation/time";
import type { NotificationValue, PathValue } from "./notifications";

/** What the server holds at a path: the value last written there and, when several sources have
 *  written there, each one's own. */
interface Held {
  readonly value?: { readonly data?: { readonly sendId?: unknown } } | null;
  readonly values?: Readonly<Record<string, Held>>;
}

/** A notification with an id of its own, by which the plugin sees that the server shows it. */
interface Marked extends NotificationValue {
  readonly data: NotificationValue["data"] & { readonly sendId: string };
}

function marked({ path, value }: PathValue): { path: string; value: Marked } {
  return { path, value: { ...value, data: { ...value.data, sendId: randomUUID() } } };
}

/** What the server does not show is sent again after this, then after twice as long each time. */
const SEND_AGAIN_MS = 1000;
/** The longest such wait. */
const SEND_AGAIN_AT_MOST_MS = 60_000;
/** How long the plugin looks whether the server still shows an end. */
const FORGET_ENDED_MS = HOUR_MS;

/** What was last sent for a path. */
interface Sent {
  readonly value: Marked;
  readonly sentMs: number;
  /** How long after `sentMs` it is sent again when the server does not show it. */
  readonly waitMs: number;
  /** It is an end that the server showed when all were removed. */
  removed: boolean;
}

/**
 * Delivers this plugin's notifications to the server (plan §7.2). The server logs what goes wrong
 * with a value and returns, and another plugin's filter can drop one or hold it back, so the last
 * one of each path is sent again while the server does not show it. The server keeps the path of an
 * ended one too, and can only remove all of a plugin's values at once: they are removed when none
 * is raised any more.
 */
export class OwnValues {
  /** By path. */
  private readonly sent = new Map<string, Sent>();
  /** Whether there may be values to remove: at first, and from each send until a removal that does
   *  not throw. */
  private holds = true;

  constructor(
    private readonly app: unknown,
    private readonly send: (values: readonly PathValue[]) => void,
    private readonly onError: (error: unknown) => void,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * Removes whatever the server may hold from this plugin, unless a notification is raised: at the
   * first start values restored after a restart, and at a stop what a removal that failed has left.
   */
  removeAll(): void {
    const all = [...this.sent];
    if (!this.holds || all.some(([, { value }]) => value.state !== "normal")) {
      return;
    }
    // Before the removal, which would hide what the server showed instead.
    for (const [path, sent] of all) {
      sent.removed = this.shows(path, sent);
    }
    try {
      // Where the server has it: takes every value of a source from the data tree and its cache.
      const { deltaCache } = this.app as { deltaCache?: { removeSource?(source: string): void } };
      deltaCache?.removeSource?.(PLUGIN_ID);
      this.holds = false;
    } catch (e) {
      this.onError(e);
    }
  }

  /**
   * Called at each evaluation: sends `values`, if any, and again what the server does not show. That
   * goes in a send each, so that what a filter drops takes nothing else with it.
   */
  update(values: readonly PathValue[]): void {
    if (values.length > 0) {
      this.sendNow(values.map(marked), SEND_AGAIN_MS);
    }
    for (const [path, sent] of [...this.sent]) {
      const { value, sentMs, waitMs } = sent;
      // `abs`: also when the clock was set back.
      const waited = Math.abs(this.now() - sentMs);
      if (waited >= waitMs && !this.shows(path, sent)) {
        this.sendNow([{ path, value }], Math.min(2 * waitMs, SEND_AGAIN_AT_MOST_MS));
      } else if (waited > FORGET_ENDED_MS && value.state === "normal") {
        this.sent.delete(path);
      }
    }
  }

  private sendNow(values: readonly { path: string; value: Marked }[], waitMs: number): void {
    const sentMs = this.now();
    this.holds = true;
    try {
      // A copy: the server and its filters change what they are given.
      this.send(structuredClone(values));
    } catch (e) {
      this.onError(e);
    }
    for (const { path, value } of values) {
      this.sent.set(path, { value, sentMs, waitMs, removed: false });
    }
    this.removeAll();
  }

  /** Whether the server shows what was last sent for `path`, or nothing once that was removed. A
   *  filter may have changed all of a value but its id. */
  private shows(path: string, { value, removed }: Sent): boolean {
    try {
      const at = (this.app as { getSelfPath(path: string): Held | undefined }).getSelfPath(path);
      const ids = [at, at?.values?.[PLUGIN_ID]].map((own) => own?.value?.data?.sendId);
      return ids.includes(value.data.sendId) || (removed && ids.every((id) => id === undefined));
    } catch (e) {
      this.onError(e);
      return false;
    }
  }
}
