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
 * could sound them again. On a server without a removable cache the ends stay.
 */
export class OwnValues {
  private readonly raised = new Set<string>();
  /** What was last sent for each path where the server lost an end and does not show what was sent
   *  since. An end is sent again until the server shows it. */
  private readonly lost = new Map<string, PathValue["value"]>();
  /** Whether there may be values to remove: at first, and from each send until a removal that does
   *  not throw. */
  private holds = true;

  constructor(
    private readonly app: unknown,
    private readonly send: (values: readonly PathValue[]) => void,
    private readonly onError: (error: unknown) => void,
    /** Whether the server shows this plugin's notification at a path raised; `undefined` when it
     *  shows none there, or cannot say. */
    private readonly isRaised: (path: string) => boolean | undefined = () => undefined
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
    this.holds = true;
    this.send(values);
    let arrived = false;
    for (const { path, value } of values) {
      const end = isEnd(value);
      if (end) {
        this.raised.delete(path);
      } else {
        this.raised.add(path);
      }
      // The server logs what goes wrong with a value and returns, so an end can be lost without a
      // word: the server still shows the notice then, or nothing once that was removed.
      const shown = this.isRaised(path);
      const missing = shown === undefined && this.lost.has(path);
      if (missing || (end && shown === true)) {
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
   * Called after the sends of each evaluation. Sends again the ends that the server lost, each in a
   * send of its own, so that what a filter drops takes nothing else with it. A raised one is never
   * sent again here, since that could sound it again.
   */
  sendAgain(): void {
    for (const [path, value] of [...this.lost].filter(([, last]) => isEnd(last))) {
      this.update([{ path, value }]);
    }
  }
}

function isEnd(value: unknown): boolean {
  return value === null || (value as { state?: unknown } | undefined)?.state === "normal";
}
