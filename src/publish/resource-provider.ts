import type { ResourceProvider } from "@signalk/server-api";
import type { Position } from "../foundation/geometry";
import { PLUGIN_ID } from "../foundation/ids";
import type { WarningsAnswer } from "../foundation/model";
import { filterResources, inAreas, readResourceFilter } from "./resource-query";
import {
  WARNING_RESOURCE_TYPES,
  warningResources,
  type ResourcesWanted,
  type WarningResource,
  type WarningResourceType
} from "./resources";

export interface ResourceHost {
  /** Every warning in the store with the coverage, or `undefined` while the plugin is stopped. */
  answer(): WarningsAnswer | undefined;
  /** The vessel's position, for a `distance` request that names none. */
  vessel(): Position | undefined;
}

/** The Resources API tells "no such resource" from a failure by this code. */
function notFound(type: WarningResourceType, id: string): Error {
  return Object.assign(new Error(`${PLUGIN_ID} has no ${type} resource ${id}`), {
    code: "ENOENT"
  });
}

function stopped(): Error {
  return new Error(`${PLUGIN_ID} is not running; no warnings were checked`);
}

function readOnly(type: WarningResourceType): Error {
  return new Error(`${PLUGIN_ID} ${type} are navigational warnings and cannot be changed`);
}

/** A promise of what `read` returns, rejected with what it throws. */
function promised<T>(read: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(read());
  });
}

/** The value at a dotted path, or `undefined` where the path leaves the value. */
function property(value: unknown, path: string): unknown {
  let at: unknown = value;
  for (const part of path.split(".")) {
    if (typeof at !== "object" || at === null || !Object.prototype.hasOwnProperty.call(at, part)) {
      return undefined;
    }
    at = (at as Record<string, unknown>)[part];
  }
  return at;
}

/**
 * Read-only providers for `notes` and `regions` (plan §7.1). The resources
 * are made from the store on each request and kept nowhere else, so a warning
 * that is cancelled is gone from the next answer. `getResource` rejects for
 * every id that is not a warning's, so the server leaves the user's own notes
 * and regions with the provider that holds them. Nothing here changes a route
 * or any other resource (invariant 7).
 */
export function warningResourceProviders(host: ResourceHost): ResourceProvider[] {
  const current = (wanted: ResourcesWanted): WarningResource[] => {
    const answer = host.answer();
    if (answer === undefined) {
      throw stopped();
    }
    return warningResources(answer, wanted);
  };
  return WARNING_RESOURCE_TYPES.map((type) => ({
    type,
    methods: {
      listResources: (query) =>
        promised(() => {
          const filter = readResourceFilter(query, host.vessel);
          const listed = current({ type, within: (boxes) => inAreas(filter, boxes) });
          return Object.fromEntries(filterResources(listed, filter).map((r) => [r.id, r.value]));
        }),
      getResource: (id, path) =>
        promised(() => {
          const [resource] = current({ type, id });
          if (resource === undefined) {
            throw notFound(type, id);
          }
          if (path === undefined || path === "") {
            return resource.value;
          }
          const value = property(resource.value, path);
          if (value === undefined) {
            throw notFound(type, `${id}/${path}`);
          }
          return { value, timestamp: resource.value.timestamp, $source: resource.value.$source };
        }),
      setResource: () => Promise.reject(readOnly(type)),
      deleteResource: () => Promise.reject(readOnly(type))
    }
  }));
}
