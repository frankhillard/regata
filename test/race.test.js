import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { segmentIntersectionT } from "../lib/geo.js";
import { advanceBoat, courseIsRunning, spawnPoint } from "../lib/race.js";
import { stepBoat } from "../lib/simulate.js";
import { loadPolars } from "../lib/polar.js";

const course = {
  name: "Test",
  status: "Running",
  start: { latitude: 53.4, longitude: -27.66 },
  ends: [
    { latitude: 53.41, longitude: -27.67 },
    { latitude: 53.41, longitude: -27.65 },
  ],
};

function boat(overrides) {
  return {
    name: "Test",
    polar: "j_70",
    latitude: 53.405,
    longitude: -27.66,
    heading: 0,
    speed: 6,
    wind: null,
    leg: 0,
    status: "prestart",
    finishedAt: null,
    ...overrides,
  };
}

describe("finish line", () => {
  it("finishes a boat that crosses toward the line and stops it there", () => {
    const finished = advanceBoat(boat(), course, { latitude: 53.415, longitude: -27.66 });
    assert.equal(finished.status, "finished");
    assert.equal(finished.leg, 1);
    assert.equal(finished.speed, 0);
    assert.ok(Math.abs(finished.latitude - 53.41) < 1e-6);
    assert.ok(finished.finishedAt);

    const later = advanceBoat(finished, course, { latitude: 53.42, longitude: -27.66 });
    assert.equal(later.latitude, finished.latitude);
    assert.equal(later.longitude, finished.longitude);
  });

  it("does not finish a crossing away from the start", () => {
    const passed = advanceBoat(boat({ latitude: 53.415, heading: 180 }), course, { latitude: 53.405, longitude: -27.66 });
    assert.equal(passed.status, "prestart");
    assert.equal(passed.latitude, 53.405);
  });

  it("does not finish a track that misses the segment", () => {
    const missed = advanceBoat(boat({ longitude: -27.68 }), course, { latitude: 53.415, longitude: -27.68 });
    assert.equal(missed.status, "prestart");
    assert.equal(missed.latitude, 53.415);
  });

  it("detects a segment that crosses a gate and ignores one that stops short", () => {
    const crossing = segmentIntersectionT(0, 0, 2, 0, 1, -1, 1, 1);
    assert.ok(Math.abs(crossing - 0.5) < 1e-6);
    assert.equal(segmentIntersectionT(0, 0, 0.4, 0, 1, -1, 1, 1), null);
  });
});

describe("start positions", () => {
  it("places the first boat on the start and offsets the next ones", () => {
    const first = spawnPoint(course, 0);
    const second = spawnPoint(course, 1);
    assert.deepEqual(first, course.start);
    assert.notEqual(second.longitude, first.longitude);
  });
});

describe("tick gate", () => {
  it("allows ticks only while the course is running", () => {
    assert.equal(courseIsRunning(null), false);
    assert.equal(courseIsRunning({ status: "Paused" }), false);
    assert.equal(courseIsRunning({ status: "Running" }), true);
  });
});

describe("position step", () => {
  it("does not move a boat that is in irons", () => {
    const polars = loadPolars();
    const waiting = boat({ latitude: course.start.latitude, longitude: course.start.longitude, heading: 0 });
    const stepped = stepBoat(waiting, polars.j_70, { speed: 12, direction: 0 }, course);
    assert.equal(stepped.latitude, waiting.latitude);
    assert.equal(stepped.speed, 0);
    assert.equal(stepped.status, "prestart");
  });
});
