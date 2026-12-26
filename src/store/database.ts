import fs from "fs";
import { DatabaseSync } from "node:sqlite";
import { decodeState, healthRow, recordRow, STATE_VERSION, type RowOf } from "./codec";
import { emptyState, type StoreState } from "./state";

export interface Loaded {
  readonly state: StoreState;
  /** Why stored warnings were not used, when there were some. */
  readonly problem?: string;
}

/** How long SQLite waits for another process that has the file locked. */
const LOCK_WAIT_MS = 2000;

/** The tables of a new database, without an index of their own that could be damaged alone. */
const TABLES = ["source", "warning"]
  .map(
    (table) =>
      `CREATE TABLE ${table} (id TEXT PRIMARY KEY, json TEXT NOT NULL) STRICT, WITHOUT ROWID;`
  )
  .join("");

/**
 * The store on disk (plan §6.4): a SQLite database in the plugin's data directory, with a row for
 * each warning and each source. A save writes the rows that changed, all or none, and is on the
 * disk when it returns.
 */
export class StateDatabase {
  private db: DatabaseSync | undefined;
  /** What the database holds; `undefined` when the next save has to make a new one. */
  private stored: StoreState | undefined;
  /** Whether a database that is there was not used. It is kept when a new one takes its place. */
  private unused = true;

  /** `file` is the database, and `json` the file that held the store up to version 0.1. */
  constructor(
    private readonly file: string,
    private readonly json: string
  ) {}

  /** At plugin start. */
  load(): Loaded {
    let problem: string | undefined;
    const use = (file: string, read: () => StoreState): StoreState | undefined => {
      try {
        return isThere(file) ? read() : undefined;
      } catch (error) {
        problem ??= `stored warnings not used: ${message(error)}`;
        return undefined;
      }
    };
    let state = use(this.file, () => this.rows());
    this.stored = state;
    this.unused = state === undefined;
    if (state === undefined) {
      state = use(this.json, () => decoded(JSON.parse(fs.readFileSync(this.json, "utf8"))));
    } else if (fs.existsSync(this.json)) {
      // A save renames it. The first one was cut before that, or version 0.1 ran again.
      problem = "stored warnings not used: there is a database beside warnings.json";
    }
    return { state: state ?? emptyState(), ...(problem !== undefined && { problem }) };
  }

  /** Stores `state`; returns why it could not. */
  save(state: StoreState): string | undefined {
    try {
      if (this.db === undefined || this.stored === undefined) {
        this.replace(state);
      } else {
        write(this.db, "BEGIN IMMEDIATE", this.stored, state);
      }
      move(this.json, `${this.json}.old`);
    } catch (error) {
      // What it wrote may be there all the same.
      this.close();
      return `warnings not stored: ${message(error)}`;
    }
    this.stored = state;
    return undefined;
  }

  /** At plugin stop. The next save then writes a new database. */
  close(): void {
    this.db?.close();
    this.db = this.stored = undefined;
  }

  /** Writes all into a new database, which takes the place of the old one when it is complete. */
  private replace(state: StoreState): void {
    const made = `${this.file}.new`;
    fs.rmSync(made, { force: true });
    try {
      const begin = `BEGIN IMMEDIATE; ${TABLES} PRAGMA user_version = ${STATE_VERSION}`;
      write(this.open(made), begin, emptyState(), state);
      this.close();
    } catch (error) {
      // A part of it would keep a full disk full.
      this.close();
      fs.rmSync(made, { force: true });
      throw error;
    }
    // What a cut save left: the pages as they were before. SQLite would write them into the new
    // database.
    const journal = `${this.file}-journal`;
    if (this.unused) {
      const kept = `${this.file}.old`;
      if (isThere(this.file)) {
        fs.rmSync(`${kept}-journal`, { force: true });
      }
      // The journal goes last, so that the next save or start still moves it when this is cut.
      move(this.file, kept);
      move(journal, `${kept}-journal`);
      this.unused = false;
    }
    fs.rmSync(journal, { force: true });
    fs.renameSync(made, this.file);
    // It stays open: a save then fails when another file has taken its place. With this write SQLite
    // syncs the folder too, so that the new name is on the disk.
    this.open(this.file).exec(`PRAGMA user_version = ${STATE_VERSION}`);
  }

  private open(file: string): DatabaseSync {
    this.close();
    this.db = new DatabaseSync(file, { timeout: LOCK_WAIT_MS });
    // A save is on the disk before it returns, and so is the end of its journal.
    this.db.exec("PRAGMA synchronous = EXTRA");
    return this.db;
  }

  private rows(): StoreState {
    const db = this.open(this.file);
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0) {
      throw new Error("the database is empty");
    }
    const [sources, warnings] = ["source", "warning"].map((table) =>
      version === STATE_VERSION ? jsonOf(db, table) : []
    );
    return decoded({ version, sources, warnings });
  }
}

/** Throws when it cannot be told, as `existsSync` does not. */
function isThere(file: string): boolean {
  return fs.statSync(file, { throwIfNoEntry: false }) !== undefined;
}

/** Renames a file when it is there. */
function move(file: string, to: string): void {
  if (isThere(file)) {
    fs.renameSync(file, to);
  }
}

function decoded(value: unknown): StoreState {
  const result = decodeState(value);
  if (!result.ok) {
    throw new Error(result.problem);
  }
  return result.state;
}

function jsonOf(db: DatabaseSync, table: string): unknown[] {
  return db
    .prepare(`SELECT json FROM ${table} ORDER BY id`)
    .all()
    .map((row) => JSON.parse(String(row.json)) as unknown);
}

/** Writes what `old` does not have as `state` has it, all or none. */
function write(db: DatabaseSync, begin: string, old: StoreState, state: StoreState): void {
  db.exec(begin);
  writeRows(db, "source", old.sources, state.sources, healthRow, old, state);
  writeRows(db, "warning", old.warnings, state.warnings, recordRow, old, state);
  db.exec("COMMIT");
}

/** Writes the rows of `after` that are not the same in `before`, and removes those it lacks. */
function writeRows<V>(
  db: DatabaseSync,
  table: string,
  before: ReadonlyMap<string, V>,
  after: ReadonlyMap<string, V>,
  rowOf: RowOf<V>,
  old: StoreState,
  state: StoreState
): void {
  const put = db.prepare(`INSERT OR REPLACE INTO ${table} VALUES (?, ?)`);
  for (const [id, item] of after) {
    const was = before.get(id);
    if (was !== item) {
      const row = rowOf(item, id, state);
      if (was === undefined || rowOf(was, id, old) !== row) {
        put.run(id, row);
      }
    }
  }
  const remove = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
  for (const id of before.keys()) {
    if (!after.has(id)) {
      remove.run(id);
    }
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
