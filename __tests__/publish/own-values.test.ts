import fc from "fast-check";
import { PLUGIN_ID } from "../../src/foundation/ids";
import type { NotificationValue, PathValue } from "../../src/publish/notifications";
import { OwnValues } from "../../src/publish/own-values";

/** A server that keeps the last value of each path, as signalk-server does, and can remove them. */
function server(withCache = true) {
  const tree = new Map<string, PathValue["value"]>();
  /** When it took the value of each path. */
  const taken = new Map<string, string>();
  const sent: (readonly PathValue[])[] = [];
  const removed: string[] = [];
  const errors: unknown[] = [];
  /** What it loses without a word, what a filter makes of the rest, whether its data tree can be
   *  read, and how that shows this plugin's value. */
  const is = {
    loses: (_: PathValue): boolean => false,
    makes: (value: PathValue["value"]) => value,
    reads: true,
    shows: (own: object | undefined): unknown => own,
    nowMs: 0
  };
  const app = {
    getSelfPath: (p: string): unknown => {
      if (!is.reads) {
        throw new Error("no tree");
      }
      if (p === "navigation.position") {
        return { $source: "gps", value: {} };
      }
      const own = { $source: PLUGIN_ID, value: tree.get(p), timestamp: taken.get(p) };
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
  /** The server takes a value at a path of this plugin. */
  const take = (p: string, value: PathValue["value"]): void => {
    tree.set(p, value);
    taken.set(p, `${++takes}`);
  };
  let takes = 0;
  const own = new OwnValues(
    app,
    (values) => {
      sent.push(values);
      values.filter((v) => !is.loses(v)).forEach((v) => take(v.path, is.makes(v.value)));
    },
    (e) => errors.push(e),
    () => is.nowMs
  );
  /** The seconds at which something was sent again, evaluating every second. */
  const evaluate = (seconds: number): number[] =>
    Array.from({ length: seconds }, (_, n) => n + 1).filter(() => {
      const before = sent.length;
      is.nowMs += 1000;
      own.sendAgain();
      return sent.length > before;
    });
  return { own, is, tree, take, sent, removed, errors, app, evaluate };
}

const alert = (n: number): NotificationValue => ({
  state: "alert",
  method: ["visual"],
  message: `warning ${n}`
});
const warn: NotificationValue = { state: "warn", method: ["visual"], message: "" };
const normal: NotificationValue = { state: "normal", method: [], message: "" };
const path = (n: number) => `notifications.navigation.navWarnings.w${n}`;
const isEnd = ({ value }: { value: PathValue["value"] }) =>
  value === null || value.state === "normal";

describe("OwnValues", () => {
  test("removeAll removes what the server holds from this plugin", () => {
    const s = server();
    s.tree.set("resources.notes.X", null);
    s.own.removeAll();
    expect(s.removed).toEqual([PLUGIN_ID]);
    expect(s.tree.size).toBe(0);
    expect(s.sent).toEqual([]);
  });

  test("an ended path stays as it ended while another is raised, which is not sent again", () => {
    const s = server();
    s.own.update([
      { path: path(1), value: alert(1) },
      { path: path(2), value: alert(2) }
    ]);
    s.own.update([{ path: path(1), value: normal }]);
    // Before: every value was removed, and the alert of path 2 sent again, with its sound.
    expect(s.sent.slice(1)).toEqual([[{ path: path(1), value: normal }]]);
    expect(s.removed).toEqual([]);
    expect([...s.tree]).toEqual([
      [path(1), normal],
      [path(2), alert(2)]
    ]);
    // Null ends a path as a normal state does. None is raised then, and all are removed.
    s.own.update([{ path: path(2), value: null }]);
    expect(s.removed).toEqual([PLUGIN_ID]);
    expect(s.tree.size).toBe(0);
    expect(s.sent).toHaveLength(3);
  });

  test("without a removable cache the end is what is sent", () => {
    const s = server(false);
    s.own.removeAll();
    s.own.update([{ path: path(1), value: alert(1) }]);
    s.own.update([{ path: path(1), value: null }]);
    expect(s.sent).toEqual([
      [{ path: path(1), value: alert(1) }],
      [{ path: path(1), value: null }]
    ]);
  });

  test("a removal that throws is reported, and made at the stop or after the next end", () => {
    const s = server();
    const cache = (s.app as { deltaCache: { removeSource: (ref: string) => void } }).deltaCache;
    const remove = cache.removeSource;
    cache.removeSource = () => {
      throw new Error("no cache");
    };
    s.own.update([{ path: path(1), value: alert(1) }]);
    s.own.update([{ path: path(1), value: null }]);
    expect(s.errors).toEqual([new Error("no cache")]);
    cache.removeSource = remove;
    // At a stop, with no end left to send. Once removed, there is nothing to remove.
    s.own.removeAll();
    s.own.removeAll();
    expect([s.tree.size, s.removed]).toEqual([0, [PLUGIN_ID]]);
    s.own.update([{ path: path(2), value: alert(2) }]);
    s.own.update([{ path: path(2), value: null }]);
    expect(s.tree.size).toBe(0);
  });

  test.each([
    ["a notification", [], alert(1)],
    ["an alert in place of a warn", [warn], alert(1)],
    ["a new text", [alert(2)], alert(1)],
    ["an end", [alert(1)], normal]
  ])(
    "%s that the server loses is sent again after 1 s, then after twice as long each time and at most every 60 s, until the server shows it",
    (_, before, value) => {
      // Before: taken as sent, so clients were never told.
      const s = server();
      const values = [{ path: path(1), value }];
      before.forEach((of) => s.own.update([{ path: path(1), value: of }]));
      s.is.loses = () => s.is.nowMs < 130_000;
      s.own.update(values);
      expect(s.evaluate(600)).toEqual([1, 3, 7, 15, 31, 63, 123, 183]);
      expect(s.sent.slice(before.length)).toEqual(Array(9).fill(values));
      expect([...s.tree]).toEqual(isEnd({ value }) ? [] : [[path(1), value]]);
    }
  );

  test("the last end is followed by a removal at once, also when the server lost it", () => {
    // Before: not removed until the end arrived, so the server went on showing the alert.
    const s = server();
    s.own.update([{ path: path(1), value: alert(1) }]);
    s.is.loses = () => true;
    s.own.update([{ path: path(1), value: normal }]);
    expect([s.removed, s.tree.size]).toEqual([[PLUGIN_ID], 0]);
  });

  test("what is sent again goes on its own, and the raised ones that arrived are left as they are", () => {
    // A removal would take them too, and what loses the end may lose them when they are sent again.
    const s = server();
    s.own.update([1, 2].map((n) => ({ path: path(n), value: alert(n) })));
    const values = [
      { path: path(1), value: normal },
      { path: path(3), value: alert(3) }
    ];
    s.is.loses = () => true;
    s.own.update(values);
    s.is.loses = isEnd;
    expect(s.evaluate(1)).toEqual([1]);
    expect(s.sent.slice(2)).toEqual(values.map((v) => [v]));
    expect([s.removed, s.tree.get(path(2)), s.tree.get(path(3))]).toEqual([[], alert(2), alert(3)]);
  });

  test("a later value takes the place of one that was lost, and one that was only late is not sent again", () => {
    const s = server();
    s.own.update([{ path: path(1), value: alert(1) }]);
    s.is.loses = () => true;
    s.own.update([{ path: path(1), value: normal }]);
    s.own.update([{ path: path(1), value: alert(1) }]);
    // As behind a filter that passes a delta on later.
    s.own.sendAgain();
    s.take(path(1), alert(1));
    expect(s.evaluate(100)).toEqual([]);
    expect(s.sent).toHaveLength(3);
  });

  test("a lost end has not arrived when a notification comes late, or the user acknowledges it", () => {
    const s = server();
    s.own.update([{ path: path(1), value: alert(1) }]);
    s.is.loses = () => true;
    s.own.update([{ path: path(1), value: normal }]);
    s.is.loses = () => false;
    s.take(path(1), alert(1));
    expect(s.evaluate(100)).toEqual([1]);
    expect(s.sent.at(-1)).toEqual([{ path: path(1), value: normal }]);
  });

  test("a lost notification has not arrived when the server still shows the one before its end", () => {
    // Before: taken as arrived, so it was missing once the end came late.
    const s = server(false);
    s.own.update([{ path: path(1), value: alert(1) }]);
    s.is.loses = () => true;
    s.own.update([{ path: path(1), value: normal }]);
    s.own.update([{ path: path(1), value: alert(1) }]);
    s.is.loses = () => false;
    s.take(path(1), normal);
    expect(s.evaluate(100)).toEqual([1]);
    expect(s.tree.get(path(1))).toEqual(alert(1));
  });

  test("a value that a filter changes has arrived, and is not sent again", () => {
    const s = server();
    for (const state of ["warn", "alert"] as const) {
      s.is.makes = (value) => value && { ...value, state, message: "changed" };
      s.own.update([{ path: path(1), value: alert(1) }]);
      s.own.update([{ path: path(1), value: alert(2) }]);
      expect(s.evaluate(100)).toEqual([]);
    }
  });

  test("while the data tree cannot be read nothing is sent again, and then only what was lost", () => {
    // Before: an end that was lost was taken as sent when the first look failed.
    const s = server();
    s.own.update([
      { path: path(1), value: alert(1) },
      { path: path(2), value: warn }
    ]);
    const lost = [
      { path: path(1), value: normal },
      { path: path(2), value: alert(2) }
    ];
    s.is.reads = false;
    s.is.loses = (v) => v.path !== path(3);
    s.own.update([...lost, { path: path(3), value: alert(3) }]);
    s.is.loses = () => false;
    expect(s.evaluate(100)).toEqual([]);
    expect(s.errors[0]).toEqual(new Error("no tree"));
    s.is.reads = true;
    expect(s.evaluate(100)).toEqual([1]);
    expect(s.sent.slice(2)).toEqual(lost.map((v) => [v]));
  });

  test("another source's value at the path is not this plugin's, whose own is looked for beside it", () => {
    // Before: taken as if the end had arrived.
    const other = { $source: "other", value: normal };
    const beside = (own?: object) => ({ ...other, values: { other, [PLUGIN_ID]: own } });
    const again = [
      [() => other, false],
      [beside, true],
      [beside, false]
    ].map(([shows, loses]) => {
      const s = server(false);
      s.own.update([{ path: path(1), value: alert(1) }]);
      Object.assign(s.is, { shows, loses: () => loses });
      s.own.update([{ path: path(1), value: normal }]);
      return s.evaluate(1).length;
    });
    expect(again).toEqual([1, 1, 0]);
  });

  test("a server whose data tree names no source, or that has none, is sent nothing again", () => {
    const sent: unknown[] = [];
    let nowMs = 0;
    for (const app of [{}, { getSelfPath: () => ({ value: {} }) }]) {
      const own = new OwnValues(
        app,
        (values) => sent.push(values),
        () => undefined,
        () => nowMs
      );
      own.update([{ path: path(1), value: alert(1) }]);
      nowMs += 100_000;
      own.sendAgain();
    }
    expect(sent).toHaveLength(2);
  });

  test("a clock that is set back holds nothing up", () => {
    const s = server();
    s.is.nowMs = 3_600_000;
    s.is.loses = () => true;
    s.own.update([{ path: path(1), value: alert(1) }]);
    s.is.nowMs = 0;
    s.own.sendAgain();
    expect(s.sent).toHaveLength(2);
  });

  test("an end whose send throws leaves its path raised, so nothing is removed until it is sent", () => {
    const s = server();
    s.own.update([
      { path: path(1), value: alert(1) },
      { path: path(2), value: alert(2) }
    ]);
    const send = s.sent.push.bind(s.sent);
    s.sent.push = () => {
      throw new Error("refused");
    };
    expect(() => s.own.update([{ path: path(1), value: normal }])).toThrow("refused");
    s.sent.push = send;
    s.own.update([{ path: path(2), value: null }]);
    expect(s.tree.get(path(1))).toEqual(alert(1));
    expect(s.removed).toEqual([]);
    s.own.update([{ path: path(1), value: normal }]);
    expect(s.tree.size).toBe(0);
  });

  test("property: once nothing is lost, the server and a client show what is raised and nothing else, and nothing is sent again", () => {
    const step = fc.record({
      // A send has one value for a path.
      changes: fc.uniqueArray(
        fc.record({
          n: fc.integer({ min: 0, max: 3 }),
          value: fc.constantFrom(alert(0), alert(1), warn, normal, null)
        }),
        { minLength: 1, maxLength: 4, selector: ({ n }) => n }
      ),
      loses: fc.constantFrom("nothing", "ends", "all"),
      reads: fc.boolean(),
      seconds: fc.integer({ min: 0, max: 9 })
    });
    const raisedOf = (of: Iterable<[string, PathValue["value"]]>) =>
      JSON.stringify([...of].filter(([, value]) => !isEnd({ value })).sort());
    fc.assert(
      fc.property(fc.array(step, { maxLength: 8 }), fc.boolean(), (steps, withCache) => {
        const s = server(withCache);
        const wanted = new Map<string, PathValue["value"]>();
        // What a client that listens all the time shows: a removal tells it nothing.
        const client = new Map<string, PathValue["value"]>();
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
        const during = steps.every(({ changes, loses, reads, seconds }) => {
          const values = changes.map(({ n, value }) => ({ path: path(n), value }));
          for (const v of values) {
            wanted.set(v.path, v.value);
            arrived.delete(v.path);
          }
          s.is.loses = (v) => loses === "all" || (loses === "ends" && isEnd(v));
          s.is.reads = reads;
          s.own.update(values);
          s.evaluate(seconds);
          return held();
        });
        const faults = steps.some(({ loses, reads }) => loses !== "nothing" || !reads);
        const sent = s.sent.length;
        s.is.loses = () => false;
        s.is.reads = true;
        s.evaluate(60);
        return (
          during &&
          (faults || sent === steps.length) &&
          raisedOf(s.tree) === raisedOf(wanted) &&
          raisedOf(client) === raisedOf(wanted) &&
          (!withCache || raisedOf(wanted) !== "[]" || s.tree.size === 0) &&
          s.evaluate(130).length === 0
        );
      }),
      { numRuns: 300 }
    );
  });

  test("property: the server holds each raised path as last sent, no other as raised, and nothing once none is raised", () => {
    const step = fc.record({
      changes: fc.array(
        fc.record({ n: fc.integer({ min: 0, max: 5 }), end: fc.boolean(), asNormal: fc.boolean() }),
        { minLength: 1, maxLength: 4 }
      ),
      refused: fc.boolean()
    });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
        const s = server();
        const send = s.sent.push.bind(s.sent);
        const raised = new Map<string, unknown>();
        const sorted = (of: Iterable<[string, unknown]>) => JSON.stringify([...of].sort());
        const isRaised = ([, v]: [string, unknown]) =>
          v !== null && (v as { state: string }).state !== "normal";
        s.own.removeAll();
        for (const { changes, refused } of steps) {
          const values: PathValue[] = changes.map(({ n, end, asNormal }) => ({
            path: path(n),
            value: end ? (asNormal ? normal : null) : alert(n)
          }));
          s.sent.push = refused
            ? () => {
                throw new Error("refused");
              }
            : send;
          const before = s.sent.length;
          try {
            s.own.update(values);
            values.forEach((v) => raised.set(v.path, v.value));
            [...raised].filter((of) => !isRaised(of)).forEach(([k]) => raised.delete(k));
          } catch {
            // Not sent: nothing changes.
          }
          const holds = sorted([...s.tree].filter(isRaised)) === sorted(raised);
          const own = s.sent.length === before + (refused ? 0 : 1);
          if (!holds || !own || (!refused && raised.size === 0 && s.tree.size > 0)) {
            return false;
          }
        }
        return true;
      }),
      { numRuns: 300 }
    );
  });
});
