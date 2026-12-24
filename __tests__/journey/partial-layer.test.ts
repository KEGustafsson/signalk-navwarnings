import { relevance } from "../../src/publish/relevance";
import { TRAFICOM, traficom } from "../../src/sources/traficom";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { context, fixture, T0, traficomFetch } from "../helpers/make";

const KEY = "TRAFICOM-LC-657-2026";
const AREA = [
  [
    [
      [27.2, 60.2],
      [27.4, 60.2],
      [27.4, 60.3],
      [27.2, 60.3],
      [27.2, 60.2]
    ]
  ]
];

/** LC 657/2026 has its recorded point feature and, added here, an area feature. */
function withArea(areaLayerDown: boolean): typeof fetch {
  const points = JSON.parse(fixture("traficom/2026-12-06/navigational_warnings_p.json")) as {
    features: { id: string; properties: { MESSAGESERIESIDENTIFIERWARNINGNUMBER: number } }[];
  };
  const point = points.features.find(
    (f) => f.properties.MESSAGESERIESIDENTIFIERWARNINGNUMBER === 657
  );
  const area = {
    ...point,
    id: "navigational_warnings_a.9001",
    geometry: { type: "MultiPolygon", coordinates: AREA }
  };
  return traficomFetch((layer) => {
    if (!layer.endsWith("_a")) {
      return undefined;
    }
    return areaLayerDown
      ? new Response("down", { status: 503 })
      : new Response(JSON.stringify({ features: [area], numberMatched: 1, numberReturned: 1 }));
  });
}

test("invariant 1: a read in which one Traficom layer fails keeps the shape that layer gave", async () => {
  const first = await traficom.read(context(withArea(false), T0));
  expect(first.outcome).toBe("complete");
  let state = applyRead(emptyState(), first, TRAFICOM);
  const shapes = () =>
    projectAll(state, T0 + 1)
      .find((w) => w.key === KEY)
      ?.geometry.map((g) => g.shape.type);
  expect(shapes()).toEqual(["Point", "Polygon"]);

  // The boat is inside the area, about 12 NM from the point: an alert.
  const boat = { position: [27.3, 60.25] as [number, number] };
  const settings = { alertDistanceM: 1852, lookAheadS: 0 };
  expect(
    relevance(projectAll(state, T0 + 1), boat, undefined, settings, new Map(), T0).get(KEY as never)
      ?.notice.state
  ).toBe("alert");

  const second = await traficom.read(context(withArea(true), T0 + 900_000));
  expect(second).toMatchObject({
    outcome: "incomplete",
    failure: { detail: "HTTP 503 from navigational_warnings_a" }
  });
  state = applyRead(state, second, TRAFICOM);

  // Before the fix: ["Point"], and no notice for the boat inside the area.
  expect(shapes()).toEqual(["Point", "Polygon"]);
  expect(
    relevance(projectAll(state, T0 + 900_001), boat, undefined, settings, new Map(), T0).get(
      KEY as never
    )?.notice.state
  ).toBe("alert");
});
