# Navigational Warnings

A [Signal K](https://signalk.org/) server plugin that collects navigational warnings from
national warning services, merges them into one model shaped after IHO S-124 and serves them,
with each source's state, to other plugins and clients.

> **Not a substitute for the official broadcasts.** Navigational warnings are promulgated by
> NAVTEX, VHF and SafetyNET. The web services this plugin reads say themselves that they do not
> replace those broadcasts, and a warning's position taken from its text can be wrong. Keep a
> NAVTEX receiver and a listening watch.

## Sources

The plugin's settings list the sources the installed version reads. The development plan (§2)
lists every warning service the design covers, with its format and licence, checked on the date
stated there. In outline:

| Source                                  | Area                                 | Form                   |
| --------------------------------------- | ------------------------------------ | ---------------------- |
| Traficom open WFS                       | Finland                              | features (S-124 based) |
| Niord public API                        | Danish waters                        | JSON with GeoJSON      |
| Sjöfartsverket NAVTEX warnings in force | Baltic Sea, all coastal NAVTEX areas | text                   |
| Sjöfartsverket VHF warnings             | Swedish waters                       | text                   |
| Canadian Coast Guard S-124 trial        | Canadian waters                      | S-124 over SECOM       |
| BarentsWatch FishInfo API               | Norway                               | JSON, app registration |
| An onboard NAVTEX receiver              | wherever the boat receives           | text                   |

## Using the plugin

Each source is switched on in the plugin's settings, and none is read until then; the settings
list the sources the installed version reads, by sea region. A source covering a whole NAVAREA
or ocean may report for waters in the regions next to it too. Warnings are kept across restarts in the plugin's
data directory. The plugin status names every source with its state and the time of its last
complete read.

A source that is switched off is no longer read, so nothing would end the warnings it reported.
They stop being shown: they are not on the chart, in the lists or in a notification, unless
another source that is read reports them too. The plugin keeps them, and the status says how
many it holds (`Niord (Denmark) OFF (not enabled): 12 held, not shown`). They show again when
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
time (30 min by default) or its active route passes within that distance. A notification ends
as `normal` when the boat is clear of it or the warning ends. A raised notification's message ends
with "Unofficial copy: keep NAVTEX and VHF.", and its `data.notice` carries the full notice. Without a current vessel position
no notification is raised or cleared, except that one for a warning no longer in force still
ends and an `alert` or `warn` whose last send was not confirmed is sent again as it was, and the
plugin status says so. An unlocated warning raises
no notification. No notification does not mean clear water.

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
