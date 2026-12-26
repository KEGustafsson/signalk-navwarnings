import fs from "fs";
import os from "os";
import path from "path";
import { DatabaseSync } from "node:sqlite";
import fc from "fast-check";
import { HOUR_MS, toIso } from "../../src/foundation/time";
import { decodeState, healthRow, recordRow, STATE_VERSION } from "../../src/store/codec";
import { StateDatabase, type Loaded } from "../../src/store/database";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState, type StoreState } from "../../src/store/state";
import { complete, incompleteRead, key, observation, source, T0, emptied } from "../helpers/make";

function sampleState(): StoreState {
  const parsed = observation(key(2), {
    hazard: "Wreck",
    hazardDetail: "Dangerous wreck",
    issued: toIso(T0 - HOUR_MS),
    validFrom: toIso(T0),
    validUntil: toIso(T0 + 48 * HOUR_MS),
    area: "Gulf of Finland",
    locality: "HELSINKI",
    cancels: [key(1), key(9)],
    geometry: [
      {
        provenance: "parsed",
        shape: {
          type: "Polygon",
          coordinates: [
            [
              [20, 60],
              [21, 60],
              [21, 61],
              [20, 60]
            ]
          ]
        },
        span: { lang: "en", start: 0, end: 7 }
      },
      {
        provenance: "source",
        shape: {
          type: "LineString",
          coordinates: [
            [20, 60],
            [21, 61]
          ]
        }
      }
    ]
  });
  let state = applyRead(
    emptyState(),
    complete("a", T0, [observation(key(1)), parsed]),
    source("a")
  );
  state = applyRead(
    state,
    complete("b", T0 + 1, [observation(key(3), { geometry: [], unlocatedReason: "no position" })]),
    source("b")
  );
  state = emptied("b", T0 + 2).reduce((s, r) => applyRead(s, r, source("b")), state);
  return applyRead(state, incompleteRead("b", T0 + 3), source("b"));
}

/** The rows of a state, as they are read back. */
function json(state: StoreState): unknown {
  return {
    version: STATE_VERSION,
    sources: [...state.sources].map(([id, h]) => JSON.parse(healthRow(h, id, state))),
    warnings: [...state.warnings].map(([k, r]) => JSON.parse(recordRow(r, k, state)))
  };
}

describe("stored form", () => {
  test("a state written and read back is the same state", () => {
    const state = sampleState();
    const decoded = decodeState(json(state));
    if (!decoded.ok) {
      throw new Error(decoded.problem);
    }
    expect(projectAll(decoded.state, T0 + 3)).toEqual(projectAll(state, T0 + 3));
    expect([...decoded.state.sources]).toEqual([...state.sources]);
    expect(json(decoded.state)).toEqual(json(state));
  });

  test("plan §6.1: an empty list held when the file was saved confirms nothing after a restart", () => {
    let state = applyRead(emptyState(), complete("a", T0, [observation(key(1))]), source("a"));
    state = applyRead(state, complete("a", T0 + 1, []), source("a"));
    expect(state.sources.get("a")?.lastFailure?.failure.kind).toBe("emptyUnconfirmed");
    const decoded = decodeState(json(state));
    if (!decoded.ok) {
      throw new Error(decoded.problem);
    }
    expect(decoded.state.sources.get("a")?.lastFailure?.failure.kind).toBe("completenessMarker");
    const after = applyRead(decoded.state, complete("a", T0 + 2, []), source("a"));
    expect(projectAll(after, T0 + 2).map((w) => w.state.status)).toEqual(["inForce"]);
    expect(after.sources.get("a")?.lastFailure?.failure.kind).toBe("emptyUnconfirmed");
  });

  test("what is not as the plugin writes it is refused whole, with the reason", () => {
    const good = json(sampleState()) as {
      version: number;
      warnings: { key: string; cancelled?: unknown; reports: Record<string, unknown>[] }[];
      sources: Record<string, unknown>[];
    };
    const damage: [string, (f: typeof good) => void][] = [
      ["stored version 99 is not supported", (f) => (f.version = 99)],
      ["warnings is not a list", (f) => ((f as { warnings: unknown }).warnings = {})],
      ["warning key is not a warning key", (f) => ((f.warnings[0] as { key: string }).key = "x")],
      ["has no report", (f) => ((f.warnings[0] as { reports: unknown[] }).reports = [])],
      [
        "firstSeen is not a time",
        (f) => ((f.warnings[0]?.reports[0] as Record<string, unknown>).firstSeen = "soon")
      ],
      ["text is empty", (f) => (obs(f, 0).text = {})],
      ["kind is unknown", (f) => (obs(f, 0).kind = "storm")],
      ["link is not text", (f) => delete obs(f, 0).link],
      ["holds a report of", (f) => (obs(f, 0).key = "OTHER-9-2026")],
      ["shape is not a point, line or polygon", (f) => (geom(f, 1).shape = { type: "Circle" })],
      [
        "shape is not a point, line or polygon",
        (f) => (geom(f, 0).shape = { type: "Point", coordinates: [200, 95] })
      ],
      [
        "shape is not a point, line or polygon",
        (f) => (geom(f, 1).shape = { type: "Polygon", coordinates: 5 })
      ],
      ["has no provenance", (f) => delete geom(f, 0).provenance],
      ["span is not an object", (f) => delete geom(f, 0).span],
      ["span has no offsets", (f) => (geom(f, 0).span = { lang: "en", start: "0", end: 7 })],
      [
        "cancelled by is not a warning key",
        (f) => ((f.warnings[0] as { cancelled: unknown }).cancelled = { by: 1, at: toIso(T0) })
      ],
      [
        "failure count is not a count",
        (f) => ((f.sources[0] as Record<string, unknown>).consecutiveFailures = -1)
      ],
      [
        "failure kind is not text",
        (f) =>
          ((f.sources[1] as { lastFailure: unknown }).lastFailure = { at: toIso(T0), failure: {} })
      ],
      [
        "geometry has a span outside its text",
        (f) => (geom(f, 0).span = { lang: "zz", start: 0, end: 7 })
      ],
      [
        "geometry has a span outside its text",
        (f) => (geom(f, 0).span = { lang: "en", start: -1, end: 7 })
      ],
      [
        "geometry has a span outside its text",
        (f) => (geom(f, 0).span = { lang: "en", start: 0, end: 999999 })
      ],
      [
        "geometry has a span outside its text",
        (f) => (geom(f, 0).span = { lang: "en", start: 5, end: 5 })
      ],
      ["is stored twice", (f) => f.warnings.push(structuredClone(f.warnings[0]) as never)],
      [
        "has two reports from a",
        (f) => f.warnings[0]?.reports.push(structuredClone(f.warnings[0]?.reports[0]) as never)
      ],
      ["source b is stored twice", (f) => f.sources.push(structuredClone(f.sources[1]) as never)],
      [
        "which cannot cancel it",
        (f) =>
          ((f.warnings[0] as { cancelled: unknown }).cancelled = {
            by: f.warnings[0]?.key,
            at: toIso(T0)
          })
      ],
      [
        "which cannot cancel it",
        (f) =>
          ((f.warnings[0] as { cancelled: unknown }).cancelled = {
            by: "OTHER-9-2026",
            at: toIso(T0)
          })
      ],
      [
        "failure count and last failure disagree",
        (f) => delete (f.sources[1] as { lastFailure?: unknown }).lastFailure
      ],
      [
        "failure count and last failure disagree",
        (f) => ((f.sources[0] as Record<string, unknown>).consecutiveFailures = 1)
      ],
      [
        "last attempt is neither its last failure nor its last complete read",
        (f) => ((f.sources[1] as Record<string, unknown>).lastAttempt = toIso(T0))
      ],
      [
        "last attempt is neither its last failure nor its last complete read",
        (f) => delete (f.sources[0] as { lastCompleteRead?: unknown }).lastCompleteRead
      ],
      ["cancelsSince is not an object", (f) => delete report(f, 1).cancelsSince],
      ["cancelsSince lacks", (f) => (report(f, 1).cancelsSince = { [key(1)]: toIso(T0) })],
      [
        "cancelsSince names a warning the report does not cancel",
        (f) => (report(f, 0).cancelsSince = { [key(9)]: toIso(T0) })
      ],
      [
        `cancelsSince ${key(9)} is not a time`,
        (f) => (report(f, 1).cancelsSince = { [key(1)]: toIso(T0), [key(9)]: "soon" })
      ],
      ["the file is not an object", () => undefined]
    ];
    const problems = damage.map(([, harm], i) => {
      const copy = structuredClone(good);
      harm(copy);
      const decoded = decodeState(i === damage.length - 1 ? [] : copy);
      return decoded.ok ? "accepted" : decoded.problem;
    });
    const unexpected = problems.filter((p, i) => !p.includes(damage[i]?.[0] ?? "?"));
    expect(unexpected).toEqual([]);
    expect(good.version).toBe(STATE_VERSION);
  });
});

type Stored = { warnings: { reports: Record<string, unknown>[] }[] };

/** The first report of warning `i` (key order: 1, 2, 3). Warning 2 cancels warnings 1 and 9. */
function report(file: Stored, i: number): Record<string, unknown> {
  return file.warnings[i]?.reports[0] as Record<string, unknown>;
}

/** The observation of the first report of warning `i`. */
function obs(file: Stored, i: number): Record<string, unknown> {
  return report(file, i).observation as Record<string, unknown>;
}

/** Geometry `g` of warning 2, which has a parsed polygon and a source line. */
function geom(file: Stored, g: number): Record<string, unknown> {
  return (obs(file, 1).geometry as Record<string, unknown>[])[g] as Record<string, unknown>;
}

describe("StateDatabase (plan §6.4)", () => {
  let dir: string;
  const at = (name: string): string => path.join(dir, name);
  const opened: StateDatabase[] = [];
  const open = (folder = dir): StateDatabase => {
    const db = new StateDatabase(
      path.join(folder, "warnings.sqlite"),
      path.join(folder, "warnings.json")
    );
    opened.push(db);
    return db;
  };
  /** What a new start loads. Windows renames no file that is open, so it is closed again. */
  const reload = (folder = dir): Loaded => {
    const db = open(folder);
    const loaded = db.load();
    db.close();
    return loaded;
  };
  /** What a state says, whatever the order it was read in. */
  const said = (state: StoreState): unknown => ({
    sources: Object.fromEntries(state.sources),
    warnings: Object.fromEntries(
      [...state.warnings].map(([k, r]) => [k, { ...r, reports: Object.fromEntries(r.reports) }])
    )
  });

  const full = (): never => {
    throw Object.assign(new Error("disk full"), { errcode: 13 });
  };

  /** Runs `act` in place of each SQL text that `which` matches, until `mockRestore`. */
  const inPlaceOf = (which: RegExp, act: (run: () => void) => void) => {
    const { exec } = DatabaseSync.prototype;
    return jest.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      text: string
    ) {
      const run = (): void => exec.call(this, text);
      if (which.test(text)) {
        act(run);
      } else {
        run();
      }
    });
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "navwarnings-state-"));
  });
  afterEach(() => {
    // Windows removes no file that is open.
    opened.splice(0).forEach((db) => db.close());
    fs.rmSync(dir, { recursive: true });
  });

  test("nothing stored: an empty store and no problem", () => {
    expect(open().load()).toEqual({ state: emptyState() });
  });

  test("a restart reads back what was saved, and one file is left", () => {
    const db = open();
    expect(db.save(sampleState())).toBeUndefined();
    db.close();
    expect(fs.readdirSync(dir)).toEqual(["warnings.sqlite"]);
    const loaded = reload();
    expect(loaded.problem).toBeUndefined();
    expect(projectAll(loaded.state, T0)).toEqual(projectAll(sampleState(), T0));
  });

  test("property: whenever the power goes, what loads is what was saved last", () => {
    const step = fc.record({
      from: fc.constantFrom("a", "b"),
      whole: fc.constantFrom(true, true, true, false),
      lists: fc.uniqueArray(fc.integer({ min: 1, max: 4 }), { maxLength: 4 }),
      text: fc.constantFrom("ONE", "TWO"),
      cancels: fc.constantFrom([], [], [key(1)])
    });
    let n = 0;
    const loadedFrom = (files: string): unknown => {
      const copy = at(`copy${(n += 1)}`);
      fs.cpSync(files, copy, { recursive: true });
      const { state, problem } = reload(copy);
      return problem ?? said(state);
    };
    fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 6 }), (steps) => {
        const files = at(`run${(n += 1)}`);
        fs.mkdirSync(files);
        const db = open(files);
        let { state } = db.load();
        const saved: unknown[] = [said(state)];
        const loaded: unknown[] = [];
        const spy = inPlaceOf(/^COMMIT/, (commit) => {
          // The power goes before the end of the save.
          loaded.push(loadedFrom(files));
          commit();
        });
        for (const [i, { from, whole, lists, text, cancels }] of steps.entries()) {
          const seen = lists.map((k) => observation(key(k), { text: { en: text }, cancels }));
          const read = whole
            ? complete(from, T0 + i, seen)
            : { ...incompleteRead(from, T0 + i), warnings: seen };
          state = applyRead(state, read, source(from));
          db.save(state);
          // As it is loaded (plan §6.1).
          saved.push(
            JSON.parse(
              JSON.stringify(said(state)).replaceAll("emptyUnconfirmed", "completenessMarker")
            )
          );
        }
        spy.mockRestore();
        expect([...loaded, loadedFrom(files)]).toEqual(saved);
        db.close();
      }),
      { numRuns: 100 }
    );
  });

  test("a read that finds everything as it was writes the row of its source alone", () => {
    const warnings = Array.from({ length: 50 }, (_, n) => observation(key(n + 1)));
    const db = open();
    const first = applyRead(emptyState(), complete("a", T0, warnings), source("a"));
    db.save(first);
    const watched = new DatabaseSync(at("warnings.sqlite"));
    watched.exec("CREATE TABLE seen(id TEXT)");
    for (const table of ["warning", "source"]) {
      watched.exec(
        `CREATE TRIGGER ${table}_seen AFTER INSERT ON ${table} BEGIN INSERT INTO seen VALUES (new.id); END`
      );
    }
    db.save(applyRead(first, complete("a", T0 + HOUR_MS, warnings), source("a")));
    expect(watched.prepare("SELECT id FROM seen").all()).toEqual([{ id: "a" }]);
    watched.close();
  });

  /** As version 0.1 stored a state in its one file. */
  const jsonOf = (state: StoreState): string => {
    const lists = [...state.warnings.values()].map((r) => ({
      ...r,
      reports: [...r.reports.values()]
    }));
    const sources = [...state.sources].map(([sourceId, health]) => ({ sourceId, ...health }));
    return JSON.stringify({ version: 1, savedAt: toIso(T0), warnings: lists, sources });
  };

  test("the file of version 0.1 stays until its content is in the database, also when a save fails", () => {
    const state = sampleState();
    fs.writeFileSync(at("warnings.json"), jsonOf(state));
    const db = open();
    expect(said(db.load().state)).toEqual(said(state));
    const spy = inPlaceOf(/^COMMIT/, full);
    expect(db.save(state)).toBe("warnings not stored: disk full");
    spy.mockRestore();
    expect(said(reload().state)).toEqual(said(state));
    expect(db.save(state)).toBeUndefined();
    db.close();
    expect(fs.readdirSync(dir)).toEqual(["warnings.json.old", "warnings.sqlite"]);
    expect(said(reload().state)).toEqual(said(state));
  });

  test("one beside a database is not read, is named in the status and kept", () => {
    const db = open();
    db.save(sampleState());
    db.close();
    const other = applyRead(emptyState(), complete("a", T0, [observation(key(7))]), source("a"));
    fs.writeFileSync(at("warnings.json"), jsonOf(other));
    const next = open();
    const { state, problem } = next.load();
    expect(said(state)).toEqual(said(sampleState()));
    expect(problem).toBe("stored warnings not used: there is a database beside warnings.json");
    expect(next.save(state)).toBeUndefined();
    next.close();
    expect(fs.readFileSync(at("warnings.json.old"), "utf8")).toBe(jsonOf(other));
    expect(reload().problem).toBeUndefined();
  });

  test.each([
    ["whole", complete("a", T0 + HOUR_MS, [observation(key(5))])],
    ["in part", incompleteRead("a", T0 + HOUR_MS, [observation(key(5), { cancels: [key(1)] })])]
  ])("one that is still there does not undo what was saved since, a read %s", (_, read) => {
    fs.writeFileSync(at("warnings.json"), jsonOf(sampleState()));
    fs.mkdirSync(at("warnings.json.old"));
    const db = open();
    const next = applyRead(db.load().state, read, source("a"));
    expect(db.save(next)).toMatch(/^warnings not stored: .*rename/);
    expect(said(reload().state)).toEqual(said(next));
  });

  test.each([
    ["warnings.json", '{"version":1,"warnings":[{"key":"A-1-2026"'],
    ["warnings.sqlite", "no database ".repeat(1_000)]
  ])("a damaged %s is reported, not half used, and kept", (name, content) => {
    fs.writeFileSync(at(name), content);
    const db = open();
    const loaded = db.load();
    expect(loaded.state).toEqual(emptyState());
    expect(loaded.problem).toMatch(/^stored warnings not used: /);
    expect(db.save(sampleState())).toBeUndefined();
    expect(fs.readFileSync(at(`${name}.old`), "utf8")).toBe(content);
    expect(said(reload().state)).toEqual(said(sampleState()));
  });

  test("one is read when the database beside it is damaged", () => {
    fs.writeFileSync(at("warnings.sqlite"), "no database ".repeat(1_000));
    fs.writeFileSync(at("warnings.json"), jsonOf(sampleState()));
    const { state, problem } = reload();
    expect(said(state)).toEqual(said(sampleState()));
    expect(problem).toMatch(/^stored warnings not used: .*file is not a database$/);
  });

  test("a database of another version, or with a row that is not as the plugin writes it, is not used", () => {
    for (const [harm, problem] of [
      ["PRAGMA user_version = 99", "stored version 99 is not supported"],
      ["UPDATE warning SET json = '{}'", "warning key is not a warning key"]
    ] as const) {
      const db = open();
      db.save(sampleState());
      db.close();
      const other = new DatabaseSync(at("warnings.sqlite"));
      other.exec(harm);
      other.close();
      const after = open();
      expect(after.load().problem).toBe(`stored warnings not used: ${problem}`);
      after.close();
    }
  });

  test("one that cannot be opened is reported and kept", () => {
    fs.mkdirSync(at("warnings.sqlite"));
    const db = open();
    expect(db.load().problem).toMatch(/^stored warnings not used: .*unable to open database file$/);
    expect(db.save(sampleState())).toBeUndefined();
    expect(said(reload().state)).toEqual(said(sampleState()));
    expect(fs.statSync(at("warnings.sqlite.old")).isDirectory()).toBe(true);
  });

  test("an empty database is reported", () => {
    fs.writeFileSync(at("warnings.sqlite"), "");
    expect(open().load().problem).toBe("stored warnings not used: the database is empty");
  });

  test("one that cannot be used and cannot be renamed is reported, and not overwritten", () => {
    const first = open();
    first.save(sampleState());
    first.close();
    const other = new DatabaseSync(at("warnings.sqlite"));
    other.exec("PRAGMA user_version = 99");
    fs.mkdirSync(at("warnings.sqlite.old"));
    const db = open();
    expect(db.load().problem).toBe("stored warnings not used: stored version 99 is not supported");
    for (let i = 0; i < 2; i += 1) {
      expect(db.save(sampleState())).toMatch(/^warnings not stored: .*rename/);
    }
    expect(other.prepare("SELECT count(*) AS n FROM warning").get()).toEqual({ n: 3 });
    other.close();
    fs.rmdirSync(at("warnings.sqlite.old"));
    expect(db.save(sampleState())).toBeUndefined();
    expect(said(reload().state)).toEqual(said(sampleState()));
  });

  test.each([
    ["was not stored", (_: () => void) => full()],
    ["was stored all the same", (commit: () => void) => (commit(), full())]
  ])("after a save that failed and %s the next one stores all", (_, act) => {
    const db = open();
    let state = applyRead(emptyState(), complete("a", T0, [observation(key(1))]), source("a"));
    db.save(state);
    const spy = inPlaceOf(/^COMMIT/, act);
    // The failed save has warning 1 withdrawn, and the next one has it back.
    expect(
      db.save(applyRead(state, complete("a", T0 + 1, [observation(key(2))]), source("a")))
    ).toBe("warnings not stored: disk full");
    spy.mockRestore();
    state = applyRead(state, complete("b", T0 + 2, [observation(key(3))]), source("b"));
    expect(db.save(state)).toBeUndefined();
    expect(said(reload().state)).toEqual(said(state));
  });

  test("saves that fail one after the other leave the database as it was last saved", () => {
    const db = open();
    db.save(sampleState());
    const read = complete("a", T0 + HOUR_MS, [observation(key(5))]);
    const next = applyRead(sampleState(), read, source("a"));
    // As when no more files can be opened.
    const spy = inPlaceOf(/^(COMMIT|PRAGMA)/, full);
    for (let i = 0; i < 3; i += 1) {
      expect(db.save(next)).toBe("warnings not stored: disk full");
    }
    spy.mockRestore();
    expect(fs.readdirSync(dir)).toEqual(["warnings.sqlite"]);
    expect(said(reload().state)).toEqual(said(sampleState()));
    expect(db.save(next)).toBeUndefined();
    expect(said(reload().state)).toEqual(said(next));
  });

  test("one that is damaged or removed while the server runs is made again from the store", () => {
    const db = open();
    const state = sampleState();
    db.save(state);
    fs.writeFileSync(at("warnings.sqlite"), "no database ".repeat(1_000));
    expect(db.save(applyRead(state, incompleteRead("a", T0 + HOUR_MS), source("a")))).toMatch(
      /^warnings not stored: .*file is not a database$/
    );
    expect(db.save(state)).toBeUndefined();
    expect(said(reload().state)).toEqual(said(state));
    db.close();
    fs.rmSync(at("warnings.sqlite"));
    expect(db.save(state)).toBeUndefined();
    expect(said(reload().state)).toEqual(said(state));
  });

  describe("a journal that a cut save left", () => {
    const listed = Array.from({ length: 50 }, (_, n) => observation(key(n + 1)));
    const first = applyRead(emptyState(), complete("a", T0, listed), source("a"));
    const next = applyRead(first, complete("a", T0 + HOUR_MS, listed.slice(9)), source("a"));

    /** Stores `first`, and gives the files as they are while all rows are written over. */
    const cut = (db = open()): { readonly database: Buffer; readonly journal: Buffer } => {
      db.save(first);
      db.close();
      const other = new DatabaseSync(at("warnings.sqlite"));
      other.exec("PRAGMA cache_size = 1; BEGIN; UPDATE warning SET json = 'x'");
      const files = {
        database: fs.readFileSync(at("warnings.sqlite")),
        journal: fs.readFileSync(at("warnings.sqlite-journal"))
      };
      other.exec("ROLLBACK");
      other.close();
      return files;
    };

    test("is not written into the new database", () => {
      const db = open();
      const { journal } = cut(db);
      fs.writeFileSync(at("warnings.sqlite-journal"), journal);
      expect(db.save(next)).toBeUndefined();
      expect(said(reload().state)).toEqual(said(next));
    });

    test("is not taken for that of another database that was not used", () => {
      const { journal } = cut();
      fs.writeFileSync(at("warnings.sqlite"), "no database ".repeat(1_000));
      fs.writeFileSync(at("warnings.sqlite.old-journal"), journal);
      expect(open().save(next)).toBeUndefined();
      expect(fs.readdirSync(dir)).toEqual(["warnings.sqlite", "warnings.sqlite.old"]);
    });

    test.each<readonly [string, () => void]>([
      ["", () => undefined],
      [
        ", also when the move of the two was cut",
        () => fs.renameSync(at("warnings.sqlite"), at("warnings.sqlite.old"))
      ],
      [
        ", also when it could not be moved at first",
        () => {
          fs.mkdirSync(at("warnings.sqlite.old-journal"));
          expect(open().save(next)).toMatch(/^warnings not stored: /);
          fs.rmdirSync(at("warnings.sqlite.old-journal"));
        }
      ]
    ])("is kept with a database that was not used%s", (_, before) => {
      const { database, journal } = cut();
      fs.writeFileSync(at("warnings.sqlite"), database);
      fs.writeFileSync(at("warnings.sqlite-journal"), journal);
      before();
      const db = open();
      const spy = inPlaceOf(/^PRAGMA/, full);
      db.load();
      spy.mockRestore();
      expect(db.save(next)).toBeUndefined();
      db.close();
      expect(said(reload().state)).toEqual(said(next));
      const kept = new StateDatabase(at("warnings.sqlite.old"), at("none"));
      opened.push(kept);
      expect(said(kept.load().state)).toEqual(said(first));
    });
  });
});
