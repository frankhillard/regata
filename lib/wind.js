import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { distanceNm } from "./geo.js";

export const WIND_TTL_MS = 3 * 60 * 60 * 1000;
// Forecast cells a mile apart can disagree by tens of degrees, so only a sample taken at the boat is reused.
export const WIND_REUSE_NM = 0.2;

const pendingByPath = new Map();

function sampleFrom(parsed) {
  const fetchedAt = Date.parse(parsed?.fetchedAt);
  const speed = parsed?.wind?.speed;
  const direction = parsed?.wind?.direction;
  if (!Number.isFinite(fetchedAt) || typeof speed !== "number" || typeof direction !== "number") return null;
  const latitude = parsed?.latitude;
  const longitude = parsed?.longitude;
  return {
    fetchedAt,
    latitude: typeof latitude === "number" ? latitude : null,
    longitude: typeof longitude === "number" ? longitude : null,
    wind: { speed, direction },
  };
}

function readSamples(path) {
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    const raw = Array.isArray(parsed?.samples) ? parsed.samples : [parsed];
    return raw.map(sampleFrom).filter(Boolean);
  } catch {
    return [];
  }
}

function writeSamples(path, samples) {
  mkdirSync(dirname(path), { recursive: true });
  const body = {
    samples: samples.map((sample) => ({
      fetchedAt: new Date(sample.fetchedAt).toISOString(),
      latitude: sample.latitude,
      longitude: sample.longitude,
      wind: sample.wind,
    })),
  };
  writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`);
}

function covers(entry, latitude, longitude) {
  if (!Number.isFinite(entry?.latitude) || !Number.isFinite(entry?.longitude)) return false;
  return distanceNm(entry.latitude, entry.longitude, latitude, longitude) <= WIND_REUSE_NM;
}

function coveringSample(samples, latitude, longitude, now, ttlMs) {
  let best = null;
  let bestDistance = Infinity;
  for (const sample of samples) {
    if (!isFresh(sample, now, ttlMs) || !covers(sample, latitude, longitude)) continue;
    const distance = distanceNm(sample.latitude, sample.longitude, latitude, longitude);
    if (distance < bestDistance) {
      best = sample;
      bestDistance = distance;
    }
  }
  return best;
}

function nearestSample(samples, latitude, longitude) {
  let best = null;
  let bestDistance = Infinity;
  for (const sample of samples) {
    if (!Number.isFinite(sample.latitude) || !Number.isFinite(sample.longitude)) continue;
    const distance = distanceNm(sample.latitude, sample.longitude, latitude, longitude);
    if (distance < bestDistance) {
      best = sample;
      bestDistance = distance;
    }
  }
  return best;
}

export function isFresh(entry, now, ttlMs = WIND_TTL_MS) {
  return Boolean(entry) && now - entry.fetchedAt < ttlMs;
}

async function resolveWind({ path, latitude, longitude, now, fetchImpl, ttlMs }) {
  const current = now();
  const hit = coveringSample(readSamples(path), latitude, longitude, current, ttlMs);
  if (hit) return hit.wind;
  try {
    const wind = await fetchWind(latitude, longitude, fetchImpl);
    const fresh = readSamples(path).filter((sample) => isFresh(sample, current, ttlMs));
    writeSamples(path, [...fresh, { fetchedAt: current, latitude, longitude, wind }]);
    return wind;
  } catch (error) {
    const fallback = nearestSample(readSamples(path), latitude, longitude);
    if (fallback) return fallback.wind;
    throw error;
  }
}

export function getCachedWind({ path, latitude, longitude, now = () => Date.now(), fetchImpl = fetch, ttlMs = WIND_TTL_MS }) {
  const flights = pendingByPath.get(path) ?? [];
  const shared = flights.find((flight) => covers(flight, latitude, longitude));
  if (shared) return shared.promise;
  const run = resolveWind({ path, latitude, longitude, now, fetchImpl, ttlMs }).finally(() => {
    const current = pendingByPath.get(path) ?? [];
    const next = current.filter((flight) => flight.promise !== run);
    if (next.length === 0) pendingByPath.delete(path);
    else pendingByPath.set(path, next);
  });
  const nextFlights = pendingByPath.get(path) ?? [];
  nextFlights.push({ latitude, longitude, promise: run });
  pendingByPath.set(path, nextFlights);
  return run;
}

export async function fetchWind(latitude, longitude, fetchImpl = fetch) {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(latitude));
  url.searchParams.set("longitude", String(longitude));
  url.searchParams.set("current", "wind_speed_10m,wind_direction_10m");
  url.searchParams.set("wind_speed_unit", "kn");
  url.searchParams.set("models", "ecmwf_ifs");

  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`wind fetch failed: ${response.status}`);
  }
  const data = await response.json();
  const speed = data.current?.wind_speed_10m;
  const direction = data.current?.wind_direction_10m;
  if (typeof speed !== "number" || typeof direction !== "number") {
    throw new Error("wind response missing wind_speed_10m or wind_direction_10m");
  }
  return { speed, direction };
}
