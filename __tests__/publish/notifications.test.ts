import type { WarningKey } from "../../src/foundation/key";
import { NOT_A_SUBSTITUTE } from "../../src/foundation/ids";
import type { NavWarning } from "../../src/foundation/model";
import {
  NOTIFICATION_ROOT,
  Notifier,
  UNOFFICIAL,
  type PathValue
} from "../../src/publish/notifications";
import { toIso } from "../../src/foundation/time";
import type { Notice } from "../../src/publish/relevance";
import { answerAt, complete, key, observation, T0 } from "../helpers/make";

/** Plan §7.2: notification deltas, sent only on a change, on the plugin's own path. */

const warnings = answerAt(T0, [
  complete("a", T0, [
    observation(key(1), { text: { en: "\n  BUOY UNLIT.\nMORE TEXT" } }),
    observation(key(2))
  ])
]).warnings;

const NEAR: Notice = { state: "warn", reason: "near the boat" };
const ON_ROUTE: Notice = { state: "alert", reason: "on the active route" };

function recording() {
  const sent: (readonly PathValue[])[] = [];
  const notifier = new Notifier((values) => {
    // It is called at each evaluation, for what has not arrived.
    if (values.length > 0) {
      sent.push(values);
    }
  });
  const update = (notices: ReadonlyMap<WarningKey, Notice>, listed: readonly NavWarning[]) =>
    notifier.update(notices, listed, T0);
  return { sent, notifier, update };
}

const notices = (...entries: [WarningKey, Notice][]) => new Map(entries);

describe("Notifier", () => {
  test("a warn sounds and names the warning, its authority and why", () => {
    const { sent, update } = recording();
    update(notices([key(1), NEAR]), warnings);
    expect(sent).toEqual([
      [
        {
          path: `${NOTIFICATION_ROOT}.${key(1)}`,
          value: {
            state: "warn",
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
    const { sent, update } = recording();
    const listed = answerAt(T0, [complete("a", T0, [observation(key(1), { text: { en: text } })])]);
    update(notices([key(1), NEAR]), listed.warnings);
    expect(sent[0]?.[0]?.value.message).toBe(
      `Navigational warning near the boat. TEST NAV WARN ${key(1)}: ${named}. ${UNOFFICIAL}`
    );
  });

  test("an alert is shown without sound", () => {
    const { sent, update } = recording();
    update(notices([key(2), ON_ROUTE]), warnings);
    expect(sent[0]?.[0]?.value).toMatchObject({ state: "alert", method: ["visual"] });
  });

  test("one for a warning that starts later does not sound and says from when, until it starts", () => {
    const starts = T0 + 7 * 24 * 3_600_000;
    const later = answerAt(T0, [
      complete("a", T0, [observation(key(1), { validFrom: toIso(starts) })])
    ]).warnings;
    const { sent, notifier } = recording();
    for (const nowMs of [T0, starts - 1, starts, starts + 1]) {
      notifier.update(notices([key(1), NEAR]), later, nowMs);
    }
    expect(sent.map(([v]) => [v?.value.state, v?.value.method, v?.value.message])).toEqual([
      [
        "alert",
        ["visual"],
        expect.stringMatching(/^Navigational warning near the boat, from 2026-12-13 10:00 UTC\. /)
      ],
      ["warn", ["visual", "sound"], expect.stringMatching(/^Navigational warning near the boat\. /)]
    ]);
  });

  test("only a change is sent", () => {
    const { sent, update } = recording();
    update(notices([key(1), NEAR]), warnings);
    update(notices([key(1), NEAR]), warnings);
    expect(sent).toHaveLength(1);
    update(notices([key(1), { ...NEAR, reason: "the boat is inside it" }]), warnings);
    update(notices([key(1), ON_ROUTE]), warnings);
    expect(sent.map((s) => s.map((v) => v.value.state))).toEqual([["warn"], ["warn"], ["alert"]]);
  });

  test("a notice that ends is sent once as normal", () => {
    const { sent, update } = recording();
    update(notices([key(1), NEAR], [key(2), ON_ROUTE]), warnings);
    update(notices([key(2), ON_ROUTE]), warnings);
    update(notices([key(2), ON_ROUTE]), warnings);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual([
      {
        path: `${NOTIFICATION_ROOT}.${key(1)}`,
        value: {
          state: "normal",
          method: [],
          message: `Navigational warning no longer near the boat or its route. TEST NAV WARN ${key(1)}.`,
          data: expect.objectContaining({ key: key(1), authority: "TEST NAV WARN" })
        }
      }
    ]);
  });

  test("an end says why: the warning ended, has no position any more, or is not listed", () => {
    const withdrawn = answerAt(T0 + 60_000, [
      complete("a", T0, [observation(key(1)), observation(key(2))]),
      complete("a", T0 + 60_000, [observation(key(2))])
    ]).warnings;
    const unlocated = warnings.map((w) => ({ ...w, geometry: [] }));
    const ends = [withdrawn, unlocated, []].map((then) => {
      const { sent, update } = recording();
      update(notices([key(1), NEAR]), warnings);
      update(notices(), then);
      return sent[1]?.[0]?.value.message;
    });
    expect(ends).toEqual([
      `Navigational warning no longer in force. TEST NAV WARN ${key(1)}.`,
      `Navigational warning no longer shown: its position is not known. TEST NAV WARN ${key(1)}.`,
      `Navigational warning no longer shown: no source that is read reports it. TEST NAV WARN ${key(1)}.`
    ]);
  });

  test("clear ends every notification that is raised, once, with its data", () => {
    const { sent, notifier, update } = recording();
    update(notices([key(1), NEAR], [key(2), ON_ROUTE]), warnings);
    update(notices([key(2), ON_ROUTE]), warnings);
    notifier.clear();
    notifier.clear();
    expect(sent.slice(2)).toEqual([
      [
        {
          path: `${NOTIFICATION_ROOT}.${key(2)}`,
          value: {
            state: "normal",
            method: [],
            message: `Navigational warning no longer shown: the plugin has stopped. TEST NAV WARN ${key(2)}.`,
            data: sent[0]?.[1]?.value.data
          }
        }
      ]
    ]);
  });

  test("clear with nothing set sends nothing", () => {
    const { sent, notifier } = recording();
    notifier.clear();
    expect(sent).toEqual([]);
  });

  test("invariant 8: every path is under notifications.navigation.navWarnings", () => {
    const { sent, notifier, update } = recording();
    update(notices([key(1), NEAR], [key(2), ON_ROUTE]), warnings);
    update(notices([key(2), ON_ROUTE]), warnings);
    notifier.clear();
    const paths = sent.flat().map((v) => v.path);
    expect(paths.filter((p) => !p.startsWith(`${NOTIFICATION_ROOT}.`))).toEqual([]);
    expect(NOTIFICATION_ROOT).toBe("notifications.navigation.navWarnings");
    expect(paths).toHaveLength(4);
  });
});

describe("Notifier: authority and sources (invariant 6)", () => {
  test("raised and ended notifications name the authority and every reporting source", () => {
    const merged = answerAt(T0, [
      complete("a", T0, [observation(key(1))]),
      complete("b", T0, [observation(key(1))])
    ]).warnings;
    const { sent, update } = recording();
    update(notices([key(1), NEAR]), merged);
    update(notices(), []);
    const datas = sent.flat().map((v) => v.value.data);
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
    const { sent, update } = recording();
    update(notices([key(1), NEAR]), warnings);
    const both = answerAt(T0, [
      complete("a", T0, [observation(key(1), { text: { en: "\n  BUOY UNLIT.\nMORE TEXT" } })]),
      complete("b", T0, [observation(key(1), { text: { en: "\n  BUOY UNLIT.\nMORE TEXT" } })])
    ]).warnings;
    update(notices([key(1), NEAR]), both);
    update(notices([key(1), NEAR]), both);
    expect(sent.map((s) => s[0]?.value.data?.sources.length)).toEqual([1, 2]);
  });
});
