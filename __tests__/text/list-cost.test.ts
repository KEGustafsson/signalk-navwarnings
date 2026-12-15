import { readPositions } from "../../src/text/position";
import { readBoxes } from "../../src/text/box";
import { unshownExtents } from "../../src/text/extent";
import { radiusWordings } from "../../src/text/radius";
import { readShapes } from "../../src/text/shape";
import { locateText } from "../../src/text/warning-text";
import { growth } from "../helpers/growth";

/**
 * How `run` grows from a quarter of `n` to `n`: less than 8 times (linear about 4, quadratic 16),
 * checked on every run (plan §10). A bound in milliseconds alone fails a linear reader on a slower
 * machine or under coverage, as one did at 2501 ms of 2500, and lets a quadratic one pass on a
 * fast machine.
 */
async function linear(run: (n: number) => unknown, n: number): Promise<void> {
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
  const [, count] = timed(2000);
  expect(count).toBe(2000);
  // Before the fix: over ten seconds at 400 repetitions.
  await linear((k) => timed(k), 2000);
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
  const [, count] = timed(16000);
  expect(count).toBe(16000);
  // Before the fix: 1.9 s, and four times as long for each doubling of the text.
  await linear((k) => timed(k), 16000);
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
  const [, count] = timed(8000);
  expect(count).toBe(8000);
  // Before the fix: about 6 s at 4 000 repetitions, and four times as long for each doubling.
  await linear((k) => timed(k), 8000);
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
  const [, count] = timed(20000);
  expect(count).toBe(2);
  // Before the fix: 1.8 s, and four times as long for each doubling of the text.
  await linear((k) => timed(k), 20000);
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
  const [, count] = timed(24000);
  expect(count).toBe(24000);
  // Before the fix: 7.0 s, and four times as long for each doubling of the text.
  await linear((k) => timed(k), 24000);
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
  const [, count] = timed(16000);
  expect(count).toBe(1);
  // Before the fix: 5.2 s, and four times as long for each doubling of the text.
  await linear((k) => timed(k), 16000);
});

/**
 * A long run of spaces after a number with no unit, after `FROM POSITION` with no figure and
 * after a box's latitudes with no `AND`: each space run is read by one pattern part, not split between two (CodeRabbit on #22).
 */
test("long space runs after a number or a back reference are read in time linear in them", async () => {
  const timed = (n: number): [number, number] => {
    const spaces = " ".repeat(n);
    const started = performance.now();
    const none = unshownExtents(`1${spaces}X RADIUS${spaces}X`, []).length;
    const back = locateText(
      `BUOY 45-03,7N 013-07,6E. RADIUS 2 MILES FROM POSITION${spaces}X`,
      "en",
      [-180, -90, 180, 90]
    ).geometry.map((g) => g.shape.type);
    const box = readBoxes(`BOUNDED BY 39-36.00 S TO 41-00.00 S${spaces}X`).length;
    return [performance.now() - started, none + box + (back.join() === "Polygon" ? 0 : 1)];
  };
  timed(100);
  const [, wrong] = timed(40000);
  expect(wrong).toBe(0);
  // Before the fix: seconds at 40 000 spaces, sixteen times as long for four times as many.
  await linear((k) => timed(k), 40000);
});

/** Many radii, each inside a drawn shape: the drawn spans are walked once, not once per radius. */
test("many drawn radii are checked in time linear in their number", async () => {
  const timed = (n: number): [number, number] => {
    const unit = "RADIUS 2 NM. ";
    const text = unit.repeat(n) + "RADIUS 3 NM.";
    const drawn = Array.from({ length: n }, (_, i) => ({
      start: i * unit.length,
      end: i * unit.length + 11
    })).reverse();
    const started = performance.now();
    const found = unshownExtents(text, drawn);
    return [performance.now() - started, found.length];
  };
  timed(100);
  const [, count] = timed(20000);
  // The last radius, outside every shape, is the one named.
  expect(count).toBe(1);
  // Before the fix: 20 000 radii compared 200 million times.
  await linear((k) => timed(k), 20000);
});

/**
 * A long run of spaces with no amount, read by the radius patterns after a short text: a look
 * back for a number before the amount was tried at each space, back over the whole run (2 s at
 * 24 000 spaces), once V8 had compiled the pattern of an amount that may be a word. V8 compiles a
 * pattern from the text it first runs on, so a look back put back fails this test when it runs
 * alone, and may not after the tests above.
 */
test("a long space run is read by the radius patterns in time linear in it, once they are compiled", async () => {
  radiusWordings("5 NM RADIUS 55-00N 020-00E. FIVE NM OF 55-00N 020-00E.");
  unshownExtents("WITHIN FIVE NM, 106 MILES OF 55-00N 020-00E.", []);
  const timed = (n: number): [number, number] => {
    const text = `PSN X${" ".repeat(n)}X 1${"\t".repeat(n)}X`;
    const started = performance.now();
    const found = radiusWordings(text).length + unshownExtents(text, []).length;
    return [performance.now() - started, found];
  };
  const [, found] = timed(24000);
  expect(found).toBe(0);
  await linear((k) => timed(k), 24000);
});
