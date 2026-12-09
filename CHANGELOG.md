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
