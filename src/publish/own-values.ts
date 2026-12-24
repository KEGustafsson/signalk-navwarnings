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

  constructor(
    private readonly app: unknown,
    private readonly send: (values: readonly PathValue[]) => void,
    private readonly onError: (error: unknown) => void
  ) {}

  /** Removes whatever the server holds from this plugin, such as values restored after a restart. */
  removeAll(): void {
    this.raised.clear();
    this.removeSource();
  }

  /**
   * Sends `values`; a value that is `null` or a `normal` state ends its path. A send that throws
   * throws to the caller, which sends again, and changes nothing here: a path whose end was not
   * sent is still raised.
   */
  update(values: readonly PathValue[]): void {
    this.send(values);
    let ended = false;
    for (const { path, value } of values) {
      if (isEnd(value)) {
        this.raised.delete(path);
        ended = true;
      } else {
        this.raised.add(path);
      }
    }
    if (ended && this.raised.size === 0) {
      this.removeSource();
    }
  }

  private removeSource(): void {
    try {
      deltaCacheOf(this.app)?.removeSource(PLUGIN_ID);
    } catch (e) {
      this.onError(e);
    }
  }
}

function isEnd(value: unknown): boolean {
  return value === null || (value as { state?: unknown } | undefined)?.state === "normal";
}
