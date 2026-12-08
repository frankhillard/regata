import { bearing, closestOnSegment, destination, movementAligns, pointAlong, segmentIntersectionT } from "./geo.js";

export const CENTER = { latitude: 53.399667, longitude: -27.659278 };
export const MARK_RADIUS_NM = 100 / 1852;
export const LEG_NM = 2;
// A close-hauled boat (52°) sailing the 0.25 nm from the spawn to the line
// drifts about 0.32 nm sideways, so the line is 1 nm long rather than 0.3 nm.
export const LINE_HALF_NM = 0.5;
export const SPAWN_OFFSET_NM = 0.25;

export function layCourse(windFromDeg, center = CENTER) {
  const upwind = ((windFromDeg % 360) + 360) % 360;
  const downwind = (upwind + 180) % 360;
  const lineBearing = (upwind + 90) % 360;
  const windwardMark = destination(center.latitude, center.longitude, upwind, LEG_NM);
  const lineA = destination(center.latitude, center.longitude, lineBearing, LINE_HALF_NM);
  const lineB = destination(center.latitude, center.longitude, (lineBearing + 180) % 360, LINE_HALF_NM);
  const spawn = destination(center.latitude, center.longitude, downwind, SPAWN_OFFSET_NM);
  return {
    center,
    windFrom: upwind,
    upwind,
    downwind,
    line: [lineA, lineB],
    windwardMark,
    spawn,
    markRadiusNm: MARK_RADIUS_NM,
  };
}

export function spawnPoint(course, index) {
  const lineBearing = bearing(
    course.line[0].latitude,
    course.line[0].longitude,
    course.line[1].latitude,
    course.line[1].longitude,
  );
  const slot = index === 0 ? 0 : Math.ceil(index / 2) * 0.04 * (index % 2 === 0 ? 1 : -1);
  return destination(course.spawn.latitude, course.spawn.longitude, lineBearing, slot);
}

function lineCrossing(fromLat, fromLon, toLat, toLon, course) {
  const [a, b] = course.line;
  return segmentIntersectionT(fromLat, fromLon, toLat, toLon, a.latitude, a.longitude, b.latitude, b.longitude);
}

export function advanceBoat(boat, course, next) {
  if (boat.status === "finished") return { ...boat };

  const fromLat = boat.latitude;
  const fromLon = boat.longitude;
  const toLat = next.latitude;
  const toLon = next.longitude;
  const events = [];
  const crossing = lineCrossing(fromLat, fromLon, toLat, toLon, course);

  if (crossing !== null && movementAligns(fromLat, fromLon, toLat, toLon, course.upwind) > 0) {
    events.push({ t: crossing, kind: "start" });
  }

  const mark = closestOnSegment(
    course.windwardMark.latitude,
    course.windwardMark.longitude,
    fromLat,
    fromLon,
    toLat,
    toLon,
  );
  if (mark.distanceNm <= course.markRadiusNm) {
    events.push({ t: mark.t, kind: "mark" });
  }

  if (crossing !== null && movementAligns(fromLat, fromLon, toLat, toLon, course.downwind) > 0) {
    events.push({ t: crossing, kind: "finish" });
  }

  events.sort((a, b) => a.t - b.t);

  let leg = boat.leg;
  let status = boat.status;
  let finishedAt = boat.finishedAt ?? null;
  let finishT = null;

  for (const event of events) {
    if (event.kind === "start" && leg === 0) {
      leg = 1;
      status = "racing";
    } else if (event.kind === "mark" && leg === 1) {
      leg = 2;
    } else if (event.kind === "finish" && leg === 2) {
      leg = 3;
      status = "finished";
      finishedAt = new Date().toISOString();
      finishT = event.t;
    }
  }

  const position =
    finishT === null ? { latitude: toLat, longitude: toLon } : pointAlong(fromLat, fromLon, toLat, toLon, finishT);

  return {
    ...boat,
    latitude: position.latitude,
    longitude: position.longitude,
    leg,
    status,
    finishedAt,
    speed: status === "finished" ? 0 : boat.speed,
  };
}
