import fc from "fast-check";
import { PLUGIN_ID } from "../../src/foundation/ids";
import type { NotificationValue, PathValue } from "../../src/publish/notifications";
import { OwnValues } from "../../src/publish/own-values";

/** Plan §7.2: what is sent is sent again until the server shows it, an end for an hour. */

const T0 = Date.UTC(2026, 11, 24, 12);

/** A value as it was before it got an id of its own. */
function plain({ path, value }: PathValue): PathValue {
  const { sendId: _, ...data } = value.data as NotificationValue["data"] & { sendId?: string };
  return { path, value: { ...value, data } };
}

/** A server that keeps the last value of each path, as signalk-server does, and can remove them. */
function server(withCache = true) {
  const tree = new Map<string, NotificationValue>();
  const sent: PathValue[][] = [];
  const lost: PathValue[] = [];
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
  const give = ({ path, value }: PathValue): void => void tree.set(path, is.makes(value));
  const app = {
    getSelfPath: (p: string): unknown => {
      if (!is.reads) {
        throw new Error("no tree");
      }
      return is.shows(tree.has(p) ? { $source: PLUGIN_ID, value: tree.get(p) } : undefined);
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
      sent.push(values.map(plain));
      if (is.refuses === "before") {
        throw new Error("refused");
      }
      values.forEach((v) => (is.loses(v) ? lost.push(v) : give(v)));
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
  const shown = () => [...tree].map(([path, value]) => plain({ path, value }));
  return { own, is, tree, give, shown, sent, lost, removed, errors, app, evaluate };
}

const data = { notice: "", key: "", authority: "", identifier: "", sources: [] };
const warn = (n: number): NotificationValue => ({
  state: "warn",
  method: ["visual", "sound"],
  message: `warning ${n}`,
  data
});
const alert: NotificationValue = { state: "alert", method: ["visual"], message: "", data };
const normal: NotificationValue = { state: "normal", method: [], message: "", data };
const path = (n: number) => `notifications.navigation.navWarnings.w${n}`;
const isEnd = ({ value }: { value: NotificationValue }) => value.state === "normal";

describe("what the server holds from this plugin", () => {
  test("removeAll removes it, and once", () => {
    const s = server();
    s.give({ path: "resources.notes.X", value: normal });
    s.own.removeAll();
    s.own.removeAll();
    expect([s.removed, s.tree.size, s.sent]).toEqual([[PLUGIN_ID], 0, []]);
  });

  test("an ended path stays as it ended while another is raised, which is not sent again", () => {
    const s = server();
    s.own.update([1, 2].map((n) => ({ path: path(n), value: warn(n) })));
    s.own.update([{ path: path(1), value: normal }]);
    expect(s.sent.slice(1)).toEqual([[{ path: path(1), value: normal }]]);
    expect([s.removed, s.shown()]).toEqual([
      [],
      [
        { path: path(1), value: normal },
        { path: path(2), value: warn(2) }
      ]
    ]);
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
      expect(s.shown()).toEqual(isEnd({ value }) ? [] : values);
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

  test("many are sent again in time that grows with their number alone", () => {
    const s = server();
    let looks = 0;
    s.is.loses = () => true;
    const values = Array.from({ length: 3_000 }, (_, n) => ({ path: path(n), value: normal }));
    s.own.update(values);
    const { getSelfPath } = s.app;
    s.app.getSelfPath = (p) => {
      looks += 1;
      return getSelfPath(p);
    };
    expect([s.evaluate(1), s.sent.length, s.removed.length]).toEqual([[1], 3_001, 2]);
    expect(looks).toBeLessThanOrEqual(2 * values.length);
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
    expect([s.removed, s.shown().slice(1)]).toEqual([
      [],
      [
        { path: path(2), value: warn(2) },
        { path: path(3), value: warn(3) }
      ]
    ]);
  });

  test("a later value takes its place, and one that was only late is not sent again", () => {
    const s = server();
    s.is.loses = () => true;
    s.own.update([{ path: path(1), value: alert }]);
    s.own.update([{ path: path(1), value: warn(1) }]);
    s.own.update([]);
    s.lost.slice(-1).forEach(s.give);
    expect(s.evaluate(100)).toEqual([]);
    expect(s.sent).toHaveLength(2);
  });

  test("one sent from inside the send of an earlier one is the last", () => {
    for (const [earlier, later] of [
      [normal, warn(2)],
      [warn(2), normal]
    ] as const) {
      const s = server();
      s.own.update([1, 9].map((n) => ({ path: path(n), value: warn(n) })));
      // As when a listener of the server has the plugin evaluate again.
      s.is.makes = (value) => {
        s.is.makes = (of) => of;
        s.own.update([{ path: path(1), value: later }]);
        return value;
      };
      s.own.update([{ path: path(1), value: earlier }]);
      s.evaluate(100);
      expect(s.shown()[0]).toEqual({ path: path(1), value: later });
    }
  });

  test("one that a filter held back and lets go after a later one gives way to that again", () => {
    for (const [held, later] of [
      [normal, warn(2)],
      [alert, warn(2)],
      [warn(2), normal]
    ] as const) {
      const s = server();
      s.own.update([1, 9].map((n) => ({ path: path(n), value: warn(n) })));
      s.is.loses = () => true;
      s.own.update([{ path: path(1), value: held }]);
      s.is.loses = () => false;
      s.own.update([{ path: path(1), value: later }]);
      expect(s.evaluate(100)).toEqual([]);
      s.lost.forEach(s.give);
      expect(s.evaluate(100)).toEqual([1]);
      expect(s.shown()[0]).toEqual({ path: path(1), value: later });
    }
  });

  test("one that a filter lets go after its end was removed is ended again", () => {
    const s = server();
    s.is.loses = (v) => !isEnd(v);
    s.own.update([{ path: path(1), value: warn(1) }]);
    s.own.update([{ path: path(1), value: normal }]);
    expect([s.evaluate(100), s.shown()]).toEqual([[], []]);
    // As it was sent, and without its id.
    for (const late of [s.lost, s.lost.map(plain)]) {
      late.forEach(s.give);
      expect([s.evaluate(100), s.shown()]).toEqual([[1], []]);
      expect(s.sent.at(-1)).toEqual([{ path: path(1), value: normal }]);
    }
  });

  test("at a stop what the server does not show is sent again without a wait", () => {
    const s = server();
    s.own.update([1, 2].map((n) => ({ path: path(n), value: warn(n) })));
    s.is.loses = () => true;
    s.own.update([{ path: path(1), value: normal }]);
    s.is.loses = () => false;
    // The stop ends what is raised, and nothing sends later.
    s.own.update([{ path: path(2), value: normal }]);
    s.own.stop();
    expect(s.sent.slice(2)).toEqual([2, 1].map((n) => [{ path: path(n), value: normal }]));
    expect(s.shown()).toEqual([]);
  });

  test("and also when the end of another removes it from the server before it is looked for", () => {
    const s = server();
    s.is.loses = (v) => !isEnd(v) && v.path === path(1);
    s.own.update([1, 2].map((n) => ({ path: path(n), value: warn(n) })));
    s.own.update([{ path: path(1), value: normal }]);
    s.own.update([{ path: path(2), value: normal }]);
    s.own.update([{ path: path(2), value: warn(2) }]);
    s.lost.forEach(s.give);
    s.own.update([{ path: path(2), value: normal }]);
    expect([s.shown(), s.evaluate(100)]).toEqual([[], [1]]);
    expect(s.sent.at(-1)).toEqual([{ path: path(1), value: normal }]);
  });

  test("an end is looked for and sent again for an hour and at a stop, and a raised one always", () => {
    const later = (value: NotificationValue, loses: boolean): unknown => {
      const s = server(false);
      s.own.update([{ path: path(1), value: alert }]);
      s.is.loses = () => loses;
      s.own.update([{ path: path(1), value }]);
      const lastAt = s.evaluate(7_300).at(-1);
      let looks = 0;
      s.is.shows = (own) => {
        looks += 1;
        return own;
      };
      s.evaluate(100);
      const [looksThen, before] = [looks, s.sent.length];
      s.own.stop();
      return [lastAt, looksThen, s.sent.length - before];
    };
    expect([later(normal, true), later(normal, false), later(warn(1), true)]).toEqual([
      [3_603, 0, 1],
      [undefined, 0, 0],
      [7_263, 2, 1]
    ]);
  });

  test("an earlier one is not taken for the one that was lost, also when both were sent at once", () => {
    for (const ms of [1000, 0]) {
      const s = server();
      s.own.update([{ path: path(1), value: alert }]);
      s.is.nowMs += ms;
      s.is.refuses = "before";
      s.own.update([{ path: path(1), value: warn(1) }]);
      s.is.refuses = undefined;
      expect(s.evaluate(100)).toEqual([1]);
      expect(s.shown()).toEqual([{ path: path(1), value: warn(1) }]);
    }
  });

  test("an end has not arrived when the user acknowledges the notification", () => {
    const s = server();
    s.own.update([{ path: path(1), value: warn(1) }]);
    s.is.loses = () => true;
    s.own.update([{ path: path(1), value: normal }]);
    s.is.loses = () => false;
    // The server changes the notification it holds, and gives it again.
    Object.assign(s.tree.get(path(1)) ?? {}, { method: [] });
    expect(s.evaluate(100)).toEqual([1]);
    expect(s.sent.at(-1)).toEqual([{ path: path(1), value: normal }]);
  });

  test("a value that a filter changes has arrived, and one that it drops then is sent again as it was", () => {
    for (const state of ["alert", "normal"] as const) {
      const s = server();
      const changes = (value: NotificationValue) => Object.assign(value, { state, message: "" });
      s.is.makes = changes;
      s.own.update([{ path: path(1), value: warn(1) }]);
      expect(s.evaluate(100)).toEqual([]);
      s.is.makes = (value) => value;
      s.is.loses = ({ value }) => changes(value) === value;
      s.own.update([{ path: path(1), value: warn(2) }]);
      s.is.loses = () => false;
      expect(s.evaluate(100)).toEqual([1]);
      expect(s.shown()).toEqual([{ path: path(1), value: warn(2) }]);
    }
  });

  test("while the data tree cannot be read all is sent again, and what arrived no more once it can", () => {
    const s = server();
    s.is.reads = false;
    s.own.update([{ path: path(1), value: warn(1) }]);
    expect(s.evaluate(10)).toEqual([1, 3, 7]);
    expect(s.errors[0]).toEqual(new Error("no tree"));
    s.is.reads = true;
    expect(s.evaluate(100)).toEqual([]);
  });

  test("one that a filter gives another source has arrived", () => {
    const s = server();
    s.is.shows = (own) => own && { ...own, $source: "filter" };
    s.own.update([{ path: path(1), value: warn(1) }]);
    expect(s.evaluate(100)).toEqual([]);
  });

  test("another source's value at the path is not this plugin's, whose own is looked for beside it", () => {
    const other = { $source: "other", value: normal };
    const beside = (own?: object) => ({ ...other, values: { other, [PLUGIN_ID]: own } });
    const again = [() => other, beside].map((shows) => {
      const s = server(false);
      s.is.shows = shows;
      s.own.update([{ path: path(1), value: warn(1) }]);
      return s.evaluate(1).length;
    });
    expect(again).toEqual([1, 0]);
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
      JSON.stringify(
        [...of]
          .filter(([, value]) => !isEnd({ value }))
          .map(([p, value]) => plain({ path: p, value }))
          .sort((a, b) => (a.path < b.path ? -1 : 1))
      );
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
