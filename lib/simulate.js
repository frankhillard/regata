import { destination } from "./geo.js";
import { advanceBoat } from "./race.js";
import { boatSpeed, trueWindAngle } from "./polar.js";

export const STEP_MS = 60 * 1000;

export function withWind(boat, polar, wind) {
  const twa = trueWindAngle(boat.heading, wind.direction);
  const speed = boat.status === "finished" ? 0 : boatSpeed(polar, twa, wind.speed);
  return {
    ...boat,
    speed,
    wind: { speed: wind.speed, direction: wind.direction },
  };
}

export function stepBoat(boat, polar, wind, course, stepMs = STEP_MS) {
  const sampled = withWind(boat, polar, wind);
  if (sampled.status === "finished") return sampled;
  const distanceNm = sampled.speed * (stepMs / 3_600_000);
  const next = destination(sampled.latitude, sampled.longitude, sampled.heading, distanceNm);
  return advanceBoat(sampled, course, next);
}
