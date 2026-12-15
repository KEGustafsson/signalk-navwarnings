import type { SourceAdapter } from "./adapter";
import { ccgS124 } from "./ccg-s124";
import { niord } from "./niord";
import { sjofartsverketNavtex, sjofartsverketVhf } from "./sjofartsverket";
import { ihmNavarea3 } from "./ihm-navarea3";
import { ltsaLt, transpordiametEe } from "./baltic-arcgis";
import { kystverketNavareaXix, kystverketCoastal } from "./kystverket";
import { amsa } from "./amsa";
import { ukhoRnw } from "./ukho";
import { hhiHr } from "./hhi";
import { shnNavareaVi, shnCoastal } from "./shn";
import { dhnNavareaXvi } from "./dhn";
import { ccgNavarea } from "./ccg-nis";
import { jcgNavareaXi, jcgNavtex } from "./jcg";
import { uscgNavcen } from "./navcen";
import { ngaHydroarc, ngaHydrolant, ngaHydropac, ngaNavareaIv, ngaNavareaXii } from "./nga";
import { PING_ADAPTERS } from "./ping";
import { traficom } from "./traficom";

/**
 * Every source this version can read. Adding a source is one adapter module
 * and one entry here: the settings schema, the polling, the store and the
 * coverage are built from this list.
 */
export const ADAPTERS: readonly SourceAdapter[] = [
  traficom,
  niord,
  sjofartsverketNavtex,
  sjofartsverketVhf,
  ccgS124,
  ihmNavarea3,
  ltsaLt,
  transpordiametEe,
  kystverketNavareaXix,
  kystverketCoastal,
  amsa,
  ukhoRnw,
  hhiHr,
  shnNavareaVi,
  shnCoastal,
  dhnNavareaXvi,
  ccgNavarea,
  jcgNavareaXi,
  jcgNavtex,
  uscgNavcen,
  ngaNavareaIv,
  ngaNavareaXii,
  ngaHydrolant,
  ngaHydropac,
  ngaHydroarc,
  ...PING_ADAPTERS
];
