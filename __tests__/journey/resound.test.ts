import { Notifier, type PathValue } from "../../src/publish/notifications";
import type { Notice } from "../../src/publish/relevance";
import { answerAt, complete, key, observation, T0, emptied } from "../helpers/make";

test("an alert is not sent again when one of two sources stops listing a warning the other still lists", () => {
  const K = key(1);
  const notice: Notice = { state: "alert", reason: "near the boat" };
  const near = new Map([[K, { notice, shapes: new Map<string, Notice>() }]]);
  const sent: PathValue[] = [];
  const notifier = new Notifier((values) => sent.push(...values));

  const both = [complete("a", T0, [observation(K)]), complete("b", T0, [observation(K)])];
  notifier.update(near, answerAt(T0, both).warnings);

  // Source a's next complete read no longer lists the warning; b still does. It stays in force.
  const after = answerAt(T0 + 60_000, [...both, ...emptied("a", T0 + 60_000)]).warnings;
  expect(after[0]?.state).toEqual({ status: "inForce" });
  notifier.update(near, after);

  // Before the fix: two alerts, each with method ["visual", "sound"]; the second differs only in the
  // order of data.sources (b before a).
  expect(sent.map((v) => v.value?.state)).toEqual(["alert"]);
});
