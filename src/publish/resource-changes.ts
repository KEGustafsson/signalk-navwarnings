import { createHash } from "crypto";
import type { WarningResource } from "./resources";

/** One entry of a Signal K delta: `value` is `null` for a resource that is gone. */
export interface ResourceChange {
  readonly path: string;
  readonly value: WarningResource["value"] | null;
}

/**
 * A digest of what a client is told about a resource: everything but when a
 * source last listed it, which changes with every read. The digest is kept in
 * place of the resource so that the announcer does not hold a second copy of
 * every warning's text.
 */
function content(resource: WarningResource): string {
  // JSON leaves out a member that is undefined.
  const json = JSON.stringify({ ...resource.value, timestamp: undefined });
  return createHash("sha256").update(json).digest("base64");
}

/**
 * Tells clients which warning resources appeared, changed or went, as the
 * Resources API does for resources that are written through it: one value at
 * `resources.<type>.<id>` each. A chart that follows these shows a new warning
 * and drops a cancelled one without being asked to reload.
 */
export class ResourceAnnouncer {
  private announced: ReadonlyMap<string, string> = new Map();

  constructor(private readonly send: (changes: readonly ResourceChange[]) => void) {}

  /**
   * Compares with what was last announced and sends the differences, if any.
   * When the send throws, nothing counts as announced, so the next update
   * sends the same differences again.
   */
  update(resources: readonly WarningResource[]): void {
    const changes: ResourceChange[] = [];
    const next = new Map<string, string>();
    for (const resource of resources) {
      const path = `resources.${resource.type}.${resource.id}`;
      const now = content(resource);
      next.set(path, now);
      if (this.announced.get(path) !== now) {
        changes.push({ path, value: resource.value });
      }
    }
    for (const path of this.announced.keys()) {
      if (!next.has(path)) {
        changes.push({ path, value: null });
      }
    }
    if (changes.length > 0) {
      this.send(changes);
    }
    this.announced = next;
  }

  /** Withdraws everything announced. */
  clear(): void {
    this.update([]);
  }
}
