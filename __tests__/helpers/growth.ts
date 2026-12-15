/** How long a batch of runs at the small size lasts at least, in milliseconds. */
const BATCH_MS = 20;
/** The most runs in one batch. */
const MAX_RUNS = 4096;

/**
 * How the time of `run(n)` grows from `small` to `large` inputs: the ratio of the
 * shortest of `tries` batches at each size. A run that is linear in `n` grows by about
 * `large / small`, one that is quadratic by its square, on any machine: an absolute
 * bound in milliseconds holds on the machine it was measured on and fails on a slower
 * one, such as the Raspberry Pi of plan §10.
 *
 * A batch is as many runs as make one at the small size last `BATCH_MS`, and the same
 * number at the large size. A single run of linear work can take a fraction of a
 * millisecond, and then a timer's grain or a short pause on a shared runner was a large
 * part of it: a linear run measured 8.8 on a macOS runner. Work that is slow already is
 * timed one run at a time, as before.
 */
export async function growth(
  run: (n: number) => Promise<unknown>,
  small: number,
  large: number,
  tries = 3
): Promise<number> {
  const batch = async (n: number, runs: number): Promise<number> => {
    const started = performance.now();
    for (let i = 0; i < runs; i++) {
      await run(n);
    }
    return performance.now() - started;
  };
  // One run first, so that the first timed run does not pay for loading and compiling.
  await run(small);
  let runs = 1;
  while (runs < MAX_RUNS && (await batch(small, runs)) < BATCH_MS) {
    runs *= 2;
  }
  // The sizes take turns, so a runner that slows down part way through slows both.
  let bestLarge = Infinity;
  let bestSmall = Infinity;
  for (let i = 0; i < tries; i++) {
    bestLarge = Math.min(bestLarge, await batch(large, runs));
    bestSmall = Math.min(bestSmall, await batch(small, runs));
  }
  return bestLarge / bestSmall;
}
