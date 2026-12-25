import type { SourceDescriptor, SourceRead } from "../foundation/model";
import type { SourceAdapter } from "./adapter";
import { startPolling, type Poller } from "./poller";

/** A source to read, as the settings give it. */
export interface PolledSource {
  readonly adapter: SourceAdapter;
  readonly intervalMs: number;
}

/** The pollers of the sources that are read, one per source. */
export class SourcePolls {
  private readonly running = new Map<
    string,
    { readonly intervalMs: number; readonly poller: Poller }
  >();

  constructor(
    private readonly onRead: (read: SourceRead, source: SourceDescriptor) => void,
    private readonly onError: (error: unknown, source: SourceDescriptor) => void
  ) {}

  /**
   * Reads exactly these sources: one that is new is read at once, one that is gone is stopped,
   * and one that stays at the same interval goes on as it was, its read under way, wait and
   * back-off included. A service that bars a client for many reads in a short time is then not
   * read again for each switch of another source (plan §2.18).
   */
  set(sources: readonly PolledSource[]): void {
    const wanted = new Map(sources.map((s) => [s.adapter.descriptor.id, s]));
    for (const [id, { intervalMs, poller }] of this.running) {
      if (wanted.get(id)?.intervalMs !== intervalMs) {
        poller.stop();
        this.running.delete(id);
      }
    }
    for (const [id, { adapter, intervalMs }] of wanted) {
      if (!this.running.has(id)) {
        const { descriptor } = adapter;
        const poller = startPolling({
          adapter,
          intervalMs,
          onRead: (read) => this.onRead(read, descriptor),
          onError: (e) => this.onError(e, descriptor)
        });
        this.running.set(id, { intervalMs, poller });
      }
    }
  }

  stop(): void {
    this.set([]);
  }
}
