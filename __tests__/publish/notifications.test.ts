import type { WarningKey } from "../../src/foundation/key";
import type { SourceRead } from "../../src/foundation/model";
import { NOT_A_SUBSTITUTE } from "../../src/foundation/ids";
import {
  NOTIFICATION_ROOT,
  Notifier,
  UNOFFICIAL,
  type PathValue
} from "../../src/publish/notifications";
import type { Notice } from "../../src/publish/relevance";
import { answerAt, complete, key, observation, T0 } from "../helpers/make";

/** Plan §7.2: notification deltas, sent only on a change, on the plugin's own path. */

const warnings = answerAt(T0, [
  complete("a", T0, [
    observation(key(1), { text: { en: "\n  BUOY UNLIT.\nMORE TEXT" } }),
    observation(key(2))
  ])
]).warnings;

const ALERT: Notice = { state: "alert", reason: "near the boat" };
const WARN: Notice = { state: "warn", reason: "on the active route" };

function recording() {
  const sent: PathValue[][] = [];
  const notifier = new Notifier((values) => sent.push(values));
  return { sent, notifier };
}

const notices = (...entries: [WarningKey, Notice][]) => new Map(entries);

describe("Notifier", () => {
  test("an alert sounds and names the warning, its authority and why", () => {
    const { sent, notifier } = recording();
    notifier.update(notices([key(1), ALERT]), warnings);
    expect(sent).toEqual([
      [
        {
          path: `${NOTIFICATION_ROOT}.${key(1)}`,
          value: {
            state: "alert",
            method: ["visual", "sound"],
            message: `Navigational warning near the boat. TEST NAV WARN ${key(1)}: BUOY UNLIT. ${UNOFFICIAL}`,
            data: {
              notice: NOT_A_SUBSTITUTE,
              key: key(1),
              authority: "TEST NAV WARN",
              identifier: `TEST NAV WARN ${key(1)}`,
              sources: [{ sourceId: "a", attribution: "a authority" }]
            }
          }
        }
      ]
    ]);
  });

  test.each([
    // AMSA and NGA open every message so; the last repeats the identifier (Kystverket).
    ["SECURITE\nFM JRCC AUSTRALIA 140832Z DEC 26\nVESSEL AT WORK\nNNNN", "VESSEL AT WORK"],
    ["301327Z JUN 26\nSOUTH ATLANTIC.\n1. ICEBERGS", "SOUTH ATLANTIC"],
    [`TEST NAV WARN ${key(1)}.\n\n  Light unlit`, "Light unlit"],
    ["SECURITE", "SECURITE"]
  ])("the message names the first line that says something: %j", (text, named) => {
    const { sent, notifier } = recording();
    const listed = answerAt(T0, [complete("a", T0, [observation(key(1), { text: { en: text } })])]);
    notifier.update(notices([key(1), ALERT]), listed.warnings);
    expect(sent[0]?.[0]?.value?.message).toBe(
      `Navigational warning near the boat. TEST NAV WARN ${key(1)}: ${named}. ${UNOFFICIAL}`
    );
  });

  test("a warn is shown without sound", () => {
    const { sent, notifier } = recording();
    notifier.update(notices([key(2), WARN]), warnings);
    expect(sent[0]?.[0]?.value).toMatchObject({ state: "warn", method: ["visual"] });
  });

  test("only a change is sent", () => {
    const { sent, notifier } = recording();
    notifier.update(notices([key(1), ALERT]), warnings);
    notifier.update(notices([key(1), ALERT]), warnings);
    expect(sent).toHaveLength(1);
    notifier.update(notices([key(1), { ...ALERT, reason: "the boat is inside it" }]), warnings);
    notifier.update(notices([key(1), WARN]), warnings);
    expect(sent.map((s) => s.map((v) => v.value?.state))).toEqual([["alert"], ["alert"], ["warn"]]);
  });

  test("a notice that ends is sent once as normal, and raised() forgets it", () => {
    const { sent, notifier } = recording();
    notifier.update(notices([key(1), ALERT], [key(2), WARN]), warnings);
    expect(notifier.raised()).toEqual(
      new Map([
        [key(1), ALERT],
        [key(2), WARN]
      ])
    );
    notifier.update(notices([key(2), WARN]), warnings);
    notifier.update(notices([key(2), WARN]), warnings);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual([
      {
        path: `${NOTIFICATION_ROOT}.${key(1)}`,
        value: {
          state: "normal",
          method: [],
          message: `Navigational warning no longer near the boat or its route. TEST NAV WARN ${key(1)}: BUOY UNLIT.`,
          data: expect.objectContaining({ key: key(1), authority: "TEST NAV WARN" })
        }
      }
    ]);
    expect(notifier.raised()).toEqual(new Map([[key(2), WARN]]));
  });

  test("a warning that ended says so; one gone from the store still ends with its key", () => {
    const { sent, notifier } = recording();
    notifier.update(notices([key(1), ALERT], [key(2), WARN]), warnings);
    const withdrawn = answerAt(T0 + 60_000, [
      complete("a", T0, [
        observation(key(1), { text: { en: "BUOY UNLIT." } }),
        observation(key(2))
      ]),
      complete("a", T0 + 60_000, [observation(key(2))])
    ]).warnings;
    notifier.update(notices([key(2), WARN]), withdrawn);
    notifier.update(notices(), []);
    expect(sent.slice(1).map((s) => s[0]?.value?.message)).toEqual([
      `Navigational warning no longer in force. TEST NAV WARN ${key(1)}: BUOY UNLIT.`,
      `Navigational warning no longer shown: no source that is read reports it. ${key(2)}`
    ]);
  });

  test("clear removes every path it set, once", () => {
    const { sent, notifier } = recording();
    notifier.update(notices([key(1), ALERT], [key(2), WARN]), warnings);
    notifier.update(notices([key(2), WARN]), warnings);
    notifier.clear();
    notifier.clear();
    expect(sent.at(-1)).toEqual([
      { path: `${NOTIFICATION_ROOT}.${key(1)}`, value: null },
      { path: `${NOTIFICATION_ROOT}.${key(2)}`, value: null }
    ]);
    expect(sent).toHaveLength(3);
    expect(notifier.raised().size).toBe(0);
  });

  test("clear with nothing set sends nothing", () => {
    const { sent, notifier } = recording();
    notifier.clear();
    expect(sent).toEqual([]);
  });

  test("invariant 8: every path is under notifications.navigation.navWarnings", () => {
    const { sent, notifier } = recording();
    notifier.update(notices([key(1), ALERT], [key(2), WARN]), warnings);
    notifier.update(notices(), warnings);
    notifier.clear();
    const paths = sent.flat().map((v) => v.path);
    expect(paths.filter((p) => !p.startsWith(`${NOTIFICATION_ROOT}.`))).toEqual([]);
    expect(NOTIFICATION_ROOT).toBe("notifications.navigation.navWarnings");
    expect(paths).toHaveLength(6);
  });
});

describe("Notifier when sending fails", () => {
  test("a notice with nothing to send is reported as it is, also when the send for another throws", () => {
    let fails = false;
    const notifier = new Notifier(() => {
      if (fails) {
        throw new Error("down");
      }
    });
    // Until the start both say the same: only the first sounds from then on.
    const sounds: Notice = { state: "warn", reason: "near the boat, from noon", atStart: ALERT };
    const isSilent: Notice = { ...sounds, atStart: { ...ALERT, state: "warn" } };
    notifier.update(notices([key(1), sounds]), warnings);
    fails = true;
    expect(() => notifier.update(notices([key(1), isSilent], [key(2), ALERT]), warnings)).toThrow(
      "down"
    );
    expect(notifier.raised()).toEqual(notices([key(1), isSilent]));
  });

  test("a change that could not be sent is sent again at the next update", () => {
    const sent: PathValue[][] = [];
    let fail = true;
    const notifier = new Notifier((values) => {
      if (fail) {
        throw new Error("bus down");
      }
      sent.push(values);
    });
    expect(() => notifier.update(notices([key(1), ALERT]), warnings)).toThrow("bus down");
    expect(notifier.raised().size).toBe(0);
    fail = false;
    notifier.update(notices([key(1), ALERT]), warnings);
    expect(sent.map((s) => s.map((v) => v.value?.state))).toEqual([["alert"]]);
  });

  test("a path whose send threw is still removed by clear", () => {
    const sent: PathValue[][] = [];
    let fail = true;
    const notifier = new Notifier((values) => {
      if (fail) {
        throw new Error("bus down");
      }
      sent.push(values);
    });
    expect(() => notifier.update(notices([key(1), ALERT]), warnings)).toThrow("bus down");
    fail = false;
    notifier.clear();
    expect(sent).toEqual([[{ path: `${NOTIFICATION_ROOT}.${key(1)}`, value: null }]]);
  });
});

describe("Notifier: authority and sources (invariant 6)", () => {
  test("raised and ended notifications name the authority and every reporting source", () => {
    const merged = answerAt(T0, [
      complete("a", T0, [observation(key(1))]),
      complete("b", T0, [observation(key(1))])
    ]).warnings;
    const { sent, notifier } = recording();
    notifier.update(notices([key(1), ALERT]), merged);
    notifier.update(notices(), []);
    const datas = sent.flat().map((v) => v.value?.data);
    const expected = {
      notice: NOT_A_SUBSTITUTE,
      key: key(1),
      authority: "TEST NAV WARN",
      identifier: `TEST NAV WARN ${key(1)}`,
      sources: [
        { sourceId: "a", attribution: "a authority" },
        { sourceId: "b", attribution: "b authority" }
      ]
    };
    expect(datas).toEqual([expected, expected]);
  });

  test("a change of the reporting sources is sent", () => {
    const { sent, notifier } = recording();
    notifier.update(notices([key(1), ALERT]), warnings);
    const both = answerAt(T0, [
      complete("a", T0, [observation(key(1), { text: { en: "\n  BUOY UNLIT.\nMORE TEXT" } })]),
      complete("b", T0, [observation(key(1), { text: { en: "\n  BUOY UNLIT.\nMORE TEXT" } })])
    ]).warnings;
    notifier.update(notices([key(1), ALERT]), both);
    notifier.update(notices([key(1), ALERT]), both);
    expect(sent.map((s) => s[0]?.value?.data?.sources.length)).toEqual([1, 2]);
  });
});

describe("Notifier: a send that may have reached the server", () => {
  test("a notice whose raising send threw, then ended, is ended", () => {
    const sent: PathValue[][] = [];
    let fail = true;
    const notifier = new Notifier((values) => {
      if (fail) {
        throw new Error("bus down");
      }
      sent.push(values);
    });
    expect(() => notifier.update(notices([key(1), ALERT]), warnings)).toThrow("bus down");
    fail = false;
    notifier.update(notices(), warnings);
    notifier.update(notices(), warnings);
    expect(sent.map((s) => s.map((v) => [v.path, v.value?.state]))).toEqual([
      [[`${NOTIFICATION_ROOT}.${key(1)}`, "normal"]]
    ]);
  });

  test("a notice whose raising send threw, ended with its warning gone, keeps the data it tried", () => {
    const sent: PathValue[][] = [];
    let fail = true;
    const notifier = new Notifier((values) => {
      if (fail) {
        throw new Error("bus down");
      }
      sent.push(values);
    });
    expect(() => notifier.update(notices([key(1), ALERT]), warnings)).toThrow("bus down");
    fail = false;
    notifier.update(notices(), []);
    expect(sent.flat().map((v) => [v.value?.state, v.value?.data])).toEqual([
      [
        "normal",
        {
          notice: NOT_A_SUBSTITUTE,
          key: key(1),
          authority: "TEST NAV WARN",
          identifier: `TEST NAV WARN ${key(1)}`,
          sources: [{ sourceId: "a", attribution: "a authority" }]
        }
      ]
    ]);
  });

  test("a notice raised again after it ended, whose send threw, is ended again", () => {
    const sent: PathValue[][] = [];
    let fail = false;
    const notifier = new Notifier((values) => {
      if (fail) {
        throw new Error("bus down");
      }
      sent.push(values);
    });
    notifier.update(notices([key(1), ALERT]), warnings);
    notifier.update(notices(), warnings);
    fail = true;
    expect(() => notifier.update(notices([key(1), ALERT]), warnings)).toThrow("bus down");
    fail = false;
    notifier.update(notices(), warnings);
    notifier.update(notices(), warnings);
    expect(sent.map((s) => s.map((v) => v.value?.state))).toEqual([
      ["alert"],
      ["normal"],
      ["normal"]
    ]);
  });

  test("a normal whose send threw is sent the notice again when it is raised again", () => {
    const sent: PathValue[][] = [];
    let fail = false;
    const notifier = new Notifier((values) => {
      sent.push(values);
      // Delivered, then the send throws.
      if (fail) {
        throw new Error("bus down");
      }
    });
    notifier.update(notices([key(1), ALERT]), warnings);
    fail = true;
    expect(() => notifier.update(notices(), warnings)).toThrow("bus down");
    fail = false;
    notifier.update(notices([key(1), ALERT]), warnings);
    notifier.update(notices([key(1), ALERT]), warnings);
    expect(sent.map((s) => s.map((v) => v.value?.state))).toEqual([
      ["alert"],
      ["normal"],
      ["alert"]
    ]);
  });

  test("a change of sources whose send threw is sent again when the sources change back", () => {
    const sent: PathValue[][] = [];
    let fail = false;
    const notifier = new Notifier((values) => {
      sent.push(values);
      if (fail) {
        throw new Error("bus down");
      }
    });
    const text = { en: "\n  BUOY UNLIT.\nMORE TEXT" };
    const fromB = answerAt(T0, [complete("b", T0, [observation(key(1), { text })])]).warnings;
    notifier.update(notices([key(1), ALERT]), warnings);
    fail = true;
    expect(() => notifier.update(notices([key(1), ALERT]), fromB)).toThrow("bus down");
    fail = false;
    notifier.update(notices([key(1), ALERT]), warnings);
    notifier.update(notices([key(1), ALERT]), warnings);
    expect(sent.map((s) => s[0]?.value?.data?.sources.map((x) => x.sourceId))).toEqual([
      ["a"],
      ["b"],
      ["a"]
    ]);
  });

  test("a clear that threw keeps its paths: the next update ends what is no longer raised", () => {
    const sent: PathValue[][] = [];
    let fail = false;
    const notifier = new Notifier((values) => {
      if (fail) {
        throw new Error("bus down");
      }
      sent.push(values);
    });
    notifier.update(notices([key(1), ALERT], [key(2), WARN]), warnings);
    fail = true;
    expect(() => notifier.clear()).toThrow("bus down");
    fail = false;
    // Whether the removal reached the server is not known: the one still
    // raised is sent again and the other is ended.
    notifier.update(notices([key(2), WARN]), warnings);
    expect(
      sent
        .slice(1)
        .flat()
        .map((v) => [v.path, v.value?.state])
    ).toEqual([
      [`${NOTIFICATION_ROOT}.${key(2)}`, "warn"],
      [`${NOTIFICATION_ROOT}.${key(1)}`, "normal"]
    ]);
    notifier.clear();
    expect(sent.at(-1)?.map((v) => v.value)).toEqual([null, null]);
  });

  test("a removal delivered before its send threw is followed by the notice when it is raised again", () => {
    const sent: PathValue[][] = [];
    let fail = false;
    const notifier = new Notifier((values) => {
      sent.push(values);
      if (fail) {
        throw new Error("bus down");
      }
    });
    notifier.update(notices([key(1), ALERT]), warnings);
    fail = true;
    expect(() => notifier.clear()).toThrow("bus down");
    fail = false;
    notifier.update(notices([key(1), ALERT]), warnings);
    expect(sent.map((s) => s.map((v) => v.value?.state ?? null))).toEqual([
      ["alert"],
      [null],
      ["alert"]
    ]);
    expect(notifier.raised()).toEqual(new Map([[key(1), ALERT]]));
  });
});

describe("Notifier.endExcept", () => {
  /** What the last known position gives. */
  const NEAR = notices([key(1), ALERT]);
  const CLEAR = notices();

  test("ends only what is not kept, and leaves the rest as sent", () => {
    const { sent, notifier } = recording();
    notifier.update(notices([key(1), ALERT], [key(2), WARN]), warnings);
    notifier.endExcept(new Set([key(1)]), warnings, T0, NEAR);
    notifier.endExcept(new Set([key(1)]), warnings, T0, NEAR);
    expect(
      sent
        .slice(1)
        .flat()
        .map((v) => [v.path, v.value?.state])
    ).toEqual([[`${NOTIFICATION_ROOT}.${key(2)}`, "normal"]]);
    expect(notifier.raised()).toEqual(new Map([[key(1), ALERT]]));
  });

  test("a kept notice whose first send threw is sent again as it was tried", () => {
    const sent: PathValue[][] = [];
    let fail = true;
    const notifier = new Notifier((values) => {
      sent.push(values);
      if (fail) {
        throw new Error("bus down");
      }
    });
    expect(() => notifier.update(notices([key(1), ALERT]), warnings)).toThrow("bus down");
    fail = false;
    notifier.endExcept(new Set([key(1)]), warnings, T0, NEAR);
    notifier.endExcept(new Set([key(1)]), warnings, T0, NEAR);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(notifier.raised()).toEqual(new Map([[key(1), ALERT]]));
  });

  test("a kept normal whose send threw is not sent again without a position; its notice is", () => {
    const sent: PathValue[][] = [];
    let fail = false;
    const notifier = new Notifier((values) => {
      sent.push(values);
      if (fail) {
        throw new Error("bus down");
      }
    });
    notifier.update(notices([key(1), ALERT]), warnings);
    fail = true;
    expect(() => notifier.update(new Map(), warnings)).toThrow("bus down");
    // The end may not have been delivered: the alert is held with its reason.
    expect(notifier.raised()).toEqual(new Map([[key(1), ALERT]]));
    fail = false;
    notifier.endExcept(new Set([key(1)]), warnings, T0, CLEAR);
    notifier.endExcept(new Set([key(1)]), warnings, T0, CLEAR);
    expect(sent.map((s) => s.map((v) => v.value?.state))).toEqual([
      ["alert"],
      ["normal"],
      ["alert"]
    ]);
    expect(notifier.raised()).toEqual(new Map([[key(1), ALERT]]));
    // With the position known again and the boat still clear, the end is sent.
    notifier.update(new Map(), warnings);
    expect(sent.at(-1)?.map((v) => v.value?.state)).toEqual(["normal"]);
    expect(sent).toHaveLength(4);
  });

  test.each([
    ["a first alert", [] as Notice[], ALERT],
    ["a warn after a confirmed alert", [ALERT], WARN]
  ])(
    "%s and then its end not confirmed: without a position it is what is kept",
    (_, confirmed, last) => {
      const sent: PathValue[][] = [];
      let fail = false;
      const notifier = new Notifier((values) => {
        if (fail) {
          throw new Error("bus down");
        }
        sent.push(values);
      });
      confirmed.forEach((notice) => notifier.update(notices([key(1), notice]), warnings));
      fail = true;
      expect(() => notifier.update(notices([key(1), last]), warnings)).toThrow("bus down");
      expect(() => notifier.update(new Map(), warnings)).toThrow("bus down");
      fail = false;
      sent.length = 0;
      notifier.endExcept(new Set([key(1)]), warnings, T0, CLEAR);
      notifier.endExcept(new Set([key(1)]), warnings, T0, CLEAR);
      // Before: nothing was sent for the first, and the older alert, with its sound, for the second.
      expect(sent.map((s) => s.map((v) => v.value?.state))).toEqual([[last.state]]);
      expect(notifier.raised()).toEqual(new Map([[key(1), last]]));
    }
  );

  test("a kept notice whose removal was delivered before its send threw is sent again", () => {
    const sent: PathValue[][] = [];
    let fail = false;
    const notifier = new Notifier((values) => {
      sent.push(values);
      if (fail) {
        throw new Error("bus down");
      }
    });
    notifier.update(notices([key(1), ALERT]), warnings);
    fail = true;
    expect(() => notifier.clear()).toThrow("bus down");
    fail = false;
    notifier.endExcept(new Set([key(1)]), warnings, T0, NEAR);
    notifier.endExcept(new Set([key(1)]), warnings, T0, NEAR);
    expect(sent.map((s) => s.map((v) => v.value?.state ?? null))).toEqual([
      ["alert"],
      [null],
      ["alert"]
    ]);
  });

  test("a kept notice names only the sources still read, and the start they give", () => {
    // Before: the notice of a source switched off stayed, with its name and its sound, until the
    // boat's position was known again.
    const from = "2026-12-24T06:00:00.000Z";
    const shown = (...reads: SourceRead[]) => answerAt(T0, reads).warnings;
    const now = complete("a", T0, [observation(key(1), { text: { en: "Now" } })]);
    const later = complete("b", T0, [
      observation(key(1), { text: { en: "Later" }, validFrom: from })
    ]);
    const { sent, notifier } = recording();
    const kept = new Set([key(1)]);
    const last = () => {
      const v = sent.at(-1)?.[0]?.value;
      return [v?.state, v?.method, v?.message, v?.data?.sources.map((s) => s.sourceId)];
    };
    notifier.update(notices([key(1), ALERT]), shown(now));
    notifier.endExcept(kept, shown(later), T0, NEAR);
    notifier.endExcept(kept, shown(later), T0, NEAR);
    expect(sent).toHaveLength(2);
    const text = `TEST NAV WARN ${key(1)}`;
    expect(last()).toEqual([
      "warn",
      ["visual"],
      `Navigational warning near the boat, from 2026-12-24 06:00 UTC. ${text}: Later. ${UNOFFICIAL}`,
      ["b"]
    ]);
    expect(notifier.raised().get(key(1))?.atStart).toEqual(ALERT);
    // In force by the source switched on again: an alert, as it was judged.
    notifier.endExcept(kept, shown(now), T0, NEAR);
    expect(last()).toEqual([
      "alert",
      ["visual", "sound"],
      `Navigational warning near the boat. ${text}: Now. ${UNOFFICIAL}`,
      ["a"]
    ]);
  });

  test("a notice whose end was not confirmed is kept as the sources still read give it", () => {
    const sent: PathValue[][] = [];
    let fail = false;
    const notifier = new Notifier((values) => {
      if (fail) {
        throw new Error("bus down");
      }
      sent.push(values);
    });
    notifier.update(notices([key(1), ALERT]), warnings);
    fail = true;
    expect(() => notifier.update(new Map(), warnings)).toThrow("bus down");
    fail = false;
    const other = answerAt(T0, [complete("b", T0, [observation(key(1))])]).warnings;
    notifier.endExcept(new Set([key(1)]), other, T0, CLEAR);
    notifier.endExcept(new Set([key(1)]), other, T0, CLEAR);
    const said = sent.map((s) => [s[0]?.value?.state, s[0]?.value?.data?.sources[0]?.sourceId]);
    expect(said).toEqual([
      ["alert", "a"],
      ["alert", "b"]
    ]);
  });

  test("a notice whose send threw is sent again as the sources still read give it", () => {
    const sent: PathValue[][] = [];
    let fail = true;
    const notifier = new Notifier((values) => {
      sent.push(values);
      if (fail) {
        throw new Error("bus down");
      }
    });
    expect(() => notifier.update(notices([key(1), ALERT]), warnings)).toThrow("bus down");
    fail = false;
    const other = answerAt(T0, [complete("b", T0, [observation(key(1))])]).warnings;
    notifier.endExcept(new Set([key(1)]), other, T0, NEAR);
    expect(sent[1]?.[0]?.value?.data?.sources.map((s) => s.sourceId)).toEqual(["b"]);
  });
});
