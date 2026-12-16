/**
 * The sea regions the settings form groups the sources by, in the order it shows them. A
 * source is in the region of the waters it reports for; one that reports for a whole ocean is
 * in `oceans`. The NAVAREA in each title is that of the sources' own waters.
 */
export const SEA_REGIONS = [
  { id: "baltic", title: "Baltic Sea and the Danish straits (NAVAREA I)" },
  { id: "north-sea", title: "North Sea, the British Isles, the Channel and Norway (NAVAREA I)" },
  { id: "east-atlantic", title: "Bay of Biscay and the eastern Atlantic (NAVAREA II)" },
  { id: "mediterranean", title: "Mediterranean and Black Sea (NAVAREA III)" },
  { id: "north-america", title: "North America and the Caribbean (NAVAREA IV and XII)" },
  { id: "south-america", title: "South America (NAVAREA V, VI and XVI)" },
  { id: "indian-ocean", title: "Indian Ocean (NAVAREA VIII)" },
  {
    id: "asia-pacific",
    title: "East Asia, Australia and the western Pacific (NAVAREA X and XI)"
  },
  { id: "arctic", title: "Arctic (NAVAREA XVII to XXI)" },
  { id: "oceans", title: "Whole oceans: NGA's long-range warnings" }
] as const;

export type SeaRegion = (typeof SEA_REGIONS)[number]["id"];

export interface SeaRegionLabel {
  readonly id: SeaRegion;
  readonly title: string;
}

export function seaRegion(id: SeaRegion): SeaRegionLabel {
  const found = SEA_REGIONS.find((r) => r.id === id);
  return { id, title: found?.title ?? id };
}
