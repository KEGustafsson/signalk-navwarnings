import type { NavWarning, SourceDescriptor, SourceRead } from "../foundation/model";
import { parseIso } from "../foundation/time";
import { projectAll } from "./project";
import { readState, type IsRead } from "./read-sources";
import { applyRead, prune } from "./reduce";
import { emptyState, type StoreState } from "./state";

type Listener = () => void;

/**
 * Holds the state, applies reads and clock steps to it, and tells listeners
 * when it changed. All lifecycle rules are in `reduce.ts` and `project.ts`.
 */
export class WarningStore {
  private state: StoreState;
  private readonly listeners = new Set<Listener>();
  /** Each warning's status at the last notification, to see a clock step change one. */
  private statuses = "";

  constructor(
    initial: StoreState = emptyState(),
    private readonly onListenerError: (error: unknown) => void = () => undefined
  ) {
    this.state = initial;
  }

  /** Applies one read and notifies; the read's own time is the clock. */
  apply(read: SourceRead, source: SourceDescriptor): void {
    this.state = applyRead(this.state, read, source);
    this.statuses = this.statusesAt(parseIso(read.at) ?? 0);
    this.notify();
  }

  /** Lets time pass: expires and prunes. Notifies only when a warning changed status or left. */
  tick(nowMs: number): void {
    const pruned = prune(this.state, nowMs);
    const statuses = this.statusesAt(nowMs, pruned);
    if (pruned === this.state && statuses === this.statuses) {
      return;
    }
    this.state = pruned;
    this.statuses = statuses;
    this.notify();
  }

  /**
   * The warnings with their state at `nowMs`, in key order: every warning in the
   * store, or with `isRead` only what the sources that are read report (plan §6.5).
   */
  warnings(nowMs: number, isRead?: IsRead): NavWarning[] {
    return projectAll(isRead === undefined ? this.state : readState(this.state, isRead), nowMs);
  }

  snapshot(): StoreState {
    return this.state;
  }

  /** Returns the function that unsubscribes. */
  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private statusesAt(nowMs: number, state: StoreState = this.state): string {
    return projectAll(state, nowMs)
      .map((w) => `${w.key}=${w.state.status}`)
      .join(",");
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        this.onListenerError(error);
      }
    }
  }
}
