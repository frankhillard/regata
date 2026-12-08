import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { destination, distanceNm, segmentIntersectionT } from "../lib/geo.js";
import { advanceBoat, CENTER, layCourse } from "../lib/race.js";
import { stepBoat } from "../lib/simulate.js";
import { loadPolars } from "../lib/polar.js";

const course = layCourse(0);

function boat(overrides) {
  return {
    name: "Test",
    polar: "j_70",
    latitude: course.spawn.latitude,
    longitude: course.spawn.longitude,
    heading: 0,
    speed: 6,
    wind: null,
    leg: 0,
    status: "prestart",
    finishedAt: null,
    ...overrides,
  };
}

describe("course geometry", () => {
  it("lays the mark upwind and the start downwind of the center", () => {
    assert.ok(Math.abs(distanceNm(CENTER.latitude, CENTER.longitude, course.windwardMark.latitude, course.windwardMark.longitude) - 2) < 1e-6);
    assert.ok(course.windwardMark.latitude > CENTER.latitude);
    assert.ok(course.spawn.latitude < CENTER.latitude);
    assert.ok(Math.abs(distanceNm(course.line[0].latitude, course.line[0].longitude, course.line[1].latitude, course.line[1].longitude) - 1) < 1e-6);
  });

  it("detects a segment that crosses a gate and ignores one that stops short", () => {
    const crossing = segmentIntersectionT(0, 0, 2, 0, 1, -1, 1, 1);
    assert.ok(Math.abs(crossing - 0.5) < 1e-6);
    assert.equal(segmentIntersectionT(0, 0, 0.4, 0, 1, -1, 1, 1), null);
  });
});

describe("race legs", () => {
  it("starts only when the line is crossed upwind", () => {
    const next = destination(course.spawn.latitude, course.spawn.longitude, 0, 0.3);
    const started = advanceBoat(boat(), course, next);
    assert.equal(started.status, "racing");
    assert.equal(started.leg, 1);

    const south = destination(course.spawn.latitude, course.spawn.longitude, 180, 0.3);
    const stillWaiting = advanceBoat(boat({ heading: 180 }), course, south);
    assert.equal(stillWaiting.status, "prestart");
    assert.equal(stillWaiting.leg, 0);
  });

  it("rounds the windward mark when the track passes inside 100 m", () => {
    const mark = course.windwardMark;
    const before = destination(mark.latitude, mark.longitude, 180, 0.2);
    const after = destination(mark.latitude, mark.longitude, 0, 0.2);
    const rounded = advanceBoat(boat({ ...before, leg: 1, status: "racing" }), course, after);
    assert.equal(rounded.leg, 2);
    assert.equal(rounded.status, "racing");

    const wide = destination(mark.latitude, mark.longitude, 90, 0.3);
    const missed = advanceBoat(boat({ ...wide, leg: 1, status: "racing" }), course, destination(wide.latitude, wide.longitude, 0, 0.4));
    assert.equal(missed.leg, 1);
  });

  it("does not finish before the mark is rounded", () => {
    const north = destination(CENTER.latitude, CENTER.longitude, 0, 0.2);
    const south = destination(CENTER.latitude, CENTER.longitude, 180, 0.2);
    const east = destination(north.latitude, north.longitude, 90, 0.4);
    const southEast = destination(south.latitude, south.longitude, 90, 0.4);
    const passed = advanceBoat(boat({ ...east, leg: 1, status: "racing", heading: 180 }), course, southEast);
    assert.equal(passed.status, "racing");
    assert.equal(passed.leg, 1);
  });

  it("finishes on a downwind crossing and stays there", () => {
    const north = destination(CENTER.latitude, CENTER.longitude, 0, 0.2);
    const south = destination(CENTER.latitude, CENTER.longitude, 180, 0.2);
    const finished = advanceBoat(boat({ ...north, leg: 2, status: "racing", heading: 180 }), course, south);
    assert.equal(finished.status, "finished");
    assert.equal(finished.leg, 3);
    assert.ok(Math.abs(finished.latitude - CENTER.latitude) < 1e-6);
    assert.equal(finished.speed, 0);

    const later = advanceBoat(finished, course, south);
    assert.equal(later.latitude, finished.latitude);
    assert.equal(later.longitude, finished.longitude);
  });

  it("can start and round on the same step without finishing early", () => {
    const pastMark = destination(course.windwardMark.latitude, course.windwardMark.longitude, 0, 0.3);
    const sailed = advanceBoat(boat(), course, pastMark);
    assert.equal(sailed.leg, 2);
    assert.equal(sailed.status, "racing");
  });
});

describe("position step", () => {
  it("does not move a boat that is in irons", () => {
    const polars = loadPolars();
    const waiting = boat();
    const stepped = stepBoat(waiting, polars.j_70, { speed: 12, direction: 0 }, course);
    assert.equal(stepped.latitude, waiting.latitude);
    assert.equal(stepped.speed, 0);
    assert.equal(stepped.leg, 0);
  });

  it("crosses the start on one five minute beat", () => {
    const polars = loadPolars();
    const waiting = boat({ heading: 52 });
    const stepped = stepBoat(waiting, polars.j_70, { speed: 8, direction: 0 }, course, 5 * 60 * 1000);
    assert.equal(stepped.status, "racing");
    assert.ok(stepped.latitude > CENTER.latitude);
    assert.ok(stepped.speed > 0);
  });
});
