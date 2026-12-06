# Recorded source reads

`npm test` reads every source from these files, never from the network (AGENTS.md, Validation).
Each file is the body the source sent, byte for byte.

| Files                                                         | Source and request                                                                                                                                                                                         | Fetched              | Licence                                                                                                         |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------- |
| `traficom/2026-12-06/navigational_warnings_{p,l,a}.json`      | Traficom open WFS, `https://julkinen.traficom.fi/inspirepalvelu/avoin/wfs?service=WFS&version=2.0.0&request=GetFeature&typeNames=avoin:<layer>&outputFormat=application/json&srsName=EPSG:4326`, one file per layer | 2026-12-06 10:05 UTC | Finnish Transport and Communications Agency Traficom, CC BY 4.0 (<https://creativecommons.org/licenses/by/4.0/>) |
| `sjofartsverket/2026-12-06/Navtex.html`, `VHF.html` | Sjöfartsverket, `https://navvarn.sjofartsverket.se/en/Navigationsvarningar/Navtex` and `/VHF` | 2026-12-06 21:36 UTC | Swedish Maritime Administration (Sjöfartsverket). The pages state no licence or terms of use; the agency's rights-of-use page (last updated 2024-01-19) covers chart and maritime geographic information and does not name navigational warnings (plan §13) |

The Traficom read holds 6 point features, no line features and 5 area features: 11 warnings in
force.

The Sjöfartsverket NAVTEX page lists 25 warnings in force under 18 areas, its "Latest Update"
stamp 2026-12-06 20:18; the VHF page lists 12 under 15 areas. `BALTIC SEA NAV WARN 030/26` is on
both and under several areas of each.
