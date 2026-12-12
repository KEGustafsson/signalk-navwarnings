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
