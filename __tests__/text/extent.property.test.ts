import fc from "fast-check";
import { unshownExtents } from "../../src/text/extent";

const UNIT = "RADIUS 2 NM. ";

/**
 * A radius is named exactly when no one drawn span holds all of it, whatever the order, overlap
 * or length of the spans: the walk over spans sorted by start keeps the test of one span each.
 */
test("a radius is named exactly when no drawn span covers it", () => {
  const radii = fc.integer({ min: 1, max: 12 });
  const span = (length: number): fc.Arbitrary<{ start: number; end: number }> =>
    fc
      .tuple(fc.integer({ min: 0, max: length }), fc.integer({ min: 0, max: length }))
      .map(([a, b]) => ({ start: Math.min(a, b), end: Math.max(a, b) }));
  fc.assert(
    fc.property(
      radii.chain((n) =>
        fc.tuple(fc.constant(n), fc.array(span(n * UNIT.length), { maxLength: 8 }))
      ),
      ([n, drawn]) => {
        const text = UNIT.repeat(n);
        const named = unshownExtents(text, drawn).map((e) => e.start);
        const expected = Array.from({ length: n }, (_, i) => i * UNIT.length).filter(
          (start) => !drawn.some((s) => s.start <= start && start + 11 <= s.end)
        );
        expect(named).toEqual(expected);
      }
    ),
    { numRuns: 2000 }
  );
});
