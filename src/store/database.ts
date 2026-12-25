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
    const rows = use(this.file, () => this.rows());
    // Each save renames `json`. It is beside a database when the first save was cut before that, or
    // when version 0.1 ran again.
    const json = use(this.json, () => decoded(JSON.parse(fs.readFileSync(this.json, "utf8"))));
    this.stored = json === undefined ? rows : undefined;
    this.unused = rows === undefined;
    return {
      state: joined(rows ?? emptyState(), json ?? emptyState()),
      ...(problem !== undefined && { problem })
    };
  }

  /** Stores `state`; returns why it could not. */
  save(state: StoreState): string | undefined {
    try {
      if (this.db === undefined || this.stored === undefined) {
        this.replace(state);
      } else {
        write(this.db, "BEGIN IMMEDIATE", this.stored, state);
      }
      putAway(this.json);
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
    if (this.unused) {
      putAway(this.file);
      this.unused = false;
    }
    // One that a save left: SQLite would write the old pages in it into the new database.
    fs.rmSync(`${this.file}-journal`, { force: true });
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

/** Keeps a file that is no longer used, a database with the journal that a cut save left: it holds
 *  the pages as they were before. */
function putAway(file: string): void {
  if (isThere(file)) {
    fs.renameSync(file, `${file}.old`);
    fs.rmSync(`${file}.old-journal`, { force: true });
    if (isThere(`${file}-journal`)) {
      fs.renameSync(`${file}-journal`, `${file}.old-journal`);
    }
  }
}

/** The warnings and sources of both. What both have is as in the one with the later read, and as in
 *  the database when neither has. */
function joined(rows: StoreState, json: StoreState): StoreState {
  const [older, newer] = lastRead(json) > lastRead(rows) ? [rows, json] : [json, rows];
  return {
    warnings: new Map([...older.warnings, ...newer.warnings]),
    sources: new Map([...older.sources, ...newer.sources])
  };
}

/** When a source was last read whole; empty when none was. */
function lastRead(state: StoreState): string {
  const reads = [...state.sources.values()].map((health) => health.lastCompleteRead ?? "");
  return reads.sort().at(-1) ?? "";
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
