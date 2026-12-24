# Navigational warnings: development plan

`signalk-navwarnings` is a Signal K server plugin. It reads navigational warnings from national
warning services and from NAVTEX text, merges them into one model shaped after IHO S-124,
publishes them as Signal K resources, raises notifications when a warning lies on the boat's way
or its active route, and serves them to `signalk-underkeel` and `signalk-route-planner`.

The plugin is advisory. The official channels for navigational warnings are NAVTEX, VHF and
SafetyNET; the web services it reads state that they do not replace those broadcasts.

## 1. What exists, and what this adds

Checked on 2026-12-06 against the npm registry, the plugins' pages and the products' documentation:

| Product                 | Coverage                                                          | Geometry                                                     | Signal K output                                                               |
| ----------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| signalk-avurnav 0.1.4   | France (PING WFS)                                                 | from the WFS; warnings without one placed at France's centre | regions, notes, `notifications.navigation.avurnav.<id>` within 1 NM or inside |
| signalk-navtex-plugin   | the boat's NAVTEX receiver (serial)                               | none documented                                              | a message viewer page and MFD display                                         |
| Binnacle chartplotter   | weather warnings from a weather provider                          | n/a                                                          | display only                                                                  |
| Aqua Map (not Signal K) | Denmark, France, USA, Canada; not Germany (article of 2026-06-10) | from each service                                            | n/a                                                                           |

No Signal K plugin reads more than one country's service, reads positions out of warning text,
or lets another plugin check a route against warnings. This plan does:

1. **One adapter per source** behind one model, so a country is added without touching the merge,
   publishing or the service.
2. **Text to geometry with provenance.** NAVTEX-style text is the only form for most of the
   Baltic (§2.2). Positions are read from the text, and each one records the span of text it came
   from. A warning whose position cannot be read is kept and shown as unlocated.
3. **Merge across sources.** A warning reported by two sources is one warning with two sources.
4. **Never silent.** Every answer carries each source's coverage and freshness; no warnings from a
   failing source never reads as no warnings.
5. **A service for other plugins** (§8): `signalk-underkeel`'s route check and
   `signalk-route-planner` read warnings in-process.

## 2. Sources

Checked on 2026-12-06. "Not read" means the planning environment could not open it; the
milestone that adds the source reads it first. A wider survey of the NAVAREA coordinators and
national services, checked on 2026-12-12, is in `docs/source-survey.md`, with what is read and
what is not, and why.

### 2.1 Structured

| Source                           | Area                                | Address                                                                                                                                    | Form                                                                                                                                                                                     | Access                           | Licence and terms                                        |
| -------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------- |
| Traficom open WFS                | Finland                             | `https://julkinen.traficom.fi/inspirepalvelu/avoin/wfs`, layers `avoin:navigational_warnings_p`, `_l`, `_a`                                | WFS 2.0.0; answers `outputFormat=application/json` with `numberMatched` and pages with `count` and `startIndex`; S-124 field names (§2.6); no end time, no cancellation field, no `ETag` | none                             | Traficom open data, CC BY 4.0                            |
| Niord public API (Denmark)       | Danish waters                       | `https://niord.dma.dk/rest/public/v1/messages?mainType=NW&lang=en` (§2.8)                                                                  | JSON; each message part's geometry is a GeoJSON FeatureCollection; filters `areaId`, `wkt`; `dateFormat=ISO_8601`; no paging                                                             | none; no CORS (server-side only) | CC BY 4.0, Danish Emergency Management Agency (§2.8)     |
| BarentsWatch FishInfo API        | Norway                              | paths in the FishInfo documentation, not read                                                                                              | JSON                                                                                                                                                                                     | OpenID Connect app registration  | NLOD                                                     |
| Instituto Hidrográfico           | Portugal                            | `https://api-features.hidrografico.pt/collections/nav_warning_local`                                                                       | OGC API Features, GeoJSON, local warnings in force                                                                                                                                       | none                             | linked from the collection, not read                     |
| PING (SHOM, DGAMPA)              | France and NAVAREA II               | `https://services.ping-info-nautique.fr/nw/v2/Get_NW_Messages?nameOfSeries=<series>&lang=fr` (§2.22, read 2026-12-15)                      | S-124 v2.0.0 exchange sets, one dataset per warning; 21 series, 7 also in English                                                                                                        | none                             | Licence Ouverte 2.0 (Etalab) (§2.22)                     |
| Canadian Coast Guard S-124 trial | Canadian waters                     | `https://s124.ccg-gcc.gc.ca/api/secom/v1/object` and `/object/summary` (§2.9, read 2026-12-12)                                             | S-124 v2.0.0 datasets over SECOM 1.0.0, 1 547 local warnings; a trial, not official                                                                                                      | none                             | not stated; CCG Open Information Licence closest (§2.9)  |
| USCG NAVCEN MSI                  | U.S. waters by Coast Guard district | `https://navcen.uscg.gov/sites/default/files/msi/fileIndexNew.json` and the `<layer>_<n>.geojson` files it counts (§2.20, read 2026-12-12) | GeoJSON from ArcGIS queries; 33 notice layers with `MSI_UID`, `BEGIN_DATE`, `END_DATE`; 1 319 notices, 2.5 MB; rewritten layer by layer several times an hour                            | none                             | not stated; the site's policy pages answered 403 (§2.20) |
| LTSA (Lithuania)                 | Lithuanian waters                   | `https://hydro.eltsa.lt/arcgis/rest/services/Hosted/MaritimeWarnings_LT/FeatureServer`, table 3, layers 0–2 (§2.11)                        | ArcGIS REST 11.5; JSON and GeoJSON; `returnCountOnly`; 288 rows, 10 in force (`status` 2)                                                                                                | none                             | not stated (§2.11)                                       |
| Transpordiamet (Estonia)         | Estonian coastal and inland waters  | `https://gis.transpordiamet.ee/arcgis/rest/services/navigatsioonihoiatused/nav_hoiatused_avalik/MapServer`, table 4, layers 0–2 (§2.11)    | ArcGIS REST 12.1; table JSON, layers GeoJSON; `returnCountOnly`; 11 rows, all in force                                                                                                   | none                             | not stated (§2.11)                                       |

The Traficom server is the one `signalk-underkeel` already reads for depths, in the same form:
`outputFormat=application/json`. §2.6 says how the adapter reads the warning layers.

### 2.2 Text

| Source                                                            | Area                                                                                                                 | Address                                                                                                                                                                                 | Form                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sjöfartsverket, NAVTEX warnings in force                          | the Baltic NAVTEX areas, the Sound, the Belts, Kattegat, Skagerrak, Vänern and Mälaren                               | `https://navvarn.sjofartsverket.se/en/Navigationsvarningar/Navtex`                                                                                                                      | HTML. Each warning: issue time `DDHHMM UTC MON`, `<AUTHORITY> NAV WARN nnn/yy`, free text with positions such as `PSN 55-31.1N 012-44.7E` or `54-31,5N 011-18,5E`; grouped under area headings; one warning repeated under several areas; no end time                                                                    |
| Sjöfartsverket, VHF warnings                                      | Swedish waters                                                                                                       | `https://navvarn.sjofartsverket.se/en/Navigationsvarningar/VHF`                                                                                                                         | HTML, same form                                                                                                                                                                                                                                                                                                          |
| NGA MSI                                                           | NAVAREA IV, XII, HYDROLANT, HYDROPAC, HYDROARC                                                                       | `https://msi.nga.mil/apology_objects/DailyMem{IV,XII,LAN,PAC,ARC}.txt` (§2.21, read 2026-12-15); the API `https://msi.nga.mil/api/publications/broadcast-warn?output=json` answered 503 | one plain text daily memorandum per series, `<SERIES> IN FORCE AS OF ddhhmmZ MON.` and every warning in force, each under its time sent and heading; positions only in the text; a work of the U.S. Government                                                                                                           |
| IHM (Spain), NAVAREA III                                          | the Mediterranean, the Black Sea and the Sea of Azov                                                                 | `https://armada.defensa.gob.es/ihm/XML/Index_navareas_eng.xml` (§2.10, read 2026-12-12)                                                                                                 | XML: `<relacion fecha='DD/MM/YYYY'>`, one `<navarea id_nav fecha_emi asunto loca>` per warning, NAVTEX text as CDATA with `<br />`; a weekly in-force bulletin among the warnings; positions only in the text                                                                                                            |
| Kystverket NAVAREA XIX and coastal warnings                       | NAVAREA XIX (Norwegian Sea, Greenland Sea, western Barents Sea); Norwegian coast and Svalbard                        | `https://kyvreports.kystverket.no/NavcoReport/navareaxixvarsler.aspx`, `/navigasjonsvarsler.aspx` (§2.12)                                                                               | HTML, ASP.NET GridView. NAVAREA: `Number:` `145/26`, `Date:` `120630 UTC dec 26`, the text with `<br>`; an in-force bulletin. Coastal: year, number, `12.12.2026 02:52 UTC`, Norwegian and English text; no end time                                                                                                     |
| AMSA, NAVAREA X and AUSCOAST                                      | NAVAREA X and Australian coastal waters, AUSCOAST areas A to H                                                       | `https://www.operations.amsa.gov.au/AMSA.Web.MSIPublication/Home` (§2.13)                                                                                                               | HTML, 20 kB, all valid MSI in one GET: sea safety messages, NAVAREA X warnings, AUSCOAST warnings by area. Each message `SECURITE`, `FM JRCC AUSTRALIA DDHHMMZ MON YY`, `NAVAREA X nnn/yy`, text, `NNNN`; positions such as `11-18.67S 130-45.00E`. Terms not read (§13)                                                 |
| UKHO, NAVAREA I and UK coastal warnings in force                  | NAVAREA I (North-East Atlantic, North Sea, Baltic) and UK coastal waters                                             | `https://msi.admiralty.co.uk/RadioNavigationalWarnings` (§2.14, read 2026-12-12)                                                                                                        | HTML, one table. Each warning: reference `NAVAREA I nnn/yy` or `WZ nnn/yy`, issue time `DDHHMM UTC Mon yy`, text with `&#xA;` line breaks and positions such as `53-31.3N 003-24.4W`; a NAVAREA I in-force bulletin; no end time                                                                                         |
| HHI, radio navigational warnings in force                         | Croatian waters of the Adriatic                                                                                      | `https://www.hhi.hr/en/e-services/radio-navigational-warnings` (§2.15, read 2026-12-12)                                                                                                 | HTML, one table. Each warning: number and year, category (`LOCAL`, `COASTAL - NAVTEX`, `NAVAREA - NAVTEX`), region and place, date `DD. MM. YYYY.`, text with positions such as `44-28,10N 014-32,45E`; no count; "not ... official information" (§2.15)                                                                 |
| SHN Argentina, NAVAREA VI and coastal                             | South-West Atlantic off Argentina and Uruguay, the Antarctic; the Argentine and Uruguayan coasts                     | `https://www.hidro.gov.ar/nautica/RadioavisosNauticos.asp?op=8` and `?op=9` (§2.16)                                                                                                     | HTML. An English and a Spanish list, each under an "Updated on: DD/MM/YYYY" / "Actualizado:" stamp, in a `<pre>` of `<H2>NAVAREA - 0425-2026 - 11/12/2026</H2>` or `COSTERO M - 0022-2026 - 10/12/2026` headings and texts; positions such as `60-45.00S 044-41.00W`; no end time                                        |
| DHN Peru, NAVAREA XVI                                             | South-East Pacific off Peru                                                                                          | `https://www.dhn.mil.pe/portal/navarea/radioavisos-warnings` (§2.17)                                                                                                                    | HTML. The last 12 "MESSAGE IN FORCE" bulletins, `ZCZC` to `NNNN`, each with `IN FORCE:2026`, `SERIE:<numbers>` and the text of each warning under `NAVAREA XVI 110/26`; positions in degrees, minutes and seconds (`12-02-55.0S 077-09-37.5W`) or degrees and minutes (`15-00S 117-46W`)                                 |
| Canadian Coast Guard NIS, NAVAREA XVII and XVIII                  | Canadian Arctic                                                                                                      | `https://nis.ccg-gcc.gc.ca/public/rest/messages/en/search-navareas` (§2.18)                                                                                                             | HTML, 40 warnings a page, 1.1 MB a page. Each warning: identifier `NAVAREA XVII 137/2026`, issue time `2025-10-25 12:45 UTC`, title, areas, text with positions such as `75-05.83N 167-59.91W`, a `Cancels` line; one in-force bulletin per NAVAREA; no end time                                                         |
| Japan Coast Guard (JHOD), NAVAREA XI and NAVTEX warnings in force | NAVAREA XI: the north-west Pacific and East and South-East Asia, Java Sea to Japan; Japanese coastal waters (NAVTEX) | `https://www1.kaiho.mlit.go.jp/TUHO/keiho/cgi/warnings.cgi` and `disp_warnings.cgi` (§2.19, read 2026-12-12)                                                                            | one XML list a year, POSTed as the page posts it (`Member`: `tana`, `number`, `categoly`, `title`, `visual`); texts as HTML under `NO.yy-nnnn Date:yyyy/mm/dd hh UTC`, positions `dd-mm.mN ddd-mm.mE` and `dd-mm-ssN ddd-mm-ssE`, times `ddhhmmZ MON`; JHOD terms of use (Government of Japan Standard Terms of Use 2.0) |
| Onboard NAVTEX receiver                                           | wherever the boat receives                                                                                           | serial or NMEA 0183 connection on Signal K                                                                                                                                              | `ZCZC B1B2B3B4` … `NNNN` messages; the sentence a receiver uses is an open question (§13)                                                                                                                                                                                                                                |

The Sjöfartsverket page on 2026-12-06 listed Danish, German, Polish, Lithuanian, Latvian,
Estonian, Russian, Finnish, Swedish and Baltic-wide warnings. With the Traficom and Niord
adapters it gives the whole Baltic.

### 2.3 Withdrawn or not used

- Digitraffic `nautical-warning/v1`: the warnings left Digitraffic in the first half of 2026 for
  the Traficom WFS (Traficom, 2026-01-13).
- Digitraffic `bridge-lock/v1/disruptions`: ended 2026-04-20, no replacement.
- Digitraffic `sse/v1/measurements`: ended October 2026, no replacement.
- BSH (Germany): PDFs (`www2.bsh.de/aktdat/nwn/nwn-ost.pdf`, `nwn-nord.pdf`) and ELWIS pages; no
  feed found. German coastal warnings are on the Sjöfartsverket page and on NAVTEX.
- ELWIS-Abo: email or SMS with an optional XML attachment; no API.
- EuRIS: 13 countries' inland waterway notices; no open API found.
- UKHO (`msi.admiralty.co.uk`): NAVAREA I and UK coastal warnings as web pages; no feed found.
  The survey of 2026-12-12 takes the pages up again (`docs/source-survey.md`).
- Transpordiamet (Estonia): a map viewer at `gis.transpordiamet.ee/navhoiatused/en.html`; its
  data is the ArcGIS service read since §2.11.

### 2.4 Announced, not published

- Traficom S-124 distribution: Fintraffic says it started on 2026-09-25; no address or terms
  are public (checked 2026-12-12, `docs/source-survey.md`).
- Danish S-124 service: announced by DEMA for 2026.
- Sjöfartsverket: S-101 and S-102 from 2026, S-104 and S-111 from about 2028; no S-124 date
  found.

### 2.5 Attribution

Each source's licence and required attribution is stored with the adapter and carried on every
warning it reports (§4). The resources and the plugin's page show it. Traficom's CC BY 4.0 terms
ask for the source and the licence link.

### 2.6 Traficom layers as read

Read on 2026-12-06 10:05 UTC and recorded in `fixtures/traficom/2026-12-06/`: 6 point features,
no line features, 5 area features.

- The adapter reads each layer in one request (`count=2000`), so that the answer is one state of
  the list. Read over several pages, a list that changes between two of them can lose a feature
  while `numberMatched` and the feature ids still agree. A layer with more than 2 000 features
  reads as incomplete.
- Geometry is `MultiPoint`, `MultiLineString` or `MultiPolygon`. With `srsName=EPSG:4326` the
  JSON has longitude first: feature `navigational_warnings_p.1643` is at `[26.953379, 60.353543]`
  and its text says `60-21.21N 026-57.20E`.
- Identity: `MESSAGESERIESIDENTIFIERINTEROPERABILITYIDENTIFIER`, for example
  `urn:mrn:fin:navwarn:FI05:LC:2026:657`, with `MESSAGESERIESIDENTIFIERWARNINGNUMBER` and
  `MESSAGESERIESIDENTIFIERYEAR` repeating its last two parts. Two series were present: `LC`
  ("Coastal and Local Warnings") and `VV` ("Warnings for Yachtmen").
- Text: `WARNINGINFORMATION_FI`, `_SV`, `_EN`. Several features of one warning, in one layer or
  more, are one warning with all their shapes and, by language, each of their texts that differs.
  Every warning read on 2026-12-06 and 2026-12-22 had one feature. Kind: `MESSAGESERIESIDENTIFIERWARNINGTYPE`
  ("Local Navigational Warning", "Coastal Navigational Warning"). Hazard:
  `NAVWARNTYPEGENERAL_EN` and `WARNINGINFORMATIONNAVWARNTYPEDETAILS_EN`. Issue time:
  `PUBLICATIONTIME`. Area: `GENERALAREALOCATIONNAME_*`, `LOCALITYLOCATIONNAME_*`.
- `INTSERVICE` is `"true    "` on the `LC` features and `"false   "` on four of the five `VV`
  ones; its meaning was not read.
- The point of `LC` 660/2026 is 1.63′ of longitude west of the position in its own text
  (`026-58.08E`); the other five points agree with their texts to 0.05′.
- The text of `LC` 656/2026 writes the longitude with two digits of degrees: `61-07.90N 21-26.26E`.

### 2.7 Sjöfartsverket pages as read

Read on 2026-12-06 21:36 UTC and recorded in `fixtures/sjofartsverket/2026-12-06/`: the NAVTEX
page lists 25 warnings under 18 areas, the VHF page 12 under 15, both stamped "Latest Update of
Navigational Warnings: 2026-12-06 20:18".

- An area list names each area with the number of warnings under it, `Skagerrak (0)`, and links
  to its block, `#display-area-0`. Each block has the area's heading and, per warning, a
  paragraph: the issue time `DDHHMM UTC MON`, the identifier in bold, the text in a span with
  `white-space: pre-line` and `&#xD;&#xA;` line breaks. An area with none says "No current
  warnings in the area".
- A read is complete when the stamp is there, at most 7 days before the read (§6.1), and every
  listed area has its block, under the same heading, with as many warnings as the list says, and no
  block is missing from the list. A paragraph, with or without attributes, that is neither a warning
  nor the "no warnings" line, anything else in a block besides its heading and paragraphs, or an
  identifier that is not `<AUTHORITY> NAV WARN nnn/yy` makes the read incomplete (§6.1): a message
  from the page in another form never reads as an empty area. One bold identifier without its year
  is read: on the NAVTEX page of 2026-12-12 Kattegat lists `DANISH NAV WARN 482` over a text whose
  first line is `DANISH NAV WARN 482/26`. When the text's first line is an identifier with the bold
  one's authority, number and series, that line is the identifier. Otherwise the year is not
  guessed, and the read is incomplete.
- A warning listed under several areas is one warning, filed under all of their headings in page
  order. Identifiers written differently that give one key (`030/26`, `30/26`) are one warning.
  Each different copy is read: a copy that cannot be read makes the read incomplete, and the first
  copy that can be read is the warning, linked to its own block.
- The texts are kept as the page gives them, with `\r\n` as `\n` and the white space around the
  whole text removed. Some begin with their own issue time and identifier.
- Identifiers: `DANISH NAV WARN 473/26` has the key `DANISHNAVWARN-473-2026`, and
  `LITHUANIAN NAV WARN 074(T)/26` the series `T`. `BALTIC SEA NAV WARN` warnings are of kind
  `subarea`; the others `coastal`.
- The year of an issue time is the identifier's (§5), except in two cases round the new year. The
  first is wider than §5's 31 December: a group of any day in December under a number of the new
  year is of the year before when the identifier's year puts it more than a day after the page's
  "Latest Update" time and the year before is within 31 days of that time (`002/27` dated `301000
UTC DEC`). The second is a number of the old year with a time group of the new year, as in
  January. The group can be later than the number: on 2026-12-22 `POLISH NAV WARN 342/26` was dated
  `210700 UTC DEC`, the start of its first firing, and `345/26` `190545 UTC DEC`. So when the end in
  the text has passed by "Latest Update", and the year after the identifier's puts the group nearer
  to that time and no more than 31 days after it, the issue time and the end are of that year:
  `350/26` dated `040700 UTC JAN` and ending `061500 UTC JAN` ends in January 2027, not a year
  before the page lists it. A warning with no end in its text keeps the identifier's year.
- The pages state no licence and no terms of use (§13). The agency's rights-of-use page, last
  updated 2024-01-19, covers chart and maritime geographic information and does not name the
  warnings. The pages say that their availability on the web does not relieve masters of the
  requirement to receive warnings over IMO/IHO approved broadcast systems, and that their
  updating can be delayed.

### 2.8 Niord as read

Read on 2026-12-07 01:43 UTC and recorded in `fixtures/niord/2026-12-07/`: 35 messages, 8 in the
series `dma-nw`, 18 in `dma-nw-local` and 9 in `dma-fe`.

- The address first written in §2.1, `niord.brs2.dk`, is a test server. On 2026-12-07 it listed
  25 messages, the latest published on 2026-12-01; `niord.dma.dk` listed 35, among them
  `NW-473-26` of 2026-12-06. Read from the test server, the plugin would have shown an old list
  as complete. The adapter reads `niord.dma.dk`.
- The adapter asks `mainType=NW&lang=en&dateFormat=ISO_8601`. The answer is a JSON list with no
  paging and no count. A read is complete when the answer is a list, no message is listed twice,
  no two messages give one key, the list has at most 2 000 messages, and every message is mapped
  or is a firing exercise (§6.1).
- Identity: `dma-nw` messages have `shortId` `NW-473-26` and `number` 473. They are the
  warnings broadcast as `DANISH NAV WARN 473/26`, so they get that key, `DANISHNAVWARN-473-2026`,
  and merge with the same warning on the Sjöfartsverket page (§6.2). On 2026-12-07, 469/26 and
  473/26 were on both. `dma-nw-local` messages, `Local Warning-262-26`, are numbered on their own
  and get the series `LOCAL`: `DANISHNAVWARN-LOCAL-262-2026`. A message of another series, a
  `shortId` that does not match its series or its `number`, or a status other than `PUBLISHED`
  is not mapped and makes the read incomplete.
- `dma-fe` messages (firing exercises) have no `number` or `shortId`, so they cannot be keyed.
  They are not read, and the source's area says so (§13).
- Text: the message's `title`, then each part's `subject`, unless the part sets `hideSubject`,
  and its `details`. The details are HTML; the adapter keeps the words and line breaks and drops
  the markup. The identifier is the `shortId`; the link is the message at
  `/rest/public/v1/message/<id>?lang=en`.
- Kind from `type` (`COASTAL_WARNING`, `LOCAL_WARNING`). Hazard: the first category's parent
  (`Light buoy`) and the category (`Light buoy unlit`). Area: the message's first area and the
  areas it lies in (`Denmark, Kattegat`). Locality: `vicinity`. Issue time: `publishDateFrom`.
  End: `publishDateTo` where given, or a cancel time in the text, the later of the two.
- Geometry: each part's `geometry` is a GeoJSON FeatureCollection; every feature of every part
  is used, with longitude first. A part whose geometry cannot be read, or a shape outside the
  service area `[3, 54, 16, 58.5]`, leaves the warning unlocated with the reason. A feature
  property whose name starts with `buffer` is stated in the reason, since the shape drawn is
  smaller than the area meant. A message with no geometry is located from its text (§5). All 26
  numbered messages of 2026-12-07 had a point.
- Licence: CC BY 4.0, with the Danish Emergency Management Agency (Beredskabsstyrelsen) as
  publisher. This is from the EU data portal's record of the Niord API, read on 2026-12-11
  (`data.europa.eu`, dataset `https-geo-data-gov-dk-dataset-19092ff0-fc00-405c-b156-2a9dc3540cab`,
  harvested from the Danish catalogue; its distribution `https://niord.dma.dk/` names
  `CC-BY-4.0`). The Danish catalogue itself and the DMA's "Conditions for the use of data" page
  could not be reached from the planning environment. "Navigation Through Danish Waters" (16.0,
  February 2025) §6.3 says the agency publishes the warnings for Danish waters; safety of
  navigation passed to it from the DMA. Each Niord report is attributed to the agency. The adapter
  is off until the user switches it on.

### 2.9 Canadian Coast Guard S-124 trial as read

Read on 2026-12-12 from 09:55 UTC; 8 of its warnings are recorded in `fixtures/ccg-s124/2026-12-12/`.
The service implements SECOM 1.0.0 for `dataProductType=S124` (`/v1/capability`): `get` and
`getSummary`, no subscription, no upload. It needs no account.

- **Size.** `/v1/object/summary` lists 1 547 warnings, each with its `dataReference`,
  `info_identifier` (`NW-C-5079-26`), `info_status` (all `PUBLISHED`) and
  `info_lastModifiedDate`. It is 0.8 MB and answers in 3 s. `/v1/object` gives the datasets, one
  base64 S-124 v2.0.0 GML document each, with a signature in `exchangeMetadata`. All 1 547 are
  15 MB, and the answer takes 50 to 80 s, past the limits of §10.
- **Paging.** Pages count from 1 (`page=0` is empty). `pagination.totalItems` gives the total.
  The server gives at most 1 000 per page whatever `pageSize` asks: the first adapter, which
  took one page of 2 000 as the whole summary, read 1 000 of 1 547 as complete in the live read
  and would have withdrawn the rest. Both lists are now read page by page until the items
  counted equal the stated total; a short or overlong count, or a total that changes from one
  page to the next, is incomplete (invariant 1). A summary item without a reference, change
  time or status does not read, and makes the summary incomplete; the datasets of the other items
  are still read, and nothing held is dropped. A warning withdrawn and
  another added between pages keeps the total and moves a listed warning off every page, so a
  read that could withdraw (any before the first complete one, since the store may hold
  warnings from before a restart, or one whose summary lacks a reference held) reads the
  summary again and goes on only when both list the same references.
- **Reads.** The adapter reads the summary every time; it is the list in force for invariant 1.
  It keeps each dataset it has parsed under its `dataReference` and change time, and fetches
  only those that are new or changed:
  - a few one by one (`?dataReference=`), several at a time, about 0.5 s each. A dataset is held
    under the reference only when it holds one warning, the one the summary names there;
  - more, as at the first read, by pages of the full list, about 4 s a page. Datasets are
    matched to the summary by identifier, since the object answer does not carry the reference.

  How many count as a few, how many are fetched at a time and the page size are set in
  `src/sources/ccg-s124.ts`.

  A summary item whose dataset was not read makes the read incomplete. A dataset that does not read,
  or whose signature does not check, does not stop the others: they are read, and it is asked for
  again on the next read. Read one by one, only a service that does not answer ends the fetching;
  read by pages, a page that does not read or a changed total ends it too. The first live read took
  10 requests and 21 s; the next took the 2 summary pages and 3 s.

- **Datasets.** Each dataset holds one `NavwarnPreamble`, its `NavwarnPart`s and, for 473 of
  them, `References`.
  - Key: `agencyResponsibleForProduction`, `nameOfSeries`, `warningNumber` and `year`
    (`CANADIANCOASTGUARD-C-5079-2026`). The identifier is `interoperabilityIdentifier`.
  - Kind: `warningType`; all were `Local Navigational Warning`.
  - Hazard: `navwarnTypeGeneral` and `navwarnTypeDetails`.
  - Text: `navwarnTitle`, each part's `information`, and the `atoNNumber` of an aid it names,
    by language (`eng` as `en`, `fra` as `fr`).
  - Area and locality: `generalArea` and `locality`.
  - Cancels: a `References` with `referenceCategory` `Warning Cancellation` names a cancelled
    warning.
  - A `theReferences` that points into the dataset (`#...`) at no member of it makes the dataset
    unread, so the warning held before is kept rather than read without the part. So does a
    `NavwarnPart` that no preamble links to and whose header names none. Members given one id
    twice are all read.
- **Times** carry no offset (`2026-12-12T01:46:18.234`, `2027-01-01T00:00:00`, dates alone).
  Issue and start times are read as UTC; they are only shown. An end time is read as the
  latest instant it can mean, at UTC-12, and a date as the end of its day, so a warning is not
  taken as ended while it may be in force wherever it was written (invariant 1). The end is the
  latest of the preamble's `cancellationDate` and the parts' `dateEnd`, when the preamble or
  every part has one; 73 had one.
- **Geometry** is EPSG:4326 with latitude first, as GML writes it:
  - `pointProperty` (1 875), `curveProperty` with `LineStringSegment` (25), `surfaceProperty`
    with `PolygonPatch` rings (415);
  - 12 rings are an `S100_CircleByCenterPoint` with a radius in `NM`, drawn as a 36-point ring.
  - A line with a segment that is no `LineStringSegment`, an area with a patch that is no
    `PolygonPatch`, and positions with an `srsDimension` other than 2 are not read: drawn in part or
    as pairs, they would lie elsewhere.
  - A `NavwarnAreaAffected`, a second shape beside the parts', is not drawn; the warning names it in
    its reason. Of the reads of Canada and of PING (§2.22), one has it: AVINAV TOULON 13/2026, whose
    area affected lies 49 NM from the warning's own area and its text's positions.

  Another CRS, on the shape or on its own `pos` or `posList`, a position list that does not read, or a shape outside the service area
  `[-145, 38, -40, 90]` leaves the warning unlocated with the reason; an area that excluded the
  Grand Banks moorings east to 46.9W left 13 of them unlocated, so it reaches 40W. Of the 1 547,
  1 546 were located; one on the Mackenzie River has no geometry.

- **XML.** The datasets are read by the plugin's own reader (`src/sources/xml.ts`), so no
  dependency is added. It refuses a document type declaration, so no entity is expanded, and
  bounds depth (64) and elements (200 000); one dataset is at most 31 kB.
- **Licence.** The service states no terms; `https://s124.ccg-gcc.gc.ca/` answers 404. The
  Canadian Coast Guard's Open Information Licence covers its publications on its website and the
  Notices to Mariners; whether it covers this trial is not stated (§13). The source is off until
  the user switches it on, and its area says it is a trial, not an official service.
- **Signature.** Each dataset's `exchangeMetadata` carries an ECDSA P-384 signature
  (`ecdsa-384-sha2`, hex DER) over the decoded bytes of `data`, the signing certificate, and the
  thumbprint of the MCP root. All 1 547 were signed by one certificate issued by the MCP
  Identity Registry to `UID=urn:mrn:mcp:org:mcc:ccg`, valid 2025-11-05 to 2026-05-05, so
  expired when read. The adapter (`src/sources/secom.ts`) refuses a dataset that is not signed,
  whose certificate names another MRN, or whose signature does not match its bytes; it is then a
  dataset not read: the read is incomplete with the reason and keeps every warning it held
  (invariant 1). A one-byte change anywhere in a recorded dataset is refused. It does not check
  the certificate's chain to the MCP root (§13), or its dates: checking them would refuse every
  dataset of the trial. A check costs 2 ms on an ARMv8 board, 3 s for a first read of all.

### 2.10 IHM NAVAREA III as read

Read on 2026-12-12 11:07 UTC and recorded in `fixtures/ihm-navarea-iii/2026-12-12/`: 15 warnings,
13 kB, one request, 0.9 s.

- **Address.** `https://armada.defensa.gob.es/ihm/XML/Index_navareas_eng.xml`, lowercase `navareas`.
  `Index_Navareas_eng.xml`, capital N, which the service's HTML page loads, was dated 30/01/2026
  and held 12 warnings on the same day. The Spanish file `Index_navareas_esp.xml` is not read: one
  request is one state of the list, and the text reader reads English wording.
- **Form.** `<relacion fecha='11/12/2026'>`, `<ultimo navarea='0186'/>`, then per warning
  `<navarea id_nav='0179' fecha_emi='2026-11-20' asunto='YILDIRIM PLATFORM' loca='BLACK SEA'>` with
  the text as CDATA and `<br />` line breaks. Read with `src/sources/xml.ts`. The server sends
  `Last-Modified` and `ETag`.
- **Completeness.** One warning is the weekly in-force bulletin: `NAVAREA III IN FORCE ON 08 DEC 26
AT 0600 UTC`, then lines `2022:0092, 0124` (also `2022: 0092`, and lines that wrap). A read is
  complete when the root's date and the newest bulletin's time are at most 14 days before the read
  and every number the bulletin lists is in the file or cancelled by a warning in the file (the
  bulletin of 27 JAN 26 lists 0011/26 and cancels it itself). The bulletin is reissued weekly and
  cancels itself after a week, so 14 days allows one late bulletin; the capital-N file is 316 days
  old and reads as incomplete. A file older than 14 days adds no warning either: it could bring
  back warnings a later file had ended. A warning issued after the bulletin is not in it and is expected. A
  heading or list line that does not read, a line after the list that starts with a year or holds
  only numbers, no bulletin, an unknown element, an `<ultimo>` that holds more than its attributes,
  an item without number, date or text, markup outside the text or a key given twice makes the read
  incomplete (§6.1). An item with markup outside its text is left out of the read, as its text is
  not all read.
- **Identity.** `id_nav` with the year of `fecha_emi`, as the service's stylesheet writes the
  number: `NAVAREA III 0179/26`, key `NAVAREAIII-179-2026`. Kind `navarea`.
- **Text.** `asunto`, a line break, then the CDATA with `<br />` as line breaks, trimmed. Area:
  `loca`. Link: the file; the service has no page per warning.
- **Times.** `fecha_emi` is a date with no time; `issued` is its start in UTC. Ends come only from
  the text's `CANCEL THIS MSG ddhhmm UTC MON yy`, placed after the end of the issue day, so read
  late; `122059Z JAN 27` and `072200 UTC JAN27` are read too, and `282059 JAN 27`, with no zone,
  at UTC-12 so it never ends a warning early (§5). `CANCEL THIS PARAGRAPH <time>` ends a paragraph,
  not the warning, and is not read. Cancellations: `CANCEL NAVAREA III 0122/22 AND THIS PARAGRAPH`,
  also with a hyphen (`CANCEL NAVAREA III 0123-25`, 0146/25).
- **Geometry.** From the text only; service area `[-6, 30, 42, 48]`. 11 of 15 located, 4 with no
  position (the bulletin, 0175/26, 0036/26, 0113/24); 58 shapes. `MN` after a number is nautical
  miles, so the platform areas 0170, 0160 and 0132 are polygons and the cable route 0171 a line;
  sub-list letters alone on a line part 0169/26 into two lines and 0092/22 into 7 areas. The reason
  names what the shapes do not show (§5): the berth to keep (`10 MN RECEIPT REQUESTED` round
  0170's box of about 3 NM), the coast that closes 0092/22's areas, and in 0124/22, "WAR RISK AREA
  … TO NORTHERN OF LINE" and three positions, the sea north of the line, which is drawn as the line.
- **Licence.** The service states no terms. The Armada's legal notice reserves all intellectual
  property rights and does not address reuse. The source is off until the user switches it on.

### 2.11 LTSA and Transpordiamet as read

Read on 2026-12-12 11:18 UTC and recorded in `fixtures/ltsa-lt/2026-12-12/` and
`fixtures/transpordiamet-ee/2026-12-12/`: 10 Lithuanian warnings in force, 11 Estonian.
`src/sources/baltic-arcgis.ts` reads both; `src/sources/arcgis.ts` holds the queries.

- **Services.** LTSA: `.../Hosted/MaritimeWarnings_LT/FeatureServer` (ArcGIS 11.5), table 3
  `NavWarning`, layers 0 points, 1 lines, 2 areas, in Web Mercator. Transpordiamet:
  `.../navigatsioonihoiatused/nav_hoiatused_avalik/MapServer` (ArcGIS 12.1), table 4, layers 0–2 in
  EPSG:4326, and layers 7–9. Both state `maxRecordCount` 2000. Layers are asked
  `outSR=4326&f=geojson`; Transpordiamet's table answers JSON only.
- **Layers 7–9** hold the geometry of the warnings in table 4 joined to the table's fields (26
  points, 0 lines, 4 areas, all `status` 2). Layers 0–2 hold all geometry, archived included (199,
  26, 77); the same 30 belong to table 4. Transpordiamet's map (`gis.transpordiamet.ee/navhoiatused`)
  reads 7, 8, 9 and 4 with `status = 2`. The adapter reads 0–2 for both services.
- **In force.** Each table's description gives `status` the coded values 0 draft, 1 waiting for
  publication, 2 in force (`Galioja`, `Kehtivad`), 3 archived. LTSA's table had 288 rows of 2021 to
  2026, 10 with status 2; Transpordiamet's 11, all 2. The adapter asks `where=status=2`.
- **Completeness.** Each query is asked as `returnCountOnly=true`, then its rows ordered by
  `objectid`, 1 000 a page, each page after the last `objectid` read. A full page says
  `exceededTransferLimit`, as the servers do when rows follow it, and the next page reads them.
  Complete when the rows equal the count, each `objectid` once, and the last page does not say
  `exceededTransferLimit`. Geometry is asked with
  `where=warn_globalid IN (...)`, 50 warnings a request, counted the same way. An `error` answered
  at HTTP 200, the servers' form for a bad query, is a parse failure. A row that cannot be keyed,
  one whose `date_to` is no time, or two rows with one key, make the read incomplete; the other
  rows are kept. A read asks the table's count and rows, then each of the three layers' count and
  rows for each 50 warnings: 2 + 6 × ⌈n / 50⌉ requests for n warnings, and one more for each
  further page of 1 000 rows; 2 with no warning in force. The recorded reads, of 10 and 11 warnings,
  were 8 requests each: 1.0 s for LTSA, 0.5 s for Transpordiamet.
- **Identity.** Neither table has a year. Numbers start at 1 each January, one sequence across
  series, and each row's number falls in the year of its `date_from` (LTSA 2021–2026). The key is
  `LITHUANIAN NAV WARN` or `ESTONIAN NAV WARN`, the number, and the year of `date_from` at UTC+2.
  LTSA writes the series in `comments`: `(T)` on 182 rows, `(P)` on 10, `T)` on 1; any other comment
  leaves the row unkeyed. Identifiers are written `LITHUANIAN NAV WARN 087(T)/26`. `LITHUANIAN NAV
WARN 092/26`, `ESTONIAN NAV WARN 188/26` and `203/26` were also on the Sjöfartsverket NAVTEX page
  of 2026-12-12, with the same keys. Those Estonian warnings have `warning_output` 2 (website,
  Tallinn radio and NAVTEX).
- **Text.** `en` is `ntfct_title_eng` and `ntfct_text_eng`; `lt` and `et` the same in Lithuanian
  or Estonian. Transpordiamet's `ntfct_text_radio`, the NAVTEX form, is kept as `en-x-radio`. Each
  `<br>` and the line break after it are one line break; nothing else is changed. Area: LTSA's
  `area_eng` as written; Transpordiamet's is a code (`soo`), named from the field's domain (`Gulf of
Finland`). Link: the row's query by `objectid`. Kind: `coastal` for LTSA; for Transpordiamet,
  `coastal` with `warning_output` 2 and `local` otherwise.
- **Times** are epoch milliseconds in UTC: LTSA states `dateFieldsTimeReference` UTC, and
  Transpordiamet's `date_to` of 2026-12-17 15:00 matches a text ending at 17:00 local time.
  `date_from` is the issue time; LTSA's is a date at 00:00 on every row. The end is the latest of
  `date_to` and the cancel times in the English texts. A `date_to` at 00:00 is the end of that day:
  LTSA's 064(T)/26 had `date_to` 2026-10-04 00:00 and text `CANCEL THIS MSG 050000 UTC OCT 26`.
  LTSA's 094(T)/26 still had status 2 on 2026-12-12, after its text's `CANCEL THIS MSG 091500 UTC
DEC 26`; it reads as expired.
- **Geometry** is each feature's GeoJSON, longitude first: LTSA's 092/26 point lies at its text's
  `55-43.50N 21-05.95E`. Shapes are ordered by `geom_order`. All 21 warnings had source geometry. A
  warning with none is located from its text, the radio text first, and `geometry_exists` 1 (`Ne`,
  `Ei`) is named in the reason. An empty feature, or one outside the service area (`[18, 54.5,
22.5, 57]`, `[20, 57.3, 28.5, 60.5]`), is not used and is named. LTSA's layers held 33 features
  with no geometry, none belonging to a warning in force.
- **Licence.** Neither service states one: `copyrightText` and `description` are empty, and the
  Estonian map's script names only Esri's terms for printing. The sources are off until the user
  switches them on (§13).

### 2.12 Kystverket pages as read

Read on 2026-12-12 11:07 UTC and recorded in `fixtures/kystverket-navarea-xix/2026-12-12/` and `fixtures/kystverket-coastal/2026-12-12/`: 4 NAVAREA XIX warnings and 15 coastal warnings. `navarea-xix.no` redirects to the first page. BarentsWatch, which needs an OIDC registration, is not read.

- **Form.** Both pages are an ASP.NET GridView, `<table id="GridView1">`: a heading row, then one `<tr class="Item">` or `<tr class="AItem">` per warning. Each is under 11 kB and answered in under 0.6 s. A NAVAREA row holds its own table with `Number:`, `Date:` and `Warning:` rows. A coastal row has five cells under `Navco År`, `Nr`, `Kunngjort`, `Varsel` and `Warning`.
- **Completeness (§6.1).** A read is complete when all of these hold:
  - the grid closes and the page ends with `</html>`;
  - the heading is the one recorded (`NAVAREA XIX Warnings`, or the five coastal headings in that order);
  - every other row is an item row with nothing between rows but white space;
  - the rows read equal the GridView's `_!ItemCount` in the page's `__VIEWSTATE`. This is base64 of ASP.NET's state format: the name token `0x1E 0x0B`, then `0x02` and a 7-bit number, or `0x66` for 0. The count is written before the table, so a cut page or a row passed over shows.

  For NAVAREA XIX, the newest in-force bulletin (`1. NAVAREA XIX WARNINGS INFORCE AT …`, then `YYYY SERIES: n, n.` lines) must also read, and every number it lists must be on the page or cancelled by a warning on the page. On 2026-12-12, 145/26 listed 114, 142, 144 and 145, and the page held all four. A warning that ends at its own time leaves the page before the next bulletin, and until then the read is incomplete. The bulletin is weekly (145/26 as of Friday 11 December 2026, 147/26 as of Friday 18 December), so a page whose newest `Date:` is more than 14 days before the read is a stale copy and the read is incomplete (§6.1). The coastal page has no bulletin, so its row count is the only marker.

  A page cut anywhere before `</html>`, a changed heading, a pager row, an unreadable bulletin or a listed number missing makes the read incomplete. So does a row that does not read, a number listed twice, or a time or date that does not read; the warnings it did read are kept. When the grid closes but the page is not whole as a page (no `</html>`, a changed or missing heading, a row of another kind), the warnings in its item rows are still read and added, wherever those rows stand, and nothing is withdrawn. Only a grid that does not close, holds more than its rows, or is not the only `id="GridView1"` on the page gives no warnings.

- **Ids.** NAVAREA: `NAVAREA XIX 145/26`, key `NAVAREAXIX-145-2026`, kind `navarea`. The text's first line, when it is `NAVAREA XIX nnn/yy`, must name the row's number, or the row is not read. Coastal: authority `Kystverket`, identifier `490/2026`, key `KYSTVERKET-490-2026`, kind `coastal`.
- **Text.** The cell's text with `<br>` as a line break, markup dropped and references decoded. Coastal text is kept as `en` and `no`; positions are read from `en`, or from `no` when there is no `en`.
- **Times.** NAVAREA `Date:` (`120630 UTC dec 26`, month in lower case) is the issue time. 114/26 is dated 9 December although it is numbered before 142/26 of 2 December, so the field may be a time of last change. Coastal `Kunngjort` is UTC. Both times carry their zone. An end time comes only from `CANCEL THIS MSG <DDHHMM UTC MON>`; 144/26 writes `152200 DEC 26 UTC`, the zone after the year, and ends 2026-12-15 22:00 UTC (§5).
- **Cancels.** `CANCEL NAVAREA XIX 143/26` is read in the adapter: 145/26 cancels 143/26, 142/26 cancels 138/26, 114/26 cancels 45/26. Only cancellations of the warning's own authority are kept.
- **Geometry.** All from text, through `locateText`. The service areas are `[-45, 60, 45, 90]` for NAVAREA XIX and `[-10, 57, 35, 82]` for the coast.
  - The 15 coastal warnings are one point each.
  - 142/26 is five rigs as points, with `"5W"` named as text not read and the `500 METRE SAFETY ZONE` round each named as not drawn.
  - 144/26's area (`AREA BOUNDED BY:`, corners `A:` to `E:`) is one polygon (§5).
  - 145/26 and 114/26 give no position.
- **Licence.** Neither page states a licence or terms of use. Both sources are off until the user switches them on.

### 2.13 AMSA as read

Read on 2026-12-12 11:07 UTC and recorded in `fixtures/amsa/2026-12-12/`: 20 messages, stamped
"Maritime Safety Information current at 121107 UTC Dec 26".

- **Address.** A GET of `https://www.operations.amsa.gov.au/AMSA.Web.MSIPublication/Home` gives
  every valid message: 200 text/html, 20 510 B, 4 s. The page is a search form with "Select All
  Valid Australian MSI" checked; the adapter sends no POST.
- **Form.** Part 1 "Safety Messages", Part 2 "NAVAREA X warnings", Part 3 "Coastal warnings" with
  one heading per AUSCOAST area, `AUSCOAST coastal warning - area C:`, or `area A: nil`. Parts 4
  and 5 are tables of drilling rigs and special purpose vessels and are not read. Each part ends at
  a rule (`<hr`). Each message is `<br />` lines from `SECURITE` to `NNNN`. The end may be written longer: NAVAREA X 135/26 of 2026-12-14 ends `NNNNNNNN`, so a run of four or more `N` ends a message, and the text keeps it as written. More after the run (`NNNNX`) is not a message.
- **Completeness.** The page states no count. A read is complete when the stamp reads as a time at
  most 72 h before the read (§6.1), "Select All" is checked, Parts 1, 2 and 3 are there in that
  order and each ends at its rule, each holds only whole messages, Part 2 holds at least one (the
  weekly in-force list, NAVAREA X 133/26, is always in force), and Part 3 names areas A to H in
  order, each `nil` with no message or not `nil` with at least one. A message with markup in it, an
  identifier that does not read, one in another series' part, and a key listed twice with two texts
  make the read incomplete. A part whose heading is not there makes it incomplete too, and the
  messages of the other parts are still read. A message listed again word for word is one warning in
  each area it is under: on 2026-12-17 AUSCOAST WARNING 392/26 was under areas G and H, and its area
  reads `AUSCOAST area G, AUSCOAST area H`. A Part 1 with no message is read as no safety message:
  on 2026-12-17 the page wrote it as its heading and the rule after it,
  `<p>Part 1. Safety Messages:</p>` then `<hr/>`.
- **One source.** The three parts come in one answer under one stamp and cannot fail apart, so
  the source is one, `amsa`.
- **Identity.** The third line: `NAVAREA X 129/26` has the key `NAVAREAX-129-2026`,
  `AUSCOAST WARNING 389/26` `AUSCOASTWARNING-389-2026`, `SEA SAFETY MESSAGE 038/26`
  `SEASAFETYMESSAGE-38-2026`. AUSCOAST numbers are one series across the areas. Kinds: `navarea`,
  `coastal`, and `other` for safety messages (a ghost net at a position on 2026-12-12). Area:
  `NAVAREA X`, `AUSCOAST area C`, `Safety Messages`. Link: the page; messages have no anchors.
- **Times** are UTC. Issue: `FM JRCC AUSTRALIA 270633Z NOV 26` (also `FM RCC AUSTRALIA`). End:
  `CANCEL THIS MSG 140030 UTC DEC 2026` through §5. `HAZARDOUS WINDOW 150200Z TO 150800Z DEC 2026`
  and `UNTIL 01 APR 27` are not read (§5, Not read).
- **Cancellations.** `CANCEL NAVAREA X nnn/yy`, `CANCEL AUSCOAST [WARNING] nnn/yy`, with several
  numbers; none was on the page of 2026-12-12. The weekly in-force list is not used to cancel.
- **Geometry** is read from the text (§5); a grave accent is read as a minute mark
  (`12-24.93` S`). Service area `[60, -70, 175, 0]`: AMSA's space debris areas reach past NAVAREA X, as NAVAREA X 135/26 of 2026-12-14 does to 70°55'E (Cocos Keeling Islands to Île Saint-Paul). A position read in the wrong hemisphere still falls outside. On 2026-12-12, of 20, 17 are located. Unlocated: 126, 133
(no position) and 390 (named places). Five AUSCOAST warnings in the box form
`BOUNDED BY 39-36.00 S TO 41-00.00 S AND 146-36.00 E TO 146-57.00 E` are rectangles. AUSCOAST
372/26, "5NM EITHER SIDE OF CENTRE LINE" with 9 positions, is a line whose reason names the width
not drawn. The clearance asked round a site (`1.0NM CLEARANCE REQUESTED`) is named as not drawn. On 2026-12-14 (`fixtures/amsa/2026-12-14/`), 21 messages; 135/26 and 136/26 are polygons west of 90°E.
- **Licence.** Not read: `https://www.amsa.gov.au/copyright` answered HTTP 403 (CloudFront) to an
  automated GET on 2026-12-12 11:08 UTC. The source is off until the user switches it on.

### 2.14 UKHO radio navigational warnings as read

Read on 2026-12-12 11:08 UTC and recorded in `fixtures/ukho-rnw/2026-12-12/`: 75 832 bytes, 20 warnings, 5 NAVAREA I and 15 WZ. One GET, about 1 s.

- **Form.** One table, newest first. Each warning is two rows:
  - a summary row of class `N` (NAVAREA I) or `U` (UK coastal), with `Id_<i>`, `Reference_<i>`, the date-time group and one line of description;
  - a details row `collapse_<i>`, with the type (`NAVAREA 1`, `UK Coastal`), the reference, the date-time group and the text in a `<pre>`, its line breaks written `&#xA;`.

  The "NAVAREA 1" and "UK Coastal" tabs filter this table in the browser (`/js/Custom/RadioNavigationalWarnings.js`). The page offers no download and no other view.

- **Completeness.** The page states "The following NAVAREA 1 and UK Coastal Warnings (WZs) were in force at: 111534 UTC Dec 26". A read is complete when:
  - that time is a date in the calendar, at most 7 days before the read (§6.1);
  - the table body ends, and the page ends with `</html>`;
  - every pair of rows reads, numbered 0, 1, 2 … in order, with summary and details agreeing on reference and type;
  - no key is listed twice;
  - every number of the newest NAVAREA I in-force bulletin on the page is on the page, or cancelled by a warning on it.

  On 2026-12-12, NAVAREA I 260/26 lists `2026 SERIES: 61, 247, 248, 259, 260`, and all five are on the page. 61/26, issued on 23 March, is the last row, so a table cut short by rows loses it. The WZ series has no bulletin on the page, so its completeness rests on the table and the page's time (§13). A bulletin with a `YYYY SERIES:` list that has no full stop after it does not read, since its numbers may be cut short, and the read is incomplete. A gap in the row numbers makes the read incomplete; the rows after the gap are still read. So does a row that is no part of a warning, or a summary without its details row: it is one item not read, and the pairs after it are still read. A table body that does not end gives no warnings, and so does a second body of the table, closed or not. A page that ends without `</table>` or `</html>` after a body that does end is incomplete, and its warnings are still read and added.

- **Identifiers.** `NAVAREA I 260/26` has the key `NAVAREAI-260-2026` and kind `navarea`. `WZ 802/26` has `WZ-802-2026` and kind `coastal`. The area is the details' type. The link is the page.
- **Times.** The issue time is the details' `111409 UTC Dec 26`, which is UTC and carries its year. The page gives no end time. A cancel time in the text is read as §5 says; there was none on 2026-12-12.
- **Cancels.** `CANCEL WZ 689/26` and `CANCEL NAVAREA I 258/26`, with several numbers parted by `,`, `AND` or `&`; a warning never cancels itself. This is not the `NAV WARN` form of §5, so the adapter reads it.
- **Geometry.** Read from the text by §5, with the service area `[-36, 47, 33, 72]`. 19 of 20 are located; the bulletin 260/26 gives no position. 259/26, a list of rigs, gives 41 points and names 7 pieces not read, `55N` of `51N TO 55N` first, and the `500 METRE SAFETY ZONE` round each as not drawn. 767/26 names `49/26-CP` and 762/26 names `N1`.
- **Licence.** The site links no terms of use. Its footer says "© Crown copyright 2026 UK Hydrographic Office". The About page says the UKHO "will attempt to keep this site up-to-date by adding and cancelling navigational warnings in real time, for reasons beyond its control, this may not always be possible", and that the page "is not intended to be a substitute for, or an alternative to" EGC or NAVTEX. `robots.txt` answers 404. The source is off until the user switches it on (§13).

### 2.15 HHI radio navigational warnings as read

Read on 2026-12-12 11:08 UTC and recorded in `fixtures/hhi-hr/2026-12-12/`: 67 722 bytes, 10 warnings, under the heading "Radio Navigational Warnings in force 11. 12. 2026. 15:07 LT" (local time, Europe/Zagreb). One GET, about 1 s.

- **Form.** One table: a header row (`Issue`, `RNW`), then one row per warning with:
  - its number (`455`) and year (`2026.`);
  - `Category:` (`LOCAL`, `COASTAL - NAVTEX`, and `NAVAREA - NAVTEX` on 2026-06-18);
  - `Region:` with a place (`NORTH ADRIATIC`, `- ILOVIČKA VRATA`);
  - `Charts:`;
  - `Date:` (`11. 12. 2026.`);
  - the text in `<main>` paragraphs.

  The Croatian page, `https://www.hhi.hr/e-servisi/navigacijski-radiooglasi`, listed the same 10 numbers. There is no paging, no count and no download.

- **Completeness.** The page states no count. A read is complete when:
  - the heading's date and time read, and are at most 7 days before the read (§6.1); local time is read as UTC, one or two hours late. The time moves when the list changes: it was 11. 12. 15:07 on 12 December and 22. 12. 08:35 on 22 December, and the HHI numbers more than one warning a day;
  - the table has its header row and ends, and the page ends with `</html>`;
  - every other row is a `c-table__row` that reads: number, year, category, a date in the calendar, and text;
  - no key is listed twice;
  - the table is not empty. No empty list has been seen, so an empty table is not read as no warnings (§13).

  Only a table that is missing, does not end or is not the only one gives no warnings: a second `<table class="c-table">`, closed or not, or a table inside the table, makes the read incomplete, since its rows would be left out without a reason. A changed or missing header row, or a page that does not end with `</html>` after its table, makes the read incomplete; the warnings of its rows are still read and added, and nothing is withdrawn.

  Ten rows is not a page size: the Internet Archive's copies of the English and Croatian pages from 2024-11-08 to 2026-08-15 list 4, 5, 7, 8, 9, 10, 11, 14 and 15 warnings, with warnings of the year before among them (434/2025 and 423/2025 on 2026-02-06).

- **Bulletin.** Now and then the page holds an in-force bulletin. On 2026-06-18, 179/2026 reads "RADIONAVIGATIONAL WARNINGS IN FORCE 180700 UTC JUN 26: 2026 SERIES: 091/26, 130/26, …, 178/26." When the page holds one, every warning of the newest must be on the page, or the read is incomplete. A `YYYY SERIES:` list with no full stop after it may be cut short, so the bulletin does not read and the read is incomplete. The Internet Archive's copy of 2026-06-18 (`fixtures/hhi-hr/2026-06-18/`) has all 10 of its bulletin's warnings among its 14.
- **Identifiers.** There is one series a year for every category: 444/2026 is `COASTAL - NAVTEX`, 450 and 453/2026 are `LOCAL`. The key is `HHI-455-2026`, the identifier `455/2026`, the authority `HHI`. Kind from the category: `LOCAL` is local, `COASTAL…` coastal, `NAVAREA…` navarea, anything else other. Area is the region, locality the place. The link is the page.
- **Times.** `Date:` is a local date without a time. It is read as the start of that day in UTC and is only shown, as the issue time. Times in the text (`FROM DECEMBER 09TH UNTIL 12TH 2026`, `0800 UNTIL 1700 LT (0700 UNTIL 1600 UTC)`) are not read (§5); a warning is in force while the page lists it.
- **Cancels.** Not read. The Croatian page of 2025-09-09 writes a cancellation `PONIŠTAVA SE RADIOOGLAS BROJ: 283/25`, and 179/2026 says "RADIONAVIGATIONAL WARNING 179/26 IS CANCELLED AFTER FIRST BROADCAST", which names a time that has not come. A warning leaves the store when a complete read no longer lists it.
- **Geometry.** Read from the text by §5, with `,` as the decimal mark (`44-28,10N 014-32,45E`) and the service area `[12, 39.5, 20, 46]`. 7 of 10 are located; 450, 393 and 384/2026 give no position. 455 and 453/2026 name the light-list numbers `264,6 / E3042,5` and `616,6 / E3405,5` as text not read. 436 and 437/2026 say `NAVIGATION IN RADIUS 2 MILES FROM POSITION`; `MILES` after a number is nautical miles (§5), so both are circles of 2 NM round the position named before.
- **Status.** The page says: "Information published on the web pages of Radio Navigational Warnings e-Service shall not be considered as official information for the safety of navigation!" The source's area says so.
- **Licence.** The page states no terms. Its footer says "Copyright 2026 by HHI". The pages "Copyright – Legal notices" and "Licensed use of data" (`/en/documents/…`) load their documents by script and were not read (§13). The source is off until the user switches it on.

### 2.16 SHN Argentina pages as read

Read on 2026-12-12 11:07 UTC and recorded in `fixtures/shn-navarea-vi/2026-12-12/` and `fixtures/shn-coastal/2026-12-12/`. The NAVAREA VI page (`op=8`, 27 162 B) lists 3 warnings. The coastal page (`op=9`, 46 054 B) lists 21. Each answers in under 2 s.

- **Form.** Each page gives the list twice: first in English, under "Updated on: 12/12/2026", behind an "English Version" button; then in Spanish, under "Actualizado: 12/12/2026". Each list is a `<pre>` of `<H2>` headings, `NAVAREA - 0425-2026 - 11/12/2026` or `COSTERO M - 0022-2026 - 10/12/2026`, each followed by its text and a `<br>`. The page is UTF-8, although the `Content-Type` names no charset. `/rss/rss.asp` answers HTML, not RSS, and is not used.
- **Complete when** the page ends with `</html>`; each list has its stamp, a date, and the read is no more than 2 days after the end of the stamped day, at UTC-3 (a list stamped 10/12/2026 is current until 00:00 UTC-3 on 13/12/2026); each list's `<pre>` is the first after its stamp, closes before any later stamp of the other language and holds only headed warnings, at least one; the Spanish stamp follows the English list; and both lists name the same warnings, each once. Anything else is incomplete with the reason (§6.1), and the warnings that read are still added. Only a list with no stamp that reads, or one whose `<pre>` does not close before the end of the page or before a later stamp of the other language, gives no warnings of its own, and the other list is still read. An English list also gives none when no Spanish stamp follows it: only that stamp shows the list is not the Spanish one, and a page missing its English list would otherwise give the Spanish list as English. The warnings already held then stay (§6.1). A stamp over 2 days old, or text before the first heading, does not stop a list's warnings being read. A stamp found twice, or an `<H2>` heading outside the two lists, makes the read incomplete: a warning moved out of both lists would leave two lists that agree. A warning whose English text is empty keeps its Spanish text (Text, below), and the read is incomplete. If a heading is listed twice, the first listing is kept. How the page shows an empty list is not known, so an empty list is incomplete. All four warning pages were stamped 12/12/2026 although the newest coastal warning was of 10/12, so the stamp may be the server's date (§13).
- **Identity.** NAVAREA VI: authority `NAVAREA VI`, key `NAVAREAVI-425-2026`. Coastal: authority `SHN COSTERO` with the letter as its series, key `SHNCOSTERO-M-22-2026`. The identifier is the heading without its date, `NAVAREA - 0425-2026`. Kind: `navarea` or `coastal`. Area: `NAVAREA VI` or `COSTERO M`. Locality: the text's first line that is not the area's name.
- **Text.** English as `en`, Spanish as `es`, `<br>` as a line break, CRLF as LF. The two texts are translations and can differ: the Spanish 0424 lists `1718 ... BALIZA PATAGONIA` and the English does not. Positions and end times are read from the English text only. The Spanish text is used for a warning that is in the Spanish list alone, or whose English listing has no text; that warning makes the read incomplete, keeps its Spanish text, has no end time and is unlocated with the reason that it has no English text. Its points would read, but not the distances in Spanish words that widen them (R-0234's `6 MILLAS NAUTICAS A POPA`), so it is not drawn smaller than it is.
- **Times.** The heading's date is the issue day, read as 00:00 in Argentina (UTC-3), that is 03:00 UTC. The texts state no cancel time. Windows such as `FROM DEC 04 TO DEC 24 2026` are not read (§5). The service's validity page (`op=5`) says a warning stops being broadcast when the hazard is resolved, or 42 days after it is published in the monthly Notices to Mariners, H-216.
- **Geometry** comes from the English text only, inside `[-75, -80, -10, -30]`. NAVAREA VI: 2 of 3 located; 0391 gives no position. Coastal: 17 of 21 located. Not located: P-0126, P-0113 and P-0036 give no position; P-0130 writes `38-47.52 S 062-18.28,` with no hemisphere on the longitude. P-0083's `A.38-59.17S`, a letter glued to the latitude, gives three points, and Q-0172's `35-20,680´(S)`, hemispheres in brackets, one area (§5). NAVAREA VI 0425, the ice report, gives its three iceberg areas (`A-57-00S ...`) as polygons and its sea ice limit as 27 points, with the reason naming the ice limit; `2.ICEBERGS` breaks that list. Q-0172's `5-CABLE BERTH` and R-0234's distances from the stern, bow and sides are named as not drawn.
- **Licence.** The site states no terms of use. Its footer reads "© Copyright - Todos los Derechos Reservados - Servicio de Hidrografía Naval" (§13).
- **Not read.** `op=10` (Río de la Plata, 14 entries) and `op=11` (rivers, 15 entries) are in Spanish only; `op=10` includes tide and wave forecasts that are not warnings.

### 2.17 DHN Peru NAVAREA XVI as read

Read on 2026-12-12 11:07 UTC and recorded in `fixtures/dhn-navarea-xvi/2026-12-12/` (56 298 B, 1 s), and on 2026-12-22 21:29 UTC in `fixtures/dhn-navarea-xvi/2026-12-22/`.

- **Form.** The page holds 12 "MESSAGE IN FORCE" bulletins, 680-2026 to 691-2026 on 2026-12-12 and 701-2026 to 712-2026 on 2026-12-22, one at 0500 and one at 1700 UTC each day. Each is a NAVTEX-style message in an accordion: `ZCZC`, `DATE:DEC 12 2026 TIME 0500 UTC`, `NRO:691`, `IN FORCE:2026`, `SERIE:110`, then each warning in force under `NAVAREA XVI 110/26`, then `NNNN`. After `NNNN` comes the line "The MSI was successfully created with Ref Number = 1324354", which is not read.
- **Which bulletin.** The newest by date is the list in force. It must also have the highest number of the latest year, and no two bulletins may share a date. Every bulletin's title and date must read.
- **Complete when** the newest bulletin is under 36 h old; runs from `ZCZC` to the first `NNNN` after it, with its `DATE:` line between them; has, between them, one `NRO:` equal to its title's number (as numbers: `NRO:001` is bulletin 1), one `IN FORCE:` year and one `SERIE:` list of numbers, parted by spaces or a hyphen; has only blank lines before its first warning; and gives warnings that are of that year and are exactly the SERIE numbers, each once. A second `IN FORCE:` year, an empty SERIE, or any other form is incomplete: neither has been seen yet (§13). A page that does not end with `</html>`, an old bulletin, text before the first warning, an `NRO:`, `IN FORCE:` or `SERIE:` line that is missing, repeated or does not read, or warnings that are not the SERIE numbers make the read incomplete, and the newest bulletin's warnings are still read and added. When the warnings are not known to be the SERIE numbers, a heading may not have read, and its text then stands under the warning before it: no end time or cancellation is taken from such a bulletin, and a text with a blank line in it, which parts two warnings, gives no position, so the store keeps the shapes it holds. A page with a bulletin title or message that does not end before the next `<div` opens, or a newest bulletin that does not run from `ZCZC` to `NNNN` with its date between them, gives no warnings: an entry that does not end may be the newest, and an older bulletin must not read as the list in force. An entry holds no `<div>`, so one that does not end would otherwise take the next entry's `</div>` as its own. A field outside `ZCZC` to `NNNN` is no field of the message. 103/26 was in force from 680 to 687 and 108/26 from 680 to 690; 691 dropped 108/26 after its cancel time of 120100 UTC.
- **SERIE with a hyphen.** On 2026-12-22 the eight bulletins 705 to 712-2026 say `SERIE:110-113` and give 110/26 and 113/26; 704 says `SERIE:110`, and no bulletin on the page gives 111 or 112. So the hyphen parts two numbers and is no range. Were it once a range, the warnings given would not be the two numbers named, and the read would be incomplete with every warning kept.
- **Identity.** Authority `NAVAREA XVI`, key `NAVAREAXVI-110-2026`, with the year of the heading's `/26`, the latest year ending so that is not after the year after the bulletin's date: a heading of another year than `IN FORCE:` keeps its own key (`110/25` is `NAVAREAXVI-110-2025`), so it never stands in for this year's warning, and the read is incomplete. The identifier is the heading. Kind: `navarea`. Locality: the lines between the heading and the `HIDRONAV-` chart numbers (`PERU, CALLAO PORT`).
- **Text.** English, from the heading to the next heading or `NNNN`, with `<br />` and the line break after it read as one line break.
- **Times.** There is no issue time. Cancel times write the month in Spanish (`CANCEL THIS MESSAGE 120100 UTC DIC 26`) or English (`221449 UTC JAN 27`, 113/26), read as `validUntil` (§5). Otherwise a warning ends when a bulletin stops naming it.
- **Geometry.** Positions are in degrees, minutes and seconds (`12-02-55.0S 077-09-37.5W`, `A.11-00-00S 078-08-00W`), all of them on 2026-12-12, or in degrees and minutes (`A.15-00S 117-46W`, 113/26 on 2026-12-22). `locateText` reads both (§5): 110/26 is a point, and 108/26 of bulletin 690-2026 and 113/26 are areas. The service area is `[-125, -25, -65, 5]`.
- **Licence.** No terms stated. The footer reads "MGP - DIHIDRONAV - 2026". `/portal/normas-legales` states no terms in its HTML.

### 2.18 Canadian Coast Guard NAVAREA XVII and XVIII as read

Read on 2026-12-12 at 11:10 UTC and recorded in `fixtures/ccg-navarea/2026-12-12/`: 69 warnings, 25 of NAVAREA XVII and 44 of NAVAREA XVIII.

- **Address.** `https://nis.ccg-gcc.gc.ca/public/rest/messages/en/search-navareas?page=<n>&maxHits=40`, GET, no account. The form offers 10, 20 or 40 per page; the server gives at most 50 whatever is asked (`maxHits=100` gave 50). A page is 1.1 MB and answers in 3 to 6 s. 0.93 MB of each page is the search form's option lists, so no query makes a page smaller. `onlyInForce=true`, linked from the site's topics page, lists only the 2 bulletins. The CSV and print exports are POSTs behind a reCAPTCHA and are not read. No JSON list was found; each message page (`/message/<id>`, 18 kB) holds its geometry as JSON. On 2026-12-12 between 11:23 and 11:26 UTC the host accepted no connections, after about 15 page requests in a few minutes. A read asks one page for every 40 warnings listed: 2 requests on 2026-12-12, and 3 for a list of 81 to 120. The source reads every 60 minutes by default; the settings allow every 5 minutes at the shortest.
- **Form.** Each result is shown in three views; the adapter reads the Details view: rows of six cells, holding the identifier with the link to the message and the positions the page lists, the issue time, the title, the areas, the charts, and the description with a `Cancels NAVAREA XVII 152/2026` line.
- **Completeness.** Each NAVAREA has one in-force bulletin (`NAVAREA XVII WARNINGS IN FORCE AT 111130 UTC Dec 26:`, then `<year> SERIES: n, n.` lines up to `NOTES:`), which lists itself. A read is complete only when every "Showing results" line of every page states the same total; each page starts at the row after the last one read and ends at its 40th row, or the last page at the total, so pages that each add up cannot skip a row between them; the rows add up to that total, each message and key once; each NAVAREA has exactly one bulletin, and every line of it reads; every number a bulletin lists is read, or is cancelled by a warning read; every warning read is in a bulletin, or was issued after it; and the newest item of the list is at most 14 days before the read, since both bulletins are weekly (Friday 11 and Friday 18 December 2026, §6.1). On 2026-12-12 the 69 rows were exactly the 25 + 44 numbers. The rows of a page that does not add up, whose counts differ or show that the list changed while read, are still read and added, and the read stops there, incomplete; only a page without its Details view gives no rows. A bulletin that does not read is still added as a warning, and the read is incomplete. A warning that leaves the list at its own end time, before the next bulletin, makes reads incomplete until that bulletin.
- **Identity.** `NAVAREA XVII 155/2026` has the key `NAVAREAXVII-155-2026`, authority `NAVAREA XVII`, kind `navarea`. Message pages write it `NW-NAVAREAXVII-0155-26`. The link is `/public/rest/messages/en/message/<id>`.
- **Text.** All the description holds, in page order, besides the page's own `Cancels` line: its paragraphs, what stands before and between them (`GMDSS` above the paragraph of 4 warnings, or a list), and what follows them, such as the page's `Aids:` line. English only; the French list is another 2.3 MB per read.
- **Times.** The issue time is in UTC as written. The end is a cancel time in the text (§5); there were none on 2026-12-12. Cancellations come from the `Cancels` line and from `CANCEL[S] NAVAREA …` in the text. The two can differ: `NAVAREA XVIII 93/2026` says `CANCELS NAVAREA XVIII 91/26 AND NAVAREA XVIII 92/26`, and its line names only 92.
- **Geometry.** Read from the text (§5): 62 of 69 located, 102 points, no line or area. Notations include `75-05.83N 167-59.91W` and `71 21.06N 096 53.90W`, as far north as 81-05.66N and west to 167-59.91W. Unlocated: the 2 bulletins, 4 notices of MCTS services at Iqaluit, and `NAVAREA XVIII 114/2026`. Their reason names the position the page lists beside the warning; it is not drawn because the page does not give its shape. Service area `[-180, 50, -30, 90]`.
- **Overlap.** NAVWARNs are at `/public/rest/messages/en/search` (type `LOCAL_WARNING`): 1 547, the S-124 trial's count and form (§2.9). The NAVAREA list holds none of them. 6 of 8 NAVAREA message pages sampled say `Copied from NW-A-nnnn-yy` (`NAVAREA XVIII 155/2026` from `NW-A-0420-26`, with the same three positions and its own text); all 6 are in the trial's summary. The keys differ, so each is two warnings in the store. The link is only on the message page.
- **Licence.** NIS links the Government of Canada terms and conditions (`https://www.canada.ca/en/transparency/terms.html`, dated 2025-09-05): non-commercial reproduction is allowed with due diligence on accuracy, the title, the author and a note that it is a copy of the version at its address; commercial redistribution needs written permission.

### 2.19 Japan Coast Guard as read

Read on 2026-12-12 11:21 UTC and recorded in `fixtures/jcg-navarea-xi/2026-12-12/` and
`fixtures/jcg-navtex/2026-12-12/`: 33 NAVAREA XI warnings in force and 60 NAVTEX warnings. The
Japan Coast Guard's Hydrographic and Oceanographic Department (JHOD) coordinates NAVAREA XI.

- **Lists.** The pages `navarea11_en.html` and `navtex_en.html` POST
  `YEAR=<year>&TYPE=NAVAREA11|NAVTEX&LANG=EG` to `cgi/warnings.cgi`, one year at a time, and the
  adapter does the same. The answer is `<opt>` with a `<Member>` per warning: `tana` (`260548`, the
  year's two digits and the number), `number` (`0548`), `categoly`, `title` (the text's first 60-odd
  characters) and `visual`. The largest, NAVTEX 2026, is 10.8 kB; each answer takes about 1 s.
- **In force.** A year's list holds that year's warnings still in force: the 2026 list held 0538/26
  and not 0531/26, which 0538/26 cancels. The lists of 2012 to 2025 held 16 older NAVAREA XI and 10
  older NAVTEX warnings, the oldest 0262/12 and 1721/15. The page shows 10 years and links a static
  page "Navigational warnings in force before 2016"; `warnings.cgi` answers for those years too. The
  adapter reads every year from 2012 to the year after the clock's, at least to 2027. While the last
  year read lists warnings it reads the next, up to 5 more, for a clock behind and for the new year
  in Japan (UTC+9) before UTC's. On 1 January the warnings of the year before stay in its list and
  are read. The lists of 2000 to 2011 were empty for both series; a past year's list only loses
  warnings.
- **Empty answers.** The service answers `<opt></opt>` (HTTP 200, 13 bytes) to an empty year, and
  also to `YEAR=abc`, a missing `YEAR`, an unknown `TYPE` or a `LANG` other than `EG` or `JP`. A read
  in which every year is empty is therefore incomplete. So is a read in which a year that listed
  warnings on the read before lists none, until the next read agrees. Each year that listed
  warnings is read on every read until two reads in a row find it empty, so its warnings are
  withdrawn only on an answer for that year. A year that does not answer between two empty answers
  starts its count again. A read that is stopped is not counted. That count is
  kept in memory only, so the first read after a start has nothing to compare.
- **Completeness.** A read is complete when every year's list answers 200 and reads as XML with only
  `Member` children, each with a four-digit `number` and the `tana` of its year; no `tana` is listed
  twice; the rules above hold; and every listed warning's text is held. Anything else is incomplete
  with the reason (§6.1), and whatever did read is still reported. An item that does not read leaves
  the other items of its year read. A year counts its items, read or not: a year whose items did not
  read and that then answers empty is taken as empty only when the next read agrees.
- **Texts.** The page's form POSTs `TYPE=<type>&TANA=<tana>:<tana>:...&LANG=EG` to
  `cgi/disp_warnings.cgi`. One HTML page comes back with every text asked for, in that order, each
  under `<STRONG>NO.26-0548 Date:2026/12/10 12 UTC</STRONG>` and parted by `<hr><br>`. Each line ends
  `\r\r<br>` and each text ends with a blank `\r<br>`. The adapter asks for up to 100 texts a request:
  9.3 kB for all 33 NAVAREA XI texts, 18.9 kB for the 60 NAVTEX ones. A text without that blank line,
  with other markup, or asked for and not given makes the read incomplete; a key the service does not
  hold gives a page with no `<H1>`. None of these stops the other texts: a text with other markup is
  kept with the markup left out, and asked for again on each read, which stays incomplete until it
  reads without; a text cut off is not read, as its last points may be lost; a text
  not asked for, or given twice, is passed over; a request that fails does not stop the next. A
  listed warning whose text is not held is reported, unlocated, with the list's `title` in place of
  its text, its identifier and its link; the next read asks for its text again. The text of a
  warning no longer listed is dropped only on a complete read. Lists of more than 5 000 warnings are
  incomplete, and no text is asked for. Texts are kept by `tana` and `title` between reads, so a later read
  is the 16 lists in 1.4 to 2 s. The text is kept as the page gives it: lines with their leading
  spaces, `\r` removed.
- **Identity.** Identifier: the page's heading and number, `NAVAREA XI NO.26-0548`,
  `NAVTEX NO.26-2408`. Keys `NAVAREAXI-548-2026` and `JCGNAVTEX-2408-2026`; the authority `JCG NAVTEX`
  is the adapter's, as the page writes only `NAVTEX` (§13). Kind `navarea` or `coastal`; hazard from
  `categoly`. Link: the single text page `disp_warnings.cgi?TYPE=NAVAREA11&TANA=260548&LANG=EG`, as the
  page's list links it.
- **Times.** The page says its "Date" is when the text was put on the site, rounded down to the hour,
  so `issued` is not set; NAVTEX 2408/26 has none. Texts write `141200Z DEC`. The end is read from
  `CANCEL THIS MSG 141200Z DEC` as `141200 UTC DEC` (§5): the first such time after the "Date", or,
  when there is none, after the read that first gave the text, so a later read does not move an end
  that has passed a year ahead. A text given again unchanged, under a new title or with its markup
  gone, keeps that time. After a restart the text is read again, and such an end can move a
  year later: the warning is shown longer, never ended early. The times are UTC, so ends are not read late.
- **Cancellations.** `CANCEL 0541/26, 0542/26 AND THIS MSG` and `CANCEL 1982, 1983, 2098, 2994/13`
  name warnings of the same series; a number without a year takes the next year written. The texts
  never write `NAV WARN`.
- **Geometry.** The service gives none; positions are read from the text (§5), within
  `[-180, -15, 180, 50]` for NAVAREA XI and `[118, 20, 150, 48]` for NAVTEX. The NAVAREA XI box
  takes every longitude, as NAVAREA XII's does (§2.21), since a box cannot cross 180: on 2026-12-22
  the space debris areas 0553/26 and 0554/26 ran to `145-26W` and `150-15W`, and a box that ended at
  180 left both unlocated. Located: 29 of 33 NAVAREA XI and 59 of 60 NAVTEX warnings, degrees, minutes and seconds
  (`34-41-04N 128-43-27E`) included. Unlocated: 5 whose text gives no position (4 NAVAREA XI, 1
  NAVTEX). NAVTEX 2324/26 and 2267/26 write a box by its sides
  (`AREA BETWEEN 31-47-12N 32-20-12N AND 128-45-52E 129-09-52E`, §5).

  `WITHIN 3 MILES OF` is a circle of 3 NM (§5): 2399/26, 2396/26 and 2379/26. `IN VICINITY OF LINE
JOINING` is a line (§5): 1721/15 is one line through its four positions.

- **Licence.** `https://www1.kaiho.mlit.go.jp/copyright.html`, in Japanese, set 2016-01-27 under the
  Government of Japan Standard Terms of Use 2.0. Anyone may copy, transmit, translate and adapt the
  content, commercial use included. The source must be stated (`出典：海上保安庁ホームページ（当該ページのURL）`).
  Edited content must say so apart from the source (`…を加工して作成`) and must not pass as the
  government's. Use against law or public order, or that threatens national or public safety, is
  prohibited. The attribution names the source and its page and says that positions, shapes, end times
  and cancellations read from the text are the plugin's. The pages say the warnings "may not be
  provided due to system problem" and that the site "provides information which was broadcasted for
  vessels".
- **Not read.** Local navigational warnings (`local_nw_en.html`), and the visual page's GeoJSON
  service (`/TUHO/vpage/cgi-bin/WFSFixedStrategy.cgi/?lang=en`, 5.9 kB, recent warnings only, with
  `eventStartDate` in JST and no offset).

### 2.20 USCG NAVCEN MSI as read

Read on 2026-12-12 at 11:16 UTC and recorded in `fixtures/uscg-navcen/2026-12-12/`: 1 319 notices in 29 files of 33 layers, 2.5 MB; the live read took 5.4 s.

- `https://navcen.uscg.gov/msi` is the "Local Notice to Mariners (LNM) & Light List" map viewer. Its scripts fetch `fileIndexNew.json`, which gives per layer `<layer>_` a `counter` of files and the Unix `timestamp` it was last written, then `<layer>_1.geojson` to `<layer>_<counter>.geojson`. Files past the counter stay on the server from older runs (`hazNav_2` of 2026-10-15 beside a counter of 1) and are not read. A layer with counter 0 has no file.
- The adapter reads the 33 layers whose features carry `MSI_UID`, `BEGIN_DATE` and `END_DATE`, groups `General` and `Space Operations`: bridges, hazards, marine construction, marine events, miscellaneous, MSIBs, naval activity, LAA/RNA, space operations, TESS advisories, as points, lines and polygons, and the autonomous vessel layers. Aid discrepancies and temporary changes (`disc*`, `tmpChange*`, keyed by `LNM_UID`, no dates), aid changes and proposed and advance notices of them, and buoy reports are not read; the source's area says so. A read is never complete when the index does not account for every notice layer exactly once, or names more files for one than are read; the other layers are still read, and their notices reported. An index that cannot be fetched, is not JSON, or is not a JSON object gives no notices.
- Each file is an ArcGIS query answer. One that stops at the server's limit has `"properties": {"exceededTransferLimit": true}` (`discFedAid_1` and `_2`, 1 000 features each; `_3`, 173, has none). The flag is taken at the top of the answer too, where ArcGIS JSON has it. A read is complete only when it holds every notice the index counts, each mapped once, and the index did not change while the files were read (§6.1).
- The files are rewritten layer by layer over about 75 s, near the top of the hour, at a quarter past (MSI user guide) and at other times (11:50 UTC). The index is rewritten with each layer: polled every 10 s through the run of 12:00, its Last-Modified followed the newest layer time. A read at 11:15 spanned a run and the index changed under it; that read is incomplete. A file written less than a second before the second index read is not seen.
- A file the index counts holds at least one notice, as all did on 2026-12-12 and 2026-12-22. One that holds none makes the read incomplete: taken as whole, it would withdraw every notice of its layer at once.
- A layer whose query finds nothing appears not to be rewritten. `safeZoneLine_1`, written 2026-12-09, still lists MSI 60050, which ended 2026-12-10, and `spaceOps_1` of 2026-11-25 lists MSI 57803, which ended that day. Such a notice is read with its past end and shown as expired. A notice withdrawn early while it is the last of its layer would stay listed, and in force, until the end the adapter reads for it: 24:00 UTC-12 of its `END_DATE`, or a later `To:` date in its text (MSI 60050: `END_DATE` 2026-12-10, in force to 2026-12-11 12:00 UTC).
- Identity: `MSI_UID` numbers notices across years (58 created 2024-08-01, 60091 on 2026-12-09). The key is `USCG-MSI-<MSI_UID>-<year of CREATE_DATE in UTC>`, the identifier `MSI # 58` as some texts write it, the authority `USCG`, the kind `local`. `STATUS` was `Approved` on all; another status, or no `MSI_UID` or `CREATE_DATE`, is not mapped and makes the read incomplete.
- Text: `TITLE`, a blank line, `DESCRIPTION`, verbatim but for character references: the files encode each `&` twice (`H &amp;amp; L Contracting`, 80 times), which are decoded to the character, so a link in a text (MSI 59502, `district=8&subdistrict=r,g`) reads as written. Hazard `SUB_CATEGORY`, detail `TYPE`, area `Coast Guard District <ATU>`, locality `WATERWAY_NAME`, issued `CREATE_DATE`. The link is the file the notice was read from; the service has no page per notice.
- Times are epoch milliseconds of dates: every `BEGIN_DATE` at 00:00:00 UTC; `END_DATE` at 23:59:59 UTC for 1 148 and 00:00:00 for 171, the date the text writes after `To:`. The zone is not stated, and the districts reach from American Samoa (UTC-11) to Guam (UTC+10). A start is read at 00:00 UTC+14 of its date and an end at 24:00 UTC-12. Of the field and the text's own `From:`/`To:` date (`From: 2027-1-05 To: 2027-01-25`), the earlier start and the later end are taken: 10 notices give a later end in their text (MSI 58471: `END_DATE` 2026-12-15, text `To: 2027-05-14`).
- Geometry is GeoJSON with longitude first: 755 points, each at its `DECIMAL_LONGITUDE` and `DECIMAL_LATITUDE`, 41 lines, 522 polygons and one MultiPolygon. Service area `[-180, -20, 180, 75]`: the notices reach 166.6E (District 17) and 17.9S (District 14). MSI 59003, Sector Honolulu's port zone, has longitudes to -197.02 and is unlocated: "the source's geometry could not be read". The other 1 318 are located by the source.
- Licence: the service states none. `https://navcen.uscg.gov/` and `/maritime-safety-information` answered HTTP 403 at 11:14 UTC and were not read. The `/msi` page has no footer text, and its "Official Disclaimer" concerns the LNM prefaces. The MSI user guide's disclaimer gives the refresh times and no terms. The source is off until the user switches it on.
- The `/msi` page holds a hidden notice: "NAVCEN is troubleshooting an issue affecting data displayed in the MSI application. Information may be outdated, incomplete, or unavailable." The adapter does not read the page.

### 2.21 NGA broadcast warnings as read

Read on 2026-12-15 at 07:12 UTC and recorded in `fixtures/nga-msi/2026-12-15/`: 422 warnings in
force in five lists, each stamped `IN FORCE AS OF 091440Z DEC`.

- **Address.** The MSI portal (`https://msi.nga.mil/`) and its API answered HTTP 503 with a page
  "MSI IS CURRENTLY UNDER MAINTENANCE". That page links "View latest Navigational Warnings" to
  five plain text files, `https://msi.nga.mil/apology_objects/DailyMem<IV|XII|LAN|PAC|ARC>.txt`,
  10.3 to 42.6 kB, each sent with its `content-length` and last modified 2026-12-09 16:44 UTC.
  They are NGA's daily memoranda, the form of the in-force lists it also sends by email. The
  adapter reads them; when the portal is back, the address is to be checked again (§13).
- **Sources.** One source per list, each off by default: `nga-navarea-iv` (106 warnings),
  `nga-navarea-xii` (25), `nga-hydrolant` (94), `nga-hydropac` (151), `nga-hydroarc` (46).
  NAVAREA IV and XII are the areas NGA coordinates; HYDROLANT, HYDROPAC and HYDROARC are its
  long-range warnings for the waters outside them. A box cannot cross 180, so NAVAREA XII's
  service area takes every longitude: three of its warnings lie in the western Aleutians at 174E,
  and an unlocated warning there must still meet a box there. HYDROLANT's reaches 180W too: its
  Antarctic iceberg reports run into the South Pacific (1279/26, `72-21.00S 108-36.00W`). NAVAREA
  IV's reaches 20W: the North American Ice Service's iceberg limit runs east of 35W (1190/26,
  `65-00N 028-00W`). HYDROPAC's is the whole world.
- **Form.** The stamp line, a notice on subscriptions and SOLAS, then each warning: the time it
  was sent (`091347Z DEC 26`, also `041739Z DEC 26.` and once `041659 DEC 26.` with no `Z`, read
  as UTC), or `MSGID/GENADMIN/NGA NAVSAFETY WASHINGTON DC//` and `RMKS/` for 7 older warnings,
  then its heading (`NAVAREA IV 1196/26.`, `NAVAREA IV 1157/21(26).` with NGA's subregion,
  `HYDROLANT 87/25(GEN).`) and its text. Warnings are not always parted by a blank line, so they
  are found by their headings; the text of each is kept from its first line to the next warning.
  A time sent in other spacing, with `UTC` for `Z` or with a year of four digits is read. A
  mistyped one still starts its warning, which then gives no time sent, as nothing says which digit
  is wrong: on 2026-12-22 the HYDROARC list had `1815437Z DEC 26` before 380/26
  (`fixtures/nga-msi/2026-12-22/`), and every read was incomplete and lacked 380/26 until that
  line was read so. A heading or a time on a line of its own is text of its warning when the line
  before it leaves its sentence open (`2. CANCEL`, then `HYDROPAC 3790/26.`).
- **Completeness.** A read is complete when the stamp names the list's own series, every heading
  has the line that starts it and every such line a heading after it, every heading is of the
  list's series and listed once, at least one warning is listed, the body ends with a full stop
  and a line break as every file did, and the stamp is under 36 h old. The list has no end mark:
  a body cut after a whole line is caught only by its `content-length`, which the fetch checks.
  Anything else is incomplete with the reason, and the warnings that read are still reported. The
  text of a warning ends at the next heading or start line also when that one does not fit
  (`HYDROPAC 3799 26.`, a heading with no time before it): its text goes to no other warning, as
  the position, cancellation or end in it would then move, cancel or end one still in force. A
  heading with no time before it is listed, unless the line before it has not ended. A
  stamp has no year: it is the latest such time not after the read, with a day's slack. On
  2026-12-15 every list was 5 days old, so every read was incomplete for its age.
- **Identity.** Key `NAVAREAIV-1196-2026`, `HYDROLANT-2457-2026`; the authority and the area are
  the series. Identifier `NAVAREA IV 1196/26`. Kind `navarea`. Issued: the time sent. Link: the
  list's file.
- **Times and cancellations.** `CANCEL THIS MSG 180015Z DEC 26` is the end (§5); a time without a
  year is read after the time sent. A time sent in a year before the warning's number is
  read in the number's year (`020100Z JAN 26` before 3/27 in 2027): an end without a year would else
  have passed before the warning came. In December, when the next year's numbers may begin, the year
  before is kept until the December of the number's year has passed; then no time sent is given.
  `CANCEL HYDROPAC 1586/26` and `CANCEL NAVAREA IV 1180/26 AND
1181/26` cancel by series (§5). Two lists' bulletins in force (`HYDROLANT 2457/26`) cancel by
  number too.
- **Geometry.** From the text (§5): 409 of the 422 warnings are located. 49 are located with a
  reason naming what is not drawn: 35 a berth to keep (`TWO MILE BERTH`), and NAVAREA IV 1194/26, a
  launch with circles of 11, 106, 256 and 446 miles, of which the first is drawn and the others
  are points (§5). Numbers are also written as words (`WITHIN ONE MILE OF`, NAVAREA XII 843/26),
  and HYDROLANT's Black Sea routes are lines `WITHIN THREE MILES OF TRACKLINE JOINING` their
  positions. 13 give no position:
  the five bulletins in force, the five "NGA maritime dissemination advisories" on the outage,
  HYDROLANT 2305/26 (drifting mines in the Black Sea) and the two `(GEN)` warnings.
- **Licence.** A work of the U.S. Government, not under copyright in the U.S. (17 U.S.C. § 105).
  The outage page states no terms. Each list says the warnings it holds do not relieve a master
  of receiving them through the IMO broadcast services, as the plugin's resources say too.

### 2.22 PING (France) as read

Read on 2026-12-15 at 10:26 UTC and recorded in `fixtures/ping/2026-12-15/`: 1 080 warnings in
force in 21 series, and the 7 series PING also gives in English read in English too.

- **Address.** PING's data-services page names three services for warnings: a REST API v2, S-124
  over SECOM (experimental) and WMS-vector; its WFS is listed for regulations. The REST API,
  `https://services.ping-info-nautique.fr/nw/v2/Get_NW_Messages?nameOfSeries=<series>&lang=fr`,
  gives "all current ANs in a series", and the adapter reads it, in French and, for the series
  marked so, with `lang=en`. The answers were 1.6 kB to 1.37 MB and took 0.4 to 17 s (AVINAV
  BREST); they carry no `content-length`. The GeoServer WFS that signalk-avurnav reads
  (`https://services.ping-info-nautique.fr/geoserver/nw/wfs`) gave the same warnings for 18 of
  the series, none for La Réunion, in EPSG:3857, one feature per part; it is not read.
- **Sources.** One source per series, each off by default (`PING_SERIES` in
  `src/sources/ping.ts`): NAVAREA II; AVURNAV, AVURNAV LOCAL and AVINAV for Cherbourg, Brest,
  Toulon, Fort de France, Cayenne and La Réunion; and AVIRADE for Cherbourg and Brest. A series is
  the unit PING lists in force, so each is complete or not on its own, and a user switches on the
  series for the waters sailed. Each region's box holds every position its series gave, with a
  margin: NAVAREA II reaches the Gulf of Guinea (`05-40S 012-05E`), and La Réunion's series reach
  Mayotte and Kerguelen (`49-22S 070-05E`). A read is given longer than the default (`LIMITS`), as
  AVINAV BREST took 17 s for 1.4 MB.
- **Form.** An S-124 v2.0.0 exchange set, one `Dataset` per warning, each read by the §2.9 reader
  on its own: every dataset gives its references the same ids (`Warning_Cancellation`). A
  cancellation reference may name several warnings (AVINAV CHERBOURG 130/2026 cancels 122, 48 and
  58/2026); an `In-Force` reference names the series' warnings in force and cancels none.
- **Completeness.** A read is complete when the answer is an exchange set in the S-124 2.0
  namespace, every dataset is of S-124 edition 2.0.0 in its namespace and gives one warning, every warning is of the list's
  series and listed once, and, for a series also in English, both lists read and name the same
  warnings. Anything else is incomplete with the
  reason, and the warnings that read are still reported. A list has no count and no end mark: a
  body cut short does not read as XML. A series may have no warning in force, so an empty list is
  complete, but only when the read before it was empty too: one empty answer does not withdraw
  every warning of a series. A list of datasets that do not map is not an empty list, and a read
  that fails or throws leaves no empty list behind to confirm.
- **Identity.** By series: key `NAVAREAII-437-2026`, `AVINAVBREST-132-2022`; the authority is the
  series. The agency field (`FR00` to `FR06`) is empty in 341 of the warnings, in 7 series (169
  of AVINAV BREST's 401), so a key from it would change as the field is filled in. Identifier
  `NAVAREA II 437/2026`. Kind: `navarea` for NAVAREA II, `coastal` for AVURNAV, `local` for the
  others, from the warning type.
- **Text.** French, the reference (PING's terms §8.2: the English display is partial), and English
  for the 7 series given in it. Each text is kept under the language it is tagged with: 39 texts
  of AVURNAV LOCAL CHERBOURG are tagged `eng`, some of them written in French.
- **Times and cancellations.** Issued: `publicationTime`. End: `cancellationDate`, given for all
  52 warnings of AVURNAV LOCAL TOULON. Cancellations: the references of the cancellation category,
  keyed by series (NAVAREA II 418/26 cancels 389/26).
- **Geometry.** From the source, in EPSG:4326: 1 531 shapes (1 324 points, 184 polygons, 23
  lines). 13 warnings give none, and their French text is read (§5): AVINAV BREST 399/2023,
  401/2023 and 109/2023 are located from it, the shapes labelled as parsed with their spans. The
  10 others give no position: 7 in-force bulletins and 3 notices of a light or a signal.
- **In-force bulletins.** Seven series carry one (`NAVAREA II en vigueur le 131630 UTC DEC 26 :
215/26, 257/26, ... et ce MSG`). They lag the list by days and name warnings it no longer holds
  (NAVAREA II 434/26; AVURNAV BREST 454, 461, 462 and 466/26), so they are not used to check a
  read. They are kept as warnings, unlocated.
- **Licence.** PING's terms of use §8.3: the content of its data services is under the Licence
  Ouverte 2.0 (Etalab), "free use subject to citing the sources as follows: 'PING (site link),
  date (where possible)'". The attribution names PING and its address, and each report carries
  the time it was read.

## 3. Architecture

```text
Traficom WFS ─┐
Niord ────────┤                                    ┌─► resources: regions, notes (Freeboard-SK)
Sjöfartsverket┼─► sources ─► text ─► store ─► publish ┼─► notifications.navigation.navWarnings.<id>
NAVTEX (NMEA)─┤   (adapters)  (parse)  (merge,   │    └─► plugin status, per-source coverage
NGA, others ──┘                         lifecycle)│
                                                  └─► api: REST, warnings service v1 ─► signalk-underkeel
                                                                                    └─► signalk-route-planner
```

Layers, lowest first, as in `AGENTS.md`: `foundation` (model, geometry, time, path constants),
`text` (NAVTEX and notice text), `sources` (one adapter each), `store` (identity, merge,
lifecycle, persistence), `publish` (resources, notifications, relevance), `api` (REST, the
service, status). ESLint holds the import order.

An adapter has one job: read its source and return a **read**: the warnings it saw and whether
the read was complete (§6.1). It never removes anything itself. A read is `complete` or
`incomplete` with a reason; the function that withdraws warnings takes only a `complete` read,
so the compiler refuses a withdrawal on any other (`src/store/reduce.ts`).

The store keeps each source's report of a warning apart and computes the merged warning and its
state from the reports (`src/store/project.ts`). The reducer and the projection are pure
functions of the state, the read and the time; nothing in `src/store/` reads a clock.

Adding a source is one module under `src/sources/` and one entry in `src/sources/registry.ts`.
The settings form, the polling, the store and the coverage are built from that list.

## 4. Warning model

Field names follow S-124 where S-124 has one; S-124 v2.0.0 data from the Canadian trial is the
reference for the mapping.

| Field                               | Content                                                                                                                                                           |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`                               | identity across sources: authority, series, number and year, normalised (§6.2)                                                                                    |
| `authority`                         | the issuing service as the source names it (`DANISH NAV WARN`, `NAVAREA I`, `Traficom`)                                                                           |
| `identifier`                        | the warning's identifier as the source writes it (`urn:mrn:fin:navwarn:FI05:LC:2026:657`)                                                                         |
| `kind`                              | `navarea`, `subarea`, `coastal`, `local` or `other` (S-124 `warningType`)                                                                                         |
| `hazard`, `hazardDetail`            | S-124 hazard category and detail, when the source states them                                                                                                     |
| `text`                              | the original text per language, verbatim                                                                                                                          |
| `issued`, `validFrom`, `validUntil` | times as the source states them; absent when it states none                                                                                                       |
| `cancels`                           | keys of warnings this one cancels                                                                                                                                 |
| `geometry`                          | zero or more points, lines and polygons; each with `provenance: "source" \| "parsed"` and, when parsed, the text span                                             |
| `geometry[].sourceId`               | in the merged warning, the report the shape comes from; a parsed span indexes that report's text                                                                  |
| `unlocatedReason`                   | why `geometry` is empty or lacks a shape the source gave                                                                                                          |
| `area`, `locality`                  | the area name or NAVTEX area the source files it under, and the place within it                                                                                   |
| `reports`                           | one entry per source: source id, what that source stated, first and last seen, when it first named each warning it cancels, withdrawal time, attribution, licence |
| `state`                             | `inForce`; `cancelled` by `cancellation` or because it was `withdrawn`; `expired`; with the time of the change                                                    |

Geometry is WGS 84, longitude before latitude, as GeoJSON. Times are ISO 8601 UTC.

## 5. Text parsing

The parser (`src/text/`) reads the NAVTEX and notice text of §2.2. It returns, for each position,
the span of text it read, so every coordinate can be shown beside its source.

- **Header.** `ZCZC B1B2B3B4` from a receiver: station `B1`, subject `B2`, serial `B3B4`. Subjects
  `A` (navigational warnings), `D` (search and rescue, piracy) and `L` (navigational warnings
  additional to `A`) are read; others are ignored. Not built yet: it comes with the receiver adapter
  (W6). Web text has no header: the identifier `<AUTHORITY> NAV WARN nnn/yy` and the issue time
  `DDHHMM UTC MON` are read instead. The year of a warning comes from `yy`, and so does the year of
  its issue time: the plugin's clock is not asked, so a page read while the clock is behind does not
  date a warning to the year before and end it at once. Two cases need an anchor, the page's own
  "Latest Update" time or else the clock; §2.7 has the second and the wider form of the first. A
  warning numbered in the new year can be issued late on 31 December UTC, and that group is put in
  the year before when the identifier's year would put it more than a day after the anchor. The
  "Latest Update" time is read as written, also a year under 100 and 29 February of year 0000. A
  group that is no date in the identifier's year takes the year that puts it before the anchor, with
  a day of slack. An end time without a year takes the year that puts it at or after the issue: an
  end time written as an hour before the issue is read as that time a year later, never as one that
  ends the warning at once. A year written after an end time that puts it before the issue is a
  mistyped year or a number that is not a year (`091500 UTC DEC 09 DEC`), and the end time is read
  as if it had none. That correction needs a known issue time: when the issue time cannot be read, a
  written year is kept, also one under 100 (`DEC 0050` is year 50), and only an end time without a
  year is placed after the source's date anchor: a Sjöfartsverket, UKHO or AMSA page's own time, or
  else, and for other sources, the time of the read. A written end year does not choose the year of
  a 31 December issue time either: `001/27` issued `312330 UTC DEC` and ending `021200 UTC JAN 27`,
  still listed on 31 December 2027, reads as issued that day and ending in January 2028. Read the
  other way, a genuine `400/27` issued on 31 December 2027 with its end year mistyped would end at
  once; a warning the page still lists stays in force instead (invariant 1). A time that would fall
  outside the years 0000 to 9999 is no time, since §4's ISO times cannot write it.
- **Letters and marks.** The text is read in upper case, with a no-break space as a space, an
  en dash, em dash or minus sign as a hyphen, the ordinal sign as the degree sign and a right
  quotation mark, a grave accent (AMSA's `12-24.93` S`) or an acute accent (SHN's `35-20,680´(S)`)
as the minute mark, a curly double quotation mark as the second mark (`38°19’30”N`), and the curly
  marks of Windows-1252 text read as Latin-1 (U+0092 to U+0094) as those, so sentence case (Niord) and these look-alikes read as the notations below. Each is one character for one, so a span still indexes the text as written.
- **Positions.** Degrees and decimal minutes with `.` or `,` as the decimal mark and any number
  of decimals: `55-31.1N
012-44.7E`, `55-31,1N`, `5531.1N`, `55 31.1 N`, `55°31.1'N`, optional `PSN`, the latitude and
  longitude on one line or two, or parted by a comma or a dash (Niord's `55° 57.4'N - 010° 59.5'E`).
  Longitude degrees are written with three digits or two (`21-26.26E`, §2.6); written without a
  separator, latitude has two and longitude three. Latitude before longitude, as in every example
  read on 2026-12-06. A latitude and a longitude are paired only side by side in one position
  (`src/text/pairs.ts`): in a list written longitude first (`012-44.7E 55-31.1N, 013-44.7E
56-31.1N`) no latitude takes the longitude of the next position, and of two latitudes and then two
  longitudes (`36-30N TO 37-00N, 122-00W TO 123-00W`, the sides of a box) the middle two are no
  point. A latitude that was not read before the first longitude (`55-2O.0N 020-08.0E 55-20.0N
020-25.0E`) leaves the rest of the list latitude first. A latitude without a longitude after it, a longitude without a latitude before
  it, minutes of 60 or more, and degrees over 90 or 180 are problems for that position, never a
  guess. The limits hold for the minutes as written, with any number of decimals: `59.99…` is
  under 60, and `90-00.00…1N` is over 90. A position written hemisphere first (`N55-57.4 E010-59.5`, also `N5557.4
E01059.5` with degrees and minutes together, and parted by `-`, `°`, a tab or up to three
  spaces as in a position read) is not read and is a problem
  too, so the warning names it and does not say that its text gives no position. Its decimal
  part may hold an O for a zero, and it is named to the end of its word (`E020-08.0O`), so no
  tail of it is left beside the list. A half position
  read wholly within it, such as `55-07.60 E` in `N 55-07.60 E 020-08.00`, is part of it, not a
  problem of its own. A problem that runs into it or out of it keeps its reason and is stretched
  over the rest of it: in `99-00 N 55-07.60 E20008 NM`, the latitude over 90 covers
  `E20008` too, so `20008 NM` is not read as an amount that parts the corner from its list.
- **Shape.** Positions with only separators, brackets, `AND`, `TO`, `THEN`, `THENCE`, `VIA`, `THROUGH`,
  `PSN`, a note on the position before (`(SE CORNER)`, `NE CORNER`, `WGS84`) and list numbers or letters
  (`2.`, `3)`, `(4)`, `B.`) between them are one list. `VIA` after `TO` is not (`FROM a TO b VIA c`:
  `c` lies between the two). Other words between them end the list, and never in silence: a position
  that may go on with an area or a line, in its sentence and after a separator or a word that leads
  on (`a, b, c AND BY d`, `c THENCE ALONG THE COAST TO d`), is named beside the shape
  (`src/text/list-shape.ts`), and a `BOUNDED BY` whose corners stay points is named as an area that is
  not drawn (`BOUNDED BY P1 a P2 b P3 c`, `src/text/undrawn.ts`). An area that repeats its first corner is closed
  there, and what follows is another (`a b c d a e f g e` is two areas); the Polish warnings glue the number to the
  longitude before it (`014-27.88E2.`), and a number or letter closed by a bracket may be glued
  to the latitude after it (`2)55-05.0N`, `(2)55-05.0N`, `B)55-05.0N`), and to the separator
  before it (`a;2)b`, `a,(B)b`, `a /B. b`), and the radius after it is then its item's (`a /B)
RADIUS: 5 NM, b` is `b`'s); after a comma that follows a digit it is a decimal
  (`1,5`), and after a `/` that follows one it is a date's (`12/3.`). The unit of a radius is no
  letter (`M)` of `(RADIUS OF 900 M)`). Numbers that each stand before one position number the
  corners of one list when two or more of them do, also when the first corner has none
  (`PSN: a 2. b 3. c 4. d`) or is repeated after the last without one (`1. a 2. b 3. c 4. d a`).
  One alone numbers only its own position: in `A. WITHIN 9 NM OF PSN a B. b 5 NM RADIUS` only `b`
  has its letter right before it, and `a` and `b` are two circles. Numbered or lettered single
  positions with a radius stated among them, before the first (in any wording the circle reader
  reads, as far back as it looks: `WITHIN 5 NM CENTRED ON PSN a B. b C. c`), between them, after
  the last in its sentence or
  for the next item (`A. WITHIN 9 NM OF PSN a B. b C. c 5 NM RADIUS`, `a B. b C. c D. WITHIN 5
NM OF PSN d`), are centres and points, each a shape of its own, not corners. Only a radius a
  circle may have counts: one of nothing or over 50 NM leaves them corners. A radius after the
  next item's number or letter counts only when that item's circle reader reaches it (in its
  sentence, at most 120 characters before its position): past that it is no shape's, and the
  corners keep their area (`c D) RADIUS: 5 NM,` and 121 spaces before `PSN d`). So it is when no
  position, read or not, follows that number or letter (`c D) RADIUS: 5 NM,` at the end of the
  text): the radius is that item's, which has none, and `c` takes it neither. Numbers or letters before more than one position number lists of their
  own (`1. <four corners> 2. <four corners>`, also `1. PSN <corner>`), each read with the words
  before the first: two areas are two polygons, not one ring through all their corners. A list of
  one position is a point or a circle as below, also when it is one lettered part of a longer list
  (`A. WITHIN 9 NM OF PSN a B. <corners>`). A list
  next to a piece of text that was not read as a position, with only list separators between,
  has lost a member: it makes no polygon, no line and no circle, and its other positions are points (a lone one, and the last of several, keeps the radius stated
  after it, so the next position does not take it), since
  a shape drawn from them is not the one the text states. The radius words of a position not
  read are its own, as a lone position's are: they are no heading of the lists after it
  (`A. WITHIN 9 NM OF PSN <not read>. B. b c d` leaves `b c d` points), a heading before them is
  still shared (`IN AREAS A. ...`), and one after them is the next items'
  (`A. WITHIN 9 NM OF PSN <not read> ALONG LINES B. b C. c d` makes `c d` a line). The radius stated after the last
  position of a part that is an area or a line is not the next part's either:
  `A. a b c RADIUS: 9 NM (B) d` leaves `d` a point, however far the radius stands from `c`: no
  list takes a radius written before its own number or letter, the first list as any other
  (`RADIUS: 9 NM (B) d` leaves `d` a point), while `(B) RADIUS: 9 NM d` is
  `d`'s. The rest of a coordinate next to that
  piece (`020-08.0OE` or `O20-08.00E` after a latitude whose longitude has an O for a zero), on the same line or
  the next, counts as part of it, with its degrees and minutes parted as in a position read (`-`,
  `°`, a tab or up to three spaces) and maybe a space before its hemisphere, or written together
  (`02008.0OE`) when a decimal part or a letter follows, so a bare four-digit time is not one. The look for it
  is bounded in words, not in characters, so a decimal part of any length is taken whole. Reading
  it takes time in proportion to the text, also for a long unbroken token with a problem every
  few characters, a long run of one mark inside a word, many lettered radii between two
  positions, or many positions not read before or among positions read. That whole piece is the unread position whose radius no other
  position takes. It ends before a list number or letter (`019 49.77 2. <corners>`, `020-08.00 B. <corners>`:
  a letter after a space and before `.` or `)` is the next list's, not a hemisphere; one or two
  figures before `.` or `)` and no figure are the next list's number, not minutes, so
  `020 2. <corners>` is degrees alone), so the
  next list keeps its own shape. A number whose unit wraps to the next line (`9\nNM RADIUS`) is an
  amount, as the radius grammar reads it, not unread text, before a position as after it
  (`DEPTH 9\nM PSN a`); thousands parted by a line break
  (`2\n500 M`) are not one amount, nor are three figures after a number of one or two on the
  line before an amount of their own (`2\n005 NM RADIUS PSN a` is a point), whatever ends the
  line (`\n`, `\r`, `\r\n`). The amount and unit of each wording the radius grammar reads
  (`WITHIN 05NM OF`, `RADIUS OF 9\nM`, `05 NM RADIUS`, `1500.5 M AROUND`) are an amount, not
  unread text: the circle and the look for unread text read one grammar
  (`src/text/radius.ts`). Outside such a wording `05` may be a damaged coordinate and is
  looked at as one. A unit is the whole word: `RADIUS: 5 NMETRES` is no radius, also when the
  look for a radius, the circle's or the list's, ends inside it. Of two numbered lists, the lost member belongs to the one
  whose number or letter stands last before it, and the other keeps its shape. One numbered or
  lettered position alone is a list of its own: a lost member before its number or letter is not
  its member (`A. <position written hemisphere first> B. b 9 NM RADIUS` is B's circle, also with
  position words after the letter, `B. POSITION PSN b`), and one
  after it is. A lost member
  after a number or letter that starts no list read (`A. <four corners written hemisphere
first> B. <four corners>`) belongs to a list with no position read and breaks no other. Numbered corners that
  lost a member before the first one read, and end with an unnumbered position, are one list: the
  lost member may be the corner that position repeats, so the list is broken and all its corners
  are points. Text next to a position or a problem that no pattern names is a problem too
  (`src/text/residue.ts`): the words near them are read from each side, and list words and list
  numbers are passed. A word with a digit that is not an amount
  with its unit (`9 NM`, `2 500 M`, `121200 UTC DEC 26`, a year on the line after its day and
  month, `12 DEC\n2026`, read from either side), a count after a word on its line,
  maybe with an abbreviation's stop (`BUOY NO 15`, `BUOY NO. 15`, `NR 7321`, also after a
  separator or a bracket, `BUOY;NO. 15`, `(NO. 15)`; after the position
  too, `PSN a NO. 15`, when nothing that may be part of a position follows it), a name (`BR-42`,
  `D371`, `D33B`, `ICEBERG1`, or a field's or platform's name ending in letters after a hyphen other than a hemisphere
  or an O, `P18-A`, `K17-FA-1`, `49/23-D`, `49/10A-GROVE`), a ship's number of nine figures
  (`FCS/995031119`), the days before a month (`24 THRU 31 DEC`), a date by year, month and day
  (`2026-12-21+22+23`), a size of two sides (`28X25NM`), a count of persons, buoys or the like (`4
PERSONS`), the number of a paragraph first on its line and before a word (`2.2.3. WAITING AREA`, `2-
MAINTAIN`, `2.ICEBERGS`), which ends the look as prose does, or whole degrees as a limit named on its line
  (`EAST OF 5W`, `NORTH OF 65N`, `51N TO 55N`, the side's direction on the degrees' axis) is not
  unread text. Any other is, as are one or two letters where a list goes on (`X` where a hemisphere
  was, `Z7` after degrees). A word of prose ends the look. A list
  number counts only after the one or two before it, so `56.` of `56. 00.548N` is no number.
  Nothing is asked of the notation, so a corner damaged in a way no pattern names still breaks
  its list; a fuzzing run of 150 000 lists with one corner damaged by one or two edits left no
  smaller area or line and no member lost without a reason. Finding
  these pieces takes time in proportion to the text. One position is a point. Two or more after `BETWEEN`, `ALONG`, `CABLE`, `PIPELINE`, `LINE JOINING`, `TRACKLINE JOINING`, `CHANNEL WIDTH` or `TRACK WIDTH` are a line; `CABLES`
  after a number is a distance (`WITHIN 5 CABLES`), not a cable, unless the number is the cable's
  own after `NO`, `NR` or `NUMBER` (`NO. 2 CABLE`). `ALONG THE SHORE` or `ALONG THE COAST` is none. `BETWEEN` counts right before the first
  position, or before a word that says positions follow (`BETWEEN THE FOLLOWING POSITIONS:`); before
  a time, a date or two places it says nothing of the list (`BETWEEN 0800 AND 1200 UTC`; `PASSAGE
BETWEEN GONAR POINT AND MAMAN ISLAND, TWO LIGHTED BUOYS`, HHI 423/26, two points).
  Three or more after `AREA`, `BOUNDED BY`, `BOUND BY`, `DELIMITED BY`, `ENCLOSED BY` or `WITHIN` are
  a polygon, closed if the text does not repeat the first corner. `WITHIN` before a distance is a
  radius, not an area word (`WITHIN 5 NM OF a, b, c` is three points). `LINES JOINING` or
  `CONNECTING` right after `BOUNDED BY`, its like, `FORMED BY` or `WITHIN` is the edge of that area, not a
  line. Of an area word and a line word before one list, the nearer counts
  (`src/text/heading.ts`).
  When a list's first item is one position, its words, from its number or letter on, or from
  its radius wording and the words that lead into it (`AREA WITH`, `WITH A`, `APPROX.`) when it
  has none, are that position's and do not make the items after it an area or a line: `ALONG
LINES A. WITHIN 9 NM OF PSN a B. b c d` is a circle and a line, and with no heading before
  `A.`, `b c d` are points. The radius wording is the position's whether a circle takes it or
  not (`WITHIN 51.5 NM`, a position whose list lost a member). A stop before a digit is a
  decimal point, not a list number's (`51.5`).
  A radius in the position's sentence, `WITHIN n NM OF`, `RADIUS OF n NM`, `RADIUS n NM`,
  `RADIUS: n NM`, `WITHIN n CABLES`, `n CABLES AROUND`, `n NM RADIUS`, each maybe with `ABOUT`,
  `APPROX.` or `A DISTANCE OF` before the amount (`WITHIN ABOUT 0.7 MILES OF`), and a distance of a
  position, `n MILES OF a`, with the position straight after `OF` (NGA NAVAREA IV 1194/26, `IN
AREAS WITHIN: A. 11 MILES OF a B. 106 MILES OF b`), makes one position a circle
  of 36 sides, stored as a polygon; a radius over 50 NM is not used, and its wording is named in
  the reason as a radius not drawn (`WITHIN 106 MILES`, `106 MILES OF`). The number has up to five
  digits, with decimals, or a space before its thousands (`2 500 M`), or a whole number written in
  words, `ONE` to `NINETY NINE` (`WITHIN ONE MILE OF`, NGA NAVAREA XII 843/26; `TWENTY FIVE`,
  `TWENTY-FIVE`), also in the distances §5 names as not drawn (`TWO MILE BERTH`). The last words of
  a longer number are no radius (`ONE HUNDRED TEN MILES`, `ONE POINT FIVE MILES`): the wording is
  named. The parser looks for it only near the position, after it first,
  so a radius farther away in a long sentence is not read and the position stays a point. A
  sentence ends at a full stop that is not a decimal point (one between two digits) and does not
  end `POS.`, `PSN.` or `APPROX.`, not at a line break. A number is read whole, so `1000.5 NM AROUND` is not a radius of 5 NM, and
  a number whose first digits lie before the stretch searched is not read (`150000 M` is not
  `50000 M`), nor the end of a number written with spaces or a tab in it (`1  005 NM RADIUS`),
  wherever the look for a radius starts, nor an amount with a sign before it (`-5 NM RADIUS`,
  `+5 CABLES AROUND`), nor a fraction's denominator (`1/5 NM RADIUS`, `1 / 5 NM`, `1⁄5 NM`); a dash and a space before it are a separator (`a - 5 NM RADIUS`).
  One radius stated for several centres is a circle around each (`src/text/shared.ts`): where the
  first number or letter of the list stands between the radius and the first position (`IN AREAS
WITHIN 15 MILES OF: A. a B. b`, HYDROPAC 3734/26), or words that name several do (`OF THE FOLLOWING
POSITIONS: a, b`, `OF EACH OF`). Each circle spans the text from the radius to its own centre. A
  radius over 50 NM, a list that lost a member or goes on with an item whose position is not beside
  its letter, numbers of two levels, and another radius in the list leave points and the radius
  named; so does `WITHIN 5 NM OF a AND b`, which may mean the water between the two as well. The positions
  after such a radius are centres, also after `AREA` (`AREA WITHIN 2 NM OF a, b AND c` is three
  points). A radius
  that a position took is not taken again by the next one, and a radius followed straight away by
  a centre (`RADIUS OF 2 NM FROM CENTRE PSN`, `2 NM RADIUS CENTRED ON`) belongs to the position
  after it in the same sentence. So does a radius with nothing but `OF PSN`, `FROM POS.`, `FROM APPROX.` or the
  like between it and the next position, so in `WITHIN 9 NM OF PSN a AND WITHIN 5 NM OF PSN b`
  each position keeps its own. A radius in a clause after `AND` with a comma or a position word
  before the next position (`... AND AREA WITH RADIUS: 5 NM, PSN b`, `... AND RADIUS 5 NM PSN b`,
  also `, PSN APPROX. b`, and any position word with a stop or a colon, `POSN: b`) is that
  position's too, and so is one after the next item's number or
  letter with words between, no number among them and no sentence end, so `APPROX.` may stand
  there (`B. AREA WITH RADIUS: 5 NM, PSN b`, `(B) AREA WITH APPROX. RADIUS: 5 NM, PSN b`); without
  `AND` (`PSN a, RADIUS 2 NM, PSN b`) it stays with the one before, unless the next item's number
  or letter stands before it (`a (B) RADIUS 3 NM PSN b`). `POSITION.` introduces a position as
  `POS.` does: its stop ends no sentence. A radius stated after a position and before
  the next position's own is the first position's (`PSN a RADIUS 2 NM AND WITHIN 5 NM OF PSN b`). A position that is not read (written hemisphere first, or half a
  position) keeps the radius these rules give it, before or after it, so no other position takes
  it: `WITHIN 9 NM OF PSN a AND WITHIN 5 NM OF PSN N56-00.0 E021-00.0` leaves `a` 9 NM. It
  bounds no search for an area word, so a list that lost its first corner is still an area, and
  so is a list after it (`IN AREAS A. WITHIN 9 NM OF PSN N56-00.0 E021-00.0 B. <four corners>`). `CENTERED` without a radius and `A SAFETY DISTANCE OF n NM` stay
  points; a distance to keep clear (`10 MN BERTH REQUESTED`, `500 METRE SAFETY ZONE`) is not drawn
  and is named in the reason, as other extents the shapes do not show are. Any other list of positions is a set of points.
- **Forms of the sources surveyed on 2026-12-12**, each from a recorded text:
  - degrees, minutes and seconds with hyphens, `12-02-55.0S 077-09-37.5W`, also lettered
    (`A.11-00-00S 078-08-00W`), or with a degree sign and a minute mark, maybe a second mark,
    `46°10’04.66N – 001°14’06.62W` (PING AVINAV BREST 359/2023, read 2026-12-17); seconds of 60
    or more are a problem;
  - a box written by its sides, `AREA BOUNDED BY 39-36.00 S TO 41-00.00 S AND 146-36.00 E TO
146-57.00 E` or `AREA BETWEEN 31-47-12N 32-20-12N AND 128-45-52E 129-09-52E` (JCG NAVTEX 2267/26),
    the two sides of an axis parted by `TO`, `AND`, `-`, `,` or a space, is a rectangle spanning the
    phrase (`src/text/box.ts`); sides that are not two latitudes and then two longitudes, equal
    sides, boxes over 180° of longitude and sides with neither `BOUNDED BY` nor `BETWEEN` before
    them are not read;
  - list letters with a colon (`A: 73-01.32N 030-54.14E`), alone on a line before their
    positions, with a hyphen (`A-57-00S`) or glued with a stop (`A.38-59.17S`), and hemispheres in
    brackets (`35-20,680´(S)`);
  - `MN` (Spanish) and `MILES` after a number are nautical miles; a bare `MN` is not a unit.
    `RADIUS 2 MILES FROM POSITION` takes the position before it, unless a list number or letter
    stands between them;
  - end times with the zone before the month, after the year or missing (`122059Z JAN 27`,
    `072200 UTC JAN27`, `152200 DEC 26 UTC`, `282059 JAN 27`), with Spanish months (`ENE`, `ABR`,
    `AGO`, `SET`, `DIC`). A time with no zone is read at UTC-12, the latest it can mean, so it
    never ends a warning early. Its year is chosen with the zone applied: issued at 00:00 UTC on
    29 January 2027, `282059 JAN 27` ends at 08:59 UTC that day, not a year later.
- **Extents not drawn.** A wording that states more than the shapes draw is named in the reason
  also when shapes are drawn (`src/text/extent.ts`): a width either side of a line
  (`5NM EITHER SIDE OF CENTRE LINE`, `TRACK WIDTH: 1 NM`), the sea on one side of a line
  (`TO NORTHERN OF LINE`, drawn as the line; `SEA ICE LIMIT`, `ICEBERG LIMIT`), water that goes
  out from a position (`EXTENDING SOUTH FOR 5 MILES FROM a`), a coast that closes an area
  (`AND COASTLINE`), an area given by two positions only, a radius no circle took, and a
  distance to keep clear (`10 MN RECEIPT REQUESTED`, `500 METRE SAFETY ZONE`, `SAFETY ZONE 500
METRES`, `KEEP 5 NM CLEAR`). A radius is named also in an amount or a unit no circle is read from
  (`WITHIN 500 YARDS OF`, `HALF A MILE`, `.5 NM`, `2 1/2 NM`, `ONE HUNDRED METERS`), and so is a
  circle given by its diameter (`DIAMETER OF 5 NM CENTRED ON`). So the chart never shows less than
  the warning covers without saying so.
- **Cancellations.** `CANCEL NAV WARN nnn/yy`, also with an authority (`CANCEL LITHUANIAN NAV
WARN 074(T)/26`) and with several numbers; a warning never cancels itself. A date-time group after
  `CANCEL THIS MSG`, `CANCEL THIS MESSAGE`, `CANCEL MESSAGE`, `CANCEL ... ON` or `CANCEL` sets
  `validUntil`. Of several, the latest counts, and a time not in the calendar is not used, so a
  misread never ends a warning early. A cancellation of the warning itself without a time sets
  nothing: the warning ends as any warning does (§6.3). `readSeriesCancellations`
  reads a series' own lists (`CANCEL NAVAREA III 0122/22 AND THIS PARAGRAPH`, `CANCEL WZ 689/26`,
  `CANCEL NAVAREA I 258/26`, numbers parted by `,`, `AND`, `&` or `, AND`). `CANCELLED` is no cancel word:
  HHI's "IS CANCELLED AFTER FIRST BROADCAST" names a time that has not come.
- **Cancellations that do not take effect when read.** Every reader of cancel wording in text
  (`readCancelledWarnings`, `readSeriesCancellations`, and the readers of AMSA, the CCG NAVAREA
  pages, IHM, Kystverket, JCG and UKHO) takes a cancellation of other warnings only when
  `cancelsNow` says it takes effect when the message is read, for the whole of each warning. It does
  not in these cases:
  - `WILL`, `SHALL`, `SHOULD`, `COULD`, `MAY`, `NOT`, `NOT YET`, `CANNOT`, `NEVER` or `TO` comes just
    before the cancel word (`WILL CANCEL`, `DO NOT CANCEL`; `24 MAY CANCEL` is a month);
  - a time follows the warnings it names: `AT`, `ON`, `FROM`, `AFTER`, `BY`, `BEFORE`, `UNTIL`, `IN`,
    `WITHIN`, `WEF`, `W.E.F.`, `EFFECTIVE`, `EFFECTIVE FROM` or `WITH EFFECT FROM` and a figure within
    two words (`AT 121200 UTC`, `ON 12 DEC`, `BY 010000 UTC JAN 27`), a time of four to six figures
    with `UTC` or `Z` (`121200 UTC`), or a day and a month (`01 JAN 2027`);
  - a condition follows them: `WHEN`, `ONCE`, `UPON`, `IF`, `UNLESS`, `ON` or `AFTER` and a word (`ON
COMPLETION OF WORKS`);
  - a part of the warning follows them: `PARA 2`, `(PARA B)`, `PART 2`, `ITEM 3`, `ONLY`. A part that
    ends at a time does not end the warning either (`CANCEL 230000 UTC DEC 26 PARA 1`). `AND THIS
PARAGRAPH` (IHM) is no part of the warnings before it.

  Only white space, commas, a colon, a hyphen and an opening bracket may come between: a time after a
  full stop belongs to the next sentence, so
  `CANCEL NAV WARN 516/26. ON 12 DEC SURVEY OPERATIONS RESUME.` cancels 516/26. A cancellation not
  taken changes nothing: the warnings it names end as any warning does (§6.3), never early.
  Cancellations a source gives apart from the text, the `Cancels` line of a CCG NAVAREA page and
  an S-124 dataset's references, are taken as given.

- **Failure.** A warning whose positions cannot be read keeps its text and area and is unlocated
  (invariant 4) with the reason: "the text gives no position", or the first piece of text not
  read and why. A text in which nothing is read, and that writes a position in another notation
  (`55-31.1 NORTH 012-44.7 EAST`, `55.5167N 012.7450E`, `40 DEGREES 21 MINUTES NORTH`), is said to have
  a position in a notation that is not read; whole degrees are limits, not a position (`10ºS AND
131ºW`). A shape with a position outside the source's service area is not used and is
  named in the reason. A warning with some shapes read and some text not read keeps the shapes
  and says what was not read. The status counts unlocated warnings per source.
- **Not read.** Start times and time windows in the text (`08-09 DEC 09:00-11:00 UTC`); the
  warning is in force from the time it is listed.

The grammar is grown from recorded pages and receiver logs. Each message the parser mishandles
becomes a fixture before the fix.

## 6. Merge and lifecycle

### 6.1 Complete reads

A source is read one of two ways:

- **In-force list** (Traficom WFS, Niord, Sjöfartsverket, Portugal, NGA's daily memoranda, §2.21,
  PING's series, §2.22): a
  complete read is the full list. A warning absent from a complete read is withdrawn by that
  source. A read is complete only when the HTTP status is 200, the body parses, and the source's
  own completeness marker holds: `numberMatched` equals the features read for WFS, each once; for the
  Sjöfartsverket page, its "Latest Update" stamp and every area heading are found. The stamp is
  a date and a time to the minute, maybe with seconds, that ends at its tag or line end, and it
  must read as a time, seconds included: more after its minutes (`20:180`, `20:18xyz`), seconds
  over 59 (`20:18:99`) or a day the calendar has not (`2026-02-30`) is no stamp. The read is then incomplete, and the clock is the warnings' date
  anchor.
- **Message stream** (NAVTEX receiver): there is no list. A warning ends by a cancellation, its
  `validUntil`, or after it has not been received for a hold time (§13), and is shown as
  "not heard since" before that.

A timeout, an error status, a parse error or a missing completeness marker makes the read
incomplete: its new warnings are added, nothing is withdrawn (invariant 1). So does an item the
adapter cannot map to a warning, since the warning it stood for cannot be told from an absent
one, and so does an adapter that throws.

A complete read that lists no warning, of a source that lists warnings the store holds, is taken
as incomplete (`emptyUnconfirmed`) until the next read is an empty list too. A service that
answers with an empty list while it rebuilds its index, or a status value renamed so that a
query matches nothing, would otherwise withdraw every warning the source gave while the source
shows as current. The store applies this to every source (`reduce.ts`); a source with nothing
listed takes an empty list at once, and PING's series wait for a second empty list in any case
(§2.22). A source with no warnings in force is therefore `failing` for one interval after its
last warning ends, and says why. The two empty lists must be read in one run: a held empty list
saved in `warnings.json` is loaded as a missing completeness marker, since a read after it may
not have reached the file.

A page that states the time it is as of is no complete list when that time is older than its
source allows: 7 days for the Sjöfartsverket, UKHO and HHI pages, whose time moves when a warning
is added or ends, and 72 h for AMSA's, which is written again within hours (NGA's daily memoranda:
36 h, §2.21). Such a page is a copy a cache kept, or one its service no longer updates; the read
is incomplete and names the page's time.

Canada's NAVAREA XVII and XVIII list and Kystverket's NAVAREA XIX page state no such time, but each
service issues a bulletin of the warnings in force every week. A list there is as new as its newest
item, bulletin or warning, and is incomplete when that is more than 14 days before the read: one
bulletin may be missed, as over a holiday, and a current list with a late bulletin and a newer
warning stays complete.

An incomplete read takes no shape away either. It can show a warning in part: a Traficom read in
which one layer failed has only the shapes of the layers that answered. From an incomplete read,
a report that the source still lists is not replaced by one with fewer shapes. It stays whole,
text and shapes together, until a read gives no fewer shapes or a complete read replaces it. A
cancellation that the part names still applies.

### 6.2 Identity

`key` is the authority, series, number and year, upper case, with spaces and leading zeros removed,
joined as `AUTHORITY[-SERIES]-NUMBER-YEAR` in the characters `A-Z`, `0-9` and `-`
(`TRAFICOM-LC-657-2026`), so it is usable as a Signal K path segment. The same warning reported by
two sources (a Danish warning in Niord and on the Sjöfartsverket page) has one key and two reports.
The geometry with `provenance: "source"` wins over parsed geometry; both are kept. The merged
warning's shapes all come from one report, which each shape names. Niord's `NW-473-26` is `DANISH
NAV WARN 473/26` (§2.8). Where two sources name one warning differently (Traficom's identifiers
against `FINNISH NAV WARN nnn/yy`), the mapping is a table in the adapter, built from recorded reads
(§13).

### 6.3 State

A warning is `cancelled` by its authority's cancellation from any source, `expired` after
`validUntil`, and withdrawn when every source that reported it has withdrawn it. Where sources
state different end times the latest counts, and a source that still lists the warning and
states no end time leaves it open: the end time one source gave does not expire a warning that
another lists without one. An end time a report states that is not after the time the report
says the warning was issued, or the time it starts, is misread, often its year (`DEC 25` in a
warning issued in 2026). While a source lists the warning, that report counts as stating no end,
so it leaves the warning open, which shows no end time; the report keeps the time as read. Once no
source lists the warning, the end times its reports state count as given, and it ends and leaves
the store as any warning does (retention, below). Until it leaves, the warnings it cancels are
cancelled when they arrive, as for any warning the store holds (the second way below). A warning
cancels only warnings of its own
authority. A cancellation applies whichever of the two warnings is read first, in one of two
ways.

- **The cancelled warning is in the store.** The first read that brings a warning naming it
  cancels it, as of that read, and of several warnings in that read the one with the lower key
  is named. It keeps that cancellation, also after the cancelling warning has left the store: a
  later read of another warning that names it changes neither the warning named nor the time.
- **The cancelled warning arrives in the store.** It is cancelled when a warning the store holds
  names it. Each report keeps the time of the read in which it first named each warning it
  cancels, and that is the time of the cancellation, so no cancellation is dated before the
  store knew of it. Of several reports that name the warning, the one with the earliest such
  time is named, and of two with the same time the one with the lower key. The store compares
  those times as the plugin's clock gave them, as it does for first seen, last seen, withdrawal
  and retention, so after the clock is set back the later of two such reports can be the one
  named. The warning is cancelled either way.

The second way holds for as long as the cancelling warning is in the store, also for a cancelled
warning that left the store and is listed again; nothing is stored for it beside the reports.

Cancelled, expired and withdrawn warnings stay in the store for 24 h for the panel and the
service's history, counted from the time of the state it is in when the store checks: its
cancellation, its end time or its withdrawal. Then it goes; one that a source still lists stays
as long as it is listed. A
withdrawn warning that a later read lists again is in force again, unless it is cancelled: a
cancellation comes before every other state.

### 6.4 Persistence

The store is written to `warnings.json` in the plugin's data directory by write-then-rename, flushed
to the disk before the rename, and read at start, so a restart away from the network keeps what was
known, with each report's last-seen time. A change of what is known (a warning, its text, shapes,
times, cancellation or withdrawal, or whether and how a source fails) is written at once. A read
that changes only the times at which warnings were last seen and the source last read is written
within 30 minutes, with the next change or at stop: the file holds every warning, and with all
sources on, 6.9 MB on 2026-12-22, a write after each of the 66 reads an hour would put 11 GB a day
on an SD card. At a shutdown the stop ends when that write has, and fails when it failed:
signalk-server 2.38.2 waits for it before it exits, for up to 6 s, and logs the failure. Any other
stop ends at once, since the server starts the plugin again only after it, and the next start goes
on with the same store and writer; the plugin then logs a write that fails, having no status to show
it in. After a write that failed, a read that waits is written at once, or else the next one. The
file carries a version. A file that is damaged or of another version is renamed to
`warnings.json.unreadable`, the store starts empty and the plugin status says so. With one that
cannot be read the store starts empty too, and the status says so; it stays in its place until the
next save replaces it. At start each stored report takes the attribution and licence its source's
descriptor now gives (invariant 6), so a report no read updates, one the source has withdrawn, does
not keep those of the version that stored it. This holds for a disabled source too, as its
descriptor is known; only a report from a source this version does not know keeps its own.

### 6.5 Sources that are not read

Decided on 2026-12-09, after Danish warnings stayed on the chart of a boat that had only Traficom
switched on. A source is **read** when this version of the plugin knows it and its setting is on.
A source that is not read gets no reads, so nothing it reported is ever withdrawn, and a warning
of its that states no end time would stay in force for good.

- **What is shown comes from the sources that are read.** The reports of a source that is not
  read take no part in the merged warning: not in its text, geometry, end time or state. A
  warning that only such sources report is not on the chart, raises no notification and is not in
  the REST answers or the warnings service.
- **The store keeps them.** Nothing leaves the store because a source is switched off
  (invariant 1), and `warnings.json` still holds every report. When the source is switched on
  again its reports count again at once. The source's state follows its last read as for any
  source: `failing` when its last attempt failed, even when its last complete read is recent;
  otherwise `current` when its last complete read is within its stale time, as after a short time
  off, and `stale` when it is older. It is read at once when it is switched on.
- **Never silent.** The coverage names the source as `off` with the number
  of warnings it holds that are not shown as in force (`held`): in force by the reports in the
  store, still listed by this source, and not in force by the reports of the sources that are
  read: none of them reports the warning, those that did have withdrawn it, or their reports
  give an end time that has passed while this source's report gives a later one or none. Their
  absence then does not read as no warnings (invariant 2). The plugin status counts the sources
  that are off and the warnings they hold together (§7.3).
- **A cancellation stays.** A warning that was cancelled by a warning from a source since
  switched off stays cancelled: the cancellation was read from the authority's text.

The same holds for reports of a source that this version of the plugin does not know, as after a
downgrade.

## 7. Signal K output

### 7.1 Resources

Warnings in force are published as read-only resources, through providers the plugin registers for
`notes` and `regions`. The resources are made from the store on each request and kept nowhere else:
the user's own notes and regions stay with the provider that holds them, and no note or region of
the plugin's is left in the server when it stops.

- **One resource per shape.** A polygon is a region and a point is a note. A line is a note at
  each of its positions: no resource type draws a line, since a route can be activated and a
  region needs an area. A line of more than 25 positions gets 25 notes spread along it, both ends
  among them, since each note carries the warning's text. Every note stands at a position the
  source gave. Each says how many positions the line has, which one it marks, that the line is not
  drawn, and where the whole line is in the REST API. The id is `<key>-<shape number>`, followed
  by `-<position number>` for a line's notes.
- **What each carries.** A name (the authority with the series, number and year, as
  `Traficom LC 660/2026`), a description, and under `navWarning` the key, authority, identifier, kind, hazard, the text by language as the source
  wrote it, the times, the type of shape and its number of positions (and, on a line's note, the
  position it marks), the REST path of the whole warning, where the shape comes from (the source, or the span of
  text and its words), every source that reports the warning with its attribution, licence, link
  and state, and the notice that the data is not a substitute for the official broadcasts.
  `navWarning` is in a note's `properties` and in a region's `feature.properties`, each with
  `readOnly: true`. `timestamp` is the last time a source listed the warning.
- **The description** repeats the text, the times, where the position comes from, each source and
  the notice. A note's description is HTML (`mimeType: text/html`) with every character of the
  text escaped: Freeboard-SK 3.5.0 inserts a note's description as HTML, where an unescaped `<`
  could drop text. A region's description is plain text.
- **A source that is not current** is named, with its reason, in the description of every warning
  it reports. A list of resources has no place for the coverage itself, so an empty list does
  not say that the sources were read: the status, the REST API and, from W8, the panel do.
- **Not published.** A warning that is cancelled or expired has no resource. Neither has an
  unlocated warning: there is no position to put it at. It is listed in the status, the REST API
  and, from W8, the panel. A warning with a shape that could not be used says in its description
  that part of it is not on the chart.
- **List requests.** `bbox`, `position` with `distance` (a square around the position, or around
  the vessel when no position is given) and `limit` narrow the list. A shape is listed when the
  box around it meets the area asked for; with both `bbox` and `distance`, it must meet each. A
  shape that crosses 180° has a box on each side of it, each edge taken the short way round as
  for distances (`shapeBoxes`), and so it has for the `bbox` of `/v1/warnings` and in the panel,
  where the box has west > east.
  A line's notes are listed together, and `limit` counts shapes, not notes. `href` and
  `group` match nothing, since no warning resource has either. A parameter that cannot be read,
  or that the plugin does not know, does not narrow the list.
- **Writes are refused.** `PUT` and `DELETE` on a warning's resource are rejected. A read of any
  other id is rejected as not found, so the server sends the user's own resources to the provider
  that holds them. When no other provider for the type is running, the server sends a new note or
  region to this one, which refuses it.
- **Nothing is sent as a value.** The warnings are only served through the Resources API; no delta
  at `resources.<type>.<id>` is sent. The server keeps every value it is sent in its data tree,
  including `null`, and a server that restores its values after a restart (`restoreOwnData` in the
  server build on this host, 2.38.0) keeps them across restarts: on 2026-12-12 the Data Browser held
  1 680 `resources.notes` and `resources.regions` paths from this plugin, 1 671 of them `null`, from
  earlier runs announcing and withdrawing warnings. A client reads the resources when it asks for
  them: Freeboard-SK reads the notes when the map moves, and the plugin's own map extension reads
  the regions it shows. At its first start in a server process the plugin removes every value the
  server holds from it (`deltaCache.removeSource("signalk-navwarnings")`, which also tells the Admin
  UI to drop them), so what earlier runs left is gone.
- **A server that does not take the providers** is named in the plugin status: the warnings are
  then in the status and the REST API but not on the chart.

### 7.2 Notifications

One notification per relevant warning at `notifications.navigation.navWarnings.<key>`:

| Relevance                                                                                                        | State              |
| ---------------------------------------------------------------------------------------------------------------- | ------------------ |
| the boat is inside an area, or within the alert distance of an area, point or line                               | `alert`            |
| the active route's corridor crosses it, or the look-ahead along COG at SOG reaches it within the look-ahead time | `warn`             |
| neither, or the warning is cancelled or expired                                                                  | `normal` (cleared) |

The alert distance and look-ahead time are settings (`notifications.alertDistanceNm`,
`notifications.lookAheadMinutes`); their defaults and bounds are in `src/api/settings.ts`. The
rules, as built in W4 (`src/publish/relevance.ts`, `src/publish/watch.ts`):

- Only warnings in force with a shape are judged. A cancelled, expired or withdrawn warning raises
  nothing, and one that had a notification ends it. A warning whose start time (`validFrom`) has
  not come is judged the same way and raises a `warn` at most, whatever the state it will have,
  with `, from 2026-12-29 00:00 UTC` in its message: it is shown and does not sound, and becomes
  an `alert` at its start when the boat is in or near it, or was at its last known position when
  that is lost before the start (decided on 2026-12-23: a missed alarm is worse than a false one). Decided on 2026-12-22, when 14 of the
  4 486 warnings listed had not started and would have sounded as if they had. An unlocated warning raises nothing (§13).
- `alert` when the boat's position is inside the shape or within the alert distance of it. Its
  message says the boat is inside only for an area of the warning; a point or line of the same
  warning near the boat neither makes it inside nor keeps an earlier "inside".
- `warn` when the look-ahead or the active route comes within the alert distance of it. The
  look-ahead is the line from the boat along COG for the look-ahead time at SOG. There is none
  below 0.25 m/s, without COG or SOG, or with a look-ahead time of 0. The route is every leg of the
  active route: the Course API's `activeRoute.waypoints` where it gives them, else the line of the
  route resource its `href` names (signalk-server 2.38 gives only the `href`).
- Each shape of a warning is judged on its own, and the warning has the strongest of their notices:
  `alert` wins over `warn`; of the two reasons for `alert`, inside is named first, and of the two for
  `warn`, the look-ahead.
- Hysteresis, so a boat on the edge does not raise and clear a notice at each fix: an `alert` is
  kept while the boat is within 1.1 times the alert distance. Once a shape has given a notice of
  either state, its look-ahead and route checks also use 1.1 times the alert distance, so an `alert`
  the boat has left becomes a `warn` while its look-ahead or route is within that. A `warn` for the
  look-ahead or the route becomes an `alert` only within the alert distance itself. An `alert` that
  said the boat is inside an area says so until the boat is 100 m from it, so a boat lying on the
  edge does not change the message, and sound the alert again, at each fix that crosses it. These
  margins count for a shape that gave a notice when a current position last judged its warning,
  whether or not that is still raised, and for no other: a new or corrected shape has to be within
  the distance itself.
- Distances are measured in a flat projection around each short stretch of the path
  (`src/foundation/distance.ts`), which holds near the path and not near the poles. A property
  test checks one case: from a position to a point within 30 km, up to 70° of latitude, it
  agrees with the great-circle distance to 0.5 %.
- A position, COG or SOG older than 2 min, or that cannot be read, is not used, save as below.
  Without a current position the status says `notifications not updated: no vessel position` (or
  that the position is old), and nothing is raised or cleared, with these exceptions:
  - The notice of a warning that is no longer in force, or that no source that is read reports
    (§6.5), ends.
  - A warning in force that has a notice, had one when a current position last judged it, or was
    given one by the last known position since, is judged by the last known position, as the warning
    now is: by its text, shape, start and sources, of which it names none that is not read (§6.5).
    So at its start it becomes an `alert`, which sounds, when the last known position was in or near
    it. That holds also when its notice had ended because its shape or its source was gone, the
    warning was withdrawn or had expired and the store still held it (§6.3), or the plugin was
    stopped, and that is back.
  - Any other gets none until a position is known: one listed since, and one that had none when a
    current position last judged it, as after the boat had left it or its shape was corrected away,
    and that the last known position has not given one since. That holds also when its shape is then
    corrected to where the boat was: the last known position may be old, so it judges only the
    warnings that the bullet above names (decided on 2026-12-24).
  - A warning that a current position last gave a notice, or that the last known one has given one
    since, and that the last known position now gives none, as when its shape was corrected, keeps
    the one it has as a `warn`, which does not sound.
  - When that position gives it no `alert`, and the notice last raised is an `alert` whose own send
    was not confirmed, also after an earlier one that was, that is first sent again as it was: nobody
    may have heard it. Not so when the warning now starts later.
  - One that has no shape cannot be judged: it keeps the notice it has, and does not begin to sound
    until it has a shape again, except that an `alert` is sent again as below when its own last
    send, or that of its `normal`, was not confirmed.
  - An `alert` or `warn` whose last send was not confirmed is sent again, as the bullets above now
    give it: it may already be shown, so this keeps it from going missing. A `normal` of a listed
    warning in force whose send was not confirmed is not, since that would clear a notice: the
    notice last raised before it, whether or not its own send was confirmed, is sent again in its
    place. It is sent as it was when a current position last gave the warning none and the last
    known one has not given it one since, or while the warning has no shape; and as a `warn` when
    the warning now starts later. It is sent again each time the warning's text or sources change.
    An `alert` is sent with its sound, so it can sound again when the `normal` did reach the server.
    A `warn` is sent as a `warn`: only the last known position, as above, makes it an `alert`. The
    `normal` is sent when the position is known again and the boat is still clear of the warning.
  - The last known position is the last one used, with its course and speed. When the plugin starts,
    it is the one the server then holds, if any, however old, since the boat may have moved while
    the plugin was stopped; when that is another one, it has no course or speed. It, and which
    warnings had a notice by a position, are held in memory: they are kept while the plugin is
    stopped and lost when the server restarts. What is held of a warning goes when the store drops
    the warning (§6.3): listed again it is a new one, and only a `normal` of it that was not
    confirmed is still sent again.
- The route is read every 10 s, one read at a time. A read with no answer within 30 s is given
  up and a new one started; the answer of a read given up is dropped. A server without the
  Course API, a route without waypoints, a route that could not be read and a read given up are
  each named in the status; the boat and its look-ahead are still checked. A read that fails or
  is given up says nothing about the route, so the route last read is still checked and the
  status says so; a `warn` on the route ends only when a read succeeds and the route is gone or
  clear of the warning.

Relevance is evaluated every second and on every store change. Only a change is sent: a new notice,
a changed state, message or set of reporting sources, or a notice that ended, sent once as `normal`
with whether the warning ended, the boat is clear of it or no source that is read reports it. A send
that the server refuses is sent again at the next evaluation. It refuses none for what one path
holds: `handleMessage` catches and logs what goes wrong with a delta (signalk-server 2.38.2), so a
send that throws is the server failing for every path in it. A notification or its end can be lost
so without a word, or to the delta filter of another plugin. So the plugin looks at what the
server's data tree shows of it at that path, after the send and at each evaluation. A value has
arrived when the tree shows its state, text and sources and did not before, or a newer value of the
plugin that is raised or ended as it is, as when a filter has changed it. One that has not is sent
again after 1 s, then after twice as long each time and at most every 60 s, each in a send of its
own: also without a position, and an end also after a stop and start. An `alert` sounds when it is
sent again, since nothing shows that anybody heard it, and so does one that a filter moves to
another path or holds back for over a second: a missed alarm is worse than a false one. Nothing is
sent again while the tree cannot be read, or when it names no source, not even the position's: then
it cannot say what it lacks. The message names why (`near the boat`, `the boat is inside it`, `ahead
on the boat's course within 30 min`, `on the active route`), the identifier and the first line of
the text that says something of the warning, not `SECURITE`, the sender, the time sent or the
identifier again; a raised notice's message ends with `Unofficial copy: keep NAVTEX and VHF.`, since
a client may show the notification and nothing else of the warning. `data` holds the notice of
invariant 6, the key, authority, identifier and each reporting source with its attribution, in
source id order (invariant 6), so a source that stops listing a warning another still lists does not
send the notice again. The message carries no distance, so it does not change, and sound again, at
each fix. An `alert` has the methods `visual` and `sound`; a `warn` has `visual`. At stop each path
the plugin set is ended, save one it has forgotten with its warning (above): with a `normal`, since
for a `null` signalk-server 2.38.2 ends the notification it holds itself, also when the delta is
lost then, so the loss would not show. The end of a notification is sent so that clients see it. The
server keeps the path of an ended one too, and can only remove all of a plugin's values at once
(`deltaCache.removeSource`, signalk-server 2.38.2), so the plugin removes its values (§7.1) when
none of its notifications is raised any more, and again at stop when that failed. Until then an
ended one stays as it ended, and one whose end was lost stays raised until that arrives: removing it
would take the raised ones too. Sending those again, as 0.1.1 did, could sound them again, and what
lost the end could lose them as well. A path counts as ended only once its end has been sent. A
server without that removal keeps the ends it was sent. The plugin keeps what it sent across a stop
and start, so when the server refuses the ends of a stop, the next start ends what is no longer
raised and sends again what is still raised, since the ends may have reached the server. Without a
vessel position it ends only the notice of a warning that is no longer in force, or that no source
that is read reports, and sends the others again. The next stop removes the paths again.

### 7.3 Status and REST

The plugin status names each source that is read with its count of located and unlocated
warnings and its last complete read; a `failing` or `stale` one comes first, with its state and
reason. `failing`: the last read was incomplete. `stale`: no complete read within three poll
intervals, or none yet. A failing source makes the status a plugin error. The sources that are
`off` are counted per reason, with the sum of the warnings they hold that are not shown (§6.5):
`45 sources off (not enabled): 3160 held, not shown`, also when no source is enabled. Decided on
2026-12-20: a line naming all 46 sources, most of them off, filled the server's plugin page;
each source that is off, with its own count, stays in `GET /sources`, the warnings service's
coverage and the panel's Sources tab (invariant 2). REST, under
`/plugins/signalk-navwarnings/v1`:

- `GET /warnings?bbox=&at=`: warnings in force, with per-source coverage. An unlocated warning,
  and one that states why a shape its source gave is missing, matches every `bbox`.
- `GET /warnings/{key}`: one warning with the reports of the sources that are read.
- `GET /sources`: each source's state, last complete read, counts, attribution.
- `PUT /sources/{id}` with `{"enabled": true}` or `{"enabled": false}`: switches a source in the
  saved settings (`savePluginOptions`) and starts or stops the reading of that source; the store
  is kept, so a source switched off and on again shows what it held at once, and nothing is
  withdrawn by the switch (invariant 1). The other sources go on as they were: they are not read
  again, which some services bar a client for (§2.18), and their notifications stay as those
  sources give them. A notification of a warning that no source that is read reports any more ends,
  saying so.
  The listeners of the warnings service are told, since its answer changes. It is on the plugin's router itself, so only an administrator may; the
  read routes above are opened to read-only users where the server can. A body that is not
  exactly one of the two, with no other field, is refused (400), an unknown source is 404, a
  stopped plugin 503. Switches are made one at a time, each from the settings the one before
  saved, so two made together both stand. A switch whose save ends after the plugin was stopped
  or started again changes nothing in the running plugin and answers 409: the settings that start
  read stand, and the panel reads the sources again to show what is on.

### 7.4 Plotter extension

Freeboard-SK draws a region only once the user selects it in its region list, and starts with
none selected (§12, W1). The plugin also serves a plotter extension, so that the warning areas in
force are drawn without that step in a chart plotter that speaks the Plotter Extensions bus
(`plotterExt/1`; Freeboard-SK 3.5.0 does).

- **Manifest.** A read-only `plotterExtensions` resource, `signalk-navwarnings`, listed while the
  plugin runs. It requires `background.iframe` and `resources.display`, and uses `buttons`,
  `buttons.decorations` and `events.publish` when the host has them.
- **Pages.** Served from `public/` at fixed paths under `/plotterext/signalk-navwarnings/`, one
  route per file, so no path from a request reaches the file system; not under `/plugins/`,
  which the server keeps for administrators. The bus client is vendored into `public/vendor/`
  at build.
- **Background page** (`public/plotterext/areas.js`, the rules in `area-display.js`). Once a
  minute it reads the `regions` the server lists and the plugin's `/v1/sources`. Each warning
  area, a region with `navWarning`, that is in the panel's range (below) is selected with
  `resources.show` when it is first listed in range; one it selected is released with
  `resources.hide` once it is no longer listed or leaves the range. An area whose shape cannot
  be read is kept in every range. The last position of the boat and the last listing are kept
  when a read fails; a listing that fails changes no selection, though the boat has moved, and
  the button's state is still updated. A position of nulls is no position. An area is
  selected once while it stays listed, so an area the user hides stays hidden. A read that
  fails changes no selection (invariant 1). A call that fails may still have reached
  Freeboard-SK, which selects the ids before it refreshes its regions: the areas it asked to
  select are then held as the page's, so turning off or their end releases them, and the next
  read asks again. An area it released, or tried to, is selected again when it is listed
  again. While the areas are turned off, a read releases any the page still holds. The
  button counts the areas in range of the last complete listing, and its state is updated after every
  read and toggle, whether its calls failed or not.
- **Toolbar button.** One, `navwarnings-list`, so the extension takes one place in the
  toolbar. It counts the warning areas in force in the range and opens the warnings panel. It
  is `active` while areas are shown, `normal` when the user has turned them off, and
  `warning` when a source that is switched on is not current or the sources cannot be read,
  so a chart with no areas drawn does not read as clear water (invariants 2 and 3).
- **Areas switch.** "Areas on the chart", at the top of the panel, publishes
  `navwarnings.areas.toggle` to the extension's own pages: off releases every area the
  background page selected, on selects every area listed in the range and releases any a failed
  call left held that are no longer listed. The first trial had it as a second
  toolbar button; the user asked for one item in the toolbar.
- **Warnings panel** (`public/plotterext/panel.js`, the rules in `warning-list.js`). It reads `/v1/warnings` once a minute while open and lists:
  - the warnings with a position, nearest the chart's centre first, each opening to its own
    text, its sources and a link to each source's page, and to "Show on chart", which centres a
    point or fits a shape (`map.center`, `map.fitBounds`) and selects its area;
  - the warnings without a position, with the reason, in every view (invariant 4);
  - on a second tab, **Sources**, the sources by sea region (§7.5), each region a section
    whose heading counts its sources that are on and those on that are not current. A section
    starts open when a source in it is on, and then changes only when the user opens or closes
    it: a source switched on or off later does not open or close it, and shows in its heading.
    A source this version does not read is in a last section of its own. The source filter of the
    warnings list groups the sources the same way. Each source has a switch, its state, area,
    reason, last complete read, counts, attribution and terms; the switch calls `PUT /sources/{id}` and the
    tab reads the list again to show what the plugin did. A source switched on is read at once,
    and its first read takes seconds to a minute: the tab reads the list every 3 s, for up to
    2 minutes, until the source has been read, and shows it meanwhile as "not read yet", which
    the service calls `stale` (it is not current). Without an administrator login the
    panel says that only an administrator can switch sources, and nothing changes. The tab
    shows how many are on; the alert for a source that is not current stays above both tabs
    (invariant 2). The tab last shown is kept in the browser;
  - the notice that the list is not a substitute for the official broadcasts.

  **Range.** The user picks what is shown:
  - within a distance of the boat that the user types, in nautical miles: any number over 0
    up to 10 800, 10 by default. It is measured on the sphere to the nearest point of the box
    around the warning's shapes, which is never farther than the shapes themselves: on the
    box's meridian nearest the boat, the short way round 180°, where the great circle from the
    boat meets it at a right angle, or at an end of the box. Not at the boat's own latitude,
    which near a pole overstates the distance and would leave out a warning in range. A value
    that does not read keeps the last range and marks the field;
  - the chart's view (`map.view`);
  - all warnings.

  The choice is kept in the browser and applies to the areas drawn too. With no position of
  the boat, or no chart view, every warning is listed and the panel says why. A warning
  without a position, or with a reason, is in every range (§7.3). Filters by words and by
  source hide rows too. The panel says how many warnings in force the range and the filter
  hide, so neither reads as no warnings (invariant 3). A read that fails keeps the last list on screen and says when it was read (invariants 1
  and 2). The areas switch shows the background page's state: the background page
  publishes `navwarnings.areas.state` after each change and when the panel asks with
  `navwarnings.areas.query`. Warning text is drawn as text, never as markup, and only `http`
  and `https` links are made. The panel follows the host's night mode.

- Notes are not selected one by one in Freeboard-SK: it draws those within 37 km of the map
  centre. Points and lines stay notes (§7.1).

### 7.5 Settings

The settings form lists the sources by sea region (`src/foundation/regions.ts`), each region
titled with the NAVAREA of its sources' waters: in one list of services, the one that reports
for the boat's waters is easy to miss. A source is in the region of the waters it reports for,
and in that region only. A NAVAREA service may cover more than its region (UKHO's NAVAREA I
covers the Baltic too), and NGA's long-range warnings are under `oceans`; the form says to look
in the regions next to the boat's. The region is part of each source's descriptor, so a source
cannot be added without one. A test checks that every source is listed once and that every
region has a source.

A source's settings are saved at `sources.<region>.<id>`. Earlier versions saved them at
`sources.<id>`. Those are still read, and at start the plugin moves them under their regions
and saves them with every value kept, so that the form shows what is read. Where both are
saved, the region's entry is read, since the form shows that one. The move is saved in turn
with the panel's switches (§7.3), and not over the settings of a start that came before its
turn; a save that fails after such a start is not named in its status. A move that cannot be
saved is named in the plugin status until a switch saves the settings or the plugin starts
again, since until then the form may show a source as off that is read (invariant 2).

## 8. Use in signalk-underkeel and signalk-route-planner

### 8.1 Warnings service v1

Registered on start under `globalThis[Symbol.for("signalk-navwarnings.warnings")]` and removed on
stop, the same pattern as `signalk-underkeel`'s planning API, since all three plugins run in the
Signal K server's Node process (`src/api/service.ts`):

```ts
interface NavWarningsApiV1 {
  version: 1;
  /** Warnings in force whose geometry meets `area` and whose time of validity meets
   *  `[from, to]`, and every warning without a known position, or without all of it, that a
   *  source serving water that meets `area` reports; with the coverage of every source and
   *  the notice. */
  query(area: GeoJSON.Polygon, from: Date, to: Date): WarningsAnswer;
  /** Called after every store change and after a source is switched on or off, and once more when
   *  the service is removed. Returns the function that unsubscribes. */
  onChange(listener: () => void): () => void;
}
```

`WarningsAnswer` is `{ warnings, coverage, notice }`, the shape the REST routes answer with.
`SourceCoverage` names the source, its service area, its sea region (`region`, with its `id` and
`title`; absent for a source this version does not read), its state and its last complete read.
The answer never says an area is clear (invariant 3).

- **Area.** A shape meets the area when the area's rings touch it or one of its positions lies in
  the area, holes excluded. Each edge is taken the short way round, across the antimeridian where
  that is shorter. An area whose longitudes span 180° or more can also be meant straight across in
  degrees, as a ring from -180° to 180° is; it is read both ways and meets a warning that its box or
  the short way meets, which lists more warnings than either reading, never fewer. A warning with no
  shape, or with an `unlocatedReason`, is listed when the service area of a source that reports it
  meets the box of `area`, as its positions are written or the short way round; a source not in the
  coverage counts as serving everywhere (invariant 4).
- **Time.** A start time at or before `to` and an end time after `from` meet the window; a time
  the warning does not state is open. Cancelled and expired warnings are not listed.
- **Input.** An area that is not a polygon of closed rings of positions in range, or a window
  that is not two valid `Date`s in order, throws `TypeError`.
- **Stop.** At stop the service is removed from `globalThis` first, then each listener is called
  once and dropped, so a consumer that looks the service up again finds it gone. A `query` on a
  removed service throws. A restart registers a new object, which a consumer finds by looking it
  up again.
- **Freshness.** A source turns stale as time passes, with no store change, so a consumer asks
  again rather than keeps an answer.

### 8.2 Route check and planning

- `signalk-underkeel`'s `/route-check` adds each warning a leg's corridor meets, at the leg's
  time, to that leg's explanation, with its key and provenance. Whether a warning changes a leg's
  status is decided in an RFC in that repository; a warning never makes a status safer.
- `signalk-route-planner` costs legs through located warning areas and names the warnings a plan
  passes. Treating a warning area as an obstacle is a request option, off by default, because a
  parsed polygon can be wrong.
- With the warnings service missing, both plugins work as now and say the warnings were not
  checked.

## 9. Safety invariants

`AGENTS.md` lists them; each has tests named in the pull request that touches it:

1. A failed fetch never cancels (§6.1).
2. Never silent: failing, stale and unconfigured sources are in the status and the coverage.
3. No warning is not clear water: the service gives warnings and coverage, never "clear".
4. Parsed geometry is labelled; an unreadable position leaves the warning unlocated, not dropped.
5. The original text, authority, identifier and link are kept.
6. Attribution and "not a substitute for the official broadcast" on every published warning.
7. No automatic actuation.
8. Own notification path `notifications.navigation.navWarnings.<key>`.

## 10. Performance budget

Raspberry Pi 4 is the reference, as for `signalk-underkeel`.

- **Polling.** Default intervals: Traficom and Niord 15 min, Sjöfartsverket 30 min, NGA and
  BarentsWatch 60 min, each with random jitter of up to 10 %. No request is
  conditional (`If-Modified-Since`, `ETag`) yet. After a failed read the interval
  doubles, up to 2 h.
- **Response size.** A read over 5 MB is cut off and counts as incomplete.
- **Memory.** The Sjöfartsverket page listed about 30 warnings for the Baltic on 2026-12-06. The
  store is sized for 5 000 warnings under 20 MB.
- **Relevance.** Under 5 ms per evaluation for 5 000 warnings. The merged warnings are kept
  until a read or an end time changes them, each shape's box is made once, a long path is tried by
  the boxes of its groups of stretches, and each shape is measured against a route once, until
  the route changes. On 2026-12-22, with the 4 486 warnings of all 46 sources, on the development
  container: 1.5 to 4 ms for no route and for routes of 100 to 4 000 NM, where 0.1.1 took 52 to
  1 066 ms, every second. Not measured on a Pi 4.
- **Resources.** Made on each request and not kept, and only those the request asks for. With
  5 000 warnings of 1 200 characters each, on the development container on 2026-12-06: 30 ms to
  make the resources. A line of 10 000 positions gives 25 notes,
  89 kB in all. Not measured on a Pi 4.

- **Text.** Reading positions, shapes and cancellations takes time in proportion to the text: on
  the development container on 2026-12-06, 2 MB of latitudes with no longitude, or 100 000
  positions in one list, took under 250 ms. The Sjöfartsverket page is cut into areas and
  paragraphs by plain search, not by patterns over the whole page. No array the text decides the
  length of is spread into a call's arguments, which throws past about 100 000 elements and
  would lose the whole read; ESLint's `no-restricted-syntax` rejects such a spread in `src/`.
  On 2026-12-10, 130 000 positions or 130 000 positions written hemisphere first in one text
  took under 0.5 s, and 104 kB of half positions with no space between them (`N5500,E02000;`
  8 000 times) 160 ms, where it took 52 s before the look for pieces was indexed.
- **Cost tests.** A test of how a read's time grows compares the shortest of three runs at two
  sizes (`__tests__/helpers/growth.ts`), not a time in milliseconds: four times the input takes
  about four times as long when the work is linear and sixteen times when it is quadratic, on
  any machine. Grouping 4 000 copies of one warning on a Sjöfartsverket page took 400–480 ms on
  the arm64 test host on 2026-12-12 against a bound of 400 ms set on a faster machine; it grows
  about 4 times from 1 000 copies to 4 000 there.

## 11. Testing

- **Hermetic.** `npm test` reads every source from recorded fixtures in `fixtures/`, with each
  fixture's source, fetch date and licence in `fixtures/README.md`. It stays under 120 s
  (`NAVWARNINGS_TEST_BUDGET_S`), in `__tests__/helpers/node-realm-environment.js`, with at most
  5 000 `expect()` calls per test, as in `signalk-underkeel` and `signalk-route-planner`.
- **Parser properties (fast-check).** Positions written in every notation of §5 read back to
  within 0.05′; a position whose minutes are 60 or more, or whose degrees are out of range, is
  never returned; every returned position's span reads back to the same value.
- **Lifecycle properties.** For any sequence of complete reads, incomplete reads, cancellations
  and clock steps: a warning never leaves the store on an incomplete read; a warning is withdrawn
  only when every source that reported it withdrew it.
- **Adapters.** One test file per adapter against its fixtures, including a changed page layout,
  an HTTP error, a timeout and a truncated body.
- **Live reads.** A script (W1) reads every enabled source once and prints counts, unlocated
  warnings and parse failures. It needs network, so it is not part of `npm test`; each adapter
  pull request records its output.
- **Freeboard-SK trial.** `scripts/freeboard-view.js` opens Freeboard-SK on a running server in
  headless Firefox, driven over WebDriver BiDi with Node's own WebSocket, at a position and zoom
  with chosen warning regions selected. It saves a screenshot and prints the notes and regions
  requests Freeboard-SK made. It needs a server and Firefox, so it is not part of `npm test`.

## 12. Milestones

| W   | Scope                                                                                                                          | Exit criteria                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| W0  | Package, CI, release checks, this plan                                                                                         | `npm run verify:ci-local` passes                                                                                                |
| W1  | Model, store, lifecycle, persistence; Traficom WFS adapter; resources; status; live-read script                                | Finnish warnings in force shown in Freeboard-SK; lifecycle properties pass                                                      |
| W2  | Text parser; Sjöfartsverket NAVTEX and VHF adapters                                                                            | on the recorded Baltic pages, each warning is located or listed as unlocated with its reason; no position without its text span |
| W3  | Niord adapter; merge across sources                                                                                            | a Danish warning in Niord and on the Sjöfartsverket page is one warning with two reports                                        |
| W4  | Notifications: inside, near, look-ahead, active route                                                                          | a recorded track raises and clears each notification state in order                                                             |
| W5  | Warnings service v1; route-check annotation in underkeel; warning cost in the route planner (pull requests in both)            | contract tests in all three repositories                                                                                        |
| W6  | NAVTEX receiver adapter                                                                                                        | a recorded receiver log yields the same warnings as the page of the same day                                                    |
| W7  | BarentsWatch, NGA, Portugal, USCG and PING adapters; S-124 reader on the Canadian trial, then Traficom and DEMA when published | per source, as W1                                                                                                               |
| W8  | Freeboard-SK panel over the Plotter Extensions bus: list, filter, unlocated warnings, sources                                  | live Freeboard-SK trial                                                                                                         |

Status on 2026-12-20, release 0.1.0: W0 to W4 and W8 are in it. W5's other two parts are
merged and released: signalk-underkeel 0.17.0 lists the warnings in force on each leg of a route
check (signalk-underkeel#125), and signalk-route-planner 0.9.0 lists the warnings of every part
of a plan (signalk-route-planner#57); in neither does a warning change a status or a route.
The warning cost in the route planner's search is not done. W6, the NAVTEX receiver, is not
started. Of W7, the NGA, USCG and PING adapters and the S-124 reader on the Canadian trial are
in 0.1.0; BarentsWatch and Portugal are not, and the Traficom and DEMA S-124 services are not
published (§2.4). 0.1.0 also reads the sources the survey of 2026-12-12 found
(`docs/source-survey.md`): IHM, LTSA, Transpordiamet, Kystverket, AMSA, UKHO, HHI, SHN, DHN,
the Canadian Coast Guard NIS and the Japan Coast Guard, 46 sources in all.

Status on 2026-12-12: W8 has its first part ahead of the rest, because the W1 trial showed that
no warning area is drawn in Freeboard-SK until the user selects it: the plotter extension of
§7.4 selects the areas in force and counts them on a toolbar button. Its background page was run
in headless Firefox under the bus's own host against the regions of the test host's server.
The warnings panel of §7.4 has the list, the filter, the unlocated warnings and the sources.
Live Freeboard-SK trial on the test host, Freeboard-SK 3.5.0 with the plugin built from this
branch, Traficom the only source switched on:

- with no region selected by hand, the five Traficom areas (LC 652, VV 1, VV 121, VV 139, VV 146)
  were selected and LC 652/2026 was drawn at 59.82–59.88N 023.23–023.30E;
- the panel listed the nine warnings in force;
- "Show on chart" on LC 652/2026 moved the chart to 59.849N 023.263E;
- one press of the areas button released the five areas, and the panel's switch followed it.
- with the range at 10 NM of the boat (60.28N 022.29E), the default, the panel listed
  VV 146/2026 and counted 8 more outside the range, and Freeboard-SK's selection held its area
  only; with 60 typed in, the panel listed LC 652/2026, VV 146/2026 and LC 656/2026 (a point),
  the selection held the two areas, and the range was kept as `60`.

Status on 2026-12-07: W5 has the warnings service v1 of §8.1, with its contract tests in this
repository (`__tests__/api/service.test.ts`); the pull requests in `signalk-underkeel` and
`signalk-route-planner` are open work. W4 has the notifications of §7.2. A track past `DANISH NAV WARN` 473/26
from the Niord list recorded on 2026-12-07 raises `warn`, `alert`, `normal` and `warn` again in
order, and the warning's withdrawal from a complete read clears it
(`__tests__/publish/track.test.ts`). The track is synthetic, written in the test; no recorded
boat track passes a recorded warning yet. W3 has the Niord adapter. On the Niord list and the Sjöfartsverket NAVTEX page
recorded on 2026-12-07 and 2026-12-06, `DANISH NAV WARN` 469/26 and 473/26 are each one warning with
two reports, located by Niord's geometry (`__tests__/sources/niord.test.ts`). W2 has the text parser
and the Sjöfartsverket NAVTEX and VHF adapters. On the pages recorded that day each warning is
located, or unlocated with its reason (one, `BALTIC SEA NAV WARN 030/26`, gives no position), and
every parsed shape reads back from its span of text (`__tests__/sources/sjofartsverket.test.ts`). W1
has the model, store, lifecycle, persistence, Traficom adapter, status, REST routes, live-read
script and resources. Its exit criterion was tried on 2026-12-12 in Freeboard-SK 3.5.0 on
signalk-server 2.38.0, with the Traficom warnings in force that day, through
`scripts/freeboard-view.js`. A point warning is a note marker at its position without any step:
`LC` 656/2026 at 61-07.90N 021-26.27E. Freeboard-SK asks for notes within 37 km of the map
centre (`notes?position=…&distance=37000`), so a point farther from the view is not shown. An
area is drawn only once it is selected in Freeboard-SK's region list: its settings start with
`selections.regions` as an empty list, which selects none, and an absent list is reset to an
empty one when it loads. Selected, `LC` 652/2026 is drawn along the fairway south of Syndalen,
59.82–59.88N 023.23–023.30E, as Traficom gives it. Until W8 selects them, a user who does not
select the warning areas sees none, and the plugin status cannot tell.

## 13. Open questions

- Whether a page older than one already read, within the age its source allows, should withdraw
  warnings: a cache or a mirror serving an earlier copy would withdraw those added since. Taken
  as incomplete, an older copy either hides what only it lists or lets its cancellations end
  warnings the newer copy keeps, and a misdated page time can hold the source's later pages as
  older; tried in pull request 51 and left out. Today the page age limit of §6.1 is the only
  guard.
- Whether the settings form should mark the region the boat is in (§7.5). The sources' service
  areas are too coarse for it: the boxes of USCG NAVCEN and NGA NAVAREA XII both hold Finland.
  The regions would need areas of their own.
- What `INTSERVICE` means on the Traficom features (§2.6).
- Whether a warning whose source geometry and text position disagree, as `LC` 660/2026 does by
  1.63′ (§2.6), is marked once W2 reads positions from text.
- Which wins when an in-force list still lists a warning that another warning's text cancels.
  The store follows §6.3: the cancellation.
- Whether the reports held for a source that is not read (§6.5) should leave the store after
  some time. Today they stay until the source is read again and a complete read withdraws them.
- Whether a chart client can draw a warning's line itself. Until one does, a line is a note at
  each of its positions (§7.1).
- How Traficom's identifiers map to `FINNISH NAV WARN nnn/yy` on the Sjöfartsverket page.
- Whether Sjöfartsverket allows automated reading of its pages or has a feed to offer instead. Its
  pages state no licence (§2.7); the recorded pages are in `fixtures/` on that basis, and the
  adapters are off until the user switches them on.
- What the `(T)` in `LITHUANIAN NAV WARN 074(T)/26` stands for. It is read as a series of its
  own, so `074(T)/26` and `074/26` are two warnings and a cancellation of one does not end the
  other.
- Whether Niord's firing exercises (`dma-fe`), which have no number, are read with a key of
  their own, such as the message id (§2.8). They are not read today.
- Whether a Niord message refers to the warning it cancels in a field of its own. None of the
  messages of 2026-12-07 had one; a cancellation is read only from the text (§5).
- Under which terms the Canadian Coast Guard's S-124 trial may be read and its datasets kept in
  `fixtures/`: the service states none, and the CCG Open Information Licence names publications on
  its website and the Notices to Mariners (§2.9). The fixture holds 8 of the 1 547 warnings, and
  the adapter is off until the user switches it on.
- Whether to check the S-124 signing certificate's chain to a pinned MCP root, and its dates:
  the signature and the signer's MRN are checked, but the certificate itself is taken as sent,
  and the trial's expired on 2026-05-05 (§2.9).
- Whether an S-124 time without an offset is UTC, as the trial's times suggest; ends are read
  late until the specification or the service says (§2.9).
- Which NMEA 0183 sentence the NAVTEX receivers on hand send, or whether they send raw text.
- The hold time for a NAVTEX warning that is no longer received.
- How warning areas are shown in Freeboard-SK without the user selecting each one (§12). Its
  Plotter Extensions bus has calls that select and release regions by id, `resources.show` and
  `resources.hide` with `type: "regions"`, under the capability `resources.display` in the 3.5.0
  bundle; a W8 panel could select the warning areas in force with `resources.show` and release
  those that end with `resources.hide`.
- Whether an unlocated warning filed under the NAVTEX area the boat is in raises a notification.
  W4 raises none for an unlocated warning (§7.2).
- Whether a track recorded on board past a warning in force should replace the synthetic track of
  the W4 exit test.
- Under which terms IHM's NAVAREA III file may be read and kept in `fixtures/` (legal notice reserves all rights).
- A warning the bulletin lists that leaves the file by its own end time before the next bulletin makes every read incomplete up to ~7 days; accept, or also accept an absence explained by a passed end time?
- Whether to draw the sea on one side of a line ("TO NORTHERN OF LINE", 0124/22), now drawn as the line with the reason saying so.
- Under which terms LTSA's and Transpordiamet's ArcGIS services may be read and their answers kept in `fixtures/`: neither states any (§2.11).
- Whether a warning's year is always the year of its `date_from`: neither table has a year field (§2.11).
- What LTSA's `(P)` series is, and whether a cancellation citing `074/26` without `(T)` means `074(T)/26` (§2.11).
- LTSA's 040/25 has `area_eng` `NAVTEX 021100 UTC JUL NAV WARN 026/25`: where a NAVTEX number differs from `warning_number`, the key does not match the Sjöfartsverket page's.
- Which LTSA warnings are broadcast on NAVTEX (all read as `coastal`), and whether Transpordiamet's web-only warnings (`warning_output` 0 and 1) should carry the `ESTONIAN NAV WARN` key.
- Under which terms Kystverket's NavcoReport pages may be read automatically and kept in `fixtures/`.
- How Norwegian coastal warnings are named on NAVTEX, so `KYSTVERKET-nnn-yyyy` merges with a receiver's copy.
- Whether the coastal page lists every coastal warning in force or only part of them.
- What the NAVAREA `Date:` field is (issue or last change); see 114/26.
- Where the NAVAREA identifier and cancellation grammar should live in `src/text` for all NAVAREA sources.
- Under which terms AMSA's MSI page may be read and kept in `fixtures/`: its copyright page refused automated reads.
- Whether `n NM EITHER SIDE OF CENTRE LINE` should be drawn as a corridor; today it is the line, with the width named.
- Whether the "current at" stamp (time served) says anything about freshness.
- Under which terms the UKHO's msi.admiralty.co.uk may be read automatically and its page kept in `fixtures/`. The site states only "© Crown copyright 2026 UK Hydrographic Office" (§2.14).
- Whether the UKHO publishes a list of WZ warnings in force. Until one is read, WZ completeness rests on the page's table and its "in force at" time (§2.14).
- A NAVAREA warning that ends before the next in-force bulletin is still listed in the current one, so every read is incomplete until a new bulletin replaces it (NAVAREA I, III, XIX, HHI). Whether to accept an absence explained by an end time that has passed.
- Under which terms the HHI page may be read and kept in `fixtures/`, and what its "Copyright – Legal notices" and "Licensed use of data" documents say (§2.15).
- How the HHI page shows an empty list. Today an empty table is an incomplete read.
- Whether the HHI's `HHI-<n>-<yyyy>` numbers are the ones Split Radio broadcasts on NAVTEX, so that the receiver adapter (W6) merges with them.
- Whether to read the HHI's cancellation wording ("IS CANCELLED", "PONIŠTAVA SE RADIOOGLAS BROJ"). "IS CANCELLED AFTER FIRST BROADCAST" names a time that has not yet come, so reading it as a cancellation could end a warning early.
- Whether SHN's "Updated on" stamp is the server's date; if so, the 2-day limit shows only that the page was served (§2.16).
- Under which terms SHN's pages may be read and recorded in `fixtures/`: the footer says all rights reserved, and no terms page exists (§2.16).
- How SHN shows an empty list; it reads as incomplete until a page shows the form.
- Whether to read SHN `op=10` (Río de la Plata) and `op=11` (rivers): both are Spanish only, and `op=10` mixes forecasts with warnings.
- Under which terms DHN's page may be read and recorded in `fixtures/`: it states none (§2.17).
- How DHN shows no warning in force, or warnings of two years; each reads as incomplete, with the warnings it gives, until a page shows the form.
- Whether the keys `NAVAREAVI-nnn-yyyy` and `NAVAREAXVI-nnn-yyyy` match those other NAVAREA sources give the same warnings, so they merge (§6.2).
- How a NAVAREA warning copied from a NAVWARN (`NAVAREA XVIII 155/2026` from `NW-A-0420-26`, which is in the S-124 trial) becomes one warning. The link is on each message page only (§2.18).
- Whether the in-force bulletins, numbered warnings with no hazard, should be shown as warnings. Today they are kept, unlocated (all NAVAREA sources).
- Whether the non-commercial Government of Canada terms cover a plugin that keeps and republishes the warnings, and whether the CCG Open Information Licence applies to NIS (§2.18).
- **`JCG NAVTEX` authority:** whether it is the right key authority for the Coast Guard's NAVTEX numbers, and how a receiver's NAVTEX message maps to it.
- **PING over SECOM:** whether to read PING's S-124 over SECOM instead of the REST API v2 once it is no longer experimental: it is the same S-124, as base64 ZIP exchange sets, one per warning (§2.22).
- **NGA's address after the outage:** whether the daily memoranda stay at `apology_objects/` once the MSI portal is back, or the adapter should read them, or the `broadcast-warn` JSON, from the portal's API (§2.21). The address read failing shows as a failing source.
- **Remembering emptied years:** whether the count of each year's list should be stored in `warnings.json`, so the first read after a restart can also tell an emptied year from a failed answer.
- **GeoJSON service:** whether the visual page's GeoJSON service gives source geometry for `visual=1` warnings.
- **Automated reading:** whether JHOD accepts it at a 30-minute interval (17 POSTs a read per source). The terms allow free use and do not mention automated access.
- Under which terms NAVCEN's MSI files may be read automatically and kept in `fixtures/`: the service states none, and the site's home and Maritime Safety Information pages answered HTTP 403 (§2.20).
- Whether to read the aid discrepancy and temporary change layers (`discFedAid`, `discPriAid`, `tmpChange`: about 2 400 aids, keyed by `LNM_UID`, no dates) as warnings; Broadcast Notices to Mariners announce many such outages.
- Whether a NAVCEN layer whose query finds nothing is left unwritten, as `safeZoneLine_1` and `spaceOps_1` suggest; a notice withdrawn early as the last of its layer then stays listed until its `END_DATE`.
- Whether to show a NAVCEN polygon whose longitudes run past -180 (MSI 59003) by adding 360, instead of leaving it unlocated.
- Whether the year of `CREATE_DATE` stays fixed for a notice; the NAVCEN key depends on it.
- Whether the adapter should read the hidden "troubleshooting" notice on `/msi` and report the source as failing when it is shown.
