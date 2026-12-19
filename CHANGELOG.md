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
  (`sources.baltic.traficom.enabled`, off by default), every 15 minutes by default.
- Plugin status per source, and REST routes `/v1/warnings`, `/v1/warnings/{key}` and
  `/v1/sources` under `/plugins/signalk-navwarnings`.
- Warnings in force as read-only Signal K `notes` (points, and each position of a line) and
  `regions` (areas), with the text, sources and notice, served through the Resources API.
- Text parser for NAVTEX and notice text (`src/text/`): positions in the notations of plan §5,
  each with the span of text it was read from; points, lines, polygons and circles; identifiers,
  issue times, cancellations of other warnings and the time a warning cancels itself.
- Sjöfartsverket NAVTEX and VHF adapters for the warnings in force on its two pages, read on
  their own settings (`sources.baltic.sjofartsverket-navtex.enabled`, `sources.baltic.sjofartsverket-vhf.enabled`,
  off by default), every 30 minutes by default. A page is a complete read only with its "Latest
  Update" stamp and every listed area with as many warnings as its list says.
- Niord adapter for the Danish navigational and local warnings in force
  (`sources.baltic.niord-dk.enabled`, off by default), every 15 minutes by default, with the
  geometry Niord gives. A Danish warning in Niord and on the Sjöfartsverket page is one warning
  with two reports. Firing exercises are not read. Its warnings are attributed to the Danish
  Emergency Management Agency, under CC BY 4.0.
- The text parser reads a latitude and longitude parted by a dash (`55° 57.4'N - 010° 59.5'E`).
- Notifications at `notifications.navigation.navWarnings.<key>` for warnings in force near the
  boat (`alert`), ahead on its course or on its active route (`warn`), with hysteresis, ended as
  `normal` and removed at stop. Alert distance and look-ahead time are settings. Without a
  current vessel position, or without the Course API, the plugin status says what is not checked.
- Warnings service v1 for other plugins in the same server, at
  `globalThis[Symbol.for("signalk-navwarnings.warnings")]` while the plugin runs: `query(area,
from, to)` with each source's coverage, and `onChange(listener)` (plan §8.1).
- `scripts/live-read.js`: reads every source once from the network and prints what it got.
- Canadian Coast Guard S-124 trial adapter (`sources.north-america.ccg-s124.enabled`, off by default, every 30
  minutes): S-124 v2.0.0 datasets over SECOM, read with the plugin's own XML reader. After the
  first read, each read fetches the summary and only the datasets that changed. Each dataset's
  SECOM signature must match its bytes and name the Canadian Coast Guard as signer; one that
  does not is refused and withdraws nothing (plan §2.9).
- A plotter extension (plan §7.4): in Freeboard-SK 3.5.0 and later the warning areas in force are
  selected for display, and released when they end. One toolbar button counts them, warns when
  a source is not current, and opens the warnings panel.
- A warnings panel in the plotter extension (plan §7.4), with the switch that turns the areas
  off and on at its top: the warnings in force, those without a position with the reason, and the sources, with a range
  around the boat that the user types (10 NM by default), the chart's view or all, which the drawn areas
  follow, a filter by words and source, and "Show on chart" for each warning. A Sources tab
  lists each source with its state and a switch, through `PUT /v1/sources/{id}`, which only an
  administrator may call. A source just switched on shows "not read yet" and the tab follows it
  every 3 s until it has been read.
- `scripts/freeboard-view.js`: opens Freeboard-SK on a running server in headless Firefox at a
  position and zoom, with chosen warning regions selected, and saves a screenshot.
- Text parsing reads the forms of the new sources: degrees, minutes and seconds; boxes written by their sides; list letters with a colon, alone on a line, hyphenated or glued; `MN` and `MILES` as nautical miles; end times with the zone elsewhere or missing (read at UTC-12) and Spanish months; grave and acute accents as minute marks (plan §5).
- The reason names an extent the shapes do not draw, also when shapes are drawn: a width either side of a line, the sea on one side of a line, a coast that closes an area, a radius no circle took and a distance to keep clear (plan §5).
- Source `ihm-navarea-iii`: the NAVAREA III warnings in force (Mediterranean, Black Sea, Sea of Azov) from the Instituto Hidrográfico de la Marina's XML file, complete only when the weekly in-force bulletin is at most 14 days old and every warning it lists is in the file.
- Lithuanian (LTSA, `ltsa-lt`) and Estonian (Transpordiamet, `transpordiamet-ee`) warnings, read from their ArcGIS REST services with a count check on every query; off by default. Their keys match the same warnings on the Sjöfartsverket page.
- Kystverket NAVAREA XIX and coastal warning pages as two sources, off by default. A read is complete only when the page's own row count matches the rows read, and for NAVAREA XIX when the in-force bulletin's numbers are all on the page.
- AMSA source (`amsa`): NAVAREA X, AUSCOAST and sea safety messages from AMSA's Maritime Safety Information page, read complete only when its stamp, its three parts and all eight AUSCOAST areas are there. Off by default.
- Source `ukho-rnw`: NAVAREA I and UK coastal (WZ) warnings in force from the UK Hydrographic Office's page. A read is complete only when every warning of the NAVAREA I in-force bulletin is on the page. Off by default.
- Source `hhi-hr`: Croatian radio navigational warnings in force from the Hydrographic Institute's page, which says it is not official information. An empty table, or a bulletin warning missing from the page, makes the read incomplete. Off by default.
- SHN Argentina sources `shn-navarea-vi` and `shn-coastal`: the English and Spanish lists of NAVAREA VI and coastal warnings in force, complete when both lists are stamped within 2 days, close, and name the same warnings. Off by default.
- DHN Peru source `dhn-navarea-xvi`: NAVAREA XVI warnings from the newest "MESSAGE IN FORCE" bulletin, complete when its warnings are exactly the numbers its SERIE line names. Its positions are written in degrees, minutes and seconds. Off by default.
- `ccg-navarea`: the Canadian Coast Guard's NAVAREA XVII and XVIII warnings in force, read from its NIS search page and checked against each NAVAREA's in-force bulletin. Off by default.
- Japan Coast Guard sources `jcg-navarea-xi` and `jcg-navtex`: the NAVAREA XI and Japanese NAVTEX warnings in force, every year's list from 2012 and their texts, with positions, end times and cancellations read from the text (plan §2.19). Off by default.
- USCG NAVCEN MSI source (`uscg-navcen`), off by default: the Coast Guard's Local Notice to Mariners notices in U.S. waters from the GeoJSON files `navcen.uscg.gov/msi` loads, complete only when every file its index counts for the 33 notice layers has been read and the index has not changed during the read.
- NGA sources `nga-navarea-iv`, `nga-navarea-xii`, `nga-hydrolant`, `nga-hydropac` and `nga-hydroarc`, off by default: NGA's daily lists of the broadcast warnings in force, read from the plain text files its MSI portal links during its maintenance, complete only when the list's stamp is under 36 h old (plan §2.21).
- PING sources for its 21 series, `ping-navarea-ii` to `ping-avinav-la-reunion`, off by default: the warnings in force of each series from PING's REST API v2 as S-124 exchange sets, in French and, for the 7 series PING gives in English, in English too, keyed by series. A list with no warning is complete only when the read before was empty too; a warning PING gives no geometry for is located from its text (plan §2.22).
- Text: a distance of a position, `11 MILES OF a`, is a circle around it; a radius over 50 NM, which no circle takes, is named as not drawn; `CANCEL HYDROLANT`, `HYDROPAC` and `HYDROARC` cancel by series.

### Changed

- An empty list from a source that lists warnings no longer withdraws them at once: the store
  takes it as complete only when the next read is empty too, and shows the source as failing,
  with the reason, in between (plan §6.1). Before, an empty answer from Niord, Traficom, the
  Baltic ArcGIS services, Kystverket or Sjöfartsverket withdrew every warning while the source
  showed as current.
- A raised notification's message ends with "Unofficial copy: keep NAVTEX and VHF.", and its
  `data.notice` holds the notice that the resources carry (invariant 6).
- The Sjöfartsverket and UKHO pages are taken as complete only when their own time is at most
  7 days old, and AMSA's at most 72 h: an older page withdraws nothing (plan §6.1).
- The settings form lists the sources by sea region, each with the NAVAREA of its waters, and a
  source's settings are saved at `sources.<region>.<id>`. Settings an earlier version saved at
  `sources.<id>` are still read, and the plugin moves them under their regions at start (plan
  §7.5).
- The warnings panel's Sources tab and its source filter list the sources by sea region. Each
  source this version reads has its region in its coverage (`region`, with `id` and `title`); a
  source it does not read has none.
- Node 24 or later is required (`engines`), and CI tests Node 24 and 26. Node 22 is no longer
  tested or supported.

### Fixed

- A Sjöfartsverket, UKHO or AMSA page older than one already read, as a cache serving an earlier
  copy gives, withdrew the warnings added since. It withdraws nothing now, and the source shows
  as failing with both page times. The copy is merged as a read that is not a whole list: it adds
  and updates that source's reports, and of a warning that source lists keeps the later end time
  and the newer copy's cancellations. A run of older copies, as a
  source that set its time back gives, is taken as lists 24 h after the first of them (plan §6.1).
- A cancellation set for a time, said to come or refused (`CANCEL NAV WARN 516/26 AT 121200
UTC`, `WILL CANCEL`, `DO NOT CANCEL`) cancelled the warnings it named at once. It cancels
  nothing now; they end by their own end time, a cancellation that is for now, or their sources'
  lists (plan §5).
- An end time before the time a warning was issued or starts, as a misread year gives, expired
  the warning at once. It is taken as no end while a source lists the warning (plan §6.3).
- A Sjöfartsverket page with a paragraph of unclosed markup no longer stalls the server: its
  quote is made in one pass (`withoutTags`); 100 000 `<` took 32 s.
- The AMSA page of 2026-12-17 listed AUSCOAST WARNING 392/26 word for word under areas G and H,
  and every read was incomplete with "listed twice". The same message listed again word for word
  is now one warning in each area it is under; a key listed with two texts still makes the read
  incomplete (plan §2.13).
- PING AVINAV BREST 359/2023 wrote its four buoys as `46°10’04.66N – 001°14’06.62W` and was
  unlocated. Degrees, minutes and seconds with a degree sign and a minute mark now read (plan §5).
- The NAVAREA I rig list 262/26 named 7 pieces of text as not read: its bands of latitude
  (`51N TO 55N`, `EAST OF 5W`) and its fields' names (`P18-A`, `15/9-B`). So did the NAVAREA XIX
  rig list 142/26 (`EAST OF 5W`) and UKHO WZ 767/26 and 804/26 (`49/26-CP`, `49/23-D`). These are no
  longer unread text; whole degrees that no side or band names still are (plan §5).
- The Data Browser filled with warning paths: every warning was announced as a
  `resources.notes` or `resources.regions` value and withdrawn as `null`, and the server keeps
  every value it is sent, `null` too, across restarts. On 2026-12-12 it held 1 680 such paths, 1 671
  of them `null`. Warnings are now only served through the Resources API, never sent as values; at
  start the plugin removes every value the server holds from it, and an ended notification is
  removed with its path instead of being left as `null` (plan §7.1, §7.2).
- The Sjöfartsverket NAVTEX page of 2026-12-12 listed `DANISH NAV WARN 482` without its year, and
  every read of the page was incomplete while it was listed. A heading without its year now takes
  the identifier the warning's text opens with, `DANISH NAV WARN 482/26`, when that names the
  same authority, number and series (plan §2.7).
- Two centres, one described in words and one lettered (`A. WITHIN 9 NM OF PSN a B. b 5 NM
RADIUS`), were joined as numbered corners and drawn as two points; they are two circles again.
  Half positions with no space between them took time growing with the square of the text
  (52 s for 104 kB); the words and digits around each problem are now indexed once (plan §5).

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
  (`020\t08.0OE`), written together (`02008.0OE`), or a space stands before its hemisphere
  (`020-08.0O E`). A radius stated for a centre with an O for a zero in its latitude
  (`O56-00.0N`) no longer goes to the centre before it.
- A corner written hemisphere first with degrees and minutes together (`N5507.60 E02008.00`),
  or parted by a tab or several spaces (`N55   07.60 E020   08.00`), was not named as a problem,
  and the other three corners were drawn as a triangle. It is named, and they are points.
  So is one with a space after each hemisphere letter (`N 55-07.60 E 020-08.00`), where the
  longitude-like `55-07.60 E` inside it hid it.
- A list after a centre that is not read and has a radius lost its area word
  (`IN AREAS A. WITHIN 9 NM OF PSN N56-00.0 E021-00.0 B. <four corners>` gave four points).
  B is a polygon again.
- Minutes with more than four decimals (`55-20.00000N`) were not read, and not named: a list
  of four corners with one such corner was drawn as a triangle. They are read.
- A lone position next to a position not read in its list, with a radius stated
  (`RADIUS: 9 NM PSN a N56-00.0 E021-00.0`), was drawn as a circle. It is a point.
- A lettered part of one position (`A. WITHIN 9 NM OF PSN a B. <corners>`) lost its radius and
  was a point. It is a circle again.
- A radius whose unit wrapped to the next line (`9\nNM RADIUS`) was taken for unread text and
  the centre drawn as a point, and an unread corner before `2.` took the number as its minutes
  and broke both numbered areas. The circle and the second area are drawn again.
- A radius written with a 0 before it, a decimal past four digits, its unit written on or
  wrapped to the next line (`05 NM RADIUS`, `WITHIN 05NM OF`, `RADIUS 1500.5 M`, `RADIUS OF
9\nM`) was drawn as a point, its amount taken for unread text; `WITHIN 5 CABLES` before a
  lettered area made that area a line. Both are drawn as written again: the look for unread
  text reads the radius grammar the circle is read with.
- Lettered or numbered centres with a radius stated among them (`A. WITHIN 9 NM OF PSN a B. b
C. c 5 NM RADIUS`) were joined into one area through the centres, their radii lost; a radius
  after the next item's letter (`a (B) RADIUS 3 NM PSN b`) went to the position before it; and
  the stop of `POSITION.` ended the sentence, so the radius before it went to another position.
  Each centre keeps its own radius. An end time moved
  past the year 9999 is no end, not a time the store cannot read back.
- A radius stated for a lone position drawn as a point, since its list lost a member, went to the
  position after it. It goes to no other position.
- The rest of a coordinate not read with a long fraction (`020-08.000…0OE`) was cut off 32
  characters on, and its tail parted the corner from its list: the other corners were drawn as
  a triangle. The look is bounded by words, not characters, so the whole piece is taken, also
  before the half that was read (`55-07.000…0ON 020-08.00E`) and with a space before its
  hemisphere (`020-08.000…0O E`), and they are points.
- A corner written hemisphere first with an O for a zero in its decimal part
  (`N55-20.00 E020-08.0O`) was named only up to the decimal mark, and the other three corners
  were drawn as a triangle. The whole word is named, and they are points.
- A lone lettered centre with its radius, after a lettered position that is not read
  (`A. N5600 E02100 B. 5500N 02000E 9 NM RADIUS`), was drawn as a point. It is B's circle again.
- A corner damaged in a way no notation names (a wrong hemisphere letter, a letter for a digit,
  a slash, colon or tab inside it, hemisphere letters left out) was left out of its list, and
  the other corners were drawn as a smaller area or line with no word of it. Text with digits
  next to a position that is not an amount, a count or a name is now named as not read, and
  breaks its list.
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
- Minutes with a long decimal part were checked after rounding: `59.99…` was refused as 60
  minutes, and `90-00.00…1N` read as 90°. The limits are checked on the minutes as written.
- An unread corner with no hemisphere before the next list's letter (`020-08.00 B.`) took the
  letter, and two lists were read as one broken list. The letter stays the next list's.
- Lettered centres were joined into one area when the radius of the first stood more than 60
  characters before it, or when the look for a radius ended inside a unit (`NM` of `NMETRES`).
  The lists and the circle reader now read radii with one reader and one reach.
- The end of a number written with spaces or a tab in it (`1  005 NM RADIUS`) was read as a
  radius of its own. It is not.
- A radius after a list that lost a member was taken by the position after the list. It is kept
  back, as for a lone position.
- Lettered centres with a radius before the first in other words (`WITHIN 5 NM CENTRED ON PSN a`,
  `AREA WITH RADIUS: 5 NM, PSN a`) were joined into one area. Any wording the circle reader
  reads before the first centre now makes them centres.
- `WITHIN 9 NM OF PSN a AND RADIUS 5 NM PSN b` gave `a` the 5 NM circle and left `b` a point.
  The radius after `AND` goes to `b` when a position word follows it.
- The end of a number written with spaces in it was still read as a radius when the look for a
  radius started inside those spaces.
- Corners numbered `1)`, `(1)` or `A)` with no space before the latitude (`2)55-05.0N`) were
  points. They are the corners of one area.
- Sjöfartsverket's "Latest Update" time for a year under 100 read as 19xx, and 29 February of
  year 0000 was refused. It is read as written.
- An end time with a written year under 100, read when the issue time could not be, was moved
  to 19xx (`091500 UTC DEC 0050` to 1950), and 29 February of year 0000 was refused. Dates are
  built with the year as written, and `Date.UTC` is refused in `src/` by ESLint.
- A word with a long run of `,;:./()"“”-` inside it took time growing with the square of the
  run (over 2 s for 32 000 slashes), blocking the server. The marks at a word's ends are now
  trimmed by scanning in from each end.
- One long word of positions written hemisphere first (`N5500E02000'` repeated) took time
  growing with the square of its length: each match scanned the rest of the word. A match
  inside the word of the one before is now skipped before its scan.
- `WITHIN 9 NM OF PSN a (B) AREA WITH APPROX. RADIUS: 5 NM, PSN b` gave `a` the 5 NM and left
  `b` a point. The words after the next item's letter are read with the sentence rule, so
  `APPROX.` ends no sentence, by one rule shared with the lists.
- `WITHIN 9 NM OF PSN a AND RADIUS: 5 NM, b`, a comma alone after the radius, gave `a` the
  5 NM and left `b` a point. After `AND` or the next item's letter a comma leads on to `b`;
  after `AROUND` it still closes the radius of `a`.
- A list's first letter more than 24 characters of white space before its position, or before
  `POSN:`, was not found, and the unread position of the list before was counted as its own,
  turning its circle into a point. The letter is found across white space of any length.
- `A. a b c RADIUS: 9 NM (B) d` drew a 9 NM circle at `d`: the radius stated after the last
  position of an area or a line is now kept from the next part, as it was for a part that lost
  a member.
- A run of digits ended by a letter after a position (`55-00N 020-00E 000…0X`) took time
  growing with the square of its length; it is now read back once from its end.
- A long cancellation list, a page with many copies of one warning, and a Niord list with a
  repeated key were each checked against what was already seen by a scan of all of it; they
  are now checked in sets, in time in proportion to the text.
- Stored reports kept the attribution and licence of the version that stored them, also once
  the source's descriptor changed. At start each is credited as its source now is.
- `BUOY NO. 15 PSN a 5 NM RADIUS` drew a point: the stop after `NO` made `NO. 15` unread text. A
  count after a word with an abbreviation's stop is a count, as without the stop.
- `IN AREAS 1. <three corners> 55-07.60N 020 2. <corners>` took `020 2` for a longitude's
  degrees and minutes, so the two areas were one broken list and both were points. One or two
  figures before `.` or `)` are the next list's number, and area 2 is a polygon.
- `WITHIN 5 NM OF PSN a NO. 15` drew a point: the count after the position was unread text. It
  is a count, as before the position, unless a figure or letter follows it.
- `REPAIR OF NO. 2 CABLE a b` drew two points: the number made `CABLE` a distance. A cable
  numbered after `NO`, `NR` or `NUMBER` is a line again; `WITHIN 5 CABLES` stays a distance.
- A Sjöfartsverket "Latest Update" stamp with more after its minutes (`20:180`, `20:18xyz`) was
  read as `20:18`, dated the page and counted toward a complete read, and one that is no date
  (`2026-02-30 20:18`) or whose seconds are none (`20:18:99`) counted toward a complete read
  too. None is a stamp: the read is incomplete and withdraws nothing.
- `IN AREA 1. a 2. b 3. c RADIUS: 51 NM` drew three points: a radius no circle takes still made
  the numbered corners centres. Only a radius of more than nothing and at most 50 NM does.
- `PSN a -5 NAUTICAL MILES RADIUS` drew a 5 NM circle: the sign was not read. A signed amount
  is no radius, and the position is a point.
- `ALONG LINES A. WITHIN 9 NM OF PSN a B. b c d` drew `b c d` as an area: the `WITHIN` of a's
  radius was taken for B's area word. The first item's words are its own, and `b c d` is a line,
  also when no circle takes its radius (`WITHIN 51.5 NM`, or a member lost after `a`).
- `IN AREA 99-00 N 55-07.60 E20008 NM <three corners>` drew a triangle: the corner written
  hemisphere first was dropped where the latitude over 90 ran into it, and `20008 NM` was read as
  an amount. The latitude's problem now covers the whole corner, and the three are points.
- `IN AREA 1)a;2)b;3)c` drew three points: a list number written on to the separator before
  it was unread text, and one after a comma was no list number. Both number corners again; a
  comma after a digit is still a decimal.
- `12 DEC\n2026 PSN a 5 NM RADIUS` drew a point: a year on the line after its date was unread
  text before a position, though not after one. It is a date on either side.
- `A. <unread> B. POSITION PSN b 9 NM RADIUS` drew a point: B's letter was found past one
  position word only, so A's unread position broke B. It is found past any run of them.
- `PSN a;NO. 15` and `BUOY;NO. 15 PSN a` drew a point: a count abbreviation written on to a
  separator was not one. `NO.15` and `NO.\n15` stay unread.
- `2\n005 NAUTICAL MILES RADIUS PSN a` drew a 5 NM circle, though `2` may be the thousands of
  the amount. Three figures after a number of one or two on the line before are no amount.
- `A. a b c`, more than 60 characters of space, `RADIUS: 9 NM (B) d` drew a circle around `d`.
  No list takes a radius written before its own number or letter.
- `A) a B) b C) c D) RADIUS: 5 NM,` and more than 100 spaces before `PSN d` drew four points:
  the radius parted the corners though `d`'s circle reader did not reach it either. It now
  parts them only when that reader reaches it; else the corners are an area.
- `A. <unread> /B. b 9 NM RADIUS` drew a point: a letter after ` /` was no list letter. It is,
  unless a figure stands before the `/` (`12/3.`).
- `PSN a. (RADIUS OF 900 M) PSN b` drew two points: `M)` was taken for a list letter that bounds
  `b`'s radius. A radius unit is no letter.
- `2\r005 NAUTICAL MILES RADIUS PSN a`, as Niord text may carry it, drew a 5 NM circle: only `\n`
  counted as a line break before the three figures. Every line break does.
- `PSN a (NO. 15)` named the count as text not read. A count after a bracket is a count.
- `WITHIN 9 NM OF PSN a AND RADIUS: 5 NM POSN: b` gave `a` the 5 NM radius and left `b` a
  point: `POSN:` with its colon did not lead the radius on. It does.
- `A. WITHIN 9 NM OF PSN <unread>. B. b c d` drew a triangle: the radius words of the unread
  centre were read as B's area heading. They are the unread centre's own.
- `A. WITHIN 9 NM OF PSN <unread> ALONG LINES B. b C. c d` drew points: B's words were taken to
  start at A's radius, so the heading after it was lost. B's start at its own letter.
- `IN AREA A) a B) b C) c D) RADIUS: 5 NM,` drew a 5 NM circle at `c`: with no position after
  `D)`, the end of the text was taken for one. The radius is `D`'s, and the corners are an area.
- `RADIUS: 9 NM (B) b` drew a 9 NM circle at `b`: only a list after another shape was bound by
  its own letter. The first is too.
- `WITHIN 9 NM OF PSN a /B) RADIUS: 5 NM, b` gave `a` 5 NM and left `b` a point: the radius
  reader did not take `/B)` for `B`'s letter, though the lists did. It does.
- `1/5 NAUTICAL MILES RADIUS PSN a` drew a 5 NM circle from the fraction's denominator. A
  fraction gives no radius.
- Text with thousands of lettered radii between two positions, or of positions not read among
  or before positions read, took seconds to read: each letter was checked against every radius,
  and each list against the words of every position not read before it. It now takes time in
  proportion to the text.
- `DEPTH 9\nM PSN a 5 NM RADIUS` drew a point: an amount whose unit letter wraps to the next
  line was unread text before a position, though not after one. It is an amount on either side.
