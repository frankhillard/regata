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
    await getCachedWind({
      path,
      latitude: 53.4,
      longitude: -27.66,
      now: () => now,
      fetchImpl: fetchImpl(calls),
    });
    await getCachedWind({
      path,
      latitude: 46.91,
      longitude: -2.83,
      now: () => now,
      fetchImpl: fetchImpl(calls),
    });
    assert.equal(calls.length, 2);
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
