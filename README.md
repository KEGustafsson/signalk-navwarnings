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

## Using the plugin

Each source is switched on in the plugin's settings, and none is read until then; the settings
list the sources the installed version reads. Warnings are kept across restarts in the plugin's
data directory. The plugin status names every source with its state and the time of its last
complete read.

The warnings and the sources are served under `/plugins/signalk-navwarnings`:

- `/v1/warnings`: the warnings in force, with each source's coverage. `bbox=west,south,east,north`
  and `at=<ISO 8601 time>` narrow the list.
- `/v1/warnings/{key}`: one warning with every source's report of it.
- `/v1/sources`: each source's state, last complete read, counts and attribution.

The plan's milestone table (§12) says which release adds which source and output.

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
