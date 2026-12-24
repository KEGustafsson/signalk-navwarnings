/** How long the runs at the small size last at least for each of `tries`, in milliseconds. */
const RUNS_MS = 20;
/** The most runs at each size for each of `tries`. */
const MAX_RUNS = 4096;

/**
 * How the time of `run(n)` grows from `small` to `large` inputs. A run that is linear in
 * `n` grows by about `large / small`, one that is quadratic by its square, on any machine:
 * an absolute bound in milliseconds holds on the machine it was measured on and fails on a
 * slower one, such as the Raspberry Pi of plan §10.
 *
 * The sizes take turns run by run, and the middle one of the turns' ratios counts. A pause
 * on a shared runner then falls in few of the turns. In a batch of many runs it fell in
 * every one at the large size, which lasted four times as long: a linear run measured 8.1 on
 * a macOS runner. There are as many turns as make the runs at the small size last `RUNS_MS`
 * for each of `tries`, and at least `tries`.
 */
export async function growth(
  run: (n: number) => Promise<unknown>,
  small: number,
  large: number,
  tries = 3
): Promise<number> {
  const timed = async (n: number, runs = 1): Promise<number> => {
    const started = performance.now();
    for (let i = 0; i < runs; i++) {
      await run(n);
    }
    return performance.now() - started;
  };
  // One run first, so that the first timed run does not pay for loading and compiling.
  await run(small);
  let runs = 1;
  while (runs < MAX_RUNS && (await timed(small, runs)) < RUNS_MS) {
    runs *= 2;
  }
  const ratios: number[] = [];
  for (let turn = 0; turn < tries * runs; turn++) {
    ratios.push((await timed(large)) / (await timed(small)));
  }
  ratios.sort((a, b) => a - b);
  return ratios[ratios.length >> 1] ?? NaN;
}
