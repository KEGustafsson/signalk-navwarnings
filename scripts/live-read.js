#!/usr/bin/env node
"use strict";

// Reads every source adapter once from the network and prints what it got
// (docs/DEVELOPMENT-PLAN.md §11, Live reads). Not part of `npm test`: it needs
// the network. Run `npm run build` first; it uses the compiled adapters.
//
//   node scripts/live-read.js            every source
//   node scripts/live-read.js traficom   the named sources

const { ADAPTERS } = require("../lib/sources/registry");
const { safeRead } = require("../lib/sources/adapter");

async function main() {
  const wanted = process.argv.slice(2);
  const unknown = wanted.filter((id) => !ADAPTERS.some((a) => a.descriptor.id === id));
  if (unknown.length > 0) {
    console.error(`unknown source: ${unknown.join(", ")}`);
    console.error(`known: ${ADAPTERS.map((a) => a.descriptor.id).join(", ")}`);
    process.exitCode = 2;
    return;
  }
  let incomplete = 0;
  for (const adapter of ADAPTERS) {
    const d = adapter.descriptor;
    if (wanted.length > 0 && !wanted.includes(d.id)) {
      continue;
    }
    const read = await safeRead(adapter, {
      fetch,
      now: Date.now,
      signal: new AbortController().signal
    });
    const unlocated = read.warnings.filter((w) => w.geometry.length === 0);
    console.log(`${d.id} (${d.name}, ${d.area}) at ${read.at}`);
    console.log(`  read: ${read.outcome}`);
    if (read.outcome === "incomplete") {
      incomplete += 1;
      console.log(`  failure: ${read.failure.kind}: ${read.failure.detail}`);
    }
    console.log(`  warnings: ${read.warnings.length}, unlocated: ${unlocated.length}`);
    for (const w of unlocated) {
      console.log(`  unlocated ${w.key}: ${w.unlocatedReason ?? "no reason given"}`);
    }
    for (const w of read.warnings) {
      const shapes = w.geometry.map((g) => `${g.shape.type}/${g.provenance}`).join(", ");
      const ends = `until ${w.validUntil ?? "not stated"}`;
      const cancels = w.cancels.length === 0 ? "" : `  cancels ${w.cancels.join(", ")}`;
      console.log(
        `  ${w.key}  ${w.kind}  ${w.issued ?? "no issue time"}  ${ends}  [${shapes}]${cancels}`
      );
    }
  }
  // Not process.exit(): that can drop output still queued on a pipe.
  process.exitCode = incomplete > 0 ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
