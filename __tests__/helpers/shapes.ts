import { distances } from "../../src/text/distance";
import { readPositions } from "../../src/text/position";
import { readShapes, type ReadShape } from "../../src/text/shape";

/** The shapes the positions of `text`, in upper case and with plain marks, are read as. */
export function readText(text: string): readonly ReadShape[] {
  const { positions, problems } = readPositions(text);
  return readShapes(text, positions, problems, distances(text)).shapes;
}
