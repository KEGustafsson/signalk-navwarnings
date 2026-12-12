import { growth } from "./helpers/growth";

/** Work linear in `n`: one pass over a string of n characters. */
async function linear(n: number): Promise<number> {
  const s = "x".repeat(n * 200);
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    sum += s.charCodeAt(i);
  }
  return sum;
}

/** Work quadratic in `n`: every pair of n numbers. */
async function quadratic(n: number): Promise<number> {
  let sum = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      sum += (i ^ j) & 1;
    }
  }
  return sum;
}

test("the growth bound of the cost tests tells linear work from quadratic", async () => {
  const [lin, quad] = [await growth(linear, 1000, 4000), await growth(quadratic, 1000, 4000)];
  expect([lin < 8, quad > 8]).toEqual([true, true]);
});
