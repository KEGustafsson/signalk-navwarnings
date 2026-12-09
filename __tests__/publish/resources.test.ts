import fc from "fast-check";
import { NOT_A_SUBSTITUTE, PLUGIN_ID } from "../../src/foundation/ids";
import { shapePositions, type Position, type WarningShape } from "../../src/foundation/geometry";
import { warningKey } from "../../src/foundation/key";
import type { WarningsAnswer } from "../../src/foundation/model";
import { HOUR_MS, toIso } from "../../src/foundation/time";
import {
  MAX_LINE_NOTES,
  notedPositions,
  warningResources,
  type NoteValue,
  type RegionValue,
  type WarningDetails,
  type WarningResource
} from "../../src/publish/resources";
import { MAX_TEXT, WARNING_TEXT_BUDGET } from "../../src/publish/resource-text";
import { answerAt, complete, incompleteRead, key, observation, T0 } from "../helpers/make";

/** Plan §7.1: warnings in force as read-only `notes` and `regions`. */

const POINT: WarningShape = { type: "Point", coordinates: [21.5, 59.75] };
const LINE: WarningShape = {
  type: "LineString",
  coordinates: [
    [21, 60],
    [21.5, 60.25],
    [22, 60.5]
  ]
};
const SQUARE: WarningShape = {
  type: "Polygon",
  coordinates: [
    [
      [20, 59],
      [21, 59],
      [21, 60],
      [20, 60],
      [20, 59]
    ]
  ]
};

function given(shape: WarningShape) {
  return [{ provenance: "source" as const, shape }];
}

function noteOf(resource: WarningResource | undefined): NoteValue {
  if (resource?.type !== "notes") {
    throw new Error("not a note");
  }
  return resource.value as NoteValue;
}

function regionOf(resource: WarningResource | undefined): RegionValue {
  if (resource?.type !== "regions") {
    throw new Error("not a region");
  }
  return resource.value as RegionValue;
}

function detailsOf(resource: WarningResource): WarningDetails {
  return resource.type === "notes"
    ? noteOf(resource).properties.navWarning
    : regionOf(resource).feature.properties.navWarning;
}

function oneWarning(extra: Parameters<typeof observation>[1], nowMs = T0): WarningsAnswer {
  return answerAt(nowMs, [complete("a", T0, [observation(key(1), extra)])]);
}

describe("a point", () => {
  const answer = oneWarning({
    geometry: given(POINT),
    issued: toIso(T0 - HOUR_MS),
    validFrom: toIso(T0),
    validUntil: toIso(T0 + 48 * HOUR_MS),
    hazard: "obstruction",
    area: "Archipelago Sea"
  });
  const resources = warningResources(answer);
  const note = noteOf(resources[0]);

  test("is one read-only note at the position, named by authority and identifier", () => {
    expect(resources.map((r) => [r.type, r.id, r.bbox])).toEqual([
      ["notes", `${key(1)}-1`, [21.5, 59.75, 21.5, 59.75]]
    ]);
    expect(note).toMatchObject({
      name: "TEST NAV WARN 1/2026",
      mimeType: "text/html",
      position: { latitude: 59.75, longitude: 21.5 },
      url: `https://example.invalid/${key(1)}`,
      properties: { readOnly: true },
      timestamp: toIso(T0),
      $source: PLUGIN_ID
    });
  });

  test("invariants 5 and 6: carries the text, identity, times, sources and the notice", () => {
    expect(note.properties.navWarning).toEqual({
      key: key(1),
      authority: "TEST NAV WARN",
      identifier: `TEST NAV WARN ${key(1)}`,
      kind: "coastal",
      hazard: "obstruction",
      text: { en: `TEXT OF ${key(1)}` },
      issued: toIso(T0 - HOUR_MS),
      validFrom: toIso(T0),
      validUntil: toIso(T0 + 48 * HOUR_MS),
      area: "Archipelago Sea",
      shapeType: "Point",
      positions: 1,
      restPath: `/plugins/signalk-navwarnings/v1/warnings/${key(1)}`,
      origin: { from: "source", sourceId: "a" },
      sources: [
        {
          sourceId: "a",
          name: "A",
          attribution: "a authority",
          licence: "test licence",
          licenceUrl: "https://example.invalid/licence",
          link: `https://example.invalid/${key(1)}`,
          state: "current"
        }
      ],
      notice: NOT_A_SUBSTITUTE
    });
    expect(note.description).toBe(
      `<p>TEXT OF ${key(1)}</p>` +
        `<p>TEST NAV WARN, TEST NAV WARN ${key(1)}.<br>` +
        "Issued 2026-12-06T09:00:00.000Z.<br>In force from 2026-12-06T10:00:00.000Z.<br>" +
        "In force until 2026-12-08T10:00:00.000Z.<br>Position as given by A.</p>" +
        "<p>Source: a authority. test licence, https://example.invalid/licence<br>" +
        `https://example.invalid/${key(1)}</p>` +
        "<p>Not a substitute for the official broadcasts (NAVTEX, VHF, SafetyNET). " +
        "No warning listed here does not mean the water is clear.</p>"
    );
  });
});

describe("a polygon", () => {
  const resources = warningResources(oneWarning({ geometry: given(SQUARE) }));
  const region = regionOf(resources[0]);

  test("is one read-only region with the source's ring", () => {
    expect(resources.map((r) => [r.type, r.id, r.bbox])).toEqual([
      ["regions", `${key(1)}-1`, [20, 59, 21, 60]]
    ]);
    expect(region.feature).toMatchObject({
      type: "Feature",
      id: `${key(1)}-1`,
      geometry: SQUARE,
      properties: { readOnly: true, navWarning: { key: key(1), notice: NOT_A_SUBSTITUTE } }
    });
    expect(region).toMatchObject({ name: "TEST NAV WARN 1/2026", $source: PLUGIN_ID });
  });

  test("its description is plain text with the text, the source and the notice", () => {
    expect(region.description).toBe(
      `TEXT OF ${key(1)}\n\nTEST NAV WARN, TEST NAV WARN ${key(1)}.\nPosition as given by A.\n\n` +
        "Source: a authority. test licence, https://example.invalid/licence\n" +
        `https://example.invalid/${key(1)}\n\n${NOT_A_SUBSTITUTE}`
    );
  });
});

describe("a line", () => {
  const resources = warningResources(oneWarning({ geometry: given(LINE) }));

  test("is a note at each of its positions, each with its number on the line", () => {
    expect(resources.map((r) => [r.type, r.id])).toEqual([
      ["notes", `${key(1)}-1-1`],
      ["notes", `${key(1)}-1-2`],
      ["notes", `${key(1)}-1-3`]
    ]);
    expect(resources.map((r) => noteOf(r).position)).toEqual([
      { latitude: 60, longitude: 21 },
      { latitude: 60.25, longitude: 21.5 },
      { latitude: 60.5, longitude: 22 }
    ]);
    expect(resources.map((r) => r.bbox)).toEqual(Array(3).fill([21, 60, 22, 60.5]));
    expect(resources.map((r) => r.shapeId)).toEqual(Array(3).fill(`${key(1)}-1`));
    expect(resources.map((r) => noteOf(r).properties.navWarning)).toMatchObject([
      { shapeType: "LineString", positions: 3, marks: 1 },
      { shapeType: "LineString", positions: 3, marks: 2 },
      { shapeType: "LineString", positions: 3, marks: 3 }
    ]);
  });

  test("each note says which position of the line it marks and that the line is not drawn", () => {
    expect(noteOf(resources[1]).description).toContain(
      "The warning gives a line of 3 positions. This note marks position 2; " +
        "the line itself is not drawn.<br>" +
        `Every position of the line is at /plugins/signalk-navwarnings/v1/warnings/${key(1)}.`
    );
  });

  test("a line of many positions gets 25 notes, both ends among them, each of bounded size", () => {
    const long: WarningShape = {
      type: "LineString",
      coordinates: Array.from({ length: 10_000 }, (_, i): Position => [20 + i / 10_000, 60])
    };
    const notes = warningResources(oneWarning({ geometry: given(long) }));
    expect(notes).toHaveLength(MAX_LINE_NOTES);
    expect([notes[0]?.id, notes.at(-1)?.id]).toEqual([`${key(1)}-1-1`, `${key(1)}-1-10000`]);
    expect(notes.map((r) => noteOf(r).position.longitude)).toEqual(
      notedPositions(10_000).map((i) => 20 + i / 10_000)
    );
    expect(noteOf(notes[3]).description).toContain(
      "Notes mark 25 of the positions, the two ends among them."
    );
    // Each note holds the text and its own position, not the line.
    expect(Math.max(...notes.map((r) => JSON.stringify(r.value).length))).toBeLessThan(3_000);
  });

  test("a warning of many points gets 25 notes, the first and the last among them", () => {
    const points = Array.from({ length: 2000 }, (_, i) => ({
      provenance: "source" as const,
      shape: { type: "Point" as const, coordinates: [20 + i / 2000, 60] as Position }
    }));
    const notes = warningResources(oneWarning({ geometry: [...points, ...given(SQUARE)] }));
    const kept = notes.filter((r) => r.type === "notes");
    expect([kept.length, kept[0]?.id, kept.at(-1)?.id, notes.at(-1)?.id]).toEqual([
      MAX_LINE_NOTES,
      `${key(1)}-1`,
      `${key(1)}-2000`,
      `${key(1)}-2001`
    ]);
    expect([noteOf(kept[1]).properties.navWarning.points, noteOf(kept[1]).description]).toEqual([
      2000,
      expect.stringContaining(
        `The warning gives 2000 points. Notes mark 25 of them, the first and the last among them. ` +
          `Every point is at /plugins/${PLUGIN_ID}/v1/warnings/${key(1)}.`
      )
    ]);
    expect(regionOf(notes.at(-1)).feature.properties.navWarning.points).toBeUndefined();
  });

  test("the text each resource carries is cut so one warning's resources stay bounded", () => {
    const long = "WRECK ".repeat(20_000);
    const squares = Array.from(
      { length: 200 },
      () => given(SQUARE)[0] as ReturnType<typeof given>[number]
    );
    const one = warningResources(
      oneWarning({ geometry: given(SQUARE), text: { en: long, sv: "KORT" } })
    );
    const many = warningResources(oneWarning({ geometry: squares, text: { en: long } }));
    const d = regionOf(one[0]).feature.properties.navWarning;
    expect([d.text.en?.length, d.text.sv, d.textCut]).toEqual([MAX_TEXT + 3, "KORT", true]);
    expect(regionOf(one[0]).description).toContain(
      `The text is cut short here. The whole text is at /plugins/${PLUGIN_ID}/v1/warnings/${key(1)}.`
    );
    expect(regionOf(many[0]).feature.properties.navWarning.text.en?.length).toBe(
      WARNING_TEXT_BUDGET / 200 + 3
    );
    const short = warningResources(oneWarning({ geometry: given(SQUARE) }));
    expect(regionOf(short[0]).feature.properties.navWarning.textCut).toBeUndefined();
  });

  test("the positions a line's notes stand at are distinct, in order, and include both ends", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 100_000 }), (count) => {
        const noted = notedPositions(count);
        expect([
          noted.length,
          noted[0],
          noted.at(-1),
          noted.every((v, i) => i === 0 || v > (noted[i - 1] ?? Infinity))
        ]).toEqual([Math.min(count, MAX_LINE_NOTES), 0, count - 1, true]);
      }),
      { numRuns: 300 }
    );
  });
});

describe("what is and is not published", () => {
  test("each shape of a warning is a resource of its own", () => {
    const resources = warningResources(
      oneWarning({ geometry: [...given(POINT), ...given(SQUARE), ...given(POINT)] })
    );
    expect(resources.map((r) => [r.type, r.id])).toEqual([
      ["notes", `${key(1)}-1`],
      ["regions", `${key(1)}-2`],
      ["notes", `${key(1)}-3`]
    ]);
  });

  test("invariant 4: an unlocated warning has no resource, and no position is made up for it", () => {
    const answer = oneWarning({ geometry: [], unlocatedReason: "the source gave no geometry" });
    expect(answer.warnings.map((w) => w.state.status)).toEqual(["inForce"]);
    expect(warningResources(answer)).toEqual([]);
  });

  test("invariant 4: a warning with a shape missing says that part of it is not on the chart", () => {
    const resources = warningResources(
      oneWarning({
        geometry: given(POINT),
        unlocatedReason: "the source's geometry lies outside its service area and was not used"
      })
    );
    expect(noteOf(resources[0]).description).toContain(
      "Part of this warning is not on the chart: " +
        "the source&#39;s geometry lies outside its service area and was not used."
    );
    expect(noteOf(resources[0]).properties.navWarning.unlocatedReason).toBe(
      "the source's geometry lies outside its service area and was not used"
    );
  });

  test("a cancelled warning and one past its end time have no resource", () => {
    const cancelled = answerAt(T0, [
      complete("a", T0, [observation(key(1)), observation(key(2), { cancels: [key(1)] })])
    ]);
    expect(cancelled.warnings.map((w) => w.state.status)).toEqual(["cancelled", "inForce"]);
    expect(warningResources(cancelled).map((r) => r.id)).toEqual([`${key(2)}-1`]);

    const ended = oneWarning({ validUntil: toIso(T0 + HOUR_MS) }, T0 + HOUR_MS);
    expect(ended.warnings.map((w) => w.state.status)).toEqual(["expired"]);
    expect(warningResources(ended)).toEqual([]);

    const withdrawn = answerAt(T0, [
      complete("a", T0, [observation(key(1))]),
      complete("a", T0 + HOUR_MS, [])
    ]);
    expect(withdrawn.warnings.map((w) => w.state.status)).toEqual(["cancelled"]);
    expect(warningResources(withdrawn)).toEqual([]);
  });

  test("invariant 1: a warning stays on the chart through a failed read of its source", () => {
    const answer = answerAt(T0 + HOUR_MS, [
      complete("a", T0, [observation(key(1))]),
      incompleteRead("a", T0 + HOUR_MS)
    ]);
    expect(warningResources(answer).map((r) => r.id)).toEqual([`${key(1)}-1`]);
  });
});

describe("where the position and the warning come from", () => {
  test("invariant 4: a position read from the text names the text it was read from", () => {
    const text = "WRECK IN 59-45.0N 021-30.0E. KEEP CLEAR.";
    const span = { lang: "en", start: 9, end: 27 };
    const resources = warningResources(
      oneWarning({ text: { en: text }, geometry: [{ provenance: "parsed", shape: POINT, span }] })
    );
    const note = noteOf(resources[0]);
    expect(note.properties.navWarning.origin).toEqual({
      from: "parsed",
      sourceId: "a",
      ...span,
      text: "59-45.0N 021-30.0E"
    });
    expect(note.description).toContain(
      "Position read by this plugin from &quot;59-45.0N 021-30.0E&quot; in the text of A. " +
        "Check it against the text."
    );
  });

  test("a span that the text does not reach is published without its words", () => {
    const span = { lang: "sv", start: 0, end: 5 };
    const note = noteOf(
      warningResources(oneWarning({ geometry: [{ provenance: "parsed", shape: POINT, span }] }))[0]
    );
    expect(note.properties.navWarning.origin).toEqual({ from: "parsed", sourceId: "a", ...span });
    expect(note.description).toContain("Position read by this plugin from the text of A.");
  });

  test("invariant 5: the text is kept as written, and escaped where it is shown as HTML", () => {
    const text = 'DEPTH <2M & "UNLIT" BUOY\n<script>alert(1)</script>';
    const answer = oneWarning({ text: { fi: "MATALA", en: text }, geometry: given(POINT) });
    const note = noteOf(warningResources(answer)[0]);
    expect(note.properties.navWarning.text).toEqual({ fi: "MATALA", en: text });
    expect(
      note.description.startsWith(
        "<p>DEPTH &lt;2M &amp; &quot;UNLIT&quot; BUOY<br>" +
          "&lt;script&gt;alert(1)&lt;/script&gt;</p><p>MATALA</p>"
      )
    ).toBe(true);
    const region = regionOf(
      warningResources(oneWarning({ text: { en: text }, geometry: given(SQUARE) }))[0]
    );
    expect(region.description.startsWith(`${text}\n\n`)).toBe(true);
  });

  test("the name cites authority, series, number and year; the identifier is in the description", () => {
    const k = warningKey({ authority: "Traficom", series: "LC", number: 660, year: 2026 });
    if (k === undefined) {
      throw new Error("bad test key");
    }
    const identifier = "urn:mrn:fin:navwarn:FI05:LC:2026:660";
    const answer = answerAt(T0, [
      complete("a", T0, [observation(k, { authority: "Traficom", identifier })])
    ]);
    const note = noteOf(warningResources(answer)[0]);
    expect(note.name).toBe("Traficom LC 660/2026");
    expect(note.description).toContain(`<p>Traficom, ${identifier}.<br>`);
    expect(note.properties.navWarning).toMatchObject({ authority: "Traficom", identifier });
  });

  test("invariant 6: every source that reports the warning is credited", () => {
    const answer = answerAt(T0 + HOUR_MS, [
      complete("a", T0, [observation(key(1))]),
      complete("b", T0 + HOUR_MS, [observation(key(1), { link: "https://example.invalid/b/1" })])
    ]);
    const note = noteOf(warningResources(answer)[0]);
    expect(
      note.properties.navWarning.sources.map((s) => [s.sourceId, s.attribution, s.link])
    ).toEqual([
      ["a", "a authority", `https://example.invalid/${key(1)}`],
      ["b", "b authority", "https://example.invalid/b/1"]
    ]);
    expect(note.description).toContain("Source: a authority. test licence");
    expect(note.description).toContain("Source: b authority. test licence");
    expect(note.timestamp).toBe(toIso(T0 + HOUR_MS));
  });

  test("invariant 2: a warning from a source that is not current says so", () => {
    const failing = answerAt(T0 + HOUR_MS, [
      complete("a", T0, [observation(key(1))]),
      incompleteRead("a", T0 + HOUR_MS)
    ]);
    const note = noteOf(warningResources(failing)[0]);
    expect(note.properties.navWarning.sources[0]).toMatchObject({
      state: "failing",
      reason: "HTTP 503 from test"
    });
    expect(note.description).toContain(
      "A is failing (HTTP 503 from test). This warning may be out of date."
    );

    const stale = answerAt(T0 + HOUR_MS, [complete("a", T0, [observation(key(1))])]);
    expect(noteOf(warningResources(stale)[0]).description).toContain(
      `A is stale (no complete read since ${toIso(T0)}). This warning may be out of date.`
    );

    const unknown = { ...stale, coverage: [] };
    const orphan = noteOf(warningResources(unknown)[0]);
    expect(orphan.properties.navWarning.sources[0]).toMatchObject({ name: "a", state: "unknown" });
    expect(orphan.description).toContain(
      "The state of a is not known. This warning may be out of date."
    );
  });

  test("a source that stopped listing a warning another still lists is named with the time", () => {
    const answer = answerAt(T0 + HOUR_MS, [
      complete("a", T0, [observation(key(1))]),
      complete("b", T0, [observation(key(1))]),
      complete("a", T0 + HOUR_MS, []),
      complete("b", T0 + HOUR_MS, [observation(key(1))])
    ]);
    expect(answer.warnings.map((w) => w.state.status)).toEqual(["inForce"]);
    const note = noteOf(warningResources(answer)[0]);
    expect(note.properties.navWarning.sources).toMatchObject([
      { sourceId: "b", state: "current" },
      { sourceId: "a", state: "current", withdrawnAt: toIso(T0 + HOUR_MS) }
    ]);
    expect(note.description).toContain(
      `A has not listed this warning since ${toIso(T0 + HOUR_MS)}.`
    );
  });
});

describe("properties", () => {
  const lon = fc.double({ min: 0, max: 40, noNaN: true });
  const lat = fc.double({ min: 0, max: 70, noNaN: true });
  const position: fc.Arbitrary<Position> = fc.tuple(lon, lat);
  const shape: fc.Arbitrary<WarningShape> = fc.oneof(
    position.map((coordinates) => ({ type: "Point" as const, coordinates })),
    fc
      .array(position, { minLength: 2, maxLength: 40 })
      .map((coordinates) => ({ type: "LineString" as const, coordinates })),
    fc
      .array(position, { minLength: 3, maxLength: 6 })
      .map((ring) => ({ type: "Polygon" as const, coordinates: [[...ring, ring[0] as Position]] }))
  );
  const warning = fc.record({
    shapes: fc.array(shape, { maxLength: 3 }),
    text: fc.string({ minLength: 1, maxLength: 40 }),
    ended: fc.boolean()
  });

  /** Every position a resource puts on the chart, by warning key. */
  function charted(resources: readonly WarningResource[]): Map<string, Position[]> {
    const out = new Map<string, Position[]>();
    for (const r of resources) {
      const positions: Position[] =
        r.type === "notes"
          ? [[noteOf(r).position.longitude, noteOf(r).position.latitude]]
          : regionOf(r)
              .feature.geometry.coordinates.flat()
              .map((p) => [p[0] as number, p[1] as number]);
      const k = detailsOf(r).key;
      out.set(k, [...(out.get(k) ?? []), ...positions]);
    }
    return out;
  }

  test("every position of every warning in force is on the chart, up to 25 of a line, and no other position is", () => {
    fc.assert(
      fc.property(fc.array(warning, { maxLength: 6 }), (warnings) => {
        const observations = warnings.map((w, i) =>
          observation(key(i + 1), {
            text: { en: w.text },
            geometry: w.shapes.flatMap(given),
            ...(w.ended ? { validUntil: toIso(T0 - HOUR_MS) } : {})
          })
        );
        const resources = warningResources(answerAt(T0, [complete("a", T0, observations)]));
        const expected = new Map<string, Position[]>();
        warnings.forEach((w, i) => {
          const positions = w.shapes.flatMap((s): Position[] =>
            s.type === "LineString"
              ? notedPositions(s.coordinates.length).map((n) => s.coordinates[n] as Position)
              : [...shapePositions(s)]
          );
          if (!w.ended && positions.length > 0) {
            expected.set(key(i + 1), positions);
          }
        });
        expect(charted(resources)).toEqual(expected);
      }),
      { numRuns: 300 }
    );
  });

  test("every resource carries its warning's text unchanged, the notice and an id of its own", () => {
    fc.assert(
      fc.property(fc.array(warning, { maxLength: 6 }), (warnings) => {
        const observations = warnings.map((w, i) =>
          observation(key(i + 1), { text: { en: w.text }, geometry: w.shapes.flatMap(given) })
        );
        const resources = warningResources(answerAt(T0, [complete("a", T0, observations)]));
        const texts = new Map<string, string>(warnings.map((w, i) => [key(i + 1), w.text]));
        const carried = resources.map((r) => {
          const d = detailsOf(r);
          return [d.text.en === texts.get(d.key), r.id.startsWith(`${d.key}-`), d.notice];
        });
        expect(carried).toEqual(resources.map(() => [true, true, NOT_A_SUBSTITUTE]));
        expect(new Set(resources.map((r) => `${r.type}/${r.id}`)).size).toBe(resources.length);
      }),
      { numRuns: 300 }
    );
  });
});
