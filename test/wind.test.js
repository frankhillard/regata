import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchWind } from "../lib/wind.js";

function response({ ok = true, status = 200, body = { current: { wind_speed_10m: 12, wind_direction_10m: 180 } } } = {}) {
  return {
    ok,
    status,
    async json() {
      return body;
    },
  };
}

describe("fetchWind", () => {
  it("returns speed and direction from the forecast current block", async () => {
    const urls = [];
    const wind = await fetchWind(43.2, -9.3, async (url) => {
      urls.push(String(url));
      return response();
    });
    assert.deepEqual(wind, { speed: 12, direction: 180 });
    const url = new URL(urls[0]);
    assert.equal(url.searchParams.get("latitude"), "43.2");
    assert.equal(url.searchParams.get("longitude"), "-9.3");
    assert.equal(url.searchParams.get("wind_speed_unit"), "kn");
    assert.equal(url.searchParams.get("models"), "ecmwf_ifs");
  });

  it("throws when the forecast response is not ok", async () => {
    await assert.rejects(
      () => fetchWind(0, 0, async () => response({ ok: false, status: 503 })),
      /wind fetch failed: 503/,
    );
  });

  it("throws when speed or direction is missing", async () => {
    await assert.rejects(
      () => fetchWind(0, 0, async () => response({ body: { current: { wind_speed_10m: 8 } } })),
      /missing wind_speed_10m or wind_direction_10m/,
    );
  });
});
