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
