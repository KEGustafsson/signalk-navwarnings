import { Notifier, type PathValue } from "../../src/publish/notifications";
import type { Notice } from "../../src/publish/relevance";
import { answerAt, complete, key, observation, T0, emptied } from "../helpers/make";

test("a notification is not sent again when one of two sources stops listing a warning the other still lists", () => {
  const K = key(1);
  const near = new Map<typeof K, Notice>([[K, { state: "warn", reason: "near the boat" }]]);
  const sent: PathValue[] = [];
  const notifier = new Notifier((values) => sent.push(...values));

  const both = [complete("a", T0, [observation(K)]), complete("b", T0, [observation(K)])];
  notifier.update(near, answerAt(T0, both).warnings, T0);

  // Source a's next complete read no longer lists the warning; b still does. It stays in force.
  const after = answerAt(T0 + 60_000, [...both, ...emptied("a", T0 + 60_000)]).warnings;
  expect(after[0]?.state).toEqual({ status: "inForce" });
  notifier.update(near, after, T0 + 60_000);

  // Before the fix: two, each with method ["visual", "sound"]; the second differs only in the order
  // of data.sources (b before a).
  expect(sent.map((v) => v.value.state)).toEqual(["warn"]);
});
