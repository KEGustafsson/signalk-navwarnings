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
  /** The file is there and could not be read: it is kept aside before the first save. */
  private unread = false;

  constructor(
    private readonly file: string,
    private readonly now: () => number,
    /** Called after every write with what went wrong, or `undefined` when it was stored. */
    private readonly onResult: (problem: string | undefined) => void
  ) {}

  /** Synchronous, at plugin start. A file that cannot be used is kept beside the new one as
   *  `<file>.unreadable` and reported; the store starts empty. One that could not be read may be
   *  whole, so it stays in its place until a save replaces it, for a start before that to load. */
  load(): Loaded {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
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
    this.setAside();
    return { state: emptyState(), problem: `stored warnings not used: ${problem}` };
  }

  /** Keeps a file that could not be used from being replaced by the next save. */
  private setAside(): void {
    try {
      fs.renameSync(this.file, `${this.file}.unreadable`);
    } catch {
      // The next save replaces the file either way.
    }
  }

  /**
   * `setAside` with the file left in its place, so that a save cut short before its rename leaves
   * it for the next start: a second name for the file, or a copy where the file system has none.
   * One that gives neither is moved.
   */
  private async keepAside(): Promise<void> {
    const aside = `${this.file}.unreadable`;
    const made = `${aside}.tmp`;
    try {
      await fs.promises.rm(made, { force: true });
      await fs.promises.link(this.file, made).catch(() => fs.promises.copyFile(this.file, made));
      await fs.promises.rename(made, aside);
      // A rename between two names of one file does nothing and leaves both.
      await fs.promises.rm(made, { force: true });
    } catch {
      this.setAside();
    }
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
        if (this.unread) {
          await this.keepAside();
          this.unread = false;
        }
        await fs.promises.rename(tmp, this.file);
        this.onResult(undefined);
      } catch (error) {
        this.onResult(`warnings not stored: ${message(error)}`);
      }
    }
    this.writing = undefined;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
