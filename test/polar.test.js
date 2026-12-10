import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { boatSpeed, loadPolars, trueWindAngle } from "../lib/polar.js";

const polars = loadPolars();

describe("polar tables", () => {
  it("loads every boat type", () => {
    for (const polar of Object.values(polars)) {
      assert.deepEqual(polar.winds, [6, 8, 10, 12, 14, 16, 20]);
      assert.equal(polar.rows.length, 8);
      assert.equal(polar.rows[0].twa, 52);
      assert.equal(polar.rows.at(-1).twa, 150);
    }
  });

  it("reads an exact cell", () => {
    assert.equal(boatSpeed(polars.j_70, 52, 8), 5.57);
    assert.equal(boatSpeed(polars.melges_24, 52, 12), 6.77);
  });

  it("multiplies the polar speed", () => {
    assert.equal(boatSpeed(polars.j_70, 52, 8, 3), 5.57 * 3);
    assert.equal(boatSpeed(polars.j_70, 40, 8, 20), 0);
  });

  it("interpolates between true-wind angles and wind speeds", () => {
    const atSix = (4.92 + 5.1) / 2;
    const atEight = (5.77 + 5.89) / 2;
    assert.ok(Math.abs(boatSpeed(polars.j_70, 67.5, 7) - (atSix + atEight) / 2) < 1e-9);
  });

  it("is stopped in irons and uses the 150 degree row beyond it", () => {
    assert.equal(boatSpeed(polars.j_70, 40, 8), 0);
    assert.equal(boatSpeed(polars.j_70, 180, 8), 5.17);
  });

  it("scales light air and clamps a gale to the 20 knot column", () => {
    assert.ok(Math.abs(boatSpeed(polars.j_70, 52, 3) - 4.66 * 0.5) < 1e-9);
    assert.equal(boatSpeed(polars.j_70, 52, 0), 0);
    assert.equal(boatSpeed(polars.j_70, 52, 25), 6.59);
  });

  it("folds the angle between heading and wind", () => {
    assert.equal(trueWindAngle(0, 0), 0);
    assert.equal(trueWindAngle(10, 350), 20);
    assert.equal(trueWindAngle(0, 180), 180);
  });
});
