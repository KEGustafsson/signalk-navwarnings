# Recorded source reads

`npm test` reads every source from these files, never from the network (AGENTS.md, Validation).
Each file is the body the source sent, byte for byte.

| Files                                                         | Source and request                                                                                                                                                                                         | Fetched              | Licence                                                                                                         |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------- |
| `traficom/2026-12-06/navigational_warnings_{p,l,a}.json`      | Traficom open WFS, `https://julkinen.traficom.fi/inspirepalvelu/avoin/wfs?service=WFS&version=2.0.0&request=GetFeature&typeNames=avoin:<layer>&outputFormat=application/json&srsName=EPSG:4326`, one file per layer | 2026-12-06 10:05 UTC | Finnish Transport and Communications Agency Traficom, CC BY 4.0 (<https://creativecommons.org/licenses/by/4.0/>) |

The Traficom read holds 6 point features, no line features and 5 area features: 11 warnings in
force.
