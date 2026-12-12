#!/usr/bin/env node
"use strict";

// Opens Freeboard-SK on a running server in headless Firefox, at a position
// and zoom, with chosen warning regions selected, and saves a screenshot
// (docs/DEVELOPMENT-PLAN.md §11, Freeboard-SK trial). Firefox is driven over
// WebDriver BiDi with Node's own WebSocket: no browser driver to install.
// Not part of `npm test`: it needs a server and Firefox.
//
//   node scripts/freeboard-view.js --at 59.849,23.263 --zoom 12 --regions all
//
// --server URL       the Signal K server (default http://localhost:3000)
// --at LAT,LON       the map centre (default the vessel's position)
// --zoom N           the map zoom (default 12)
// --regions WHICH    none, all (every warning region the server lists) or ids,
//                    comma separated (default all)
// --out FILE         the screenshot (default freeboard-view.png)
// --wait SECONDS     time for the map to draw after loading (default 20)
// --firefox PATH     the Firefox binary (default firefox)

const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PORT = 9333 + Math.floor(Math.random() * 500);
/** Seconds to wait for an answer to one command, and for Freeboard-SK to write its settings. */
const COMMAND_S = 60;
const START_S = 60;

function options(argv) {
  const o = {
    server: "http://localhost:3000",
    at: undefined,
    zoom: 12,
    regions: "all",
    out: "freeboard-view.png",
    wait: 20,
    firefox: "firefox"
  };
  for (let i = 0; i < argv.length; i += 2) {
    const [name, value] = [argv[i], argv[i + 1]];
    const key = (name ?? "").replace(/^--/, "");
    if (!(key in o) || value === undefined) {
      throw new Error(`unknown option or missing value: ${name}`);
    }
    o[key] = value;
  }
  const [zoom, wait] = [o.zoom, o.wait];
  o.zoom = number(zoom);
  o.wait = number(wait);
  if (!Number.isFinite(o.zoom)) {
    throw new Error(`--zoom takes a number: "${zoom}"`);
  }
  if (!Number.isFinite(o.wait) || o.wait < 0) {
    throw new Error(`--wait takes seconds, 0 or more: "${wait}"`);
  }
  if (o.at !== undefined) {
    const [lat, lon] = o.at.split(",").map(number);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error(`--at takes LAT,LON: ${o.at}`);
    }
    o.at = { lat, lon };
  }
  return o;
}

/** A number written out; a blank operand is not 0, as `Number` would make it. */
function number(text) {
  if (typeof text === "number") {
    return text;
  }
  return typeof text === "string" && text.trim() !== "" ? Number(text) : NaN;
}

/** The most a server answer may hold; the plugin's regions are a few hundred kB. */
const MAX_BYTES = 16 * 1024 * 1024;

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  const chunks = [];
  let size = 0;
  const reader = res.body?.getReader();
  for (;;) {
    const part = reader === undefined ? { done: true } : await reader.read();
    if (part.done) {
      break;
    }
    size += part.value.byteLength;
    if (size > MAX_BYTES) {
      await reader?.cancel().catch(() => undefined);
      throw new Error(`${url} answered more than ${MAX_BYTES} bytes`);
    }
    chunks.push(part.value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** The ids of the regions to select: this plugin's, named, or none. */
async function regionIds(o) {
  if (o.regions === "none") {
    return [];
  }
  if (o.regions !== "all") {
    return o.regions.split(",").filter((id) => id !== "");
  }
  const regions = await getJson(`${o.server}/signalk/v2/api/resources/regions`);
  return Object.entries(regions)
    .filter(([, r]) => r?.feature?.properties?.navWarning !== undefined)
    .map(([id]) => id);
}

async function centre(o) {
  if (o.at !== undefined) {
    return o.at;
  }
  const p = await getJson(`${o.server}/signalk/v1/api/vessels/self/navigation/position/value`);
  return { lat: p.latitude, lon: p.longitude };
}

/** Waits `ms`, or less when `signal` aborts. */
const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

/**
 * A BiDi session: `send` resolves with the result of one command, `events` collects the rest.
 * Tries until 30 s have passed or `signal` aborts; either closes the socket being opened.
 */
async function connect(signal) {
  const deadline = Date.now() + 30000;
  for (;;) {
    signal.throwIfAborted();
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/session`);
      await new Promise((resolve, reject) => {
        const settle = (f, value) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
          f(value);
        };
        const giveUp = (error) => {
          ws.close();
          settle(reject, error);
        };
        const abort = () => giveUp(signal.reason);
        // A port that takes the connection and never answers stops at the deadline too.
        const timer = setTimeout(
          () => giveUp(new Error("no WebSocket handshake")),
          Math.max(0, deadline - Date.now())
        );
        signal.addEventListener("abort", abort, { once: true });
        ws.onopen = () => settle(resolve);
        ws.onerror = (e) => settle(reject, e);
      });
      let next = 0;
      /** Commands sent and not yet answered, each with its settle function. */
      const pending = new Map();
      const events = [];
      ws.onmessage = (m) => {
        const d = JSON.parse(String(m.data));
        if (d.id !== undefined && pending.has(d.id)) {
          pending.get(d.id)(d);
        } else if (d.method !== undefined) {
          events.push(d);
        }
      };
      // A command Firefox can no longer answer fails, so main reaches its cleanup.
      ws.onclose = (c) => {
        for (const settle of [...pending.values()]) {
          settle({ type: "error", message: `connection closed (${c.code})` });
        }
      };
      const send = (method, params = {}) =>
        new Promise((resolve, reject) => {
          const id = ++next;
          const timer = setTimeout(
            () => pending.get(id)?.({ type: "error", message: `no answer in ${COMMAND_S} s` }),
            COMMAND_S * 1000
          );
          pending.set(id, (d) => {
            clearTimeout(timer);
            pending.delete(id);
            if (d.type === "error") {
              reject(new Error(`${method}: ${d.message}`));
            } else {
              resolve(d.result);
            }
          });
          ws.send(JSON.stringify({ id, method, params }));
        });
      return { ws, send, events };
    } catch (e) {
      signal.throwIfAborted();
      if (Date.now() >= deadline) {
        throw new Error("Firefox did not open its remote port", { cause: e });
      }
      await sleep(500, signal);
    }
  }
}

async function main() {
  const o = options(process.argv.slice(2));
  const [at, ids] = await Promise.all([centre(o), regionIds(o)]);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "freeboard-view-"));
  let firefox;
  let session;
  try {
    firefox = spawn(
      o.firefox,
      [
        "--headless",
        `--remote-debugging-port=${PORT}`,
        "--profile",
        profile,
        "--width=1400",
        "--height=900"
      ],
      { stdio: "ignore" }
    );
    // A browser that cannot start (a missing executable) stops the connection attempts, so the
    // failure reaches the cleanup at once.
    const startFailed = new AbortController();
    firefox.once("error", (e) =>
      startFailed.abort(new Error(`Firefox did not start: ${e.message}`))
    );
    session = await connect(startFailed.signal);
    const { send, events } = session;
    await send("session.new", { capabilities: {} });
    await send("session.subscribe", { events: ["network.responseCompleted"] });
    const { contexts } = await send("browsingContext.getTree", {});
    const context = contexts[0].context;
    const app = `${o.server}/@signalk/freeboard-sk/`;
    await send("browsingContext.navigate", { context, url: app, wait: "complete" });
    // Freeboard-SK writes its settings once it has started; they are changed after that.
    const started = Date.now() + START_S * 1000;
    for (;;) {
      const ready = await send("script.evaluate", {
        expression: `localStorage.getItem("freeboard_config") !== null`,
        target: { context },
        awaitPromise: false
      });
      if (ready.result?.value === true) {
        break;
      }
      if (Date.now() > started) {
        throw new Error(`Freeboard-SK wrote no settings in ${START_S} s`);
      }
      await sleep(500);
    }
    const settings = {
      center: [at.lon, at.lat],
      zoom: o.zoom,
      regions: ids
    };
    const applied = await send("script.callFunction", {
      functionDeclaration: `(s) => {
        const c = JSON.parse(localStorage.getItem("freeboard_config"));
        c.map.center = s.center; c.map.zoomLevel = s.zoom; c.selections.regions = s.regions;
        localStorage.setItem("freeboard_config", JSON.stringify(c));
      }`,
      arguments: [
        { type: "object", value: Object.entries(settings).map(([k, v]) => [k, toRemote(v)]) }
      ],
      target: { context },
      awaitPromise: false
    });
    if (applied.type === "exception") {
      throw new Error(`settings: ${applied.exceptionDetails?.text ?? "not applied"}`);
    }
    events.length = 0;
    await send("browsingContext.reload", { context, wait: "complete" });
    await sleep(o.wait * 1000);
    const selected = await send("script.evaluate", {
      expression: `JSON.parse(localStorage.getItem("freeboard_config")).selections.regions.length`,
      target: { context },
      awaitPromise: false
    });
    const shot = await send("browsingContext.captureScreenshot", { context });
    fs.writeFileSync(o.out, Buffer.from(shot.data, "base64"));
    const asked = events
      .filter((e) => e.method === "network.responseCompleted")
      .map((e) => `${e.params.response.status} ${e.params.request.url}`)
      .filter((line) => /\/resources\/(notes|regions)/.test(line));
    console.log(`Freeboard-SK at ${at.lat},${at.lon} zoom ${o.zoom}: ${o.out}`);
    console.log(`  regions selected: ${selected.result?.value} of ${ids.length} asked`);
    for (const line of [...new Set(asked)]) {
      console.log(`  ${line}`);
    }
  } finally {
    session?.ws.close();
    // Firefox writes to its profile while it exits, so the profile goes once it has.
    if (firefox?.pid !== undefined && firefox.exitCode === null && firefox.signalCode === null) {
      const exited = new Promise((resolve) => firefox.once("exit", resolve));
      firefox.kill();
      await Promise.race([exited, sleep(5000)]);
    }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** A BiDi remote value for a JSON value. */
function toRemote(v) {
  if (Array.isArray(v)) {
    return { type: "array", value: v.map(toRemote) };
  }
  if (typeof v === "number") {
    return { type: "number", value: v };
  }
  if (typeof v === "string") {
    return { type: "string", value: v };
  }
  return { type: "null" };
}

main().catch((e) => {
  console.error(e?.message ?? e);
  process.exitCode = 1;
});
