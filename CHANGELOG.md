# Changelog

All notable changes to signalk-navwarnings are documented here.

## [0.2.0] - 2026-12-26

Corrections from a review of 0.1.1, and a new store. Requires Node 24 or later, as before. Tried on
signalk-server 2.38.2 with Node 24 and 26, updated from 0.1.1.

### Changed

- **The two states of a notification have changed places.** `warn`, with sound, is now for a boat
  inside a warning or within the alert distance of it, and `alert`, without sound, for a warning
  ahead on its course or on its active route. Signal K ranks `warn` above `alert`: when the user had
  acknowledged the notification for a warning ahead, signalk-server 2.38.2 kept the one for being in
  or near it without sound. A client or automation that acts on either state has to be changed (plan
  §7.2).
- A warning whose start time has not come raises an `alert` that says from when, and a `warn` at its
  start when the boat is in or near it. It used to sound as if it had started (plan §7.2).
- Without a current position the boat's last known one counts for every warning, and the status says
  so. Nothing was raised then, and nothing ended but what was no longer in force. That was so all
  the time with a clock over 2 min ahead of GPS time, to which every position is old (plan §7.2).
- A notification names the first line of the warning's text that says something of it, not
  `SECURITE` or the time it was sent (AMSA, NGA).
- Switching a source on or off in the warnings panel starts or stops only that source. It no longer
  ends every notification, nor reads every other source again (plan §7.3).
- An ended notification stays in the server as `normal` until none of the plugin's notifications is
  raised, and is removed then where the server can, as signalk-server 2.38.2 does. It was removed at
  once and the others were sent again, which could sound them again (plan §7.2). At a stop it
  ends as `normal` too, no longer as `null`.
- The store is a SQLite database, `warnings.sqlite`, and a save writes only what changed: 73 MB a
  day with all sources on when the reads find nothing new, where the one file took 11 GB. SQLite is
  built into Node 24. The stored `warnings.json` is moved into it and kept as `warnings.json.old`. An
  earlier version of the plugin does not read the database (plan §6.4).

### Fixed

#### Store, notifications and services

- With many sources on and a long active route, judging the notifications took over a second,
  every second, and the server answered late. It now takes a few milliseconds (plan §10).
- A warning whose area crosses 180° was left out of requests for the waters between its last
  corner and 180°, in the resources, `/v1/warnings` and the panel's range.
- A Lithuanian or Estonian warning that ends on 9999-12-31 was stored with a time that is not read
  back, and each start then refused all that was stored. No recorded warning has such an end.
- While the plugin runs, a notification that the server loses without an error or that another
  plugin's filter drops is sent again until the server shows it, and its end for an hour. Each value
  has an id for that, `data.sendId` (plan §7.2). One that a filter changes in place is no longer
  sent again every second.

#### Text parser

- The parser now follows six rules (plan §5) instead of one for each wording ever tried. A wording the
  rules do not cover gives points, and says what is not drawn.
- A radius in two number words is no longer read as the second: `WITHIN TWENTY FIVE MILES OF` drew
  5 NM, and is now named as not drawn. One radius given for a lettered list (`WITHIN 15 MILES OF: A. …
B. …`) draws a circle around each position.
- A latitude is no longer paired with the longitude of the next position or box side, nor is what is
  left of a mistyped latitude (`*5-31.1N` for `55-31.1N`, `41 20-10N` for `41-20-10N`) read as
  another. Both drew a point the text does not give, with no word of it.
- Areas written `BOUNDED BY LINES JOINING`, `BOUND BY`, or with a time before the list, are drawn as
  areas, not open lines, and boxes written `AREA BETWEEN` two latitudes and two longitudes are drawn.
  Four corners listed crosswise (`NW, NE, SW, SE`) are the whole area they bound, not half of it.
- Corners joined by `THENCE`, `VIA`, or notes such as `(SE CORNER)` stay in their area. An area or a
  line of which only the points are drawn says so, also when the text writes it in words the plugin does
  not know. A width `EITHER SIDE OF THE LINE` is that of a line,
  not of an area closed across the sea (AMSA NAVAREA X 140/26).
- `BETWEEN` two named places no longer joins buoys with a line, positions listed after a box are no
  longer an area, and numbered paragraphs no longer break the areas beside them.
- A cancellation of part of a warning (`PARA 2`), on a condition or for a later time no longer
  cancels the whole warning, nor does an end time of a part or a refused one (`DO NOT CANCEL THIS
MSG`) end it. When one of several end times is not clear, the warning has none and stays in force,
  since that one may be the latest. The last of `258/26, 259/26, AND 260/26` is read.
- A radius or distance to keep clear that is not drawn is named in any unit, also yards, feet and
  `HALF A MILE`. Curly second marks are read, and a position in a notation the plugin does not
  read is named instead of "the text gives no position".
- Names, light and chart numbers, dates and counts beside a position are no longer reported as unread
  text.

#### Sources

- DHN Peru NAVAREA XVI: a bulletin that writes its numbers with a hyphen (`SERIE:110-113`) is
  read; the source had given no warnings since 19 December 2026. A bulletin whose number, year or
  SERIE line does not read keeps its warnings, and the first bulletins of a new year are read. A warning whose heading does not read no longer gives its area and end time to the one before it.
- NGA: a warning whose time sent is mistyped is read (HYDROARC 380/26 was missing and its list
  never complete). A warning that does not fit its list's form no longer gives its positions,
  cancellations and end time to the warning before it, which could end that one while it was in
  force. A list is no longer incomplete because `CANCEL` and the warning it names are on two
  lines, and a time sent with last year's date in January no longer ends its warning at once.
- Sjöfartsverket: a warning numbered in December for a time in January no longer shows as expired
  a year before.
- HHI, Canadian Coast Guard NAVAREA XVII and XVIII, and Kystverket NAVAREA XIX: an old copy of the
  page withdraws nothing. The limit is 7 days for HHI and 14 days since the newest item for the
  other two (plan §6.1).
- Canadian Coast Guard NAVAREA XVII and XVIII: text outside a description's paragraphs, such as a
  list of positions, is part of the warning.
- Canadian Coast Guard S-124: one dataset or list item that cannot be read no longer hides the
  others.
- Japan NAVAREA XI: areas that run past 180° are drawn.
- USCG NAVCEN: an empty or cut file no longer withdraws the notices it lacks.
- UKHO: one row that is no warning no longer hides the warnings after it. AMSA: a missing or
  renamed part heading no longer hides the other parts' warnings.
- S-124 sources (Canada, PING): what a warning holds and the plugin cannot read is named, and a
  line or area is never drawn in part.
- Traficom: a warning of several features keeps each of their texts.
- Web pages of HHI, Kystverket, CCG NAVAREA, Niord, DHN and SHN: text after a bare `<` is kept, and
  a `<br>` with attributes breaks the line.

## [0.1.1] - 2026-12-20

### Changed

- The plugin status names each source that is switched on with its count and last complete
  read, a failing or stale one first with the reason. The sources that are off are counted per
  reason with the warnings they hold and do not show
  (`45 sources off (not enabled): 3160 held, not shown`), where 0.1.0 named all 46 sources.
  Each source's state and held count are still in `/v1/sources`, the warnings service's
  coverage and the panel's Sources tab (plan §7.3).

### Added

- Two Freeboard-SK screenshots in `docs/screenshots/`, declared in `signalk.screenshots` for the
  App Store, and the `signalk-category-plotter-extensions` keyword.

## [0.1.0] - 2026-12-20

First release. Requires Node 24 or later; CI tests Node 24 and 26. Tried on signalk-server 2.38.0
with Freeboard-SK 3.5.0.

### Added

#### Sources

46 sources, each off by default. The settings list them by sea region, with the NAVAREA of each
region's waters, and save a source's settings at `sources.<region>.<id>`. A source withdraws a
warning only by a complete read without it (plan §6.1); what makes a read complete is the
source's own, given below.

- Baltic: `traficom`, the Finnish warnings from the Traficom open WFS, every 15 min. `niord-dk`,
  the Danish navigational and local warnings from Niord, every 15 min, with Niord's geometry;
  firing exercises are not read. `sjofartsverket-navtex` and `sjofartsverket-vhf`, the
  Sjöfartsverket pages, every 30 min, complete only with a "Latest Update" stamp at most 7 days
  old and every listed area holding as many warnings as its list says. `ltsa-lt` and
  `transpordiamet-ee`, the Lithuanian and Estonian ArcGIS REST services, with a count check on
  every query.
- North Sea and Arctic: `kystverket-navarea-xix` and `kystverket-coastal`, complete only when the
  page's row count matches the rows read, and for NAVAREA XIX when every number of the in-force
  bulletin is on the page. `ukho-rnw`, NAVAREA I and UK coastal (WZ) warnings, complete only when
  the page is at most 7 days old and every warning of the NAVAREA I in-force bulletin is on it.
  `ccg-navarea`, the Canadian Coast Guard's NAVAREA XVII and XVIII warnings from its NIS search
  page, checked against each NAVAREA's in-force bulletin.
- Mediterranean: `ihm-navarea-iii`, NAVAREA III from the IHM XML file, complete only when the
  weekly in-force bulletin is at most 14 days old and every warning it lists is in the file.
  `hhi-hr`, the Croatian warnings in force, whose page says it is not official information; an
  empty table or a bulletin warning missing from the page makes the read incomplete.
- North America: `ccg-s124`, the Canadian Coast Guard S-124 trial, S-124 v2.0.0 datasets over
  SECOM read with the plugin's own XML reader. After the first read, a read fetches the summary
  and only the datasets that changed. A dataset whose SECOM signature does not match its bytes,
  or does not name the Canadian Coast Guard as signer, is refused and withdraws nothing (plan
  §2.9). `uscg-navcen`, the Coast Guard's Local Notice to Mariners notices, complete only when
  every file its index counts for the 33 notice layers has been read and the index has not
  changed during the read. `nga-navarea-iv`, `nga-navarea-xii`, `nga-hydrolant`, `nga-hydropac`
  and `nga-hydroarc`, NGA's daily lists, complete only when the list's stamp is under 36 h old
  (plan §2.21).
- South America: `shn-navarea-vi` and `shn-coastal`, SHN Argentina's English and Spanish lists,
  complete when both are stamped within 2 days, both lists close, and they name the same
  warnings.
  `dhn-navarea-xvi`, DHN Peru, from the newest "MESSAGE IN FORCE" bulletin, complete when its
  warnings are exactly the numbers its SERIE line names.
- Asia-Pacific: `amsa`, NAVAREA X, AUSCOAST and sea safety messages, complete only when the page's
  stamp is at most 72 h old and its three parts and all eight AUSCOAST areas are there. A message
  listed word for word under two areas is one warning in each. `jcg-navarea-xi` and `jcg-navtex`,
  the Japan Coast Guard's yearly lists from 2012 and their texts (plan §2.19).
- France and its overseas waters: 21 PING series, `ping-navarea-ii` to `ping-avinav-la-reunion`,
  from PING's REST API v2 as S-124 exchange sets, in French and, for 7 series, in English too. A
  list with no warning is complete only when the read before was empty too; a warning PING gives
  no geometry for is located from its text (plan §2.22).

A Danish warning in Niord and on the Sjöfartsverket page is one warning with two reports, and the
Lithuanian and Estonian keys match the same warnings on the Sjöfartsverket page.

#### Store

- Per-source reports merged into one warning per key, with lifecycle states cancelled, expired
  and withdrawn, kept 24 h after the state begins, and persisted to `warnings.json` in the
  plugin's data directory (plan §6).
- A timeout, error status, parse error or missing completeness marker withdraws nothing, and an
  incomplete read does not replace a report with one that has fewer shapes.
- An empty list from a source whose warnings the store holds is taken as complete only when the
  next read in the same run is empty too; in between the source shows as failing, with the reason.
- Where sources state different end times the latest counts, and a source that lists the
  warning with no end time keeps it in force. An end time not after the issue or start time is
  taken as no end while a source lists the warning (plan §6.3).
- A cancellation set for a later time, said to come or refused (`WILL CANCEL`, `DO NOT CANCEL`,
  `CANCEL ... AT 121200 UTC`), cancels nothing.
- The warnings of a source that is switched off are kept and not shown; its coverage and the
  plugin status give their count (`held`, "N held, not shown"), and they show again when the
  source is switched on (plan §6.5).

#### Text parser

`src/text/` reads NAVTEX and notice text (plan §5): identifiers, issue times, end times,
cancellations of other warnings, and positions as points, lines, polygons and circles, each with
the span of text it was read from. Notations read include degrees and decimal minutes with any of
the separators of plan §5, degrees, minutes and seconds, a latitude and longitude parted by a
dash, boxes written by their sides, lettered and numbered lists, and radii in NM, `MILES`,
cables and metres up to 50 NM. A position that cannot be read is named with its reason and makes
its list points, never a smaller area; text the shapes do not draw, such as a width either side
of a line or a radius over 50 NM, is named.

#### Signal K output

- Warnings in force as read-only `notes` (points, and each position of a line) and `regions`
  (areas), served through the Resources API only, with the text, sources and notice.
- Notifications at `notifications.navigation.navWarnings.<key>`: `alert` when the boat is inside
  a warning or within the alert distance (1 NM by default), `warn` when its course over the
  look-ahead time (30 min by default) or its active route passes within it; ended as `normal`
  and removed at stop. An alert that said the boat is inside keeps saying so within 100 m of the
  area. A raised notification's message ends with "Unofficial copy: keep NAVTEX and VHF.", and
  its `data.notice` holds the notice the resources carry. Without a current position the plugin
  status says what is not checked; after a failed read of the active route, the route last read
  is still checked and the status says so.
- Plugin status per source, and REST routes `/v1/warnings`, `/v1/warnings/{key}`, `/v1/sources`
  and `PUT /v1/sources/{id}` (administrators only) under `/plugins/signalk-navwarnings`.
- Warnings service v1 for other plugins in the same server, at
  `globalThis[Symbol.for("signalk-navwarnings.warnings")]` while the plugin runs:
  `query(area, from, to)` with each source's coverage, and `onChange(listener)` (plan §8.1).
  signalk-underkeel 0.17.0 and signalk-route-planner 0.9.0 read it.

#### Freeboard-SK

- A plotter extension (plan §7.4): in Freeboard-SK 3.5.0 and later the warning areas in force are
  selected for display and released when they end. One toolbar button counts them, warns when a
  source is not current, and opens the warnings panel.
- The warnings panel: the warnings in force, those without a position with the reason, a range
  around the boat (10 NM by default), the chart's view or all, a filter by words and source, and
  "Show on chart". Its Sources tab lists the sources by sea region with each one's state and a
  switch.

#### Scripts

- `scripts/live-read.js` reads every source once from the network and prints what it got.
- `scripts/freeboard-view.js` opens Freeboard-SK on a running server in headless Firefox at a
  position and zoom, with chosen warning regions selected, and saves a screenshot.

### Not in this release

- An onboard NAVTEX receiver as a source (milestone W6).
- BarentsWatch, Portugal's Instituto Hidrográfico, and the Traficom and DEMA S-124 services (W7).
- Warning areas as a cost in signalk-route-planner's search (W5).
