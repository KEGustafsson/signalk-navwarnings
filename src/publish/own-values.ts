import { PLUGIN_ID } from "../foundation/ids";
import { same, type NotificationValue, type PathValue } from "./notifications";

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

/** What signalk-server 2.38.2 holds at a path: the value last written there, when it took it and,
 *  when several sources have written there, each one's own. */
interface SourcedValue {
  readonly $source?: string;
  readonly value?: NotificationValue | null;
  readonly timestamp?: string;
  readonly values?: Readonly<Record<string, SourcedValue>>;
}

/** What the server does not show is sent again after this, then after twice as long each time. */
export const SEND_AGAIN_MS = 1000;
/** The longest such wait. */
export const SEND_AGAIN_AT_MOST_MS = 60_000;

/** What the server shows of this plugin at a path. */
type Own = Pick<SourcedValue, "value" | "timestamp">;

/** What was last sent for a path, while the server does not show that it arrived. */
interface Unshown {
  readonly value: PathValue["value"];
  /** What the server showed there before it was sent; `undefined` when it could not say. */
  readonly before: Own | undefined;
  readonly sentMs: number;
  /** How long after `sentMs` it is sent again. */
  readonly waitMs: number;
}

/**
 * The values this plugin keeps in the server's data tree: only its notifications (plan §7.2). The
 * server keeps the path of an ended one too, and can only remove all of a plugin's values at once.
 * So they are removed when none of the notifications is raised any more: until then an ended one
 * stays as it ended, since removing it would take the raised ones too, and sending those again
 * could sound them again. On a server without a removable cache the ends stay.
 */
export class OwnValues {
  private readonly raised = new Set<string>();
  private readonly unshown = new Map<string, Unshown>();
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
   * Sends `values`; a value that is `null` or a `normal` state ends its path. A send that throws
   * throws to the caller, which sends again, and leaves the raised paths here as they were: one
   * whose end was not sent is still raised.
   */
  update(values: readonly PathValue[]): void {
    this.sendNow(values, SEND_AGAIN_MS);
  }

  /**
   * Called after the sends of each evaluation. The server logs what goes wrong with a value and
   * returns, and a filter of another plugin can drop one, so a value can be lost without a word.
   * One that did not arrive is sent again when its wait is over, each in a send of its own, so that
   * what a filter drops takes no other with it.
   */
  sendAgain(): void {
    this.look();
    for (const [path, { value, sentMs, waitMs }] of [...this.unshown]) {
      // Also when the clock was set back.
      const waited = Math.abs(this.now() - sentMs) >= waitMs;
      if (waited && this.ownAt(path) !== undefined) {
        this.sendNow([{ path, value }], Math.min(2 * waitMs, SEND_AGAIN_AT_MOST_MS));
      }
    }
  }

  private sendNow(values: readonly PathValue[], waitMs: number): void {
    const before = new Map(values.map(({ path }) => [path, this.ownAt(path)]));
    this.holds = true;
    this.send(values);
    for (const { path, value } of values) {
      if (isEnd(value)) {
        this.raised.delete(path);
      } else {
        this.raised.add(path);
      }
      this.unshown.set(path, { value, before: before.get(path), sentMs: this.now(), waitMs });
    }
    this.look();
    this.removeAll();
  }

  /** Forgets what has arrived. */
  private look(): void {
    for (const [path, { value, before }] of [...this.unshown]) {
      const own = this.ownAt(path);
      if (own?.value !== undefined && hasArrived(value, own.value, own.timestamp, before)) {
        this.unshown.delete(path);
      }
    }
  }

  /** What the server shows of this plugin at `path`, empty when nothing; `undefined` when it cannot
   *  say. */
  private ownAt(path: string): Own | undefined {
    const server = this.app as { getSelfPath?: (path: string) => SourcedValue | undefined };
    try {
      const at = server.getSelfPath?.(path);
      const own = at?.$source === PLUGIN_ID ? at : at?.values?.[PLUGIN_ID];
      // A data tree that names no source, not even the position's, cannot say that it lacks one.
      const names = (): boolean =>
        typeof server.getSelfPath?.("navigation.position")?.$source === "string";
      return own?.value !== undefined || names()
        ? { value: own?.value, timestamp: own?.timestamp }
        : undefined;
    } catch (e) {
      this.onError(e);
      return undefined;
    }
  }
}

function isEnd(value: PathValue["value"]): boolean {
  return value === null || value.state === "normal";
}

/**
 * Whether `value` has reached the server, which now holds `held`, taken at `timestamp`, and held
 * `before` when it was sent. It has when it is there as it was sent and was not before, or when what
 * is there is newer and raised or ended as it is, as when a filter has changed it. An older one that
 * comes late behind a filter, or that the user acknowledges, is newer too, but not the end.
 */
function hasArrived(
  value: PathValue["value"],
  held: PathValue["value"],
  timestamp: string | undefined,
  before: Own | undefined
): boolean {
  const newer = before !== undefined && timestamp !== before.timestamp;
  if (newer && isEnd(held) === isEnd(value)) {
    return true;
  }
  return isAsSent(held, value) && !(before?.value !== undefined && isAsSent(before.value, value));
}

/** Whether the server holds `value` as it was sent. What the server adds to it does not count. */
function isAsSent(held: PathValue["value"], value: PathValue["value"]): boolean {
  return held === null || value === null ? isEnd(held) && isEnd(value) : same(held, value);
}
