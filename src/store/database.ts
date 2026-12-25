import fs from "fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "url";
import {
  decodeState,
  healthRow,
  recordRow,
  STATE_VERSION,
  type Decoded,
  type RowOf
} from "./codec";
import { emptyState, type StoreState } from "./state";

export interface Loaded {
  readonly state: StoreState;
  /** Why the stored warnings were not used, when there were some. */
  readonly problem?: string;
}

/** How long SQLite waits for another process that has the file locked. */
const LOCK_WAIT_MS = 2000;

/** New tables, without an index of their own that could be damaged alone. */
const NEW_TABLES = ["source", "warning"]
  .map(
    (table) =>
      `DROP TABLE IF EXISTS ${table};` +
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
  /** What the rows say; `undefined` when that is not certain. The next save then writes them all. */
  private stored: StoreState | undefined;

  /** `file` is the database, and `json` the file that held the store up to version 0.1. */
  constructor(
    private readonly file: string,
    private readonly json: string
  ) {}

  /** At plugin start. A database that cannot be used is kept beside the new one as
   *  `<file>.unreadable` and reported, and the store starts empty. */
  load(): Loaded {
    if (!fs.existsSync(this.file)) {
      return this.loadJson() ?? { state: emptyState() };
    }
    // Before it is opened, which can leave an empty one.
    const hasLog = attempt(() => fs.statSync(`${this.file}-wal`).size > 0) === true;
    let problem = "the database is empty";
    try {
      const decoded = read(this.open());
      const loaded = decoded === undefined ? this.loadJson() : undefined;
      if (loaded !== undefined) {
        return loaded;
      }
      if (decoded?.ok === true) {
        this.stored = decoded.state;
        return { state: decoded.state };
      }
      problem = decoded?.problem ?? problem;
    } catch (error) {
      problem = message(error);
      this.close();
      const decoded = attempt(() => readAlone(this.file));
      if (decoded?.ok === true) {
        return {
          state: decoded.state,
          ...(hasLog && { problem: `stored warnings may lack the last changes: ${problem}` })
        };
      }
    }
    return this.setAside(this.file, problem);
  }

  /** Stores `state`; returns why it could not. */
  save(state: StoreState): string | undefined {
    const before = this.stored;
    try {
      const db = this.open();
      db.exec("BEGIN IMMEDIATE");
      if (before === undefined) {
        db.exec(`${NEW_TABLES} PRAGMA user_version = ${STATE_VERSION}`);
      }
      const old = before ?? emptyState();
      writeRows(db, "source", old.sources, state.sources, healthRow, old, state);
      writeRows(db, "warning", old.warnings, state.warnings, recordRow, old, state);
      db.exec("COMMIT");
    } catch (error) {
      // What it wrote may be there all the same.
      this.stored = undefined;
      this.close();
      return `warnings not stored: ${message(error)}`;
    }
    this.stored = state;
    if (before === undefined) {
      attempt(() => fs.rmSync(this.json, { force: true }));
    }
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
      // A save goes to a log first, and that is on the disk before the save returns.
      this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL");
    }
    return this.db;
  }

  /** What version 0.1 stored, `undefined` when there is none. The first save removes it. */
  private loadJson(): Loaded | undefined {
    let raw: string;
    try {
      raw = fs.readFileSync(this.json, "utf8");
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT"
        ? undefined
        : { state: emptyState(), problem: `stored warnings not read: ${message(error)}` };
    }
    try {
      const decoded = decodeState(JSON.parse(raw));
      return decoded.ok ? { state: decoded.state } : this.setAside(this.json, decoded.problem);
    } catch (error) {
      return this.setAside(this.json, message(error));
    }
  }

  private setAside(file: string, why: string): Loaded {
    this.close();
    // One that cannot be renamed stays, and the next save tells what it finds.
    for (const part of ["", "-wal"]) {
      attempt(() => fs.renameSync(file + part, `${file}.unreadable${part}`));
    }
    return { state: emptyState(), problem: `stored warnings not used: ${why}` };
  }
}

function attempt<T>(act: () => T): T | undefined {
  try {
    return act();
  } catch {
    return undefined;
  }
}

/** What the database holds; `undefined` when nothing was ever stored in it. */
function read(db: DatabaseSync): Decoded | undefined {
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (version === 0) {
    return undefined;
  }
  const [sources, warnings] = ["source", "warning"].map((table) =>
    version === STATE_VERSION ? rows(db, table) : []
  );
  return decodeState({ version, sources, warnings });
}

/** Reads the database without its log, which SQLite cannot make beside it on a disk that is full or
 *  cannot be written. */
function readAlone(file: string): Decoded | undefined {
  const url = pathToFileURL(file);
  url.searchParams.set("immutable", "1");
  const db = new DatabaseSync(url, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function rows(db: DatabaseSync, table: string): unknown[] {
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
