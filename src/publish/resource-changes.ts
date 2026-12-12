import { createHash } from "crypto";
import { PLUGIN_ID } from "../foundation/ids";
import { WARNING_RESOURCE_TYPES, type WarningResource } from "./resources";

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

  /**
   * Counts `paths` as announced with a content no resource has, so that the next update
   * withdraws each of them that is not served and sends the others again.
   */
  adopt(paths: Iterable<string>): void {
    const announced = new Map(this.announced);
    for (const path of paths) {
      if (!announced.has(path)) {
        announced.set(path, "");
      }
    }
    this.announced = announced;
  }

  /** Withdraws everything announced. */
  clear(): void {
    this.update([]);
  }
}

/** Whether a value of the server's data tree was sent by this plugin, alone or among others. */
function fromPlugin(entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null) {
    return false;
  }
  const { $source, values } = entry as { $source?: unknown; values?: unknown };
  return (
    $source === PLUGIN_ID ||
    (typeof values === "object" && values !== null && Object.hasOwn(values, PLUGIN_ID))
  );
}

/**
 * The paths of warning resources that the server's data tree holds from this plugin:
 * `read` is `getSelfPath`. A server that keeps its values across a restart, such as one
 * with `restoreOwnData`, still holds what an earlier run announced, and that run's
 * withdrawals are not sent again (plan §7.1).
 */
export function heldResourcePaths(read: (path: string) => unknown): string[] {
  const paths: string[] = [];
  for (const type of WARNING_RESOURCE_TYPES) {
    const held = read(`resources.${type}`);
    if (typeof held !== "object" || held === null) {
      continue;
    }
    for (const [id, entry] of Object.entries(held)) {
      if (fromPlugin(entry)) {
        paths.push(`resources.${type}.${id}`);
      }
    }
  }
  return paths;
}
