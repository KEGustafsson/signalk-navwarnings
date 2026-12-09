import { HOUR_MS, toIso } from "../../src/foundation/time";
import { answerAt, complete, incompleteRead, key, observation, T0 } from "../helpers/make";

test("a warning one current source lists with no end time is not expired by the end time a failing source stated", () => {
  const K = key(1);
  const until = toIso(T0 + HOUR_MS);
  const answer = answerAt(T0 + 2 * HOUR_MS, [
    // Source a (as Niord) states an end time; source b (as the Sjöfartsverket page) states none.
    complete("a", T0, [observation(K, { validUntil: until })]),
    complete("b", T0, [observation(K)]),
    // a cannot be read any more; b is read in full after a's end time and still lists the warning.
    incompleteRead("a", T0 + 2 * HOUR_MS),
    complete("b", T0 + 2 * HOUR_MS, [observation(K)])
  ]);
  expect(answer.coverage.map((c) => [c.sourceId, c.state])).toEqual([
    ["a", "failing"],
    ["b", "current"]
  ]);
  // Before the fix: { status: "expired", at: until }.
  expect(answer.warnings[0]?.state).toEqual({ status: "inForce" });
});
