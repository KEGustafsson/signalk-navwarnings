# Navigational Warnings

A [Signal K](https://signalk.org/) server plugin that collects navigational warnings from
national warning services and NAVTEX text, merges them into one model shaped after IHO S-124,
shows them in [Freeboard-SK](https://github.com/SignalK/freeboard-sk) and raises a notification
when a warning lies on the boat's way or its active route.

> **Not a substitute for the official broadcasts.** Navigational warnings are promulgated by
> NAVTEX, VHF and SafetyNET. The web services this plugin reads say themselves that they do not
> replace those broadcasts, and a warning's position taken from its text can be wrong. Keep a
> NAVTEX receiver and a listening watch.

## Sources

The sources, their formats and licences are listed in the development plan (§2), checked on the
date stated there. In outline:

| Source                                  | Area                                 | Form                   |
| --------------------------------------- | ------------------------------------ | ---------------------- |
| Traficom open WFS                       | Finland                              | features (S-124 based) |
| Niord public API                        | Denmark                              | JSON with GeoJSON      |
| Sjöfartsverket NAVTEX warnings in force | Baltic Sea, all coastal NAVTEX areas | text                   |
| BarentsWatch FishInfo API               | Norway                               | JSON, app registration |
| An onboard NAVTEX receiver              | wherever the boat receives           | text                   |

## Status

Version 0.1.0 reads the Traficom open WFS (Finland) when that source is switched on in the
plugin's settings. It keeps the warnings across restarts, shows each source's state in the
plugin status, and serves them at `/plugins/signalk-navwarnings/v1/warnings`,
`/v1/warnings/{key}` and `/v1/sources`. It does not yet show warnings in Freeboard-SK or raise
notifications; the other sources in the table are planned (plan §12).

## Documentation map

- [`docs/DEVELOPMENT-PLAN.md`](docs/DEVELOPMENT-PLAN.md): sources, data model, text parsing,
  merge rules, Signal K mapping, the service other plugins read, safety invariants, milestones.
- [`docs/release-checklist.md`](docs/release-checklist.md): checks before a release.
- [`AGENTS.md`](AGENTS.md): how contributors and AI agents work in this repository.

## Related plugins

- [signalk-underkeel](https://github.com/KEGustafsson/signalk-underkeel) checks routes and the
  way ahead against depth; it can read this plugin's warnings for its route check.
- [signalk-route-planner](https://github.com/KEGustafsson/signalk-route-planner) plans routes
  through safe water; it can keep routes clear of warning areas.

## License

EUPL-1.2. Each source's data keeps its own licence and attribution (plan §2).
