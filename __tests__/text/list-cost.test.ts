import { readPositions } from "../../src/text/position";
import { readShapes } from "../../src/text/shape";
import { growth } from "../helpers/growth";

/**
 * Passes a run under `bound` ms at once. One over it fails only when its time also grows faster
 * than linear: timed again at a quarter of `n` and at `n`, it must grow less than 8 times
 * (linear grows about 4, quadratic 16). A bound in milliseconds alone fails a linear reader on a
 * slower machine or under coverage, as one did at 2501 ms of 2500.
 */
async function linear(
  ms: number,
  bound: number,
  run: (n: number) => unknown,
  n: number
): Promise<void> {
  if (ms < bound) {
    return;
  }
  const g = await growth(async (k) => run(k), n / 4, n);
  expect(g).toBeLessThan(8);
}

/**
 * Positions and half positions in turn, with prose between: each list is
 * checked against the problems next to it only, so the cost grows with the
 * text, not with its cube.
 */
test("many lists between many problems are read in time linear in the text", async () => {
  const unit = `5900N 01000E, ${"X".repeat(36)} 6000N WALL `;
  const timed = (n: number): [number, number] => {
    const text = unit.repeat(n);
    const started = performance.now();
    const { positions, problems } = readPositions(text);
    const shapes = readShapes(text, positions, problems);
    return [performance.now() - started, shapes.length];
  };
  timed(50);
  const [ms, count] = timed(2000);
  expect(count).toBe(2000);
  // Before the fix: over ten seconds at 400 repetitions.
  await linear(ms, 1000, (k) => timed(k), 2000);
});

/**
 * Positions written hemisphere first among positions that are read: each is
 * checked against the positions read in one ordered pass, not against all.
 */
test("many positions written hemisphere first are named in time linear in the text", async () => {
  const timed = (n: number): [number, number] => {
    const text = "55-00.0N 020-00.0E; N55-01.0 E020-01.0; ".repeat(n);
    const started = performance.now();
    const { problems } = readPositions(text);
    return [performance.now() - started, problems.length];
  };
  timed(100);
  const [ms, count] = timed(16000);
  expect(count).toBe(16000);
  // Before the fix: 1.9 s, and four times as long for each doubling of the text.
  await linear(ms, 500, (k) => timed(k), 16000);
});

/**
 * Half positions with no space between them: one unbroken token with a problem
 * every few characters. The words and the digits around each problem are found
 * from runs indexed once, not by scanning the token again for each problem.
 */
test("many problems in one unbroken token are named in time linear in the text", async () => {
  const timed = (n: number): [number, number] => {
    const text = "N5500,E02000;".repeat(n);
    const started = performance.now();
    const { positions, problems } = readPositions(text);
    readShapes(text, positions, problems);
    return [performance.now() - started, problems.length];
  };
  timed(100);
  const [ms, count] = timed(8000);
  expect(count).toBe(8000);
  // Before the fix: about 6 s at 4 000 repetitions, and four times as long for each doubling.
  await linear(ms, 1000, (k) => timed(k), 8000);
});

/**
 * Text that gives more positions or problems than a call takes arguments: the
 * parser appends them in loops, so a long page is read, not lost to a
 * RangeError that fails the whole read.
 */
test("130 000 positions or problems in one text are all read", () => {
  const read = (text: string): [number, number, number] => {
    const { positions, problems } = readPositions(text);
    return [positions.length, problems.length, readShapes(text, positions, problems).length];
  };
  // Before the fix: RangeError for both.
  expect(read("N55-00 E020-00; ".repeat(130000))).toEqual([0, 130000, 0]);
  expect(read("A. 55-00.0N 020-00.0E\n".repeat(130000))).toEqual([130000, 0, 130000]);
});

/**
 * One long run of a single character inside a word, next to a position, for every printable
 * character and the marks the text is normalised from. Each word is read in time linear in
 * its length: the marks at a word's ends are trimmed by scanning in from each end.
 */
test("a long run of any one character in a word is read in time linear in its length", async () => {
  const chars = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
  chars.push("′", "°", "º", "“", "”", "–", "\u00a0", "\t", "\n");
  const forms = [
    (run: string) => `PSN 55-00.0N 020-00.0E X${run}X 56-00.0N 021-00.0E`,
    (run: string) => `PSN 55-00.0N 020-00.0E 1${run}X\n`,
    (run: string) => `PSN 55-00N 020-00E 1${run}X Q`,
    (run: string) => `1${run}X 500 M PSN 55-00N 020-00E`
  ];
  const timed = (text: string): number => {
    const started = performance.now();
    const { positions, problems } = readPositions(text);
    readShapes(text, positions, problems);
    return performance.now() - started;
  };
  timed(forms[0]?.("-".repeat(100)) ?? "");
  // About 20 ms each here. Before the fix, 22 of the first two forms' 208 took 250 to 800 ms:
  // a run of any of `,;:./()"“”-`, four times as long for each doubling. Of the last two
  // forms' 208, 20 took 330 to 400 ms before their fix: a run of any digit ended by a letter,
  // searched for figures at its end from each of its characters. A run over 200 ms is timed
  // again at two lengths: it is slow only when its time grows faster than its length, so that
  // a pause of the machine, such as a CI runner's, is not read as a slow parser.
  const slow: string[] = [];
  for (const c of chars) {
    for (const [i, form] of forms.entries()) {
      const ms = timed(form(c.repeat(24000)));
      if (ms > 200) {
        const g = await growth(async (n) => timed(form(c.repeat(n))), 6000, 24000);
        if (g > 8) {
          slow.push(
            `${JSON.stringify(c)} form ${i}: ${Math.round(ms)} ms, ${g.toFixed(1)} times from 6 000 to 24 000`
          );
        }
      }
    }
  }
  expect(slow).toEqual([]);
});

/**
 * Positions written hemisphere first, glued into one long word. The word is scanned once,
 * from its first match; each later match inside it is skipped before its own scan.
 */
test("one long word of positions written hemisphere first is named in time linear in it", () => {
  const units = ["N5500E02000'", "N5500E02000", "S5500.5W02000.5′", "N55-00 E020-00."];
  const slow: string[] = [];
  for (const unit of units) {
    const text = `PSN ${unit.repeat(16000)} END`;
    const started = performance.now();
    const { problems } = readPositions(text);
    const ms = performance.now() - started;
    // Before the fix, the first and third took 1.7 s and 3.1 s: each match scanned the rest
    // of the word before it was found to lie inside the word of the first.
    if (ms > 300 || problems.length === 0) {
      slow.push(`${unit}: ${Math.round(ms)} ms, ${problems.length} problems`);
    }
  }
  expect(slow).toEqual([]);
});

/**
 * Many items' letters, each with its radius, between two positions: the list's own letter is
 * looked for once over the gap, each letter checked against the radius amounts in one ordered
 * walk, not against all of them.
 */
test("many lettered radii between two positions are read in time linear in the text", async () => {
  const timed = (n: number): [number, number] => {
    const text = `PSN 5500N 02000E ${"B) RADIUS: 5 NM. ".repeat(n)}PSN 5600N 02100E`;
    const started = performance.now();
    const { positions, problems } = readPositions(text);
    const shapes = readShapes(text, positions, problems);
    return [performance.now() - started, shapes.length];
  };
  timed(100);
  const [ms, count] = timed(20000);
  expect(count).toBe(2);
  // Before the fix: 1.8 s, and four times as long for each doubling of the text.
  await linear(ms, 1000, (k) => timed(k), 20000);
});

/**
 * Positions not read, each followed by one that is: the words of each position not read are
 * looked at by the list after it only, not by every list after it.
 */
test("many positions not read among positions read are read in time linear in the text", async () => {
  const timed = (n: number): [number, number] => {
    const text = "N5500 E02000 UNLIT. PSN 55-00N 020-00E UNLIT. ".repeat(n);
    const started = performance.now();
    const { positions, problems } = readPositions(text);
    const shapes = readShapes(text, positions, problems);
    return [performance.now() - started, shapes.length];
  };
  timed(100);
  const [ms, count] = timed(24000);
  expect(count).toBe(24000);
  // Before the fix: 7.0 s, and four times as long for each doubling of the text.
  await linear(ms, 2500, (k) => timed(k), 24000);
});

/**
 * Positions not read, all before the one position read: the heading before it is built with
 * their words blanked in one pass, not rebuilt for each of them.
 */
test("many positions not read before one position read are read in time linear in the text", async () => {
  const timed = (n: number): [number, number] => {
    const text = `${"N5500 E02000 UNLIT. ".repeat(n)}PSN 55-00N 020-00E`;
    const started = performance.now();
    const { positions, problems } = readPositions(text);
    const shapes = readShapes(text, positions, problems);
    return [performance.now() - started, shapes.length];
  };
  timed(100);
  const [ms, count] = timed(16000);
  expect(count).toBe(1);
  // Before the fix: 5.2 s, and four times as long for each doubling of the text.
  await linear(ms, 1500, (k) => timed(k), 16000);
});
