import { readPositions } from "../../src/text/position";
import { readShapes } from "../../src/text/shape";

/**
 * Positions and half positions in turn, with prose between: each list is
 * checked against the problems next to it only, so the cost grows with the
 * text, not with its cube.
 */
test("many lists between many problems are read in time linear in the text", () => {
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
  expect(ms).toBeLessThan(1000);
});

/**
 * Positions written hemisphere first among positions that are read: each is
 * checked against the positions read in one ordered pass, not against all.
 */
test("many positions written hemisphere first are named in time linear in the text", () => {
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
  expect(ms).toBeLessThan(500);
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
