import { PLUGIN_ID } from "../foundation/ids";
import type { PathValue } from "./notifications";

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

/**
 * The values this plugin keeps in the server's data tree: only its notifications (plan §7.2). The
 * server keeps the path of an ended one too, and can only remove all of a plugin's values at once.
 * So they are removed when none of the notifications is raised any more: until then an ended one
 * stays as it ended, since removing it would take the raised ones too, and sending those again
 * could sound them again. Only an end that the server loses twice takes them with it (`sendAgain`).
 * On a server without a removable cache the ends stay.
 */
export class OwnValues {
  /** What is raised, as last sent. */
  private readonly raised = new Map<string, PathValue["value"]>();
  /** What the server lost, as last sent: an end after which it still showed the notice, or a raised
   *  one that was removed. It is sent again until the server shows something at its path. */
  private readonly lost = new Map<string, PathValue["value"]>();
  /** The lost ones that may only be late: `sendAgain` leaves each to its next call. */
  private readonly late = new Set<string>();
  /** Whether there may be values to remove: at first, and from each send until a removal that does
   *  not throw. */
  private holds = true;

  constructor(
    private readonly app: unknown,
    private readonly send: (values: readonly PathValue[]) => void,
    private readonly onError: (error: unknown) => void,
    /** Whether the server shows this plugin's notification at a path raised; `undefined` when it
     *  shows nothing there, or cannot say. */
    private readonly isRaised: (path: string) => boolean | undefined = () => undefined
  ) {}

  /**
   * Removes whatever the server may hold from this plugin, unless a notification is raised: at the
   * first start values restored after a restart, and at a stop what a removal that failed has left.
   */
  removeAll(): void {
    if (this.raised.size === 0 && this.holds) {
      this.evict();
    }
  }

  private evict(): void {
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
    this.holds = true;
    this.send(values);
    let arrived = false;
    for (const { path, value } of values) {
      const end = isEnd(value);
      if (end) {
        this.raised.delete(path);
      } else {
        this.raised.set(path, value);
      }
      // The server logs what goes wrong with a value and returns, so one can be lost without a word.
      const shown = this.isRaised(path);
      const missing = shown === undefined && this.lost.has(path);
      if (missing || (end && shown === true)) {
        if (!this.lost.has(path)) {
          this.late.add(path);
        }
        this.lost.set(path, value);
      } else {
        this.lost.delete(path);
      }
      arrived ||= !missing;
    }
    if (arrived) {
      this.removeAll();
    }
  }

  /**
   * Called after the sends of each evaluation. Sends again what the server lost before them, each in
   * a send of its own, so that what a filter drops takes no other with it. When an end is lost again
   * while others are raised, the server would go on showing its notice: all are removed then, and the
   * raised ones sent again.
   */
  sendAgain(): void {
    const due = [...this.lost].filter(([path]) => !this.late.has(path));
    this.late.clear();
    this.sendEach(due);
    const stays = () => due.some(([path]) => !this.raised.has(path) && this.isRaised(path));
    if (stays()) {
      this.evict();
      // A server without a removable cache still shows it, and the raised ones too.
      const removed = stays() ? [] : [...this.raised].filter(([path]) => !this.isRaised(path));
      removed.forEach(([path, value]) => this.lost.set(path, value));
      this.sendEach(removed);
    }
  }

  private sendEach(values: readonly [string, PathValue["value"]][]): void {
    for (const [path, value] of values) {
      this.update([{ path, value }]);
    }
  }
}

function isEnd(value: unknown): boolean {
  return value === null || (value as { state?: unknown } | undefined)?.state === "normal";
}
