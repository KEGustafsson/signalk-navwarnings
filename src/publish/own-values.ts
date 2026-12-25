import { randomUUID } from "node:crypto";
import { PLUGIN_ID } from "../foundation/ids";
import { HOUR_MS } from "../foundation/time";
import type { NotificationValue, PathValue } from "./notifications";

/** What the server holds at a path: the value last written there and, when several sources have
 *  written there, each one's own. */
interface Held {
  readonly $source?: string;
  readonly value?: {
    readonly state?: string;
    readonly data?: { readonly sendId?: unknown };
  } | null;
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
/** How long after it was first sent an end is sent again, but for a stop. */
const GIVE_UP_END_MS = HOUR_MS;

/** What was last sent for a path. */
interface Sent {
  readonly value: Marked;
  readonly firstMs: number;
  readonly lastMs: number;
  /** How long after `lastMs` it is sent again when the server does not show it. */
  readonly waitMs: number;
  /** It is an end that the server showed when all were removed. */
  removed: boolean;
}

/**
 * Delivers this plugin's notifications to the server (plan §7.2). The server logs what goes wrong
 * with a value and returns, and another plugin's filter can drop one or hold it back, so the last
 * one of each path is sent again while the server does not show it, an end for an hour. The server
 * keeps the path of an ended one too, and can only remove all of a plugin's values at once: they
 * are removed when none is raised any more.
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
    // A clock that nobody sets.
    private readonly now: () => number = () => performance.now()
  ) {}

  /** Removes whatever the server may hold from this plugin, unless a notification is raised. At the
   *  first start that is what it restored after a restart. */
  removeAll(): void {
    if (!this.holds || [...this.sent.values()].some(({ value }) => value.state !== "normal")) {
      return;
    }
    // Before the removal, which would hide what the server showed instead.
    for (const [path, sent] of this.sent) {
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

  /** Called at each evaluation and at a stop: sends `values`, if any, and again what the server does
   *  not show and has waited. */
  update(values: readonly PathValue[]): void {
    if (values.length > 0) {
      this.sendNow(values.map(marked), this.now(), SEND_AGAIN_MS);
    }
    if (this.sendAgain(false) || values.length > 0) {
      this.removeAll();
    }
  }

  /** At a stop, after the last `update`: nothing is sent until the next start, so what the server
   *  does not show is sent again now. */
  stop(): void {
    this.sendAgain(true);
    this.removeAll();
  }

  /**
   * Sends again what the server does not show and has waited, or all of it, and says whether there
   * was any. Each goes in a send of its own, so that what a filter drops takes nothing else with it.
   */
  private sendAgain(all: boolean): boolean {
    const nowMs = this.now();
    let sends = false;
    for (const [path, sent] of this.sent) {
      const { value, firstMs, lastMs, waitMs } = sent;
      if (!all && nowMs - lastMs < waitMs) {
        continue;
      }
      const old = value.state === "normal" && nowMs - firstMs > GIVE_UP_END_MS;
      if (!this.shows(path, sent)) {
        // An old end then waits for a stop.
        const nextMs = old ? Infinity : Math.min(2 * waitMs, SEND_AGAIN_AT_MOST_MS);
        this.sendNow([{ path, value }], firstMs, nextMs);
        sends = true;
      } else if (old) {
        this.sent.delete(path);
      }
    }
    return sends;
  }

  private sendNow(
    values: readonly { path: string; value: Marked }[],
    firstMs: number,
    waitMs: number
  ): void {
    const lastMs = this.now();
    this.holds = true;
    // Before the send, in which a listener could have the plugin send a newer one.
    for (const { path, value } of values) {
      this.sent.set(path, { value, firstMs, lastMs, waitMs, removed: false });
    }
    try {
      // A copy: the server and its filters change what they are given.
      this.send(structuredClone(values));
    } catch (e) {
      this.onError(e);
    }
  }

  /** Whether the server shows what was last sent for `path`, or none raised once that was removed. A
   *  filter may have changed all of a value but its id. */
  private shows(path: string, { value, removed }: Sent): boolean {
    try {
      const at = (this.app as { getSelfPath(path: string): Held | undefined }).getSelfPath(path);
      const own = at?.$source === PLUGIN_ID ? at : at?.values?.[PLUGIN_ID];
      return (
        // A filter can give it another source.
        [at, own].some((held) => held?.value?.data?.sendId === value.data.sendId) ||
        (removed && (own?.value?.state ?? "normal") === "normal")
      );
    } catch (e) {
      this.onError(e);
      return false;
    }
  }
}
