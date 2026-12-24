import { randomUUID } from "node:crypto";
import { PLUGIN_ID } from "../foundation/ids";
import type { NotificationValue, PathValue } from "./notifications";

/**
 * The server's cache of the last value of every path and source, as a server that keeps one
 * offers it: the Data Browser, the REST tree and the restore after a restart all read it.
 * `removeSource` drops every value of one source from it and from the full tree, and tells the
 * Admin UI to drop them too (`SOURCEEVICTED`).
 */
interface DeltaCache {
  removeSource(sourceRef: string): void;
}

function deltaCacheOf(app: unknown): DeltaCache | undefined {
  const cache = (app as { deltaCache?: unknown } | undefined)?.deltaCache;
  return typeof cache === "object" &&
    cache !== null &&
    typeof (cache as Partial<DeltaCache>).removeSource === "function"
    ? (cache as DeltaCache)
    : undefined;
}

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
  /** By path: one for each warning that has had a notification. */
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
      deltaCacheOf(this.app)?.removeSource(PLUGIN_ID);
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
      if (Math.abs(this.now() - sentMs) >= waitMs && !this.shows(path, sent)) {
        this.sendNow([{ path, value }], Math.min(2 * waitMs, SEND_AGAIN_AT_MOST_MS));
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
