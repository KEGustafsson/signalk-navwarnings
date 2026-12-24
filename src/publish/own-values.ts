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

/** What signalk-server 2.38.2 holds at a path: the value last written there, when it was given it
 *  and, when several sources have written there, each one's own. */
interface SourcedValue {
  readonly $source?: string;
  readonly value?: { readonly state?: string } | null;
  readonly timestamp?: string;
  readonly values?: Readonly<Record<string, SourcedValue>>;
}

/** This plugin's own value at `path`, also when another source has written there since. */
function ownAt(app: unknown, path: string): SourcedValue | undefined {
  const server = app as { getSelfPath?: (path: string) => SourcedValue | undefined };
  const at = server.getSelfPath?.(path);
  return at?.$source === PLUGIN_ID ? at : at?.values?.[PLUGIN_ID];
}

const isEnd = (value: SourcedValue["value"]): boolean => (value?.state ?? "normal") === "normal";

/** What has not arrived is sent again after this, then after twice as long each time. */
const SEND_AGAIN_MS = 1000;
/** The longest such wait. */
const SEND_AGAIN_AT_MOST_MS = 60_000;

/** What was last sent for a path, until it has arrived. */
interface Sent {
  readonly value: NotificationValue;
  readonly sentMs: number;
  /** How long after `sentMs` it is sent again. */
  readonly waitMs: number;
}

/**
 * Delivers this plugin's notifications to the server (plan §7.2). The server logs what goes wrong
 * with a value and returns, and another plugin's filter can drop one, so each is sent again until
 * the server shows it. The server keeps the path of an ended one too, and can only remove all of a
 * plugin's values at once: they are removed when none is raised any more.
 */
export class OwnValues {
  private readonly raised = new Set<string>();
  private readonly waiting = new Map<string, Sent>();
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
    if (this.raised.size > 0 || !this.holds) {
      return;
    }
    try {
      deltaCacheOf(this.app)?.removeSource(PLUGIN_ID);
      this.holds = false;
    } catch (e) {
      this.onError(e);
    }
  }

  /**
   * Called at each evaluation: sends `values`, if any, and again what has not arrived. That goes in
   * a send each, so that what a filter drops takes nothing else with it.
   */
  update(values: readonly PathValue[]): void {
    if (values.length > 0) {
      this.sendNow(values, SEND_AGAIN_MS);
    }
    for (const [path, { value, sentMs, waitMs }] of [...this.waiting]) {
      // Also when the clock was set back.
      if (Math.abs(this.now() - sentMs) < waitMs) {
        continue;
      }
      if (this.hasArrived(path, value, sentMs)) {
        this.waiting.delete(path);
      } else {
        this.sendNow([{ path, value }], Math.min(2 * waitMs, SEND_AGAIN_AT_MOST_MS));
      }
    }
  }

  private sendNow(values: readonly PathValue[], waitMs: number): void {
    const sentMs = this.now();
    this.holds = true;
    try {
      // A copy: the server and its filters change what they are given.
      this.send(structuredClone(values));
    } catch (e) {
      this.onError(e);
    }
    for (const { path, value } of values) {
      if (isEnd(value)) {
        this.raised.delete(path);
      } else {
        this.raised.add(path);
      }
      if (this.hasArrived(path, value, sentMs)) {
        this.waiting.delete(path);
      } else {
        this.waiting.set(path, { value, sentMs, waitMs });
      }
    }
    this.removeAll();
  }

  /**
   * Whether the server shows at `path` a value of this plugin that it was given since `sentMs`,
   * raised or ended as `value` is: a filter may have changed it, and the user may have acknowledged
   * one whose end was lost.
   */
  private hasArrived(path: string, value: NotificationValue, sentMs: number): boolean {
    try {
      const own = ownAt(this.app, path);
      return Date.parse(own?.timestamp ?? "") >= sentMs && isEnd(own?.value) === isEnd(value);
    } catch (e) {
      this.onError(e);
      return false;
    }
  }
}
