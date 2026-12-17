import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { WIND_TTL_MS, getCachedWind } from "../lib/wind.js";

function cachePath() {
  return join(mkdtempSync(join(tmpdir(), "regata-wind-")), "wind-cache.json");
}

function fetchImpl(calls) {
  return async () => {
    calls.push(Date.now());
    return {
      ok: true,
      async json() {
        return { current: { wind_speed_10m: 12, wind_direction_10m: 180 } };
      },
    };
  };
}

describe("wind cache", () => {
  it("fetches once and reuses the saved sample for three hours", async () => {
    const path = cachePath();
    const calls = [];
    let now = 1_000_000;
    const first = await getCachedWind({
      path,
      latitude: 53.4,
      longitude: -27.66,
      now: () => now,
      fetchImpl: fetchImpl(calls),
    });
    now += WIND_TTL_MS - 1;
    const second = await getCachedWind({
      path,
      latitude: 53.4,
      longitude: -27.66,
      now: () => now,
      fetchImpl: fetchImpl(calls),
    });
    assert.deepEqual(first, { speed: 12, direction: 180 });
    assert.deepEqual(second, first);
    assert.equal(calls.length, 1);
  });

  it("fetches again when the saved sample is far from the boats", async () => {
    const path = cachePath();
    const calls = [];
    const now = 1_000_000;
    const fetchImpl = async (url) => {
      calls.push(url);
      const latitude = Number(new URL(url).searchParams.get("latitude"));
      const speed = latitude > 50 ? 12 : 9;
      return {
        ok: true,
        async json() {
          return { current: { wind_speed_10m: speed, wind_direction_10m: 180 } };
        },
      };
    };
    const first = await getCachedWind({
      path,
      latitude: 53.4,
      longitude: -27.66,
      now: () => now,
      fetchImpl,
    });
    await getCachedWind({
      path,
      latitude: 46.91,
      longitude: -2.83,
      now: () => now,
      fetchImpl,
    });
    const again = await getCachedWind({
      path,
      latitude: 53.4,
      longitude: -27.66,
      now: () => now,
      fetchImpl,
    });
    assert.equal(calls.length, 2);
    assert.deepEqual(again, first);
    assert.deepEqual(first, { speed: 12, direction: 180 });
  });

  it("fetches again about 14 nm from the saved sample", async () => {
    const path = cachePath();
    const calls = [];
    const now = 1_000_000;
    const fetchImpl = async (url) => {
      calls.push(url);
      const latitude = Number(new URL(url).searchParams.get("latitude"));
      const speed = latitude > 43.3 ? 10.2 : 5.9;
      const direction = latitude > 43.3 ? 268 : 186;
      return {
        ok: true,
        async json() {
          return { current: { wind_speed_10m: speed, wind_direction_10m: direction } };
        },
      };
    };
    await getCachedWind({
      path,
      latitude: 43.454019,
      longitude: -9.253103,
      now: () => now,
      fetchImpl,
    });
    const local = await getCachedWind({
      path,
      latitude: 43.238796,
      longitude: -9.140779,
      now: () => now,
      fetchImpl,
    });
    assert.equal(calls.length, 2);
    assert.deepEqual(local, { speed: 5.9, direction: 186 });
  });

  it("fetches again when the saved sample is under a mile from the boat", async () => {
    const path = cachePath();
    let calls = 0;
    const now = 1_000_000;
    const fetchImpl = async () => {
      calls += 1;
      const direction = calls === 1 ? 174 : 234;
      return {
        ok: true,
        async json() {
          return { current: { wind_speed_10m: 10, wind_direction_10m: direction } };
        },
      };
    };
    await getCachedWind({
      path,
      latitude: 43.19,
      longitude: -9.32,
      now: () => now,
      fetchImpl,
    });
    const local = await getCachedWind({
      path,
      latitude: 43.19 + 0.8 / 60,
      longitude: -9.32,
      now: () => now,
      fetchImpl,
    });
    assert.equal(calls, 2);
    assert.deepEqual(local, { speed: 10, direction: 234 });
  });

  it("reuses the closest sample taken at the boat", async () => {
    const path = cachePath();
    let calls = 0;
    const now = 1_000_000;
    const fetchImpl = async () => {
      calls += 1;
      return {
        ok: true,
        async json() {
          return { current: { wind_speed_10m: 10, wind_direction_10m: calls === 1 ? 174 : 234 } };
        },
      };
    };
    await getCachedWind({ path, latitude: 43, longitude: -9, now: () => now, fetchImpl });
    await getCachedWind({ path, latitude: 43 + 0.25 / 60, longitude: -9, now: () => now, fetchImpl });
    const local = await getCachedWind({ path, latitude: 43 + 0.15 / 60, longitude: -9, now: () => now, fetchImpl });
    assert.equal(calls, 2);
    assert.deepEqual(local, { speed: 10, direction: 234 });
  });

  it("fetches again after three hours", async () => {
    const path = cachePath();
    const calls = [];
    let now = 1_000_000;
    await getCachedWind({
      path,
      latitude: 53.4,
      longitude: -27.66,
      now: () => now,
      fetchImpl: fetchImpl(calls),
    });
    now += WIND_TTL_MS;
    await getCachedWind({
      path,
      latitude: 53.4,
      longitude: -27.66,
      now: () => now,
      fetchImpl: fetchImpl(calls),
    });
    assert.equal(calls.length, 2);
  });

  it("uses the nearest saved sample when a fetch fails", async () => {
    const path = cachePath();
    const now = 1_000_000;
    let fail = false;
    const fetchImpl = async (url) => {
      if (fail) throw new Error("offline");
      const latitude = Number(new URL(url).searchParams.get("latitude"));
      const speed = latitude > 50 ? 12 : 9;
      return {
        ok: true,
        async json() {
          return { current: { wind_speed_10m: speed, wind_direction_10m: 180 } };
        },
      };
    };
    await getCachedWind({ path, latitude: 53.4, longitude: -27.66, now: () => now, fetchImpl });
    await getCachedWind({ path, latitude: 46.91, longitude: -2.83, now: () => now, fetchImpl });
    fail = true;
    const wind = await getCachedWind({
      path,
      latitude: 54.1,
      longitude: -27.66,
      now: () => now,
      fetchImpl,
    });
    assert.deepEqual(wind, { speed: 12, direction: 180 });
  });

  it("fetches distant points separately", async () => {
    const path = cachePath();
    let fetches = 0;
    const fetchImpl = () =>
      new Promise((resolve) => {
        fetches += 1;
        setTimeout(() => {
          resolve({
            ok: true,
            async json() {
              return { current: { wind_speed_10m: 8, wind_direction_10m: 90 } };
            },
          });
        }, 20);
      });
    await Promise.all([
      getCachedWind({ path, latitude: 53.4, longitude: -27.66, fetchImpl }),
      getCachedWind({ path, latitude: 46.91, longitude: -2.83, fetchImpl }),
    ]);
    assert.equal(fetches, 2);
  });

  it("shares one fetch between overlapping calls", async () => {
    const path = cachePath();
    let fetches = 0;
    const fetchImpl = () =>
      new Promise((resolve) => {
        fetches += 1;
        setTimeout(() => {
          resolve({
            ok: true,
            async json() {
              return { current: { wind_speed_10m: 8, wind_direction_10m: 90 } };
            },
          });
        }, 20);
      });
    const [left, right] = await Promise.all([
      getCachedWind({ path, latitude: 1, longitude: 2, fetchImpl }),
      getCachedWind({ path, latitude: 1, longitude: 2, fetchImpl }),
    ]);
    assert.deepEqual(left, right);
    assert.equal(fetches, 1);
  });
});
