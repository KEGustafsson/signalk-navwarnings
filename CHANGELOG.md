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
- `scripts/live-read.js`: reads every source once from the network and prints what it got.
