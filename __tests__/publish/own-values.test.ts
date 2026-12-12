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
    (e) => errors.push(e)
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

  test("an ended path is sent to clients, then removed, and what is still raised is sent again", () => {
    const s = server();
    s.own.update([
      { path: path(1), value: alert(1) },
      { path: path(2), value: alert(2) }
    ]);
    expect(s.removed).toEqual([]);
    s.own.update([{ path: path(1), value: null }]);
    expect(s.sent.slice(1)).toEqual([
      [{ path: path(1), value: null }],
      [{ path: path(2), value: alert(2) }]
    ]);
    expect(s.removed).toEqual([PLUGIN_ID]);
    expect([...s.tree]).toEqual([[path(2), alert(2)]]);

    // A normal state ends a path as null does.
    s.own.update([{ path: path(2), value: normal }]);
    expect(s.tree.size).toBe(0);
    expect(s.sent).toHaveLength(4);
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

  test("a removal that throws is reported and the raised paths are still sent again", () => {
    const s = server();
    (s.app as { deltaCache: { removeSource: () => void } }).deltaCache.removeSource = () => {
      throw new Error("no cache");
    };
    s.own.update([
      { path: path(1), value: alert(1) },
      { path: path(2), value: alert(2) }
    ]);
    s.own.update([{ path: path(1), value: null }]);
    expect(s.errors).toEqual([new Error("no cache")]);
    expect(s.sent.at(-1)).toEqual([{ path: path(2), value: alert(2) }]);
  });

  test("raised paths owed after a removal are sent with the next update when the send throws", () => {
    const s = server();
    s.own.update([
      { path: path(1), value: alert(1) },
      { path: path(2), value: alert(2) }
    ]);
    let calls = 0;
    const send = s.sent.push.bind(s.sent);
    s.sent.push = (...items) => {
      calls += 1;
      if (calls === 2) {
        throw new Error("refused");
      }
      return send(...items);
    };
    expect(() => s.own.update([{ path: path(1), value: null }])).toThrow("refused");
    expect(s.tree.size).toBe(0);
    s.sent.push = send;
    s.own.update([{ path: path(3), value: alert(3) }]);
    expect([...s.tree.keys()].sort()).toEqual([path(2), path(3)]);
  });

  test("property: the server holds only the raised paths, never an ended one", () => {
    const step = fc.array(
      fc.record({ n: fc.integer({ min: 0, max: 5 }), end: fc.boolean(), asNormal: fc.boolean() }),
      { minLength: 1, maxLength: 4 }
    );
    fc.assert(
      fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
        const s = server();
        const model = new Map<string, unknown>();
        s.own.removeAll();
        for (const changes of steps) {
          const values: PathValue[] = changes.map(({ n, end, asNormal }) => ({
            path: path(n),
            value: end ? (asNormal ? normal : null) : alert(n)
          }));
          s.own.update(values);
          for (const v of values) {
            const ended = v.value === null || (v.value as { state: string }).state === "normal";
            if (ended) {
              model.delete(v.path);
            } else {
              model.set(v.path, v.value);
            }
          }
          const ends = [...s.tree.values()].filter(
            (v) => v === null || (v as { state: string }).state === "normal"
          );
          if (ends.length > 0) {
            return false;
          }
          const held = [...s.tree.keys()].sort();
          if (JSON.stringify(held) !== JSON.stringify([...model.keys()].sort())) {
            return false;
          }
        }
        return true;
      }),
      { numRuns: 300 }
    );
  });
});
