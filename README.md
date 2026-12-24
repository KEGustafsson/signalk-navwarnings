# Navigational Warnings

A [Signal K](https://signalk.org/) server plugin that collects navigational warnings from
national warning services, merges them into one model shaped after IHO S-124 and serves them,
with each source's state, to other plugins and clients.

> **Not a substitute for the official broadcasts.** Navigational warnings are promulgated by
> NAVTEX, VHF and SafetyNET. The web services this plugin reads say themselves that they do not
> replace those broadcasts, and a warning's position taken from its text can be wrong. Keep a
> NAVTEX receiver and a listening watch.

![A Traficom warning drawn in Freeboard-SK, with its text in the warnings panel](docs/screenshots/warning-on-chart.jpg)

![The panel's Sources tab: the sources by sea region, each with its state and a switch](docs/screenshots/sources.jpg)

## Sources

The plugin reads 46 sources, listed in the plugin's settings by sea region. Plan §2 gives each
one's address, format and licence, and the rule for a complete read.

| Region                                                           | Sources                                                                                                                                                                 |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baltic Sea and the Danish straits (NAVAREA I)                    | Traficom; Niord (Denmark); Sjöfartsverket NAVTEX; Sjöfartsverket VHF; LTSA (Lithuania); Transpordiamet (Estonia)                                                        |
| North Sea, the British Isles, the Channel and Norway (NAVAREA I) | Kystverket coastal warnings; UKHO radio navigational warnings; PING: AVURNAV CHERBOURG, AVURNAV LOCAL CHERBOURG, AVIRADE CHERBOURG, AVINAV CHERBOURG                    |
| Bay of Biscay and the eastern Atlantic (NAVAREA II)              | PING: NAVAREA II, AVURNAV BREST, AVURNAV LOCAL BREST, AVIRADE BREST, AVINAV BREST                                                                                       |
| Mediterranean and Black Sea (NAVAREA III)                        | IHM NAVAREA III; HHI radio navigational warnings (Croatia); PING: AVURNAV TOULON, AVURNAV LOCAL TOULON, AVINAV TOULON                                                   |
| North America and the Caribbean (NAVAREA IV and XII)             | Canadian Coast Guard S-124 (trial); USCG NAVCEN MSI; NGA NAVAREA IV; NGA NAVAREA XII; PING: AVURNAV FORT DE FRANCE, AVURNAV LOCAL FORT DE FRANCE, AVINAV FORT DE FRANCE |
| South America (NAVAREA V, VI and XVI)                            | SHN Argentina NAVAREA VI; SHN Argentina coastal; DHN Peru NAVAREA XVI; PING: AVURNAV CAYENNE, AVURNAV LOCAL CAYENNE, AVINAV CAYENNE                                     |
| Indian Ocean (NAVAREA VIII)                                      | PING: AVURNAV LA REUNION, AVURNAV LOCAL LA REUNION, AVINAV LA REUNION                                                                                                   |
| East Asia, Australia and the western Pacific (NAVAREA X and XI)  | AMSA NAVAREA X and AUSCOAST; Japan Coast Guard NAVAREA XI; Japan Coast Guard NAVTEX                                                                                     |
| Arctic (NAVAREA XVII to XXI)                                     | Kystverket NAVAREA XIX; Canadian Coast Guard NAVAREA XVII and XVIII                                                                                                     |
| Whole oceans: NGA's long-range warnings                          | NGA HYDROLANT; NGA HYDROPAC; NGA HYDROARC                                                                                                                               |

A source covering a whole NAVAREA or ocean may report for waters in the regions next to it too.
An onboard NAVTEX receiver, BarentsWatch and Portugal's Instituto Hidrográfico are planned and
not read yet (plan §12).

## Requirements and installation

- Node 24 or later.
- A Signal K server with the Resources API; 0.1.0 was tried on signalk-server 2.38.0. The check
  against the active route needs its Course API; the check along the course reads
  `navigation.courseOverGroundTrue`.
- Freeboard-SK 3.5.0 or later for the plotter extension and the warnings panel. Any client that
  shows Signal K `notes` and `regions` shows the warnings.

Install from the Signal K server's Appstore, or with `npm install signalk-navwarnings` in the
server's data directory (`~/.signalk`), and restart the server. The plugin is off by default:
enable it under Server → Plugin Config, then switch on the sources for your waters.

## Using the plugin

Each source is switched on in the plugin's settings, and none is read until then. Warnings are
kept across restarts in the plugin's data directory. The plugin status names every source that is switched on with its
count and the time of its last complete read, a failing or stale one first with the reason, and
counts the sources that are off. The warnings panel's Sources tab and `/v1/sources` give every
source's state.

A source that is switched off is no longer read, so nothing would end the warnings it reported.
They stop being shown: they are not on the chart, in the lists or in a notification, unless
another source that is read reports them too. The plugin keeps them, and the status says how
many the sources that are off hold (`45 sources off (not enabled): 3160 held, not shown`); the
Sources tab and `/v1/sources` give each source's count (`held`). They show again when
the source is switched on, and its next complete read brings them up to date.

Warnings in force with a position are on the chart of any client that shows Signal K `notes` and
`regions`, such as Freeboard-SK: an area is a region, a point is a note, and a line is a note at
each of its positions. They are read-only and carry the warning's text, its sources and their
state. A warning without a position is not on the chart; it is in the list below. An empty chart
does not mean that the sources were read: the plugin status says whether they were.

Freeboard-SK draws a region only once it is selected in its region list. In Freeboard-SK 3.5.0
and later, the plugin selects the warning areas in force itself, over the Plotter Extensions bus,
and releases each one when its warning ends. One toolbar button counts them, turns to a
warning when a source that is switched on is not current, and opens the warnings panel. "Areas
on the chart" at the top of the panel turns them off and on. An area you hide in the region
list stays hidden. The panel lists the warnings in force nearest the chart's centre first, those without a position with the reason,
and, on its Sources tab, the sources by sea region, each with its state and a switch that turns
it on or off for the server (an administrator login is needed). "Show" sets the range: within any distance of the boat that you
type in nautical miles (10 by default), the chart's view, or all; the areas drawn follow it,
and the panel counts the warnings outside it. Filter by words or by source; pressing a warning
shows its text and a link to its source, and "Show on chart" moves the chart to it.

Positions in a text warning, such as those on the Sjöfartsverket pages, are read by the plugin.
Each one keeps the stretch of text it was read from, and the warning says so beside its text;
check it against the text. A warning whose position cannot be read is listed as unlocated with
the reason, never placed at a guessed point.

A warning in force near the boat raises a Signal K notification at
`notifications.navigation.navWarnings.<key>`: `alert`, with sound, when the boat is inside it or
within the alert distance (1 NM by default); `warn` when the boat's course over the look-ahead
time (30 min by default) or its active route passes within that distance. A warning whose start time
has not come raises a `warn` at most, without sound, that says from when. A notification ends
as `normal` when the boat is clear of it or the warning ends. A raised notification's message ends
with "Unofficial copy: keep NAVTEX and VHF.", and its `data.notice` carries the full notice. Without a current vessel position
no notification is raised or cleared, and the plugin status says so, except that:

- one for a warning that is no longer in force, or whose sources are all switched off, ends;
- one that now says something else, or whose last send was not confirmed, is sent again, and so is
  one, or its end, that the server lost;
- a warning that has one, had one when a current position last judged it, or was given one by the
  last known position since, is judged by the last known position: a `warn` of one that starts later
  becomes an `alert` at its start when the boat was in or near it, an `alert` becomes a `warn` when
  the warning's area is corrected and the boat was not (it may go on when its end was not
  confirmed), and one that ended because the plugin stopped, its source was switched off, or its
  warning was withdrawn or lost its position is raised again when that is back, while the store
  still holds the warning and until the server restarts.

An unlocated warning raises no notification. No notification does not mean clear water.

The warnings and the sources are served under `/plugins/signalk-navwarnings`:

- `/v1/warnings`: the warnings in force, with each source's coverage. `bbox=west,south,east,north`
  and `at=<ISO 8601 time>` narrow the list.
- `/v1/warnings/{key}`: one warning with the report of each source that is read.
- `/v1/sources`: each source's state, last complete read, counts and attribution, and for a
  source that is switched off the count of warnings held and not shown (`held`).

Other plugins in the same server read the warnings in-process through the warnings service v1,
published at `globalThis[Symbol.for("signalk-navwarnings.warnings")]` while the plugin runs. Its
`query(area, from, to)` gives the warnings in force that meet a GeoJSON polygon during a time
window, every warning without a known position from a source that serves that water, and each
source's coverage. Plan §8.1 has the contract.

The plan's milestone table (§12) says which milestone adds which source and output, and what
0.1.0 holds.

## Documentation map

- [`docs/DEVELOPMENT-PLAN.md`](docs/DEVELOPMENT-PLAN.md): sources, data model, text parsing,
  merge rules, Signal K mapping, the service other plugins read, safety invariants, milestones.
- [`docs/source-survey.md`](docs/source-survey.md): the survey of warning services of 2026-12-12,
  with what is read and why.
- [`docs/release-checklist.md`](docs/release-checklist.md): checks before a release.
- [`CHANGELOG.md`](CHANGELOG.md): what each release adds.
- [`AGENTS.md`](AGENTS.md): how contributors and AI agents work in this repository.

## Related plugins

- [signalk-underkeel](https://github.com/KEGustafsson/signalk-underkeel) checks routes and the
  way ahead against depth; from 0.17.0 its route check lists the warnings in force on each leg,
  read through the warnings service v1. A warning does not change a leg's status.
- [signalk-route-planner](https://github.com/KEGustafsson/signalk-route-planner) plans routes
  through safe water; from 0.9.0 a plan lists the warnings of every part of the route, from
  signalk-underkeel's route check. It does not yet route around warning areas.

## License

EUPL-1.2. Each source's data keeps its own licence and attribution (plan §2).
