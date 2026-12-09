# Changelog

All notable changes to signalk-navwarnings are documented here.

## [0.1.0] - Unreleased

### Added

- Plugin skeleton: package, CI, release checks and the development plan
  (`docs/DEVELOPMENT-PLAN.md`). The plugin loads and reports that no warning source is enabled.
- Warning model, keys and geometry with provenance (`src/foundation/`).
- Store: per-source reports, merge, lifecycle (cancelled, expired, withdrawn, 24 h retention) and
  per-source coverage; persisted to `warnings.json` in the plugin's data directory.
- Traficom open WFS adapter for the Finnish warnings in force, read on its own setting
  (`sources.traficom.enabled`, off by default), every 15 minutes by default.
- Plugin status per source, and REST routes `/v1/warnings`, `/v1/warnings/{key}` and
  `/v1/sources` under `/plugins/signalk-navwarnings`.
- Warnings in force as read-only Signal K `notes` (points, and each position of a line) and
  `regions` (areas), with the text, sources and notice, announced as resource deltas when they
  appear, change or go.
- Text parser for NAVTEX and notice text (`src/text/`): positions in the notations of plan §5,
  each with the span of text it was read from; points, lines, polygons and circles; identifiers,
  issue times, cancellations of other warnings and the time a warning cancels itself.
- Sjöfartsverket NAVTEX and VHF adapters for the warnings in force on its two pages, read on
  their own settings (`sources.sjofartsverket-navtex.enabled`, `sources.sjofartsverket-vhf.enabled`,
  off by default), every 30 minutes by default. A page is a complete read only with its "Latest
  Update" stamp and every listed area with as many warnings as its list says.
- Niord adapter for the Danish navigational and local warnings in force
  (`sources.niord-dk.enabled`, off by default), every 15 minutes by default, with the
  geometry Niord gives. A Danish warning in Niord and on the Sjöfartsverket page is one warning
  with two reports. Firing exercises are not read.
- The text parser reads a latitude and longitude parted by a dash (`55° 57.4'N - 010° 59.5'E`).
- Notifications at `notifications.navigation.navWarnings.<key>` for warnings in force near the
  boat (`alert`), ahead on its course or on its active route (`warn`), with hysteresis, ended as
  `normal` and removed at stop. Alert distance and look-ahead time are settings. Without a
  current vessel position, or without the Course API, the plugin status says what is not checked.
- Warnings service v1 for other plugins in the same server, at
  `globalThis[Symbol.for("signalk-navwarnings.warnings")]` while the plugin runs: `query(area,
from, to)` with each source's coverage, and `onChange(listener)` (plan §8.1).
- `scripts/live-read.js`: reads every source once from the network and prints what it got.

### Fixed

- Warnings of a source that was switched off stayed shown with no way to end, since no read of
  that source is made. They are now kept in the store and not shown, the source's coverage and
  the plugin status say how many are held (`held`, "N held, not shown"), and they show again
  when the source is switched on (plan §6.5).
- A read in which part of a source failed replaced a stored warning with the part it saw: a
  Traficom warning with a point and an area lost its area when the area layer failed. An
  incomplete read no longer replaces a report with one that has fewer shapes (plan §6.1), and the
  cancellations and end time such a read gives are still taken.
- The end time one source stated expired a warning that another source still listed with no end
  time. Such a warning now stays in force (plan §6.3).
- One failed read of the active route ended the `warn` of every warning on it as "no longer near
  the boat or its route". The route last read is now checked until a read succeeds, and the
  status says so. A read that gives a route that cannot be used counts as a
  failed read.
- An alert sounded again at each fix of a boat lying on the edge of a warning area, and when one
  of two sources stopped listing a warning that the other still listed. An alert that said the boat is
  inside keeps saying so within 100 m of the area, measured to the warning's areas only.
- A send of notifications that failed made a held alert lose the reason it was raised for, so a
  boat inside an area was later told the warning was near it. A held alert keeps the reason of
  its last delivered send.
- A Sjöfartsverket page read while the plugin's clock was behind dated warnings to the year
  before and showed them as expired. The year of an issue time now comes from the identifier's
  `yy`, with two exceptions (plan §5): a time issued late on 31 December for the next year's
  identifier, such as `312330 UTC DEC` for `/27`, is put in the year before; and a time that is
  no date in that year takes the year that puts it before the page's own time.
- An end time with a mistyped year, or followed by a number read as a year, ended a warning
  before it was issued.
- An area with one corner that could not be read was drawn from the corners that were. Such a
  list is now points, and the warning says what was not read.
- Two numbered or lettered areas in one warning were joined into one polygon or lost their
  second area. A corner lost from one of them, or an area with no corner read, no longer turns
  the other into points. Numbered corners whose first is repeated without a number stay one
  polygon.
- A radius was not read as `RADIUS 9 NM`, `RADIUS: 5 NM`, with four or five digits of metres, or
  before `POS.`; with two circles in one sentence the first took the radius of the second, also
  with `FROM APPROX.` or `AND ... RADIUS: 5 NM, PSN` before the second. The end of a number cut
  off at the start of the stretch searched is no longer read as a radius. `, PSN APPROX.` after a
  radius leads on to the next centre as `, PSN` does.
- A radius stated for a centre that is not read, such as one written hemisphere first, went to
  the centre before or after it. It goes to no other centre now.
- After a centre, a radius stated before the next centre's own radius was dropped with it
  (`PSN a RADIUS 2 NM AND WITHIN 5 NM OF PSN b` left `a` a point). It is `a`'s now.
- A first corner with the letter O for the zero its longitude starts with (`O20-08.00E`) left the
  other three corners drawn as a triangle. They are points now.
  So do they when that longitude's degrees and minutes are parted by a tab or several spaces
  (`020\t08.0OE`), or a space stands before its hemisphere (`020-08.0O E`). A radius stated for a centre with an O for a zero in its latitude
  (`O56-00.0N`) no longer goes to the centre before it.
- A corner written hemisphere first with degrees and minutes together (`N5507.60 E02008.00`)
  was not named as a problem, and the other three corners were drawn as a triangle. It is named,
  and they are points.
- Numbered corners whose first was written hemisphere first and repeated without a number at
  the end were drawn as two points and a line. They are points.
- When a Sjöfartsverket issue time could not be read, an end time with a written year was moved
  a year ahead of the page's time, keeping an ended warning in force. The written year is kept.
- A text with over about 100 000 positions or unread positions failed the whole read with a
  RangeError. Such lists are appended in loops, and ESLint rejects spreading an array into a
  call's arguments in `src/`.
- Text in sentence case, and positions written with an en dash, the ordinal sign or a no-break
  space, are read. A position written hemisphere first is named as not read.
- Niord's `&raquo;`, `&laquo;` and the other Latin-1 character references are decoded.
- Text that a source wrote as a long run of `<` took time in the square of its length to read:
  80 kB took 3 s. Tags are now found in time in proportion to the text.
- One item a source gave that an adapter could not map (an identifier that is an object or a
  lone surrogate, or a text of 150 000 cancel times) failed the whole read. It is now one
  unmapped item and the other warnings of the read stand.
- A source could fill the store: one listing 2 000 new warnings at every read held 192 000 after
  a day. The store now drops ended warnings, oldest first, beyond 5 000, and an incomplete read
  adds no new warnings once its source has 4 000 listed (plan §10).
- A warning of many points or a long text made resources of many megabytes: 2 000 points gave
  2 000 notes of 77 MB. A warning's points now get at most 25 notes, and the text each resource
  carries is cut, with the path of the whole warning (plan §10).
- One read may bring at most 2 000 warnings, and one warning at most 500 shapes or 10 000
  positions; a warning past that is shown unlocated, with its text (plan §10).
- Relevance and the warnings service measured every edge of a shape from every stretch of the
  path: one shape of 20 000 positions and a route took 3 s per evaluation, and a query of 5 000
  warnings 2.6 s. They now measure only the edges near each stretch.
- A plugin that changed the answer of the warnings service in place changed the warnings the
  store held and the sources' service areas. Each answer is now the caller's own copy.
- A source that redirected was followed to wherever it pointed. Redirects are now refused.
