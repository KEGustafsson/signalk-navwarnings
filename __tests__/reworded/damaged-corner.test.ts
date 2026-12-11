import fc from "fast-check";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { plainText } from "../../src/text/plain";
import { readPositions } from "../../src/text/position";
import { locateText } from "../../src/text/warning-text";

const AREA = sjofartsverketNavtex.descriptor.serviceArea;
const read = (text: string) => locateText(text, "en", AREA);
/** The position a corner is read as, as text, or `""` for none. */
const positionOf = (corner: string): string =>
  JSON.stringify(readPositions(plainText(corner)).positions[0]?.position ?? "");

/** Every position drawn for a text, as text, from points, lines and rings alike. */
function drawn(text: string): Set<string> {
  const out = new Set<string>();
  for (const { shape: s } of read(text).geometry) {
    const list =
      s.type === "Point"
        ? [s.coordinates]
        : s.type === "Polygon"
          ? s.coordinates.flat()
          : s.coordinates;
    for (const p of list) {
      out.add(JSON.stringify(p));
    }
  }
  return out;
}

/** Each shape as its kind and the number of its positions, a ring counted without its repeat. */
function sizes(text: string): string[] {
  return read(text).geometry.map((g) => {
    const s = g.shape;
    if (s.type === "Polygon") {
      return `Polygon ${(s.coordinates[0]?.length ?? 1) - 1}`;
    }
    return s.type === "LineString" ? `LineString ${s.coordinates.length}` : s.type;
  });
}

describe("a corner damaged in a way no notation names", () => {
  const rest = "\n57-49.1N 018-09.7E\n57-41.5N 017-28.8E\n58-56.5N 019-01.5E";
  // Each a corner of a four-cornered area as a fuzzing run of 150 000 damaged lists found it,
  // before this change drawn as an area of the other three corners with no word of the fourth.
  const damaged = [
    "S6-24.81 n - 016-24.65 e", // a lookalike letter for a digit, in lower case
    "N55-26.04E - 016-22.56", // hemisphere letters moved to the wrong place
    "55°55', 018°05'", // no hemisphere letters
    "5659-48N 02021.04E", // a dash for the decimal point
    "58/02.019N 019-03.666E", // a slash for the dash
    "58-15\t.6N 018-05.2E", // a tab inside the minutes
    "55 31.52  019 49.77 ", // no hemisphere letters, spaces only
    "55 13 N 020 0G E", // a lookalike letter in the minutes
    "57 36.9 N 020 07.5 M", // a wrong hemisphere letter
    "57 48 N 019 Z7 E", // a lookalike letter that makes a name
    "56. 00.548N 021-07.481E", // a stop for the dash, read as a list number before
    "57:16-04 N 018-20.35 E", // a colon for the dash
    "58-09.o3 N 021-32.2 xE", // letters typed into both halves
    "55 41.52 N, 019' 20.22 M" // a mark and a wrong letter
  ];

  test("makes no area of the other corners, and the warning says what was not read", () => {
    const seen = damaged.map((corner) => {
      const r = read(`IN AREA BOUNDED BY\n${corner}${rest}`);
      return [corner, r.geometry.map((g) => g.shape.type), r.unlocatedReason !== undefined];
    });
    expect(seen).toEqual(damaged.map((c) => [c, ["Point", "Point", "Point"], true]));
  });

  test("as one of any list, never leaves a smaller area or line, nor a member silently lost", () => {
    const corner = fc
      .tuple(fc.integer({ min: 55, max: 58 }), fc.integer({ min: 0, max: 5999 }))
      .chain(([d, m]) =>
        fc
          .tuple(fc.integer({ min: 16, max: 21 }), fc.integer({ min: 0, max: 5999 }))
          .map(([e, n]) => {
            const lat = `${d}-${String(Math.floor(m / 100)).padStart(2, "0")}.${String(m % 100).padStart(2, "0")}N`;
            const lon = `0${e}-${String(Math.floor(n / 100)).padStart(2, "0")}.${String(n % 100).padStart(2, "0")}E`;
            return `${lat} ${lon}`;
          })
      );
    // A damage: a character replaced, put in or taken out, at any place in the corner.
    const damage = fc.record({
      kind: fc.constantFrom("replace", "insert", "delete"),
      at: fc.nat(),
      char: fc.constantFrom(..."0123456789ONSEWonsewXMZBGI.,-:/' °\t".split(""))
    });
    const lead = fc.constantFrom("IN AREA BOUNDED BY ", "WITHIN ", "CABLE WORK ALONG ");
    const sep = fc.constantFrom(" ", "\n", ", ", "; ", " AND ");
    const failures: string[] = [];
    fc.assert(
      fc.property(
        lead,
        sep,
        fc.uniqueArray(corner, { minLength: 3, maxLength: 6 }),
        fc.nat(),
        damage,
        (words, between, corners, which, d) => {
          const i = which % corners.length;
          const c = corners[i] ?? "";
          const at = d.at % (c.length + 1);
          const bad =
            d.kind === "replace"
              ? c.slice(0, at) + d.char + c.slice(at + 1)
              : d.kind === "insert"
                ? c.slice(0, at) + d.char + c.slice(at)
                : c.slice(0, at) + c.slice(at + 1);
          // A damage that makes the corner another corner of the list, such as the first
          // repeated last, gives a list of fewer positions that is read rightly.
          const again = positionOf(bad);
          if (again !== '""' && corners.some((x, j) => j !== i && positionOf(x) === again)) {
            return;
          }
          const text = words + corners.map((x, j) => (j === i ? bad : x)).join(between);
          const whole = sizes(words + corners.join(between));
          const got = sizes(text);
          const r = read(text);
          const k = corners.length;
          const shown = got.reduce((s, g) => s + Number(g.split(" ")[1] ?? 1), 0);
          // A shape of fewer positions than the list, or a list shown short with no reason.
          const smaller = got.some((g) => g !== "Point" && Number(g.split(" ")[1]) < k);
          const silent = shown < k && r.unlocatedReason === undefined;
          // A corner made unreadable leaves the other corners drawn, each at its own place.
          const left = drawn(text);
          const lost =
            again === '""' && corners.some((x, j) => j !== i && !left.has(positionOf(x)));
          if (whole.length === 1 && (smaller || silent || lost)) {
            failures.push(`${JSON.stringify(text)} => ${JSON.stringify(got)}`);
          }
        }
      ),
      { numRuns: 3000, seed: 20261210 }
    );
    expect(failures).toEqual([]);
  });
});

describe("words with digits next to a position that are not part of one", () => {
  test("leave the position read and the list whole", () => {
    const corners = "\n55-20.00N 020-08.00E 55-20.00N 020-25.00E 55-07.60N 020-25.00E";
    const cases: [string, string[]][] = [
      ["STARBOARD HAND LIGHT BUOY NO 15\n55-57.4N 010-59.5E UNLIT.", ["Point"]],
      ["SECTOR LIGHT KUPELI NR 7321 IN POS 61-38.03N 021-20.08E RACON OUT OF ORDER", ["Point"]],
      ["EDGEMARK OLLINMATALA NR.11126 IN POSITION 65-07.0N 025-06.9E LIGHT OUT", ["Point"]],
      ["HJULSTABRON CH 68.\nPSN: 59-22.7N 017-02.3E", ["Point"]],
      [`SAFE WATER LIGHT BUOY "4" 54-59.5N 011-01.3E OFF STATION`, ["Point"]],
      [`IN AREA TEMPORARILY DANGEROUS TO SHIPPING BR-42${corners}`, ["Polygon 3"]],
      ["CENTERED 54-39.27N 016-36.59E\n07-11 DEC 05:00-22:59 UTC\n12 DEC 0700-1500 UTC", ["Point"]],
      ["WITHIN 2 500 M OF PSN 55-07.60N 020-08.00E", ["Polygon 36"]],
      [`IN AREA${corners} DEPTH 15 M.`, ["Polygon 3"]],
      [`IN AREA${corners}\n121200 UTC DEC 26.`, ["Polygon 3"]]
    ];
    const seen = cases.map(([text]) => [text, sizes(text), read(text).unlocatedReason]);
    expect(seen).toEqual(cases.map(([text, want]) => [text, want, undefined]));
  });

  test("a count after an abbreviation with its stop leaves a circle whole", () => {
    // `BUOY NO. 15 PSN a 5 NM RADIUS`. Before the fix, 72 of these 216 read `NO. 15` as
    // unread text and drew a point: the stop after `NO` was taken for punctuation ending the
    // word, though the count rule allows it. After `IN POS` the word `IN` ended the look first.
    const wrong: string[] = [];
    for (const word of ["NO", "NR", "CH", "NUM"]) {
      for (const stop of ["", "."]) {
        for (const gap of [" ", "  ", "\t"]) {
          for (const n of ["15", "68", "7321"]) {
            for (const lead of ["PSN ", "IN POS ", ""]) {
              const text = `LIGHT BUOY ${word}${stop}${gap}${n} ${lead}55-00.0N 020-00.0E 5 NM RADIUS`;
              const got = [...sizes(text), read(text).unlocatedReason ?? "located"];
              if (got.join() !== "Polygon 36,located") {
                wrong.push(`${JSON.stringify(text)}: ${got.join()}`);
              }
            }
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  test("a count after an abbreviation after the position leaves a circle whole", () => {
    // `WITHIN 5 NM OF PSN a NO. 15`: the same count, read on the look after the position.
    const wrong: string[] = [];
    for (const word of ["NO", "NR", "CH", "NUM"]) {
      for (const stop of ["", "."]) {
        for (const gap of [" ", "  ", "\t"]) {
          for (const n of ["15", "68", "7321"]) {
            for (const end of ["", ".", " WILL BE LAID", "\nCANCEL THIS MSG"]) {
              const text = `WITHIN 5 NM OF PSN 55-00.0N 020-00.0E ${word}${stop}${gap}${n}${end}`;
              const got = [...sizes(text), read(text).unlocatedReason ?? "located"];
              if (got.join() !== "Polygon 36,located") {
                wrong.push(`${JSON.stringify(text)}: ${got.join()}`);
              }
            }
          }
        }
      }
    }
    // Before the fix: 216 of these 288 read the count as unread text and drew a point.
    expect(wrong).toEqual([]);
  });

  test("a count after an abbreviation written on to a separator leaves a circle whole", () => {
    // `PSN a;NO. 15`, `BUOY;NO. 15 PSN a`: the separator is the count's, not part of the name.
    const psn = "PSN 55-00.0N 020-00.0E";
    const wrong: string[] = [];
    let cases = 0;
    for (const sep of [";", ",", ":", "/", ";;", ", ", "; "]) {
      for (const word of ["NO", "NR", "CH", "NUM"]) {
        for (const stop of ["", "."]) {
          for (const n of ["15", "7321"]) {
            const count = `${sep}${word}${stop} ${n}`;
            for (const text of [
              `WITHIN 5 NM OF ${psn}${count}`,
              `LIGHT BUOY${count} ${psn} 5 NM RADIUS`
            ]) {
              cases += 1;
              const got = [...sizes(text), read(text).unlocatedReason ?? "located"];
              if (got.join() !== "Polygon 36,located") {
                wrong.push(`${JSON.stringify(text)}: ${got.join()}`);
              }
            }
          }
        }
      }
    }
    // Before the fix 140 of these 224 read the count as unread text and drew a point.
    expect(cases).toBe(224);
    expect(wrong).toEqual([]);
  });

  test("a count in brackets after its abbreviation leaves a circle whole and every position read", () => {
    // `PSN a (NO. 15)`: the bracket is the count's, not part of the name.
    const psn = "PSN 55-00.0N 020-00.0E";
    const wrong: string[] = [];
    let cases = 0;
    for (const word of ["NO", "NR", "CH", "NUM"]) {
      for (const stop of ["", "."]) {
        for (const n of ["15", "7321"]) {
          const count = `(${word}${stop} ${n})`;
          for (const text of [
            `WITHIN 5 NM OF ${psn} ${count}`,
            `WITHIN 5 NM OF ${psn}${count}`,
            `LIGHT BUOY ${count} ${psn} 5 NM RADIUS`
          ]) {
            cases += 1;
            const got = [...sizes(text), read(text).unlocatedReason ?? "located"];
            if (got.join() !== "Polygon 36,located") {
              wrong.push(`${JSON.stringify(text)}: ${got.join()}`);
            }
          }
        }
      }
    }
    // Before the fix 40 of these 48 named the count as text not read.
    expect(cases).toBe(48);
    expect(wrong).toEqual([]);
  });

  test("a count glued to its abbreviation, on the next line or after a list word, after a separator is still unread", () => {
    const psn = "PSN 55-00.0N 020-00.0E";
    const texts = [
      `WITHIN 5 NM OF ${psn};NO.15`,
      `WITHIN 5 NM OF ${psn};NO.\n15`,
      `WITHIN 5 NM OF ${psn};PSN 15`,
      `LIGHT BUOY;NO.15 ${psn} 5 NM RADIUS`,
      `LIGHT BUOY;NO.\n15 ${psn} 5 NM RADIUS`,
      `LIGHT BUOY;PSN 15 ${psn} 5 NM RADIUS`
    ];
    const seen = texts.map((text) => [
      sizes(text).join(),
      read(text).unlocatedReason !== undefined
    ]);
    expect(seen).toEqual(texts.map(() => ["Point", true]));
  });

  test("an amount whose unit letter wraps to the next line is an amount on either side", () => {
    // `DEPTH 9\nM PSN a 5 NM RADIUS`: the look after a position already took the wrapped unit.
    const psn = "PSN 55-00.0N 020-00.0E";
    const amounts = [
      ["9", "M"],
      ["25", "M"],
      ["1500", "M"],
      ["12.5", "M"],
      ["1200", "Z"],
      ["061200", "Z"],
      ["12", "H"]
    ];
    const wrong: string[] = [];
    for (const lead of ["DEPTH ", "LEAST DEPTH ", "HEIGHT ", ""]) {
      for (const [amount, unit] of amounts) {
        for (const wrap of ["\n", " \n", "\n ", "\n\t"]) {
          const written = `${lead}${amount}${wrap}${unit}`;
          for (const text of [
            `${written} ${psn} 5 NM RADIUS`,
            `WITHIN 5 NM OF ${psn} ${written}`
          ]) {
            const got = [...sizes(text), read(text).unlocatedReason ?? "located"];
            if (got.join() !== "Polygon 36,located") {
              wrong.push(`${JSON.stringify(text)}: ${got.join()}`);
            }
          }
        }
      }
    }
    // Before the fix: 112 of these 224 drew a point, all with the amount before the position.
    expect(wrong).toEqual([]);
  });

  test("a date whose year wraps to the next line is a date on either side", () => {
    // `12 DEC\n2026 PSN a 5 NM RADIUS`: the look after a position already took the wrapped year.
    const psn = "PSN 55-00.0N 020-00.0E";
    const months = [
      "JAN",
      "FEB",
      "MAR",
      "APR",
      "MAY",
      "JUN",
      "JUL",
      "AUG",
      "SEP",
      "OCT",
      "NOV",
      "DEC"
    ];
    const wrong: string[] = [];
    for (const day of ["1", "01", "12", "31", "1-3"]) {
      for (const month of months) {
        for (const stop of ["", "."]) {
          for (const year of ["26", "2026"]) {
            for (const wrap of ["\n", " \n", "\n ", "\n\t"]) {
              const written = `${day} ${month}${stop}${wrap}${year}`;
              for (const text of [
                `${written} ${psn} 5 NM RADIUS`,
                `WITHIN 5 NM OF ${psn} ${written}`
              ]) {
                const got = [...sizes(text), read(text).unlocatedReason ?? "located"];
                if (got.join() !== "Polygon 36,located") {
                  wrong.push(`${JSON.stringify(text)}: ${got.join()}`);
                }
              }
            }
          }
        }
      }
    }
    // Before the fix: 960 of these 1 920 drew a point, all with the date before the position.
    expect(wrong).toEqual([]);
  });

  test("a year on the next line with no day and month before it is still unread", () => {
    const texts = [
      "DEC\n2026 PSN 55-00.0N 020-00.0E 5 NM RADIUS",
      "12 DECK\n2026 PSN 55-00.0N 020-00.0E 5 NM RADIUS",
      "12 DEC\n202 PSN 55-00.0N 020-00.0E 5 NM RADIUS",
      "NO.\n15 PSN 55-00.0N 020-00.0E 5 NM RADIUS"
    ];
    expect(texts.map((text) => [sizes(text), read(text).unlocatedReason !== undefined])).toEqual(
      texts.map(() => [["Point"], true])
    );
  });

  test("degrees and minutes before a wrapped unit letter are still unread", () => {
    const text = "DEPTH 020 08\nM PSN 55-00.0N 020-00.0E 5 NM RADIUS";
    expect([sizes(text), read(text).unlocatedReason !== undefined]).toEqual([["Point"], true]);
  });

  test("after the position, a count with more figures or letters after it is still unread", () => {
    // What follows the count may be the rest of a damaged position, as may letters before it.
    const texts = [
      "WITHIN 5 NM OF PSN 55-00.0N 020-00.0E NO.15",
      "WITHIN 5 NM OF PSN 55-00.0N 020-00.0E NO.\n15",
      "WITHIN 5 NM OF PSN 55-00.0N 020-00.0E NO. 15 55 07.6ON",
      "WITHIN 5 NM OF PSN 55-00.0N 020-00.0E NO. 15 X",
      "WITHIN 5 NM OF PSN 55-00.0N 020-00.0E XE NO. 15"
    ];
    expect(texts.map((text) => [sizes(text), read(text).unlocatedReason !== undefined])).toEqual(
      texts.map(() => [["Point"], true])
    );
  });

  test("a count glued to letters that may be a hemisphere, or on the next line, is still unread", () => {
    // `NO.15` may be a damaged coordinate, and a count stands on its word's line.
    const texts = [
      "LIGHT BUOY NO.15 PSN 55-00.0N 020-00.0E 5 NM RADIUS",
      "LIGHT BUOY NO.\n15 PSN 55-00.0N 020-00.0E 5 NM RADIUS"
    ];
    expect(texts.map((text) => [sizes(text), read(text).unlocatedReason !== undefined])).toEqual([
      [["Point"], true],
      [["Point"], true]
    ]);
  });

  test("damaged into the first corner, repeated last, is a closed triangle, which the property skips", () => {
    const d = "55-00.00N 020-01.00E";
    const damaged = d.replace("01.00E", "00.00E");
    const corners = ["55-00.00N 020-00.00E", "55-01.00N 020-00.00E", "55-01.00N 020-01.00E"];
    expect([
      sizes(`IN AREA BOUNDED BY ${[...corners, damaged].join(" ")}`),
      positionOf(damaged) === positionOf(corners[0] ?? "")
    ]).toEqual([["Polygon 3"], true]);
  });
});

test("a corner written hemisphere first that a value out of range runs into stays unread whole", () => {
  // Before the fix the hemisphere-first corner `N 55-07.60 E20008` was dropped when the
  // latitude over 90 before it ran into it, `20008 NM` read as an amount, and the three
  // corners after it made an area: 32 of these 600 lists.
  const lats = ["99-00", "90-30", "55-75", "91-00.0"];
  const middles = ["N 55-07.60 E", "N 185-07.60 E", "S 55-07.60 W", "N 55-07.6 E", "N 5507.60 E"];
  const tails = ["20008", "020-08", "02008.0"];
  const afters = ["          NM", " NM", "", " ,", ";"];
  const corners = "55-20N 020-08E 55-20N 020-25E 55-07N 020-25E";
  const wrong: string[] = [];
  for (const lat of lats) {
    for (const middle of middles) {
      for (const tail of tails) {
        for (const after of afters) {
          const text = `IN AREA ${lat} ${middle}${tail}${after} ${corners}`;
          for (const written of [text, text.toLowerCase()]) {
            const r = read(written);
            const shapes = r.geometry.map((g) => g.shape.type);
            if (r.unlocatedReason === undefined || shapes.join() !== "Point,Point,Point") {
              wrong.push(`${written} => ${shapes.join()}`);
            }
          }
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});

test("list numbers and letters written on to the separator before them still number corners", () => {
  // `1)a;2)b;3)c`: before the fix the `;2)` and `;3)` were read as unread text, and a
  // comma before a number or letter kept it from being one. 50 of these 85 drew points.
  const corners = ["55-00.0N 020-00.0E", "55-05.0N 020-10.0E", "55-10.0N 020-00.0E"];
  const styles: readonly ((n: number) => string)[] = [
    (n) => `${n})`,
    (n) => `(${n})`,
    (n) => `${n}.`,
    (n) => `${String.fromCharCode(64 + n)})`,
    (n) => `(${String.fromCharCode(64 + n)})`,
    (n) => `${String.fromCharCode(64 + n)}.`
  ];
  const wrong: string[] = [];
  for (const style of styles) {
    for (const sep of [";", ",", "/", ":", ", ", "; ", " ;", " , ", ""]) {
      for (const after of ["", " "]) {
        // A stop written on to a position is a decimal point, and a letter on to a
        // hemisphere a damaged one: neither is a list's.
        if ((after === "" && style(1).endsWith(".")) || (sep === "" && /[A-Z]/.test(style(1)))) {
          continue;
        }
        const text = `IN AREA ${corners.map((c, i) => `${style(i + 1)}${after}${c}`).join(sep)}`;
        const got = [...sizes(text), read(text).unlocatedReason ?? "located"];
        if (got.join() !== "Polygon 3,located") {
          wrong.push(`${text}: ${got.join()}`);
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});
