import fc from "fast-check";
import { PLUGIN_ID } from "../../src/foundation/ids";
import type { NotificationValue, PathValue } from "../../src/publish/notifications";
import { OwnValues } from "../../src/publish/own-values";

/** A server that keeps the last value of each path, as the delta cache does, and can remove them. */
function server(withCache = true) {
  const tree = new Map<string, unknown>();
  const sent: (readonly PathValue[])[] = [];
  const removed: string[] = [];
  const errors: unknown[] = [];
  const app = withCache
    ? {
        deltaCache: {
          removeSource: (ref: string) => {
            removed.push(ref);
            tree.clear();
          }
        }
      }
    : {};
  const own = new OwnValues(
    app,
    (values) => {
      sent.push(values);
      for (const v of values) {
        tree.set(v.path, v.value);
      }
    },
    (e) => errors.push(e),
    (p) => (tree.get(p) as NotificationValue | null | undefined)?.state === "alert"
  );
  return {
    own,
    tree,
    sent,
    removed,
    errors,
    app
  };
}

const alert = (n: number): NotificationValue => ({
  state: "alert",
  method: ["visual"],
  message: `warning ${n}`
});
const normal: NotificationValue = { state: "normal", method: [], message: "" };
const path = (n: number) => `notifications.navigation.navWarnings.w${n}`;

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

  test("an end that the server lost is not removed before it has arrived", () => {
    // Before: removed, so that the server showed nothing and clients were never told.
    const s = server();
    s.own.update([{ path: path(1), value: alert(1) }]);
    const { set } = s.tree;
    s.tree.set = () => s.tree;
    s.own.update([{ path: path(1), value: normal }]);
    expect([s.removed, s.tree.get(path(1))]).toEqual([[], alert(1)]);
    s.tree.set = set;
    s.own.update([{ path: path(1), value: normal }]);
    expect([s.removed, s.tree.size]).toEqual([[PLUGIN_ID], 0]);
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
