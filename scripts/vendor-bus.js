#!/usr/bin/env node
"use strict";

// Copies the browser build of the reference Plotter Extensions client
// (signalk-plotterext-bus, MIT) into public/vendor/, where the extension
// pages import it from. Run by `npm run build`; the copy is not committed.

const fs = require("fs");
const path = require("path");

/**
 * Copies the client into `<publicDir>/vendor/plotterext-bus`, replacing what is there.
 * Returns the number of script files copied.
 */
function vendorBus(publicDir) {
  // The package exports only its entry points, so resolve one and walk up to dist/.
  const dist = path.dirname(require.resolve("signalk-plotterext-bus/extension"));
  const pkgDir = path.dirname(dist);
  const out = path.join(publicDir, "vendor", "plotterext-bus");
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const files = fs
    .readdirSync(dist)
    .filter((f) => f === "extension.js" || /^chunk-[A-Z0-9]+\.js$/.test(f));
  for (const f of files) {
    fs.copyFileSync(path.join(dist, f), path.join(out, f));
  }
  fs.copyFileSync(path.join(pkgDir, "LICENSE"), path.join(out, "LICENSE"));
  return files.length;
}

module.exports = { vendorBus };

if (require.main === module) {
  const publicDir = path.resolve(__dirname, "..", "public");
  const count = vendorBus(publicDir);
  console.log(
    `vendored ${count} files to ${path.relative(process.cwd(), publicDir)}/vendor/plotterext-bus`
  );
}
