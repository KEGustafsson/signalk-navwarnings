import fs from "fs";
import { toIso } from "../foundation/time";
import { decodeState, encodeState } from "./codec";
import { emptyState, type StoreState } from "./state";

export interface Loaded {
  readonly state: StoreState;
  /** Why the stored warnings were not used, when a file was there. */
  readonly problem?: string;
}

/**
 * The store on disk (plan §6.4): one JSON file in the plugin's data directory,
 * replaced by write-then-rename so a power cut leaves the previous file whole.
 */
export class StateFile {
  private pending: StoreState | undefined;
  private writing: Promise<void> | undefined;
  /** The file is there and could not be read: it is set aside before the first save. */
  private unread = false;

  constructor(
    private readonly file: string,
    private readonly now: () => number,
    /** Called after every write with what went wrong, or `undefined` when it was stored. */
    private readonly onResult: (problem: string | undefined) => void
  ) {}

  /** The name a file that could not be used is kept under. */
  private get aside(): string {
    return `${this.file}.unreadable`;
  }

  /**
   * Synchronous, at plugin start. A file that cannot be used is kept as `<file>.unreadable` and
   * reported; the store starts empty. One that could not be read may be whole, so it stays in its
   * place until the first save, for a start before that to load. With no file but one set aside, a
   * save was cut short after it moved the file: that one is loaded and gets its name back.
   */
  load(): Loaded {
    const found = this.read(this.file) ?? this.read(this.aside);
    if (found === undefined) {
      return { state: emptyState() };
    }
    if (found.from === this.file) {
      this.unread = found.unread;
      if (found.problem !== undefined && !found.unread) {
        this.setAside();
      }
    } else if (found.problem === undefined) {
      this.putBack();
    }
    const { state, problem } = found;
    return problem === undefined ? { state } : { state, problem };
  }

  /** What `from` holds, or `undefined` when there is no such file. */
  private read(from: string): (Loaded & { from: string; unread: boolean }) | undefined {
    let raw: string;
    try {
      raw = fs.readFileSync(from, "utf8");
    } catch (error) {
      return isMissing(error)
        ? undefined
        : {
            from,
            unread: true,
            state: emptyState(),
            problem: `stored warnings not read: ${message(error)}`
          };
    }
    let problem: string;
    try {
      const decoded = decodeState(JSON.parse(raw));
      if (decoded.ok) {
        return { from, unread: false, state: decoded.state };
      }
      problem = decoded.problem;
    } catch (error) {
      problem = message(error);
    }
    return {
      from,
      unread: false,
      state: emptyState(),
      problem: `stored warnings not used: ${problem}`
    };
  }

  /** Keeps a damaged file from being replaced by the next save. */
  private setAside(): void {
    try {
      fs.renameSync(this.file, this.aside);
    } catch {
      // The next save replaces the file either way.
    }
  }

  private putBack(): void {
    try {
      fs.renameSync(this.aside, this.file);
    } catch {
      // The next start finds it where it is.
    }
  }

  /**
   * Keeps a file that could not be read, and may be whole, from being lost to a save. It gets the
   * other name as well as its own, so that it is in its place until the save replaces it; where the
   * file system gives a file one name only, it is moved. Throws when neither can be done, which
   * fails the save: the next one tries again.
   */
  private async keepUnread(): Promise<void> {
    if (!this.unread) {
      return;
    }
    const second = `${this.aside}.tmp`;
    try {
      await fs.promises.rm(second, { force: true });
      const linked = await fs.promises.link(this.file, second).then(
        () => true,
        () => false
      );
      await fs.promises.rename(linked ? second : this.file, this.aside);
      // A rename between two names of one file does nothing and leaves both.
      await fs.promises.rm(second, { force: true });
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
    }
    this.unread = false;
  }

  /** Writes `state` after any write under way; of several waiting states only the last is
   *  written. */
  save(state: StoreState): void {
    this.pending = state;
    this.writing ??= this.drain();
  }

  /** Resolves when no write is under way or waiting. */
  idle(): Promise<void> {
    return this.writing ?? Promise.resolve();
  }

  private async drain(): Promise<void> {
    while (this.pending !== undefined) {
      const state = this.pending;
      this.pending = undefined;
      try {
        const tmp = `${this.file}.tmp`;
        const text = JSON.stringify(encodeState(state, toIso(this.now())));
        // On the disk before the rename: a file system may otherwise do the rename first, and a
        // power cut then leaves an empty file in place of the previous one.
        await fs.promises.writeFile(tmp, text, { flush: true });
        await this.keepUnread();
        await fs.promises.rename(tmp, this.file);
        this.onResult(undefined);
      } catch (error) {
        this.onResult(`warnings not stored: ${message(error)}`);
      }
    }
    this.writing = undefined;
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
