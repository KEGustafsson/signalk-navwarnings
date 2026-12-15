/** The counts of the Japan Coast Guard's yearly lists, kept between reads (plan §2.2). */

/**
 * The count of items of each year whose list held some, kept until two reads in a row find
 * the year empty, and the years found empty once since. A year in `counts` is read on every
 * read, so a year that empties is asked for again before its warnings are withdrawn.
 */
export interface YearCounts {
  readonly counts: Map<number, number>;
  readonly emptiedOnce: Set<number>;
}

/** The years whose list held items and holds none now, for the first time. */
export function emptiedYears(listed: ReadonlyMap<number, number>, years: YearCounts): number[] {
  return [...listed.entries()]
    .filter(([y, n]) => n === 0 && years.counts.has(y) && !years.emptiedOnce.has(y))
    .map(([y]) => y);
}

/**
 * Records the counts of a read that was not stopped: a year empty on two reads in a row is
 * dropped. A year found empty once that did not answer this time starts its count again.
 */
export function recordCounts(listed: ReadonlyMap<number, number>, years: YearCounts): void {
  for (const y of [...years.emptiedOnce].filter((e) => !listed.has(e))) {
    years.emptiedOnce.delete(y);
  }
  for (const [y, n] of listed) {
    if (n > 0) {
      years.counts.set(y, n);
      years.emptiedOnce.delete(y);
    } else if (years.emptiedOnce.delete(y)) {
      years.counts.delete(y);
    } else if (years.counts.has(y)) {
      years.emptiedOnce.add(y);
    }
  }
}
