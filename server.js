import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { distanceNm, normalizeHeading } from "./lib/geo.js";
import { loadPolars, POLAR_TYPES } from "./lib/polar.js";
import { courseIsRunning, spawnPoint } from "./lib/race.js";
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
    speedMultiplier: state.speedMultiplier,
    nextTickAt: new Date(nextTickAt).toISOString(),
    stepMs: STEP_MS,
  };
}

function readMultiplier(value) {
  const multiplier = Number(value);
  if (!Number.isInteger(multiplier) || multiplier < 1 || multiplier > 20) return null;
  return multiplier;
}

function loadState() {
  if (!existsSync(STATE_PATH)) return null;
  const parsed = JSON.parse(readFileSync(STATE_PATH, "utf8"));
  if (!Array.isArray(parsed?.boats)) {
    throw new Error("data/state.json is missing boats");
  }
  const course = parsed.course?.status === "Paused" || parsed.course?.status === "Running" ? parsed.course : null;
  return { course, boats: parsed.boats, speedMultiplier: readMultiplier(parsed.speedMultiplier) ?? 1 };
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

function traceOpenMeteo(method, target, detail = "") {
  const started = Date.now();
  const where = `${target.host}${target.pathname}${target.search}`;
  const suffix = detail ? ` ${detail}` : "";
  return {
    done(status) {
      console.log(`[open-meteo] ${method} ${where}${suffix} -> ${status} ${Date.now() - started}ms`);
    },
    fail(error) {
      console.log(`[open-meteo] ${method} ${where}${suffix} failed: ${error.message}`);
    },
  };
}

async function fetchOpenMeteo(url, init) {
  const target = new URL(url);
  const trace = traceOpenMeteo("GET", target);
  try {
    const response = await fetch(url, init);
    trace.done(response.status);
    return response;
  } catch (error) {
    trace.fail(error);
    throw error;
  }
}

function windAt(latitude, longitude) {
  return getCachedWind({
    path: WIND_CACHE_PATH,
    latitude,
    longitude,
    fetchImpl: fetchOpenMeteo,
  });
}

function createInitialState() {
  return { course: null, boats: [], speedMultiplier: 1 };
}

async function runTick() {
  if (!courseIsRunning(state.course)) return;
  const next = [];
  for (const boat of state.boats) {
    if (boat.status === "finished") {
      next.push(boat);
      continue;
    }
    let wind = boat.wind;
    if (!wind) {
      next.push(boat);
      continue;
    }
    next.push(stepBoat(boat, polars[boat.polar], wind, state.course, STEP_MS, state.speedMultiplier));
  }
  state.boats = next;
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
    return withWind(boat, polars[boat.polar], await windAt(boat.latitude, boat.longitude), state.speedMultiplier);
  } catch (error) {
    console.error(`Wind for ${boat.name} failed.`, error.message);
    return boat;
  }
}

function readPoint(value) {
  const latitude = Number(value?.latitude);
  const longitude = Number(value?.longitude);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return null;
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null;
  return { latitude, longitude };
}

function cleanRegata() {
  state.boats = [];
  state.course = null;
  saveState();
  if (existsSync(WIND_CACHE_PATH)) unlinkSync(WIND_CACHE_PATH);
  return { status: 200, body: publicState() };
}

function createCourse(body) {
  const error = nameError(body.name);
  if (error) return { status: 400, body: { error } };
  const start = readPoint(body.start);
  const ends = Array.isArray(body.ends) ? body.ends.map(readPoint) : [];
  if (!start || ends.length !== 2 || ends.some((point) => !point)) {
    return { status: 400, body: { error: "course needs a start and two finish ends" } };
  }
  if (distanceNm(ends[0].latitude, ends[0].longitude, ends[1].latitude, ends[1].longitude) < 0.001) {
    return { status: 400, body: { error: "finish ends must be distinct" } };
  }
  state.course = { name: body.name.trim(), status: "Paused", start, ends };
  state.boats = state.boats.map((boat, index) => {
    const point = spawnPoint(state.course, index);
    const reset = {
      ...boat,
      latitude: point.latitude,
      longitude: point.longitude,
      leg: 0,
      status: "prestart",
      finishedAt: null,
    };
    return reset.wind ? withWind(reset, polars[reset.polar], reset.wind, state.speedMultiplier) : { ...reset, speed: 0 };
  });
  saveState();
  return { status: 200, body: publicState() };
}

function setCourseStatus(status) {
  if (!state.course) return { status: 400, body: { error: "create a course first" } };
  state.course = { ...state.course, status };
  saveState();
  return { status: 200, body: publicState() };
}

async function createBoat(body) {
  if (!state.course) return { status: 400, body: { error: "create a course first" } };
  const error = nameError(body.name);
  if (error) return { status: 400, body: { error } };
  const name = body.name.trim();
  if (state.boats.some((boat) => boat.name === name)) {
    return { status: 409, body: { error: "name already exists" } };
  }
  if (!POLAR_TYPES.includes(body.polar)) return { status: 400, body: { error: "unknown polar" } };
  let heading;
  try {
    heading = normalizeHeading(body.heading ?? 0);
  } catch {
    return { status: 400, body: { error: "heading must be a number" } };
  }
  let boat = blankBoat(name, body.polar, heading, spawnPoint(state.course, state.boats.length));
  boat = await sampleBoat(boat);
  state.boats.push(boat);
  saveState();
  return { status: 201, body: boat };
}

function readObservedWind(body) {
  const speed = Number(body?.speed);
  const direction = Number(body?.direction);
  if (!Number.isFinite(speed) || speed < 0 || speed > 150) return null;
  if (!Number.isFinite(direction)) return null;
  try {
    return { speed, direction: normalizeHeading(direction) };
  } catch {
    return null;
  }
}

function setObservedWind(name, body) {
  const wind = readObservedWind(body);
  if (!wind) return { status: 400, body: { error: "wind speed and direction are required" } };
  const index = state.boats.findIndex((boat) => boat.name === name);
  if (index === -1) return { status: 404, body: { error: "boat not found" } };
  const boat = state.boats[index];
  state.boats[index] = boat.status === "finished" ? { ...boat, speed: 0, wind } : withWind(boat, polars[boat.polar], wind, state.speedMultiplier);
  saveState();
  return { status: 200, body: state.boats[index] };
}

async function updateHeading(name, body) {
  const index = state.boats.findIndex((boat) => boat.name === name);
  if (index === -1) return { status: 404, body: { error: "boat not found" } };
  let heading;
  try {
    heading = normalizeHeading(body.heading);
  } catch {
    return { status: 400, body: { error: "heading must be a number" } };
  }
  const boat = { ...state.boats[index], heading };
  const wind = boat.wind;
  state.boats[index] = wind && boat.status !== "finished" ? withWind(boat, polars[boat.polar], wind, state.speedMultiplier) : boat;
  saveState();
  return { status: 200, body: state.boats[index] };
}

function setSpeedMultiplier(body) {
  const speedMultiplier = readMultiplier(body.speedMultiplier);
  if (!speedMultiplier) return { status: 400, body: { error: "speed multiplier must be from 1 to 20" } };
  state.speedMultiplier = speedMultiplier;
  state.boats = state.boats.map((boat) => {
    if (boat.status === "finished" || !boat.wind) return boat.status === "finished" ? { ...boat, speed: 0 } : boat;
    return withWind(boat, polars[boat.polar], boat.wind, speedMultiplier);
  });
  saveState();
  return { status: 200, body: publicState() };
}

function deleteBoat(name) {
  const next = state.boats.filter((boat) => boat.name !== name);
  if (next.length === state.boats.length) return { status: 404, body: { error: "boat not found" } };
  state.boats = next;
  saveState();
  return { status: 204, body: null };
}

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/polars") {
    sendJson(res, 200, polars);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/state") {
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "PATCH" && url.pathname === "/api/speed") {
    const body = await readJson(req);
    const result = await enqueue(() => setSpeedMultiplier(body));
    sendJson(res, result.status, result.body);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/tick") {
    await enqueue(() => runTick());
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/clean") {
    const result = await enqueue(() => cleanRegata());
    sendJson(res, result.status, result.body);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/course/run") {
    const result = await enqueue(() => setCourseStatus("Running"));
    sendJson(res, result.status, result.body);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/course/pause") {
    const result = await enqueue(() => setCourseStatus("Paused"));
    sendJson(res, result.status, result.body);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/course") {
    const body = await readJson(req);
    const result = await enqueue(() => createCourse(body));
    sendJson(res, result.status, result.body);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/boats") {
    const body = await readJson(req);
    const result = await enqueue(() => createBoat(body));
    sendJson(res, result.status, result.body);
    return;
  }

  const windMatch = url.pathname.match(/^\/api\/boats\/([^/]+)\/wind$/);
  if (windMatch && req.method === "PUT") {
    const name = decodeURIComponent(windMatch[1]);
    const body = await readJson(req);
    const result = await enqueue(() => setObservedWind(name, body));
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
  const method = req.method === "HEAD" ? "HEAD" : "GET";
  const trace = traceOpenMeteo(method, target, req.headers.range ? `range=${req.headers.range}` : "");
  const upstream = httpsRequest(
    target,
    { method, headers },
    (incoming) => {
      trace.done(incoming.statusCode || 502);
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
    trace.fail(error);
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
  state = loadState() ?? createInitialState();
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
