import { bearing, destination, movementAligns, pointAlong, segmentIntersectionT } from "./geo.js";

const SLOT_NM = 0.02;

export function courseIsRunning(course) {
  return course?.status === "Running";
}

export function spawnPoint(course, index) {
  if (index === 0) {
    return { latitude: course.start.latitude, longitude: course.start.longitude };
  }
  const [first, second] = course.ends;
  const lineBearing = bearing(first.latitude, first.longitude, second.latitude, second.longitude);
  const slot = Math.ceil(index / 2) * SLOT_NM * (index % 2 === 0 ? 1 : -1);
  return destination(course.start.latitude, course.start.longitude, lineBearing, slot);
}

function finishBearing(course) {
  const [first, second] = course.ends;
  const midLat = (first.latitude + second.latitude) / 2;
  const midLon = (first.longitude + second.longitude) / 2;
  return bearing(course.start.latitude, course.start.longitude, midLat, midLon);
}

export function advanceBoat(boat, course, next) {
  if (boat.status === "finished") return { ...boat };

  const fromLat = boat.latitude;
  const fromLon = boat.longitude;
  const toLat = next.latitude;
  const toLon = next.longitude;
  const [first, second] = course.ends;
  const crossing = segmentIntersectionT(
    fromLat,
    fromLon,
    toLat,
    toLon,
    first.latitude,
    first.longitude,
    second.latitude,
    second.longitude,
  );
  const finishing = crossing !== null && movementAligns(fromLat, fromLon, toLat, toLon, finishBearing(course)) > 0;
  const position = finishing ? pointAlong(fromLat, fromLon, toLat, toLon, crossing) : { latitude: toLat, longitude: toLon };

  return {
    ...boat,
    latitude: position.latitude,
    longitude: position.longitude,
    leg: finishing ? 1 : boat.leg,
    status: finishing ? "finished" : boat.status,
    finishedAt: finishing ? new Date().toISOString() : (boat.finishedAt ?? null),
    speed: finishing ? 0 : boat.speed,
  };
}
