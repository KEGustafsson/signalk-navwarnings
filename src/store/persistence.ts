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
  /** The file is there and could not be read: it is kept beside the new one at the first save. */
  private unread = false;

  constructor(
    private readonly file: string,
    private readonly now: () => number,
    /** Called after every write with what went wrong, or `undefined` when it was stored. */
    private readonly onResult: (problem: string | undefined) => void
  ) {}

  /** Synchronous, at plugin start. A damaged file is kept as `<file>.unreadable` and reported; the
   *  store starts empty. One that could not be read may be whole, so it stays in its place until a
   *  save replaces it, for a start before that to load. */
  load(): Loaded {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (error) {
      if (isMissing(error)) {
        return { state: emptyState() };
      }
      this.unread = true;
      return { state: emptyState(), problem: `stored warnings not read: ${message(error)}` };
    }
    let problem: string;
    try {
      const decoded = decodeState(JSON.parse(raw));
      if (decoded.ok) {
        return { state: decoded.state };
      }
      problem = decoded.problem;
    } catch (error) {
      problem = message(error);
    }
    try {
      fs.renameSync(this.file, `${this.file}.unreadable`);
    } catch {
      // The next save replaces the file either way.
    }
    return { state: emptyState(), problem: `stored warnings not used: ${problem}` };
  }

  /**
   * Gives a file that could not be read, and may be whole, a second name before a save replaces
   * it, or copies it where the file system has no hard links. It is never moved: a save cut short
   * leaves it in its place. Throws when neither can be done, which fails the save: the next one
   * tries again.
   */
  private async keepUnread(): Promise<void> {
    if (!this.unread) {
      return;
    }
    const aside = `${this.file}.unreadable`;
    const second = `${aside}.tmp`;
    try {
      await fs.promises.rm(second, { force: true });
      await fs.promises
        .link(this.file, second)
        .catch(() => fs.promises.copyFile(this.file, second));
      await fs.promises.rename(second, aside);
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
