import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeHeading } from "./lib/geo.js";
import { loadPolars, POLAR_TYPES } from "./lib/polar.js";
import { CENTER, layCourse, spawnPoint } from "./lib/race.js";
import { STEP_MS, stepBoat, withWind } from "./lib/simulate.js";
import { getCachedWind } from "./lib/wind.js";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(ROOT, "public");
const STATE_PATH = join(ROOT, "data", "state.json");
const WIND_CACHE_PATH = join(ROOT, "data", "wind-cache.json");
const PORT = Number(process.env.PORT || 3000);
const TICK_MS = Number.isFinite(Number(process.env.TICK_MS)) && Number(process.env.TICK_MS) >= 1000
  ? Number(process.env.TICK_MS)
  : STEP_MS;

const PROXY_HOSTS = new Set(["tiles.open-meteo.com", "openmeteo.s3.amazonaws.com"]);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
};

const polars = loadPolars();
let state = null;
let nextTickAt = 0;
let queue = Promise.resolve();

function enqueue(task) {
  const run = queue.then(task, task);
  queue = run.then(
    () => {},
    () => {},
  );
  return run;
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function publicState() {
  return {
    boats: state.boats,
    course: state.course,
    nextTickAt: new Date(nextTickAt).toISOString(),
    stepMs: STEP_MS,
  };
}

function loadState() {
  if (!existsSync(STATE_PATH)) return null;
  const parsed = JSON.parse(readFileSync(STATE_PATH, "utf8"));
  if (!parsed?.course || !Array.isArray(parsed.boats)) {
    throw new Error("data/state.json is missing course or boats");
  }
  return parsed;
}

function saveState() {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`);
}

function blankBoat(name, polar, heading, point) {
  return {
    name,
    polar,
    latitude: point.latitude,
    longitude: point.longitude,
    heading,
    speed: 0,
    wind: null,
    leg: 0,
    status: "prestart",
    finishedAt: null,
  };
}

function currentWind() {
  return getCachedWind({
    path: WIND_CACHE_PATH,
    latitude: CENTER.latitude,
    longitude: CENTER.longitude,
  });
}

async function createInitialState() {
  let wind;
  try {
    wind = await currentWind();
  } catch (error) {
    console.error("Wind unavailable, laying a north-south course.", error.message);
    wind = { speed: 10, direction: 0 };
  }
  const course = layCourse(wind.direction);
  const boat = withWind(blankBoat("Juno", "j_70", course.upwind, course.spawn), polars.j_70, wind);
  return { course, boats: [boat] };
}

async function refreshSpeeds() {
  let wind;
  try {
    wind = await currentWind();
  } catch (error) {
    console.error("Wind cache unavailable.", error.message);
  }
  state.boats = state.boats.map((boat) => {
    if (boat.status === "finished") return { ...boat, speed: 0 };
    if (!wind) return boat;
    return withWind(boat, polars[boat.polar], wind);
  });
  saveState();
}

async function runTick() {
  let wind;
  try {
    wind = await currentWind();
  } catch (error) {
    console.error("Wind cache unavailable.", error.message);
  }
  state.boats = state.boats.map((boat) => {
    if (boat.status === "finished") return boat;
    const sample = wind ?? boat.wind;
    if (!sample) return boat;
    return stepBoat(boat, polars[boat.polar], sample, state.course, STEP_MS);
  });
  saveState();
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(Object.assign(new Error("body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error("invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function nameError(name) {
  if (typeof name !== "string" || name.trim().length < 1 || name.trim().length > 40) {
    return "name must be 1-40 characters";
  }
  if (/[\u0000-\u001f]/.test(name)) return "name has invalid characters";
  return null;
}

async function sampleBoat(boat) {
  try {
    return withWind(boat, polars[boat.polar], await currentWind());
  } catch (error) {
    console.error(`Wind for ${boat.name} failed.`, error.message);
    return boat;
  }
}

async function createBoat(body) {
  const error = nameError(body.name);
  if (error) return { status: 400, body: { error } };
  const name = body.name.trim();
  if (state.boats.some((boat) => boat.name === name)) {
    return { status: 409, body: { error: "name already exists" } };
  }
  if (!POLAR_TYPES.includes(body.polar)) return { status: 400, body: { error: "unknown polar" } };
  let heading;
  try {
    heading = normalizeHeading(body.heading ?? state.course.upwind);
  } catch {
    return { status: 400, body: { error: "heading must be a number" } };
  }
  let boat = blankBoat(name, body.polar, heading, spawnPoint(state.course, state.boats.length));
  boat = await sampleBoat(boat);
  state.boats.push(boat);
  saveState();
  return { status: 201, body: boat };
}

function updateHeading(name, body) {
  const index = state.boats.findIndex((boat) => boat.name === name);
  if (index === -1) return { status: 404, body: { error: "boat not found" } };
  let heading;
  try {
    heading = normalizeHeading(body.heading);
  } catch {
    return { status: 400, body: { error: "heading must be a number" } };
  }
  const boat = { ...state.boats[index], heading };
  state.boats[index] = boat.wind && boat.status !== "finished" ? withWind(boat, polars[boat.polar], boat.wind) : boat;
  saveState();
  return { status: 200, body: state.boats[index] };
}

function deleteBoat(name) {
  const next = state.boats.filter((boat) => boat.name !== name);
  if (next.length === state.boats.length) return { status: 404, body: { error: "boat not found" } };
  state.boats = next;
  saveState();
  return { status: 204, body: null };
}

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/state") {
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/tick") {
    await enqueue(() => runTick());
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/boats") {
    const body = await readJson(req);
    const result = await enqueue(() => createBoat(body));
    sendJson(res, result.status, result.body);
    return;
  }

  const match = url.pathname.match(/^\/api\/boats\/([^/]+)$/);
  if (match && req.method === "PATCH") {
    const name = decodeURIComponent(match[1]);
    const body = await readJson(req);
    const result = await enqueue(() => updateHeading(name, body));
    sendJson(res, result.status, result.body);
    return;
  }
  if (match && req.method === "DELETE") {
    const name = decodeURIComponent(match[1]);
    const result = await enqueue(() => deleteBoat(name));
    if (result.status === 204) {
      res.writeHead(204);
      res.end();
      return;
    }
    sendJson(res, result.status, result.body);
    return;
  }

  sendJson(res, 404, { error: "not found" });
}

function publicFile(requestPath) {
  const decoded = decodeURIComponent(requestPath.split("?")[0]);
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const full = normalize(join(PUBLIC_DIR, relative));
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + sep)) return null;
  return full;
}

function serveStatic(res, requestPath) {
  const full = publicFile(requestPath);
  if (!full || !existsSync(full) || !statSync(full).isFile()) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  res.writeHead(200, {
    "content-type": MIME[extname(full)] || "application/octet-stream",
    "cache-control": "no-cache",
  });
  createReadStream(full).pipe(res);
}

function schedule() {
  nextTickAt = Date.now() + TICK_MS;
  setTimeout(() => {
    enqueue(() => runTick())
      .catch((error) => console.error(error))
      .finally(schedule);
  }, TICK_MS);
}

function proxyTarget(url) {
  let target;
  try {
    target = new URL(url.searchParams.get("url") || "");
  } catch {
    return null;
  }
  if (target.protocol !== "https:" || !PROXY_HOSTS.has(target.hostname)) return null;
  return target;
}

function proxyUpstream(req, res, target) {
  const headers = { "user-agent": "regata" };
  if (req.headers.range) headers.range = req.headers.range;
  const upstream = httpsRequest(
    target,
    { method: req.method === "HEAD" ? "HEAD" : "GET", headers },
    (incoming) => {
      const forwarded = {};
      for (const name of ["content-type", "content-length", "content-range", "content-encoding", "accept-ranges", "etag", "last-modified", "cache-control"]) {
        if (incoming.headers[name]) forwarded[name] = incoming.headers[name];
      }
      res.writeHead(incoming.statusCode || 502, forwarded);
      if (req.method === "HEAD") {
        incoming.resume();
        res.end();
        return;
      }
      incoming.pipe(res);
    },
  );
  upstream.on("error", (error) => {
    console.error("Proxy failed.", error.message);
    if (!res.headersSent) sendJson(res, 502, { error: "proxy failed" });
  });
  upstream.end();
}

async function onRequest(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/proxy") {
    const target = proxyTarget(url);
    if (!target) {
      sendJson(res, 400, { error: "proxy host is not allowed" });
      return;
    }
    proxyUpstream(req, res, target);
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    await handleApi(req, res, url);
    return;
  }
  serveStatic(res, url.pathname);
}

async function main() {
  if (typeof fetch !== "function") {
    console.error(`Regata needs Node.js 20 or newer. Current version is ${process.version}.`);
    process.exit(1);
  }
  state = loadState() ?? (await createInitialState());
  await refreshSpeeds();
  schedule();
  createServer((req, res) => {
    onRequest(req, res).catch((error) => {
      console.error(error);
      if (!res.headersSent) sendJson(res, error.status || 500, { error: error.status ? error.message : "internal error" });
    });
  }).listen(PORT, () => {
    console.log(`Regata listening on http://localhost:${PORT}`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
