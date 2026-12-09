import { warningsService, type ServicePolygon } from "../../src/api/service";
import { NOT_A_SUBSTITUTE } from "../../src/foundation/ids";
import type { WarningsAnswer } from "../../src/foundation/model";
import { TRAFICOM } from "../../src/sources/traficom";
import { coverage } from "../../src/store/coverage";
import { WarningStore } from "../../src/store/warning-store";
import { complete, key, observation, T0 } from "../helpers/make";

const AREA: ServicePolygon = {
  type: "Polygon",
  coordinates: [
    [
      [20, 59],
      [30, 59],
      [30, 61],
      [20, 61],
      [20, 59]
    ]
  ]
};
const FROM = new Date(T0);
const TO = new Date(T0 + 3_600_000);

function service() {
  const store = new WarningStore();
  const at = { type: "Point", coordinates: [25, 60] } as const;
  const seen = observation(key(1), { geometry: [{ provenance: "source", shape: at }] });
  store.apply(complete(TRAFICOM.id, T0, [seen]), TRAFICOM);
  const settings = [{ descriptor: TRAFICOM, enabled: true, staleAfterMs: 1e9 }];
  const answer = (): WarningsAnswer => {
    const warnings = store.warnings(T0);
    return {
      warnings,
      coverage: coverage(store.snapshot(), settings, warnings, T0),
      notice: NOT_A_SUBSTITUTE
    };
  };
  return warningsService({
    answer,
    onStoreChange: (l) => store.onChange(l),
    onError: () => undefined
  }).api;
}

it("a consumer that turns the positions it was given into [lat, lon] does not move the warning", () => {
  const api = service();
  for (const warning of api.query(AREA, FROM, TO).warnings) {
    for (const g of warning.geometry) {
      if (g.shape.type === "Point") {
        (g.shape.coordinates as unknown as number[]).reverse();
      }
    }
  }
  const again = api.query(AREA, FROM, TO).warnings;
  expect(again.map((w) => w.geometry[0]?.shape.coordinates)).toEqual([[25, 60]]);
});

it("a consumer that sorts a coverage entry's service area does not change the adapter's", () => {
  const api = service();
  const kept = [...TRAFICOM.serviceArea];
  const entry = api.query(AREA, FROM, TO).coverage[0];
  try {
    (entry?.serviceArea as unknown as number[]).sort((a, b) => b - a);
    expect([...TRAFICOM.serviceArea]).toEqual(kept);
  } finally {
    (TRAFICOM.serviceArea as unknown as number[]).splice(0, 4, ...kept);
  }
});
