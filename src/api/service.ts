import {
  preparedDistanceM,
  preparePath,
  shapeBoxes,
  type PreparedPath
} from "../foundation/distance";
import {
  bboxesMeet,
  bboxOf,
  isPosition,
  isWellFormedShape,
  type BBox,
  type Position,
  type WarningShape
} from "../foundation/geometry";
import type { NavWarning, WarningsAnswer } from "../foundation/model";
import { parseIso } from "../foundation/time";

/**
 * Warnings service v1 (plan §8.1): the in-process interface signalk-underkeel
 * and signalk-route-planner read warnings through. All three plugins run in the
 * Signal K server's Node process; this one registers the object under
 * `WARNINGS_SERVICE` while it runs.
 */
export const WARNINGS_SERVICE = Symbol.for("signalk-navwarnings.warnings");

/** A GeoJSON polygon: rings of `[lon, lat]` in degrees, each closed, the first the outer one. */
export interface ServicePolygon {
  readonly type: "Polygon";
  readonly coordinates: readonly (readonly Position[])[];
}

export interface NavWarningsApiV1 {
  readonly version: 1;
  /**
   * The warnings in force whose geometry meets `area` and whose time of validity
   * meets `[from, to]`, and every warning whose position is not known, or not
   * known in full, that a source serving water that meets `area` reports; with
   * the coverage of every source and the notice. It never says an area is clear:
   * no warning listed is not clear water (invariant 3). Throws `TypeError` on an
   * area or time it cannot read, and `Error` once the plugin has stopped.
   */
  query(area: ServicePolygon, from: Date, to: Date): WarningsAnswer;
  /**
   * `listener` is called after every change to the store and after a source is
   * switched on or off, and once more when the service is removed, after which it
   * is not called again; a consumer then looks the service up anew. Coverage also
   * changes as time passes with no store change (a source turns stale), so ask
   * again rather than keep an answer. Returns the function that unsubscribes.
   */
  onChange(listener: () => void): () => void;
}

export interface ServiceHost {
  /** Every warning shown, those of the sources that are read, with the coverage. */
  answer(): WarningsAnswer;
  /** Subscribes to store changes and switched sources; returns the function that unsubscribes. */
  onStoreChange(listener: () => void): () => void;
  /** Where a listener's error is reported. */
  onError(error: unknown): void;
}

export interface WarningsService {
  readonly api: NavWarningsApiV1;
  /** Ends the service: drops the store subscription, calls each listener once and forgets them. */
  stop(): void;
}

export const STOPPED_ERROR = "signalk-navwarnings has stopped; no warnings were checked";

const BAD_AREA = "area must be a GeoJSON Polygon of closed rings of [lon, lat] in degrees";

/**
 * Reads the area into a copy, or throws `TypeError`. Each array is copied with
 * `Array.from`, so an index missing from a sparse array reads as `undefined`
 * and is refused, where `every` would skip it.
 */
function readArea(area: unknown): WarningShape & { type: "Polygon" } {
  const candidate = area as Partial<ServicePolygon> | null;
  const rings: unknown = candidate?.coordinates;
  if (candidate?.type !== "Polygon" || !Array.isArray(rings)) {
    throw new TypeError(BAD_AREA);
  }
  const copied = Array.from(rings as unknown[], (ring) =>
    Array.isArray(ring) ? Array.from(ring as unknown[]) : undefined
  );
  if (!copied.every((ring) => ring !== undefined && ring.every(isPosition))) {
    throw new TypeError(BAD_AREA);
  }
  const shape = { type: "Polygon", coordinates: copied as Position[][] } as const;
  if (!isWellFormedShape(shape)) {
    throw new TypeError(BAD_AREA);
  }
  return shape;
}

function readWindow(from: unknown, to: unknown): [number, number] {
  const a = from instanceof Date ? from.getTime() : Number.NaN;
  const b = to instanceof Date ? to.getTime() : Number.NaN;
  if (!Number.isFinite(a) || !Number.isFinite(b) || a > b) {
    throw new TypeError("from and to must be valid Dates with from not after to");
  }
  return [a, b];
}

/** Whether the warning is in force and its time of validity meets `[from, to]`. */
function inForceDuring(warning: NavWarning, from: number, to: number): boolean {
  if (warning.state.status !== "inForce") {
    return false;
  }
  const start = parseIso(warning.validFrom);
  const end = parseIso(warning.validUntil);
  return (start === undefined || start <= to) && (end === undefined || end > from);
}

/**
 * Whether `shape` touches or lies in `area`. Either the area's rings meet the
 * shape, which covers a crossing and an area inside the shape, or they do not,
 * and then the shape is wholly inside the area or wholly outside it, which any
 * one of its positions tells.
 *
 * The distances take each edge the short way round, across the antimeridian
 * where that is shorter. An area whose longitudes span 180° or more can also
 * be meant straight across in degrees, as a ring from -180° to 180° is, and the
 * short way collapses such a ring to one meridian. It is read both ways: it
 * meets a shape that its box meets or that the short way meets. That lists
 * more warnings than either reading alone, never fewer.
 */
export function meetsArea(area: WarningShape & { type: "Polygon" }, shape: WarningShape): boolean {
  return ringsMeet(area, ringPaths(area), shape);
}

/** The area's rings ready to be measured against many shapes. */
function ringPaths(area: WarningShape & { type: "Polygon" }): PreparedPath[] {
  return area.coordinates.map((ring) => preparePath(ring, 0));
}

function ringsMeet(
  area: WarningShape & { type: "Polygon" },
  rings: readonly PreparedPath[],
  shape: WarningShape
): boolean {
  const box = bboxOf([area]) as BBox;
  if (box[2] - box[0] >= 180) {
    const shapeBox = bboxOf([shape]);
    if (shapeBox !== undefined && bboxesMeet(box, shapeBox)) {
      return true;
    }
  }
  if (rings.some((ring) => preparedDistanceM(ring, shape) === 0)) {
    return true;
  }
  const first =
    shape.type === "Point"
      ? shape.coordinates
      : shape.type === "LineString"
        ? shape.coordinates[0]
        : shape.coordinates[0]?.[0];
  return first !== undefined && preparedDistanceM(preparePath([first], 0), area) === 0;
}

/**
 * The warnings `query` answers with (see `NavWarningsApiV1.query`). A warning
 * with no shape, or with an `unlocatedReason`, may lie anywhere its sources
 * serve, so it is listed when the service area of a source that reports it meets
 * the area's box, as its positions are written or the short way round (invariant
 * 4); a source missing from the coverage counts as serving everywhere.
 */
export function selectForArea(
  answer: WarningsAnswer,
  area: WarningShape & { type: "Polygon" },
  from: number,
  to: number
): NavWarning[] {
  // As its positions are written, and the short way round where it crosses the antimeridian.
  const boxes = [bboxOf([area]) as BBox, ...shapeBoxes(area)];
  const served = new Map(answer.coverage.map((c) => [c.sourceId, c.serviceArea]));
  const servesArea = (warning: NavWarning): boolean =>
    warning.reports.some((r) => {
      const serviceArea = served.get(r.sourceId);
      return serviceArea === undefined || boxes.some((box) => bboxesMeet(serviceArea, box));
    });
  const rings = ringPaths(area);
  return answer.warnings.filter((warning) => {
    if (!inForceDuring(warning, from, to)) {
      return false;
    }
    const unlocated = warning.geometry.length === 0 || warning.unlocatedReason !== undefined;
    if (unlocated && servesArea(warning)) {
      return true;
    }
    return warning.geometry.some((g) => ringsMeet(area, rings, g.shape));
  });
}

/** The service over `host`. Nothing is registered until `registerService` is called. */
export function warningsService(host: ServiceHost): WarningsService {
  const listeners = new Set<() => void>();
  let stopped = false;
  /** Calls each listener still subscribed. A store change stops calling them once the service
   *  stops, even from inside a listener, since the final call has then reached them all. */
  const call = (final: boolean): void => {
    for (const listener of [...listeners]) {
      if ((stopped && !final) || !listeners.has(listener)) {
        continue;
      }
      try {
        listener();
      } catch (error) {
        host.onError(error);
      }
    }
  };
  const unsubscribe = host.onStoreChange(() => call(false));
  const api: NavWarningsApiV1 = {
    version: 1,
    query(area, from, to) {
      if (stopped) {
        throw new Error(STOPPED_ERROR);
      }
      const shape = readArea(area);
      const [a, b] = readWindow(from, to);
      const answer = host.answer();
      const warnings = selectForArea(answer, shape, a, b).map(copied);
      return { ...answer, warnings };
    },
    onChange(listener) {
      if (!stopped) {
        listeners.add(listener);
      }
      return () => {
        listeners.delete(listener);
      };
    }
  };
  return {
    api,
    stop() {
      if (stopped) {
        return;
      }
      stopped = true;
      unsubscribe();
      call(true);
      listeners.clear();
    }
  };
}

/**
 * A warning with all that is made for it copied: another plugin may write to what it is given, and
 * the store gives the same warnings until something changes. The shapes and the reports' own
 * fields are the store's, as they always were.
 */
function copied(w: NavWarning): NavWarning {
  return {
    ...w,
    text: { ...w.text },
    state: { ...w.state },
    cancels: [...w.cancels],
    geometry: w.geometry.map((g) => ({ ...g })),
    reports: [...w.reports]
  };
}

type Registry = Record<symbol, NavWarningsApiV1 | undefined>;

/** Publishes `api` under `WARNINGS_SERVICE`; the returned function removes it if it is still ours. */
export function registerService(
  api: NavWarningsApiV1,
  g: Registry = globalThis as unknown as Registry
): () => void {
  g[WARNINGS_SERVICE] = api;
  return () => {
    if (g[WARNINGS_SERVICE] === api) {
      delete g[WARNINGS_SERVICE];
    }
  };
}
