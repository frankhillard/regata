import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { distanceNm } from "./geo.js";

export const WIND_TTL_MS = 3 * 60 * 60 * 1000;
export const WIND_REUSE_NM = 30;

const pendingByPath = new Map();

function readCache(path) {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    const fetchedAt = Date.parse(parsed?.fetchedAt);
    const speed = parsed?.wind?.speed;
    const direction = parsed?.wind?.direction;
    const latitude = parsed?.latitude;
    const longitude = parsed?.longitude;
    if (!Number.isFinite(fetchedAt) || typeof speed !== "number" || typeof direction !== "number") return null;
    return {
      fetchedAt,
      latitude: typeof latitude === "number" ? latitude : null,
      longitude: typeof longitude === "number" ? longitude : null,
      wind: { speed, direction },
    };
  } catch {
    return null;
  }
}

function writeCache(path, entry) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `${JSON.stringify(
      {
        fetchedAt: new Date(entry.fetchedAt).toISOString(),
        latitude: entry.latitude,
        longitude: entry.longitude,
        wind: entry.wind,
      },
      null,
      2,
    )}\n`,
  );
}

function covers(entry, latitude, longitude) {
  if (!Number.isFinite(entry?.latitude) || !Number.isFinite(entry?.longitude)) return false;
  return distanceNm(entry.latitude, entry.longitude, latitude, longitude) <= WIND_REUSE_NM;
}

export function isFresh(entry, now, ttlMs = WIND_TTL_MS) {
  return Boolean(entry) && now - entry.fetchedAt < ttlMs;
}

async function resolveWind({ path, latitude, longitude, now, fetchImpl, ttlMs }) {
  const current = now();
  const cached = readCache(path);
  if (isFresh(cached, current, ttlMs) && covers(cached, latitude, longitude)) return cached.wind;
  try {
    const wind = await fetchWind(latitude, longitude, fetchImpl);
    writeCache(path, { fetchedAt: current, latitude, longitude, wind });
    return wind;
  } catch (error) {
    if (cached) return cached.wind;
    throw error;
  }
}

export function getCachedWind({ path, latitude, longitude, now = () => Date.now(), fetchImpl = fetch, ttlMs = WIND_TTL_MS }) {
  const pending = pendingByPath.get(path);
  if (pending) return pending;
  const run = resolveWind({ path, latitude, longitude, now, fetchImpl, ttlMs }).finally(() => {
    if (pendingByPath.get(path) === run) pendingByPath.delete(path);
  });
  pendingByPath.set(path, run);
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
