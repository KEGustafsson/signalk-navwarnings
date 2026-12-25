import type { NavWarning, SourceDescriptor, SourceRead } from "../foundation/model";
import { parseIso } from "../foundation/time";
import { projectAll } from "./project";
import { readState, type IsRead } from "./read-sources";
import { applyRead, prune } from "./reduce";
import { emptyState, type StoreState } from "./state";

type Listener = () => void;

/** The warnings made from a state, which stay right from `from` until just before `until`. */
interface View {
  readonly from: number;
  /** The first end time after `from`: a warning then expires. */
  readonly until: number;
  readonly warnings: NavWarning[];
}

/**
 * Holds the state, applies reads and clock steps to it, and tells listeners
 * when it changed. All lifecycle rules are in `reduce.ts` and `project.ts`.
 */
export class WarningStore {
  private state: StoreState;
  private readonly listeners = new Set<Listener>();
  /** Each warning's status at the last notification, to see a clock step change one. */
  private statuses = "";
  /** By the state each was made from: a warning's state changes with a read or an end time only. */
  private views = new WeakMap<StoreState, View>();
  /** The state as the sources last asked for report it, so that its view is found again. */
  private shown: { state: StoreState; isRead: IsRead; read: StoreState } | undefined;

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
   * store, or with `isRead` only what the sources that are read report (plan §6.5). The same
   * list is given until a read, or the next end time, changes it: notifications ask for it every
   * second (plan §10).
   */
  warnings(nowMs: number, isRead?: IsRead): readonly NavWarning[] {
    if (isRead === undefined) {
      return this.view(this.state, nowMs);
    }
    if (this.shown?.state !== this.state || this.shown.isRead !== isRead) {
      this.shown = { state: this.state, isRead, read: readState(this.state, isRead) };
    }
    return this.view(this.shown.read, nowMs);
  }

  private view(state: StoreState, nowMs: number): readonly NavWarning[] {
    const known = this.views.get(state);
    if (known !== undefined && known.from <= nowMs && nowMs < known.until) {
      return known.warnings;
    }
    const warnings = projectAll(state, nowMs);
    let until = Infinity;
    for (const w of warnings) {
      const end = parseIso(w.validUntil);
      if (end !== undefined && end > nowMs) {
        until = Math.min(until, end);
      }
    }
    this.views.set(state, { from: nowMs, until, warnings });
    return warnings;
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
    return this.view(state, nowMs)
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
