import { isPosition, type Position } from "../foundation/geometry";

/**
 * The vessel's position from what the server holds at `navigation.position`,
 * or `undefined` when it holds none or one that is not a position.
 */
export function vesselPosition(node: unknown): Position | undefined {
  const value = (node as { value?: unknown } | null | undefined)?.value;
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { longitude, latitude } = value as { longitude?: unknown; latitude?: unknown };
  const position = [longitude, latitude];
  return isPosition(position) ? [position[0], position[1]] : undefined;
}
