const NM_PER_DEG = 60;

export function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function toDeg(rad) {
  return (rad * 180) / Math.PI;
}

export function normalizeHeading(deg) {
  const value = Number(deg);
  if (!Number.isFinite(value)) {
    throw new Error("heading must be a number");
  }
  return ((value % 360) + 360) % 360;
}

function project(latitude, longitude, cosLat) {
  return {
    x: longitude * cosLat * NM_PER_DEG,
    y: latitude * NM_PER_DEG,
  };
}

export function destination(latitude, longitude, headingDeg, distanceNm) {
  const heading = toRad(headingDeg);
  const north = distanceNm * Math.cos(heading);
  const east = distanceNm * Math.sin(heading);
  const cosLat = Math.cos(toRad(latitude));
  return {
    latitude: latitude + north / NM_PER_DEG,
    longitude: longitude + (cosLat === 0 ? 0 : east / (NM_PER_DEG * cosLat)),
  };
}

export function bearing(fromLat, fromLon, toLat, toLon) {
  const cosLat = Math.cos(toRad((fromLat + toLat) / 2));
  const east = (toLon - fromLon) * cosLat;
  const north = toLat - fromLat;
  return (toDeg(Math.atan2(east, north)) + 360) % 360;
}

export function distanceNm(lat1, lon1, lat2, lon2) {
  const cosLat = Math.cos(toRad((lat1 + lat2) / 2));
  const north = (lat2 - lat1) * NM_PER_DEG;
  const east = (lon2 - lon1) * cosLat * NM_PER_DEG;
  return Math.hypot(north, east);
}

export function closestOnSegment(lat, lon, aLat, aLon, bLat, bLon) {
  const cosLat = Math.cos(toRad((aLat + bLat + lat) / 3));
  const start = project(aLat, aLon, cosLat);
  const end = project(bLat, bLon, cosLat);
  const point = project(lat, lon, cosLat);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  let t = 0;
  if (lengthSquared > 0) {
    t = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared;
    t = Math.min(1, Math.max(0, t));
  }
  return {
    t,
    distanceNm: Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy)),
  };
}

export function segmentIntersectionT(aLat, aLon, bLat, bLon, cLat, cLon, dLat, dLon) {
  const cosLat = Math.cos(toRad((aLat + bLat + cLat + dLat) / 4));
  const start = project(aLat, aLon, cosLat);
  const end = project(bLat, bLon, cosLat);
  const gateStart = project(cLat, cLon, cosLat);
  const gateEnd = project(dLat, dLon, cosLat);
  const rx = end.x - start.x;
  const ry = end.y - start.y;
  const sx = gateEnd.x - gateStart.x;
  const sy = gateEnd.y - gateStart.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const qx = gateStart.x - start.x;
  const qy = gateStart.y - start.y;
  const t = (qx * sy - qy * sx) / denom;
  const u = (qx * ry - qy * rx) / denom;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return Math.min(1, Math.max(0, t));
}

export function movementAligns(fromLat, fromLon, toLat, toLon, bearingDeg) {
  const cosLat = Math.cos(toRad((fromLat + toLat) / 2));
  const east = (toLon - fromLon) * cosLat;
  const north = toLat - fromLat;
  const heading = toRad(bearingDeg);
  return east * Math.sin(heading) + north * Math.cos(heading);
}

export function pointAlong(lat1, lon1, lat2, lon2, t) {
  return {
    latitude: lat1 + (lat2 - lat1) * t,
    longitude: lon1 + (lon2 - lon1) * t,
  };
}
