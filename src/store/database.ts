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
      `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, json TEXT NOT NULL) STRICT, WITHOUT ROWID;`
  )
  .join("");

/**
 * The store on disk (plan §6.4): a SQLite database in the plugin's data directory, with a row for
 * each warning and each source. A save writes the rows that changed, all or none, and is on the
 * disk when it returns. Nothing is overwritten that was not read: the next save renames it.
 */
export class StateDatabase {
  private db: DatabaseSync | undefined;
  /** What the rows say; `undefined` when the next save has to make a new database. */
  private stored: StoreState | undefined;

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
        return fs.existsSync(file) ? read() : undefined;
      } catch (error) {
        problem ??= `stored warnings not used: ${message(error)}`;
        return undefined;
      }
    };
    // Each save renames `json`, so one that is there is newer: version 0.1 wrote it.
    let state = use(this.json, () => decoded(JSON.parse(fs.readFileSync(this.json, "utf8"))));
    if (state === undefined) {
      state = this.stored = use(this.file, () => this.rows());
      if (state?.sources.size === 0) {
        problem ??= "stored warnings not used: the database is empty";
      }
    }
    return { state: state ?? emptyState(), ...(problem !== undefined && { problem }) };
  }

  /** Stores `state`; returns why it could not. */
  save(state: StoreState): string | undefined {
    try {
      if (this.stored === undefined) {
        this.close();
        putAway(this.file);
      }
      const old = this.stored ?? emptyState();
      const db = this.open();
      db.exec("BEGIN IMMEDIATE");
      // Every save stores a source, so a database without one is new.
      if (old.sources.size === 0) {
        db.exec(`${TABLES} PRAGMA user_version = ${STATE_VERSION}`);
      }
      writeRows(db, "source", old.sources, state.sources, healthRow, old, state);
      writeRows(db, "warning", old.warnings, state.warnings, recordRow, old, state);
      db.exec("COMMIT");
      putAway(this.json);
    } catch (error) {
      this.close();
      // What it wrote may be there all the same.
      this.stored = this.readAgain();
      return `warnings not stored: ${message(error)}`;
    }
    this.stored = state;
    return undefined;
  }

  /** At plugin stop. The next save opens it again. */
  close(): void {
    this.db?.close();
    this.db = undefined;
  }

  private open(): DatabaseSync {
    if (this.db === undefined) {
      this.db = new DatabaseSync(this.file, { timeout: LOCK_WAIT_MS });
      // A save is on the disk before it returns, and so is the end of its journal.
      this.db.exec("PRAGMA synchronous = EXTRA");
    }
    return this.db;
  }

  private rows(): StoreState {
    const db = this.open();
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0) {
      return emptyState();
    }
    const [sources, warnings] = ["source", "warning"].map((table) =>
      version === STATE_VERSION ? jsonOf(db, table) : []
    );
    return decoded({ version, sources, warnings });
  }

  private readAgain(): StoreState | undefined {
    try {
      return this.rows();
    } catch {
      return undefined;
    }
  }
}

/** Keeps a file that is no longer used. */
function putAway(file: string): void {
  if (fs.existsSync(file)) {
    fs.renameSync(file, `${file}.old`);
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
