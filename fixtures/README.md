# Recorded source reads

`npm test` reads every source from these files, never from the network (AGENTS.md, Validation).
Each file is the body the source sent, byte for byte, except an excerpt, which is one field of a
body, decoded from JSON and stored as it was sent.

| Files                                                         | Source and request                                                                                                                                                                                         | Fetched              | Licence                                                                                                         |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------- |
| `traficom/2026-12-06/navigational_warnings_{p,l,a}.json`      | Traficom open WFS, `https://julkinen.traficom.fi/inspirepalvelu/avoin/wfs?service=WFS&version=2.0.0&request=GetFeature&typeNames=avoin:<layer>&outputFormat=application/json&srsName=EPSG:4326`, one file per layer | 2026-12-06 10:05 UTC | Finnish Transport and Communications Agency Traficom, CC BY 4.0 (<https://creativecommons.org/licenses/by/4.0/>) |
| `sjofartsverket/2026-12-06/Navtex.html`, `VHF.html` | Sjöfartsverket, `https://navvarn.sjofartsverket.se/en/Navigationsvarningar/Navtex` and `/VHF` | 2026-12-06 21:36 UTC | Swedish Maritime Administration (Sjöfartsverket). The pages state no licence or terms of use; the agency's rights-of-use page (last updated 2024-01-19) covers chart and maritime geographic information and does not name navigational warnings (plan §13) |
| `sjofartsverket/2026-12-12/Navtex.html` | Sjöfartsverket, `https://navvarn.sjofartsverket.se/en/Navigationsvarningar/Navtex` | 2026-12-12 08:39 UTC | The same as the pages of 2026-12-06: Swedish Maritime Administration (Sjöfartsverket), no licence or terms of use stated (plan §13) |
| `niord/2026-12-07/messages.json` | Niord at the Danish Maritime Authority's address, `https://niord.dma.dk/rest/public/v1/messages?mainType=NW&lang=en&dateFormat=ISO_8601` | 2026-12-07 01:43 UTC | Danish Emergency Management Agency (Beredskabsstyrelsen), CC BY 4.0 (<https://creativecommons.org/licenses/by/4.0/>), as the EU data portal's record of the Niord API states, read 2026-12-11 (plan §2.8) |
| `niord/2026-12-09/NW-474-26.details.html` | Niord, the same request: the value of `parts[0].descs[0].details` of message `NW-474-26`, an excerpt, not the whole body | 2026-12-09 18:47 UTC | The same as the list above: Danish Emergency Management Agency (Beredskabsstyrelsen), CC BY 4.0 (<https://creativecommons.org/licenses/by/4.0/>), as the EU data portal's record of the Niord API states, read 2026-12-11 (plan §2.8) |
| `ccg-s124/2026-12-12/summary.json`, `objects.json` | Canadian Coast Guard S-124 trial over SECOM, `https://s124.ccg-gcc.gc.ca/api/secom/v1/object/summary?dataProductType=S124` and `/object?dataProductType=S124`: 8 of the 1547 summary items and their 8 datasets, each item and dataset object as sent, in a body cut down to them, with `pagination.totalItems` set to 8 | 2026-12-12 09:58 UTC | Canadian Coast Guard. The service states no terms; the CCG Open Information Licence (<https://www.canada.ca/en/canadian-coast-guard/corporate/publications/open-information-licence.html>) is the closest published one (plan §2.9, §13) |
| `ihm-navarea-iii/2026-12-12/Index_navareas_eng.xml`, `stale-Index_Navareas_eng.xml` | Instituto Hidrográfico de la Marina (IHM, Spain), NAVAREA III coordinator, `https://armada.defensa.gob.es/ihm/XML/Index_navareas_eng.xml`; and `…/Index_Navareas_eng.xml` (capital N), stored as `stale-Index_Navareas_eng.xml` so the two names differ on a case-insensitive file system | 2026-12-12 11:07 and 11:09 UTC | Instituto Hidrográfico de la Marina. The service states no terms; the Armada's legal notice (<https://armada.defensa.gob.es/ArmadaPortal/page/Portal/ArmadaEspannola/iniciolegal/prefLang-es/>) reserves all intellectual property rights and does not address reuse (plan §13) |
| `ltsa-lt/2026-12-12/3.count.json`, `3.json`, `{0,1,2}.count.json`, `{0,1,2}.geojson`, `3.metadata.json` | LTSA, `https://hydro.eltsa.lt/arcgis/rest/services/Hosted/MaritimeWarnings_LT/FeatureServer`: `/3/query?where=status=2` with `returnCountOnly=true`, then its rows (`outFields=*&orderByFields=objectid&resultRecordCount=1000&f=json`); `/<layer>/query?where=warn_globalid IN (<the 10 globalids>)` with `returnCountOnly=true`, then its features (`outSR=4326&f=geojson`); `3.metadata.json` is `/3?f=json` | 2026-12-12 11:18 UTC | Lithuanian Transport Safety Administration (LTSA). The service states no licence or terms; `copyrightText` is empty (plan §13) |
| `transpordiamet-ee/2026-12-12/4.count.json`, `4.json`, `{0,1,2}.count.json`, `{0,1,2}.geojson`, `4.metadata.json` | Transpordiamet, `https://gis.transpordiamet.ee/arcgis/rest/services/navigatsioonihoiatused/nav_hoiatused_avalik/MapServer`: the same requests on table 4 and layers 0–2 for the 11 globalids; `4.metadata.json` is `/4?f=json` | 2026-12-12 11:18 UTC | Estonian Transport Administration (Transpordiamet). The service states no licence or terms; `copyrightText` is empty (plan §13) |
| `kystverket-navarea-xix/2026-12-12/navareaxixvarsler.html`, `kystverket-coastal/2026-12-12/navigasjonsvarsler.html` | Kystverket, `https://kyvreports.kystverket.no/NavcoReport/navareaxixvarsler.aspx` and `/navigasjonsvarsler.aspx` | 2026-12-12 11:07 UTC | Norwegian Coastal Administration (Kystverket). The pages state no licence or terms of use (plan §13) |
| `amsa/2026-12-12/Home.html` | AMSA Maritime Safety Information, `https://www.operations.amsa.gov.au/AMSA.Web.MSIPublication/Home`, a plain GET | 2026-12-12 11:07 UTC | Australian Maritime Safety Authority (AMSA), RCC Australia. Terms not read: `https://www.amsa.gov.au/copyright` answered HTTP 403 to an automated GET on 2026-12-12 (plan §13) |
| `amsa/2026-12-14/Home.html` | AMSA Maritime Safety Information, `https://www.operations.amsa.gov.au/AMSA.Web.MSIPublication/Home`, a plain GET | 2026-12-14 01:39 UTC | The same as the page of 2026-12-12: Australian Maritime Safety Authority (AMSA), RCC Australia; terms not read (plan §13). Kept for NAVAREA X 135/26, which ends `NNNNNNNN`, and the space debris areas of 135/26 and 136/26 west of 90°E |
| `amsa/2026-12-17/Home.html` | AMSA Maritime Safety Information, `https://www.operations.amsa.gov.au/AMSA.Web.MSIPublication/Home`, a plain GET | 2026-12-17 09:11 UTC | The same as the page of 2026-12-12: Australian Maritime Safety Authority (AMSA), RCC Australia; terms not read (plan §13). Kept for AUSCOAST WARNING 392/26, listed word for word under areas G and H |
| `ukho-rnw/2026-12-12/RadioNavigationalWarnings.html` | UK Hydrographic Office, `https://msi.admiralty.co.uk/RadioNavigationalWarnings` | 2026-12-12 11:08 UTC | UK Hydrographic Office. The site states no terms of use; its footer says "© Crown copyright 2026 UK Hydrographic Office" (plan §13) |
| `ukho-rnw/2026-12-17/RadioNavigationalWarnings.html` | UK Hydrographic Office, `https://msi.admiralty.co.uk/RadioNavigationalWarnings` | 2026-12-17 09:21 UTC | The same as the UKHO page of 2026-12-12. Kept for the rig list NAVAREA I 262/26 and the platform names of WZ 767/26 and 804/26 |
| `hhi-hr/2026-12-12/radio-navigational-warnings.html` | Hydrographic Institute of the Republic of Croatia (HHI), `https://www.hhi.hr/en/e-services/radio-navigational-warnings` | 2026-12-12 11:08 UTC | HHI. The page states no terms; its footer says "Copyright 2026 by HHI" (plan §13) |
| `hhi-hr/2026-06-18/radio-navigational-warnings.html` | The same HHI page as the Internet Archive holds it, `https://web.archive.org/web/20260618141434id_/https://www.hhi.hr/en/e-services/radio-navigational-warnings` | archived 2026-06-18 14:14 UTC, fetched 2026-12-12 11:12 UTC | The same as the HHI page of 2026-12-12 |
| `shn-navarea-vi/2026-12-12/RadioavisosNauticos-op8.html` | Servicio de Hidrografía Naval, Argentina, NAVAREA VI warnings in force, `https://www.hidro.gov.ar/nautica/RadioavisosNauticos.asp?op=8` | 2026-12-12 11:07 UTC | Servicio de Hidrografía Naval. No terms of use stated; the site footer reads "© Copyright - Todos los Derechos Reservados - Servicio de Hidrografía Naval" (plan §13) |
| `shn-coastal/2026-12-12/RadioavisosNauticos-op9.html` | Servicio de Hidrografía Naval, Argentina, coastal warnings in force, `https://www.hidro.gov.ar/nautica/RadioavisosNauticos.asp?op=9` | 2026-12-12 11:07 UTC | The same as the NAVAREA VI page (plan §13) |
| `dhn-navarea-xvi/2026-12-12/radioavisos-warnings.html` | Dirección de Hidrografía y Navegación, Peru, NAVAREA XVI, `https://www.dhn.mil.pe/portal/navarea/radioavisos-warnings` | 2026-12-12 11:07 UTC | Dirección de Hidrografía y Navegación (DIHIDRONAV). The service states no terms (plan §13) |
| `dhn-navarea-xvi/2026-12-22/radioavisos-warnings.html` | Dirección de Hidrografía y Navegación, Peru, NAVAREA XVI, `https://www.dhn.mil.pe/portal/navarea/radioavisos-warnings` | 2026-12-22 21:29 UTC | Dirección de Hidrografía y Navegación (DIHIDRONAV). The service states no terms (plan §13) |
| `ccg-navarea/2026-12-12/search-navareas-page1.html`, `search-navareas-page2.html` | Canadian Coast Guard Navigational Warnings information system, `https://nis.ccg-gcc.gc.ca/public/rest/messages/en/search-navareas?page=<n>&maxHits=40`, pages 1 and 2 | 2026-12-12 11:10 UTC | Canadian Coast Guard. The site links the Government of Canada terms and conditions (<https://www.canada.ca/en/transparency/terms.html>, dated 2025-09-05): non-commercial reproduction with due diligence on accuracy, the title, the author and a note that it is a copy of the version at its address; commercial redistribution needs written permission |
| `jcg-navarea-xi/2026-12-12/list-{2012..2027}.xml`, `texts.html`; `jcg-navtex/2026-12-12/` the same | Japan Coast Guard, Hydrographic and Oceanographic Department: `POST https://www1.kaiho.mlit.go.jp/TUHO/keiho/cgi/warnings.cgi` with `YEAR=<year>&TYPE=NAVAREA11&LANG=EG` (`TYPE=NAVTEX` for `jcg-navtex`), one file per year; `texts.html`: `POST .../cgi/disp_warnings.cgi` with `TYPE=<type>&TANA=<tana>:<tana>:...&LANG=EG`, every listed key in list order | 2026-12-12 11:21 UTC | JHOD terms of use, set 2016-01-27 under the Government of Japan Standard Terms of Use 2.0 (<https://www1.kaiho.mlit.go.jp/copyright.html>): free use, commercial included, with the source and the page's address named and edited content marked as edited (plan §2.19) |
| `uscg-navcen/2026-12-12/fileIndexNew.json`, `<layer>_1.geojson` (29 files) | USCG NAVCEN MSI, `https://navcen.uscg.gov/sites/default/files/msi/fileIndexNew.json` and `https://navcen.uscg.gov/sites/default/files/msi/<layer>_<n>.geojson` for each of the 33 notice layers whose `counter` is not 0; the index read again after the files was the same | 2026-12-12 11:16 UTC | U.S. Coast Guard Navigation Center (NAVCEN). The service states no licence or terms; the site's home and Maritime Safety Information pages answered HTTP 403 (plan §2.20, §13) |
| `nga-msi/2026-12-15/DailyMem{IV,XII,LAN,PAC,ARC}.txt` | NGA Maritime Safety Information, `https://msi.nga.mil/apology_objects/DailyMem{IV,XII,LAN,PAC,ARC}.txt`, the files the MSI portal's maintenance page links; each stamped `IN FORCE AS OF 091440Z DEC` | 2026-12-15 07:12 UTC | U.S. National Geospatial-Intelligence Agency, a work of the U.S. Government, not under copyright in the U.S. (17 U.S.C. § 105); the page states no terms (plan §2.21) |
| `nga-msi/2026-12-22/DailyMemARC.txt` | NGA Maritime Safety Information, `https://msi.nga.mil/apology_objects/DailyMemARC.txt`; stamped `IN FORCE AS OF 221530Z DEC`, last modified 2026-12-22 15:41 UTC | 2026-12-22 21:29 UTC | The same as the files of 2026-12-15 (plan §2.21) |
| `ping/2026-12-15/<series>_{fr,en}.xml` | PING REST API v2, `https://services.ping-info-nautique.fr/nw/v2/Get_NW_Messages?nameOfSeries=<series>&lang={fr,en}`, the 21 series in French and the 7 given in English too | 2026-12-15 10:26 UTC | Shom and DGAMPA, PING; Licence Ouverte 2.0 (Etalab), cited as "PING, https://portail.ping-info-nautique.fr/, 2026-12-15" (PING terms of use §8.3; plan §2.22) |

The Traficom read holds 6 point features, no line features and 5 area features: 11 warnings in
force.

The Sjöfartsverket NAVTEX page lists 25 warnings in force under 18 areas, its "Latest Update"
stamp 2026-12-06 20:18; the VHF page lists 12 under 15 areas. `BALTIC SEA NAV WARN 030/26` is on
both and under several areas of each.

The Sjöfartsverket NAVTEX page of 2026-12-12 lists 27 warnings in force under 18 areas, its
"Latest Update" stamp 2026-12-12 07:07. Kattegat lists `DANISH NAV WARN 482` in bold without its
year; the warning's text opens with `DANISH NAV WARN 482/26`.

The Niord list holds 35 messages: 8 navigational warnings (`dma-nw`), 18 local warnings
(`dma-nw-local`) and 9 firing exercises (`dma-fe`). `NW-469-26` and `NW-473-26` are also on the
Sjöfartsverket NAVTEX page of 2026-12-06 as `DANISH NAV WARN 469/26` and `473/26`.

`NW-474-26.details.html` holds Niord's `&raquo;` and `&laquo;` references, which no other recording
has. A later read of the whole list could not be recorded: Niord answered HTTP 503 on 2026-12-10.

The Canadian S-124 recording holds 8 warnings chosen for what they show:
- `NW-C-5079-26`: a point with an aid's number in its text;
- `NW-M-1802-26`: `cancellationDate` and `dateEnd`;
- `NW-P-1695-26` and `NW-P-1675-26`: a `References` cancellation each, the second with an area and
  a point;
- `NW-N-0871-26`: a Grand Banks mooring at 47.7W;
- `NW-C-4869-26`: a line;
- `NW-P-1499-26`: a circle by centre point;
- `NW-A-0083-23`: no geometry.

The IHM file of 2026-12-12 is dated 11/12/2026 and holds 15 NAVAREA III warnings; its bulletin
NAVAREA III 0186/26, "IN FORCE ON 08 DEC 26 AT 0600 UTC", lists the same 15. The capital-N file,
served the same day with `Last-Modified` 2026-01-30, is dated 30/01/2026 and holds 12, its bulletin
0012/26 of 27 JAN 26.

The LTSA read holds 10 warnings in force of the table's 288 rows, with 1 point, 1 line and 10 area
features. `LITHUANIAN NAV WARN 092/26` is also on the Sjöfartsverket NAVTEX page of 2026-12-12. The
Transpordiamet read holds 11 warnings with 26 points, no line and 4 areas; `188/26` and `203/26`
are on that page. The `metadata.json` files hold the coded values of `status`, `geometry_exists`,
`warning_output` and Estonia's `area_eng`.

The NAVAREA XIX page of 2026-12-12 holds 4 warnings, 145/26, 144/26, 142/26 and 114/26. 145/26 is the in-force bulletin and lists `2026 SERIES: 114, 142, 144, 145.`; its `__VIEWSTATE` states `_!ItemCount` 4. The coastal page holds 15 warnings, 427/2026 to 490/2026, each with Norwegian and English text and one position; its `__VIEWSTATE` states 15. 144/26 has an area with corners lettered `A:` to `E:`.

The AMSA page, stamped "current at 121107 UTC Dec 26", lists 20 messages: 1 sea safety message,
5 NAVAREA X warnings and 14 AUSCOAST warnings under areas C, D, E, G and H; A, B and F are nil. Its
CRLF line ends are kept. NAVAREA X 129/26 and AUSCOAST WARNING 347/26 write the minute mark as a
grave accent (`12-24.93` S`); AUSCOAST WARNING 389/26 writes a longitude without its dash
(`15149.00 E`).

The AMSA page of 2026-12-17, stamped "current at 170911 UTC Dec 26", lists 20 messages and 19
warnings: no sea safety message, so Part 1 is its heading and its rule; 7 NAVAREA X warnings; and
13 AUSCOAST messages under areas D, E, G and H, AUSCOAST WARNING 392/26 word for word under both G
and H.

The UKHO page lists 20 warnings in force: 5 NAVAREA I (61, 247, 248, 259 and 260/26) and 15 WZ. It is stamped "were in force at: 111534 UTC Dec 26". NAVAREA I 260/26 is the in-force bulletin, `2026 SERIES: 61, 247, 248, 259, 260`. 61/26 is the table's last row. The page uses CRLF line endings.

The UKHO page of 2026-12-17 lists 23 warnings in force and is stamped "were in force at: 151842 UTC
Dec 26". NAVAREA I 262/26 is the rig list that cancels 259/26: 41 rigs in groups headed by bands
of latitude (`NORTH SEA: 55N TO 60N, EAST OF 5W`), each rig with its field's name (`ACP P18-A`).

The HHI page of 2026-12-12 lists 10 warnings under "Radio Navigational Warnings in force 11. 12. 2026. 15:07 LT". Three give no position. The copy of 2026-06-18 lists 14, among them the bulletin 179/2026, which names 10 warnings in force; all 10 are on that page. 171/2026 is in the category `NAVAREA - NAVTEX`.

The SHN NAVAREA VI page lists 3 warnings in force, 0391, 0424 and 0425 of 2026, in English and in Spanish, both lists stamped 12/12/2026. The Spanish text of 0424 has a beacon, `1718 ... BALIZA PATAGONIA`, that the English one lacks. The SHN coastal page lists 21 warnings in force in series M (2), N (3), O (2), P (9), Q (2) and R (3), both lists stamped 12/12/2026. `COSTERO Q - 0172-2026` writes its corners `35-20,680´(S) 056-26,320´(W)`.

The DHN page holds bulletins 680-2026 (DEC 06 1700 UTC) to 691-2026 (DEC 12 0500 UTC). 691 names `SERIE:110`: one warning, `NAVAREA XVI 110/26`. Bulletins 680 to 687 give 103/26, and 680 to 690 give 108/26, in degrees, minutes and seconds: 103/26 one position, the Punta Thomas lighthouse, and 108/26 the four corners of an area.

The DHN page of 2026-12-22 holds bulletins 701-2026 (DEC 17 0500 UTC) to 712-2026 (DEC 22 1700 UTC). 701 to 704 name `SERIE:110`; 705 to 712 name `SERIE:110-113` and give two warnings, 110/26 and 113/26, the space debris area of 23 December to 22 January.

The NAVAREA list holds 69 warnings, 40 on page 1 and 29 on page 2, among them the in-force bulletins `NAVAREA XVII 155/2026` (25 numbers) and `NAVAREA XVIII 168/2026` (44 numbers); the 69 are exactly those numbers. Each page is about 1.1 MB, 0.93 MB of it the search form's option lists; no request gives a smaller page.

The JCG NAVAREA XI read lists 33 warnings in force in 9 of the years 2012 to 2026, 17 of them of
2026; the NAVTEX read lists 60 in 7 years, 50 of 2026. The other years' files are the 13 bytes
`<opt></opt>\n`, the service's answer to an empty year and also to a request it does not
understand. `texts.html` holds the texts in the order asked, parted by `<hr><br>`, each line ended
by `\r\r<br>` and each text by a blank `\r<br>`. NAVTEX 2408/26 has no "Date" in its header.

The NGA HYDROARC list of 2026-12-22 heads 43 warnings. The first, the bulletin HYDROARC 380/26, has
a mistyped time before it, `1815437Z DEC 26`, and numbers the other 42.

The NAVCEN recording holds 1 319 notices in 29 files, 2.5 MB: 755 points, 41 lines and 523 areas, one of them the MultiPolygon of MSI 59003 with longitudes past -180. `safeZoneLine_1` (written 2026-12-09) and `spaceOps_1` (2026-11-25) were not rewritten by later runs and hold one notice each whose `END_DATE` had passed (MSI 60050, 57803). The index's layers with a counter of 0 have no file (`bridgeLine_1` answers 404).
