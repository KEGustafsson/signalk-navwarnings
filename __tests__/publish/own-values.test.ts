import fc from "fast-check";
import { PLUGIN_ID } from "../../src/foundation/ids";
import type { NotificationValue, PathValue } from "../../src/publish/notifications";
import { OwnValues } from "../../src/publish/own-values";

/** Plan §7.2: what is sent is sent again until the server shows it. */

const T0 = Date.UTC(2026, 11, 24, 12);

/** A server that keeps the last value of each path, as signalk-server does, and can remove them. */
function server(withCache = true) {
  const tree = new Map<string, NotificationValue>();
  const givenAt = new Map<string, string>();
  const sent: (readonly PathValue[])[] = [];
  const removed: string[] = [];
  const errors: unknown[] = [];
  const is = {
    nowMs: T0,
    /** What it loses without a word. */
    loses: (_: PathValue): boolean => false,
    /** What a filter makes of the rest. */
    makes: (value: NotificationValue) => value,
    /** Whether a send throws, before or after the server has taken the values. */
    refuses: undefined as "before" | "after" | undefined,
    /** Whether its data tree can be read, and how it shows this plugin's value. */
    reads: true,
    shows: (own: object | undefined): unknown => own
  };
  /** The server is given a value at a path of this plugin. */
  const give = (p: string, value: NotificationValue): void => {
    tree.set(p, value);
    givenAt.set(p, new Date(is.nowMs).toISOString());
  };
  const app = {
    getSelfPath: (p: string): unknown => {
      if (!is.reads) {
        throw new Error("no tree");
      }
      if (p === "navigation.position") {
        return { $source: "gps", value: {} };
      }
      const own = { $source: PLUGIN_ID, value: tree.get(p), timestamp: givenAt.get(p) };
      return is.shows(tree.has(p) ? own : undefined);
    },
    ...(withCache && {
      deltaCache: {
        removeSource: (ref: string) => {
          removed.push(ref);
          tree.clear();
        }
      }
    })
  };
  const own = new OwnValues(
    app,
    (values) => {
      sent.push(values);
      if (is.refuses === "before") {
        throw new Error("refused");
      }
      values.filter((v) => !is.loses(v)).forEach((v) => give(v.path, is.makes(v.value)));
      if (is.refuses === "after") {
        throw new Error("refused");
      }
    },
    (e) => errors.push(e),
    () => is.nowMs
  );
  /** The seconds at which something was sent again, evaluating every second. */
  const evaluate = (seconds: number): number[] =>
    Array.from({ length: seconds }, (_, n) => n + 1).filter(() => {
      const before = sent.length;
      is.nowMs += 1000;
      own.update([]);
      return sent.length > before;
    });
  return { own, is, tree, give, sent, removed, errors, app, evaluate };
}

const warn = (n: number): NotificationValue => ({
  state: "warn",
  method: ["visual", "sound"],
  message: `warning ${n}`
});
const alert: NotificationValue = { state: "alert", method: ["visual"], message: "" };
const normal: NotificationValue = { state: "normal", method: [], message: "" };
const path = (n: number) => `notifications.navigation.navWarnings.w${n}`;
const isEnd = ({ value }: { value: NotificationValue }) => value.state === "normal";

describe("what the server holds from this plugin", () => {
  test("removeAll removes it, and once", () => {
    const s = server();
    s.tree.set("resources.notes.X", normal);
    s.own.removeAll();
    s.own.removeAll();
    expect([s.removed, s.tree.size, s.sent]).toEqual([[PLUGIN_ID], 0, []]);
  });

  test("an ended path stays as it ended while another is raised, which is not sent again", () => {
    const s = server();
    s.own.update([1, 2].map((n) => ({ path: path(n), value: warn(n) })));
    s.own.update([{ path: path(1), value: normal }]);
    // Before: every value was removed, and the one of path 2 sent again, with its sound.
    expect(s.sent.slice(1)).toEqual([[{ path: path(1), value: normal }]]);
    expect([s.removed, s.tree.get(path(1)), s.tree.get(path(2))]).toEqual([[], normal, warn(2)]);
    s.own.update([{ path: path(2), value: normal }]);
    expect([s.removed, s.tree.size, s.sent.length]).toEqual([[PLUGIN_ID], 0, 3]);
  });

  test("a removal that throws is reported, and made at the stop or after the next end", () => {
    const s = server();
    const cache = (s.app as { deltaCache: { removeSource: (ref: string) => void } }).deltaCache;
    const remove = cache.removeSource;
    cache.removeSource = () => {
      throw new Error("no cache");
    };
    s.own.update([{ path: path(1), value: warn(1) }]);
    s.own.update([{ path: path(1), value: normal }]);
    expect(s.errors).toEqual([new Error("no cache")]);
    cache.removeSource = remove;
    s.own.removeAll();
    expect([s.tree.size, s.removed]).toEqual([0, [PLUGIN_ID]]);
  });

  test("the last end is followed by a removal at once, also when the server lost it", () => {
    const s = server();
    s.own.update([{ path: path(1), value: warn(1) }]);
    s.is.loses = () => true;
    s.own.update([{ path: path(1), value: normal }]);
    expect([s.removed, s.tree.size]).toEqual([[PLUGIN_ID], 0]);
  });
});

describe("what has not arrived", () => {
  const cases: [string, NotificationValue[], NotificationValue][] = [
    ["a notification", [], warn(1)],
    ["a warn in place of an alert", [alert], warn(1)],
    ["a new text", [warn(2)], warn(1)],
    ["an end", [warn(1)], normal]
  ];

  test.each([
    ...cases.map((of) => ["the server loses", ...of] as const),
    ...cases.map((of) => ["is refused", ...of] as const)
  ])(
    "when it %s, %s is sent again after 1 s, then after twice as long each time and at most every 60 s, until the server shows it",
    (how, _, before, value) => {
      const s = server();
      before.forEach((of) => s.own.update([{ path: path(1), value: of }]));
      s.is.nowMs += 1000;
      const values = [{ path: path(1), value }];
      const until = (of: number): void => {
        s.is.refuses = how === "is refused" && of < 130 ? "before" : undefined;
        s.is.loses = () => how === "the server loses" && of < 130;
      };
      until(0);
      s.own.update(values);
      const at = Array.from({ length: 600 }, (__, n) => n + 1).filter((second) => {
        until(second);
        return s.evaluate(1).length > 0;
      });
      expect(at).toEqual([1, 3, 7, 15, 31, 63, 123, 183]);
      expect(s.sent.slice(before.length)).toEqual(Array(9).fill(values));
      expect([...s.tree]).toEqual(isEnd({ value }) ? [] : [[path(1), value]]);
    }
  );

  test("one that arrived though its send threw is not sent again, also when that shows only later", () => {
    for (const reads of [true, false]) {
      const s = server();
      Object.assign(s.is, { refuses: "after", reads });
      s.own.update([{ path: path(1), value: warn(1) }]);
      expect(s.errors).toContainEqual(new Error("refused"));
      Object.assign(s.is, { refuses: undefined, reads: true });
      expect(s.evaluate(100)).toEqual([]);
    }
  });

  test("each is sent again on its own, and the raised ones that arrived are left as they are", () => {
    // A removal would take them too, and what loses the end may lose them when they are sent again.
    const s = server();
    s.own.update([1, 2].map((n) => ({ path: path(n), value: warn(n) })));
    const values = [
      { path: path(1), value: normal },
      { path: path(3), value: warn(3) }
    ];
    s.is.nowMs += 1000;
    s.is.loses = () => true;
    s.own.update(values);
    s.is.loses = isEnd;
    expect(s.evaluate(1)).toEqual([1]);
    expect(s.sent.slice(2)).toEqual(values.map((v) => [v]));
    expect([s.removed, s.tree.get(path(2)), s.tree.get(path(3))]).toEqual([[], warn(2), warn(3)]);
  });

  test("a later value takes its place, and one that was only late is not sent again", () => {
    const s = server();
    s.own.update([{ path: path(1), value: warn(1) }]);
    s.is.nowMs += 1000;
    s.is.loses = () => true;
    s.own.update([{ path: path(1), value: normal }]);
    s.own.update([{ path: path(1), value: warn(1) }]);
    s.own.update([]);
    s.give(path(1), warn(1));
    expect(s.evaluate(100)).toEqual([]);
    expect(s.sent).toHaveLength(3);
  });

  test("an end has not arrived when the user acknowledges the notification", () => {
    // The server gives the notification again then, with a new time.
    const s = server();
    s.own.update([{ path: path(1), value: warn(1) }]);
    s.is.loses = () => true;
    s.own.update([{ path: path(1), value: normal }]);
    s.is.loses = () => false;
    s.give(path(1), { ...warn(1), method: [] });
    expect(s.evaluate(100)).toEqual([1]);
    expect(s.sent.at(-1)).toEqual([{ path: path(1), value: normal }]);
  });

  test("a value that a filter changes has arrived, and what is sent stays as it was", () => {
    const s = server();
    s.is.makes = (value) => Object.assign(value, { state: "alert", message: "changed" });
    const values = [{ path: path(1), value: warn(1) }];
    s.own.update(values);
    expect(s.evaluate(100)).toEqual([]);
    expect(values).toEqual([{ path: path(1), value: warn(1) }]);
  });

  test("while the data tree cannot be read nothing is sent again, and then only what was lost", () => {
    const s = server();
    s.own.update([
      { path: path(1), value: warn(1) },
      { path: path(2), value: alert }
    ]);
    s.is.nowMs += 1000;
    const lost = [
      { path: path(1), value: normal },
      { path: path(2), value: warn(2) }
    ];
    s.is.reads = false;
    s.is.loses = (v) => v.path !== path(3);
    s.own.update([...lost, { path: path(3), value: warn(3) }]);
    s.is.loses = () => false;
    expect(s.evaluate(100)).toEqual([]);
    expect(s.errors[0]).toEqual(new Error("no tree"));
    s.is.reads = true;
    expect(s.evaluate(100)).toEqual([1]);
    expect(s.sent.slice(2)).toEqual(lost.map((v) => [v]));
  });

  test("another source's value at the path is not this plugin's, whose own is looked for beside it", () => {
    const other = { $source: "other", value: normal, timestamp: new Date(T0 + 9e6).toISOString() };
    const beside = (own?: object) => ({ ...other, values: { other, [PLUGIN_ID]: own } });
    const again = [
      { shows: () => other, loses: false },
      { shows: beside, loses: true },
      { shows: beside, loses: false }
    ].map(({ shows, loses }) => {
      const s = server(false);
      s.own.update([{ path: path(1), value: warn(1) }]);
      s.is.nowMs += 1000;
      Object.assign(s.is, { shows, loses: () => loses });
      s.own.update([{ path: path(1), value: normal }]);
      return s.evaluate(1).length;
    });
    expect(again).toEqual([1, 1, 0]);
  });

  test("a server that names no source or time, or has no data tree, is sent nothing again", () => {
    const nodes = [undefined, { value: {} }, { $source: PLUGIN_ID, value: normal }];
    const sent: unknown[] = [];
    let nowMs = T0;
    for (const app of [{}, ...nodes.map((node) => ({ getSelfPath: () => node }))]) {
      const own = new OwnValues(
        app,
        (values) => sent.push(values),
        () => undefined,
        () => nowMs
      );
      own.update([{ path: path(1), value: warn(1) }]);
      nowMs += 100_000;
      own.update([]);
    }
    expect(sent).toHaveLength(4);
  });

  test("a clock that is set back holds nothing up", () => {
    const s = server();
    s.is.loses = () => true;
    s.own.update([{ path: path(1), value: warn(1) }]);
    s.is.nowMs -= 3_600_000;
    s.own.update([]);
    expect(s.sent).toHaveLength(2);
  });

  test("property: once all gets through, the server and a client show what is raised and nothing else, and nothing is sent again", () => {
    const step = fc.record({
      // A send has one value for a path.
      changes: fc.uniqueArray(
        fc.record({
          n: fc.integer({ min: 0, max: 3 }),
          value: fc.constantFrom(warn(0), warn(1), alert, normal)
        }),
        { maxLength: 4, selector: ({ n }) => n }
      ),
      loses: fc.constantFrom("nothing", "ends", "all"),
      refuses: fc.constantFrom(undefined, undefined, "before", "after"),
      reads: fc.boolean(),
      seconds: fc.integer({ min: 1, max: 9 })
    });
    const raisedOf = (of: Iterable<[string, NotificationValue]>) =>
      JSON.stringify([...of].filter(([, value]) => !isEnd({ value })).sort());
    fc.assert(
      fc.property(fc.array(step, { maxLength: 8 }), fc.boolean(), (steps, withCache) => {
        const s = server(withCache);
        const wanted = new Map<string, NotificationValue>();
        // What a client that listens all the time shows: a removal tells it nothing.
        const client = new Map<string, NotificationValue>();
        /** The paths whose last value arrived. */
        const arrived = new Set<string>();
        const { set } = s.tree;
        s.tree.set = (p, value) => {
          client.set(p, value);
          arrived.add(p);
          return set.call(s.tree, p, value);
        };
        // A raised one that arrived stays in the server, whatever is lost.
        const held = () =>
          [...wanted].every(([p, value]) => isEnd({ value }) || !arrived.has(p) || s.tree.has(p));
        const during = steps.every(({ changes, loses, refuses, reads, seconds }) => {
          const values = changes.map(({ n, value }) => ({ path: path(n), value }));
          // The server gives the time in milliseconds: two values within one cannot be told apart.
          s.is.nowMs += 1;
          for (const v of values) {
            wanted.set(v.path, v.value);
            arrived.delete(v.path);
          }
          s.is.loses = (v) => loses === "all" || (loses === "ends" && isEnd(v));
          Object.assign(s.is, { refuses, reads });
          s.own.update(values);
          s.evaluate(seconds);
          return held();
        });
        const faults = steps.some((of) => of.loses !== "nothing" || of.refuses || !of.reads);
        const sent = s.sent.length;
        Object.assign(s.is, { loses: () => false, refuses: undefined, reads: true });
        s.evaluate(60);
        return (
          during &&
          (faults || sent === steps.filter(({ changes }) => changes.length > 0).length) &&
          raisedOf(s.tree) === raisedOf(wanted) &&
          raisedOf(client) === raisedOf(wanted) &&
          (!withCache || raisedOf(wanted) !== "[]" || s.tree.size === 0) &&
          s.evaluate(130).length === 0
        );
      }),
      { numRuns: 300 }
    );
  });
});
