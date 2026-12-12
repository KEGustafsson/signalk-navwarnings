/**
 * How the time of `run(n)` grows from `small` to `large` inputs: the ratio of the
 * shortest of `tries` runs at each size. A run that is linear in `n` grows by about
 * `large / small`, one that is quadratic by its square, on any machine: an absolute
 * bound in milliseconds holds on the machine it was measured on and fails on a slower
 * one, such as the Raspberry Pi of plan §10.
 */
export async function growth(
  run: (n: number) => Promise<unknown>,
  small: number,
  large: number,
  tries = 3
): Promise<number> {
  const shortest = async (n: number): Promise<number> => {
    let best = Infinity;
    for (let i = 0; i < tries; i++) {
      const started = performance.now();
      await run(n);
      best = Math.min(best, performance.now() - started);
    }
    return best;
  };
  // One run first, so that the first timed run does not pay for loading and compiling.
  await run(small);
  return (await shortest(large)) / (await shortest(small));
}
