import { PLUGIN_ID } from "../foundation/ids";
import type { IsRead } from "../store/read-sources";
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
 * The values this plugin keeps in the server's data tree: only the notifications it has raised
 * and not ended (plan §7.2). A path whose notification ends is removed with its data, not left
 * holding `null` or a `normal` state: the server keeps every value it is sent, so a removal is
 * sent to clients, then the plugin's source is removed and the notifications still raised are
 * sent again. On a server without a removable cache the removal is the one sent.
 */
export class OwnValues {
  private readonly raised = new Map<string, PathValue>();
  /** Raised paths that a removal of the source took and that are not yet sent again. */
  private readonly owed = new Set<string>();

  constructor(
    private readonly app: unknown,
    private readonly send: (values: readonly PathValue[]) => void,
    private readonly onError: (error: unknown) => void
  ) {}

  /** Removes whatever the server holds from this plugin, such as values restored after a restart. */
  removeAll(): void {
    this.raised.clear();
    this.owed.clear();
    this.removeSource();
  }

  /**
   * Sends `values`; a value that is `null` or a `normal` state ends its path. A send that throws
   * throws to the caller, which sends again, and changes nothing here: a path whose end was not
   * sent is still raised, and is sent again after a removal. The raised notifications owed after
   * a removal are sent at once, or when that fails with the next update or `retry`: `values` were
   * sent, so that is reported and not thrown.
   */
  update(values: readonly PathValue[]): void {
    this.send(values);
    let ended = false;
    for (const v of values) {
      this.owed.delete(v.path);
      if (isEnd(v.value)) {
        this.raised.delete(v.path);
        ended = true;
      } else {
        this.raised.set(v.path, v);
      }
    }
    if (ended && this.removeSource()) {
      [...this.raised.keys()].forEach((path) => this.owed.add(path));
    }
    try {
      this.retry();
    } catch (e) {
      this.onError(e);
    }
  }

  /**
   * Sends again the raised notifications a removal left unsent, as they were raised: never an
   * end, so a retry clears nothing while the boat's position is not known. Called after every
   * evaluation, so they come back though no notification changes, and as it left them. One that
   * names a source that is not read any more is left to the evaluation, also when that failed.
   */
  retry(isRead: IsRead = () => true): void {
    const values = [...this.raised.values()].filter(
      ({ path, value }) =>
        this.owed.has(path) && (value?.data?.sources ?? []).every((s) => isRead(s.sourceId))
    );
    if (values.length > 0) {
      this.send(values);
      values.forEach(({ path }) => this.owed.delete(path));
    }
  }

  /** Whether the server had a cache to remove this plugin's values from. */
  private removeSource(): boolean {
    const cache = deltaCacheOf(this.app);
    if (cache === undefined) {
      return false;
    }
    try {
      cache.removeSource(PLUGIN_ID);
    } catch (e) {
      this.onError(e);
    }
    return true;
  }
}

function isEnd(value: unknown): boolean {
  return value === null || (value as { state?: unknown } | undefined)?.state === "normal";
}
