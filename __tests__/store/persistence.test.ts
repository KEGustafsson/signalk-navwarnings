import fs from "fs";
import os from "os";
import path from "path";
import { HOUR_MS, toIso } from "../../src/foundation/time";
import { decodeState, encodeState, STATE_VERSION } from "../../src/store/codec";
import { StateFile } from "../../src/store/persistence";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState, type StoreState } from "../../src/store/state";
import { complete, incompleteRead, key, observation, source, T0, emptied } from "../helpers/make";

/**
 * A save started before `stop()` may still create its temporary file while the
 * directory is removed (seen on macOS as ENOTEMPTY), so the removal is retried.
 */
const REMOVE_DIR = { recursive: true, force: true, maxRetries: 10, retryDelay: 20 } as const;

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

function json(state: StoreState): unknown {
  return JSON.parse(JSON.stringify(encodeState(state, toIso(T0))));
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

  test("a file that is not what the plugin writes is refused whole, with the reason", () => {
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

describe("StateFile (plan §6.4)", () => {
  let dir: string;
  let file: string;
  /** One entry per write: what went wrong, or `undefined` when it was stored. */
  const results: (string | undefined)[] = [];
  const open = (): StateFile =>
    new StateFile(
      file,
      () => T0,
      (problem) => results.push(problem)
    );

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "navwarnings-state-"));
    file = path.join(dir, "warnings.json");
    results.length = 0;
  });
  afterEach(() => {
    fs.rmSync(dir, REMOVE_DIR);
  });

  test("no file: an empty store and no problem", () => {
    expect(open().load()).toEqual({ state: emptyState() });
  });

  test("a restart reads back what was saved, and no temporary file is left", async () => {
    const state = sampleState();
    const saver = open();
    saver.save(state);
    await saver.idle();
    const loaded = open().load();
    expect(loaded.problem).toBeUndefined();
    expect(projectAll(loaded.state, T0)).toEqual(projectAll(state, T0));
    expect(fs.readdirSync(dir)).toEqual(["warnings.json"]);
    expect(results).toEqual([undefined]);
  });

  test("a save is on the disk before it takes the file's name, so a power cut leaves one of the two", async () => {
    const write = jest.spyOn(fs.promises, "writeFile");
    try {
      const saver = open();
      saver.save(sampleState());
      await saver.idle();
      expect(write.mock.calls.map(([to, , options]) => [to, options])).toEqual([
        [`${file}.tmp`, { flush: true }]
      ]);
    } finally {
      write.mockRestore();
    }
  });

  test("of several saves made while one is being written, the last one is on disk", async () => {
    const saver = open();
    saver.save(emptyState());
    saver.save(emptyState());
    saver.save(sampleState());
    await saver.idle();
    expect(open().load().state.warnings.size).toBe(3);
    await expect(saver.idle()).resolves.toBeUndefined();
  });

  test("a damaged file is reported, set aside and not half used", () => {
    fs.writeFileSync(file, '{"version":1,"warnings":[{"key":"A-1-2026"');
    const loaded = open().load();
    expect(loaded.state).toEqual(emptyState());
    expect(loaded.problem).toMatch(/^stored warnings not used: /);
    expect(fs.readdirSync(dir)).toEqual(["warnings.json.unreadable"]);
  });

  test("a file of another version is reported and set aside", () => {
    fs.writeFileSync(file, JSON.stringify({ version: 2, warnings: [], sources: [] }));
    expect(open().load().problem).toBe(
      "stored warnings not used: stored version 2 is not supported"
    );
  });

  test("a file that cannot be read is reported, and set aside only when a save needs its place", async () => {
    const state = sampleState();
    const whole = open();
    whole.save(state);
    await whole.idle();
    const stored = fs.readFileSync(file, "utf8");
    const failing = jest.spyOn(fs, "readFileSync").mockImplementationOnce(() => {
      throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
    });
    const second = open();
    expect(second.load().problem).toBe("stored warnings not read: EIO: i/o error, read");
    failing.mockRestore();
    // A start before any save loads what is there.
    expect(json(open().load().state)).toEqual(json(state));
    second.save(emptyState());
    await second.idle();
    expect(fs.readdirSync(dir).sort()).toEqual(["warnings.json", "warnings.json.unreadable"]);
    expect(fs.readFileSync(`${file}.unreadable`, "utf8")).toBe(stored);
    expect(open().load()).toEqual({ state: emptyState() });
  });

  /** A store file, and an instance whose read of it failed. */
  async function unread() {
    const state = sampleState();
    const whole = open();
    whole.save(state);
    await whole.idle();
    const failing = jest.spyOn(fs, "readFileSync").mockImplementationOnce(() => {
      throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
    });
    const second = open();
    second.load();
    failing.mockRestore();
    results.length = 0;
    return { state, second };
  }

  /** Runs `during` with every rename to `to` failing, as when the power goes or access is refused. */
  async function withoutRenameTo(to: string, during: () => Promise<void>) {
    const { rename } = fs.promises;
    const spy = jest.spyOn(fs.promises, "rename").mockImplementation(async (from, dest) => {
      if (dest === to) {
        throw new Error("refused");
      }
      await rename(from, dest);
    });
    try {
      await during();
    } finally {
      spy.mockRestore();
    }
  }

  /** As on a file system without hard links. */
  const withoutLinks = () =>
    jest.spyOn(fs.promises, "link").mockRejectedValue(new Error("EPERM: operation not permitted"));

  test("a save cut short after a file that could not be read leaves it in its place", async () => {
    const { state, second } = await unread();
    await withoutRenameTo(file, async () => {
      second.save(emptyState());
      await second.idle();
    });
    expect(fs.readdirSync(dir).sort()).toEqual([
      "warnings.json",
      "warnings.json.tmp",
      "warnings.json.unreadable"
    ]);
    expect(json(open().load().state)).toEqual(json(state));
  });

  test("without hard links it is copied, so a save cut short leaves it in its place too", async () => {
    // Before: it was moved, and an earlier version of the plugin then found no file.
    const { state, second } = await unread();
    const link = withoutLinks();
    try {
      await withoutRenameTo(file, async () => {
        second.save(emptyState());
        await second.idle();
      });
    } finally {
      link.mockRestore();
    }
    expect(json(open().load().state)).toEqual(json(state));
    expect(fs.readFileSync(`${file}.unreadable`, "utf8")).toBe(fs.readFileSync(file, "utf8"));
  });

  test("one that can be given no second name and not copied is not replaced, and that is reported", async () => {
    const { state, second } = await unread();
    const spies = [
      withoutLinks(),
      jest.spyOn(fs.promises, "copyFile").mockRejectedValue(new Error("EIO: i/o error, copyfile"))
    ];
    try {
      second.save(emptyState());
      await second.idle();
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    expect(results).toEqual(["warnings not stored: EIO: i/o error, copyfile"]);
    expect(json(open().load().state)).toEqual(json(state));
  });

  test("a file that could not be read and cannot be set aside is not replaced, and that is reported", async () => {
    const { state, second } = await unread();
    await withoutRenameTo(`${file}.unreadable`, async () => {
      second.save(emptyState());
      await second.idle();
    });
    expect(results).toEqual(["warnings not stored: refused"]);
    expect(json(open().load().state)).toEqual(json(state));
    second.save(emptyState());
    await second.idle();
    expect(results.at(-1)).toBeUndefined();
    expect(open().load()).toEqual({ state: emptyState() });
  });

  test("a file that could not be read and is gone since does not stop the saves", async () => {
    const { second } = await unread();
    fs.rmSync(file);
    second.save(emptyState());
    await second.idle();
    expect([results, fs.readdirSync(dir)]).toEqual([[undefined], ["warnings.json"]]);
  });

  test("a save that fails is reported and the next save still runs", async () => {
    const saver = new StateFile(
      path.join(dir, "missing", "warnings.json"),
      () => T0,
      (problem) => results.push(problem)
    );
    saver.save(emptyState());
    await saver.idle();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatch(/^warnings not stored: /);
    fs.mkdirSync(path.join(dir, "missing"));
    saver.save(emptyState());
    await saver.idle();
    expect(results).toEqual([results[0], undefined]);
    expect(fs.existsSync(path.join(dir, "missing", "warnings.json"))).toBe(true);
  });
});
