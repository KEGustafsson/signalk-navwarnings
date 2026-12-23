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

  test("an end whose send throws leaves its path raised, so a later removal sends it again", () => {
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
    // Path 2 ends: the source is removed, and path 1, whose end was never sent, comes back.
    s.own.update([{ path: path(2), value: null }]);
    expect([...s.tree]).toEqual([[path(1), alert(1)]]);
  });

  test("raised paths owed after a removal are sent by retry, with no update", () => {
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
    expect(() => s.own.update([{ path: path(1), value: normal }])).toThrow("refused");
    s.sent.push = send;
    s.own.retry();
    const sentAfter = s.sent.length;
    // Nothing owed: a retry sends nothing.
    s.own.retry();
    expect([[...s.tree], s.sent.length]).toEqual([[[path(2), alert(2)]], sentAfter]);
  });

  test("property: the server holds only raised paths, never an ended one, and after a retry all but those refused, which come with the caller's next send", () => {
    const step = fc.record({
      changes: fc.array(
        fc.record({ n: fc.integer({ min: 0, max: 5 }), end: fc.boolean(), asNormal: fc.boolean() }),
        { minLength: 1, maxLength: 4 }
      ),
      // Which send of the update fails: none, its own, or the one after a removal.
      fails: fc.constantFrom(0, 1, 2)
    });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
        const s = server();
        const send = s.sent.push.bind(s.sent);
        // The raised paths whose last value was delivered.
        const model = new Map<string, unknown>();
        // Those whose newer value was refused: the notifier sends each again until it goes through.
        const refused = new Set<string>();
        const sorted = (keys: Iterable<string>) => JSON.stringify([...keys].sort());
        s.own.removeAll();
        for (const { changes, fails } of steps) {
          const values: PathValue[] = changes.map(({ n, end, asNormal }) => ({
            path: path(n),
            value: end ? (asNormal ? normal : null) : alert(n)
          }));
          let calls = 0;
          s.sent.push = (...items) => {
            calls += 1;
            if (calls === fails) {
              throw new Error("refused");
            }
            return send(...items);
          };
          let delivered = true;
          try {
            s.own.update(values);
          } catch {
            delivered = calls > 1;
          }
          if (!delivered) {
            // One whose end was refused is still raised, as it was.
            values.forEach((v) =>
              v.value?.state === "alert" ? refused.add(v.path) : refused.delete(v.path)
            );
          } else {
            for (const v of values) {
              refused.delete(v.path);
              const ended = v.value === null || (v.value as { state: string }).state === "normal";
              if (ended) {
                model.delete(v.path);
              } else {
                model.set(v.path, v.value);
              }
            }
          }
          const ends = [...s.tree.values()].filter(
            (v) => v === null || (v as { state: string }).state === "normal"
          );
          const extra = [...s.tree.keys()].filter((k) => !model.has(k));
          s.sent.push = send;
          s.own.retry();
          const missing = [...model.keys()].filter((k) => !s.tree.has(k));
          if (ends.length > 0 || extra.length > 0 || missing.some((k) => !refused.has(k))) {
            return false;
          }
        }
        for (const p of refused) {
          s.own.update([{ path: p, value: alert(9) }]);
          model.set(p, alert(9));
        }
        return sorted(s.tree.keys()) === sorted(model.keys());
      }),
      { numRuns: 300 }
    );
  });
});
