import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export const POLAR_FILES = {
  j_70: "polars/J_70-polars.csv",
  j_80: "polars/J_80-polars.csv",
  j_109: "polars/J_109-polars.csv",
  melges_24: "polars/Melges-24-polars.csv",
  first_36_7: "polars/First-36.7-polars.csv",
  first_40_7: "polars/First-40.7-polars.csv",
  platu_25: "polars/Platu-25-polars.csv",
};

export const POLAR_TYPES = Object.keys(POLAR_FILES);

export function parsePolarCsv(text) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  const winds = lines[0]
    .split(",")
    .slice(1)
    .map((cell) => Number.parseFloat(cell));
  const rows = lines.slice(1).map((line) => {
    const cells = line.split(",");
    const speeds = cells.slice(1).map((cell) => Number.parseFloat(cell));
    if (speeds.length !== winds.length || speeds.some((speed) => Number.isNaN(speed))) {
      throw new Error(`invalid polar row: ${line}`);
    }
    return { twa: Number.parseFloat(cells[0]), speeds };
  });
  return { winds, rows };
}

export function loadPolars(root = ROOT) {
  const polars = {};
  for (const [name, relativePath] of Object.entries(POLAR_FILES)) {
    polars[name] = parsePolarCsv(readFileSync(join(root, relativePath), "utf8"));
  }
  return polars;
}

export function trueWindAngle(headingDeg, windFromDeg) {
  const diff = Math.abs(headingDeg - windFromDeg) % 360;
  return diff > 180 ? 360 - diff : diff;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function speedAtTwa(polar, twa, windIndex, speedMultiplier) {
  const rows = polar.rows;
  let speed = rows[rows.length - 1].speeds[windIndex];
  if (twa <= rows[0].twa) speed = rows[0].speeds[windIndex];
  else {
    for (let i = 0; i < rows.length - 1; i += 1) {
      const left = rows[i];
      const right = rows[i + 1];
      if (twa >= left.twa && twa <= right.twa) {
        const t = (twa - left.twa) / (right.twa - left.twa);
        speed = lerp(left.speeds[windIndex], right.speeds[windIndex], t);
        break;
      }
    }
  }
  return speed * speedMultiplier;
}

export function boatSpeed(polar, twa, windSpeed, speedMultiplier = 1) {
  if (!Number.isFinite(twa) || !Number.isFinite(windSpeed) || windSpeed <= 0) return 0;
  const minTwa = polar.rows[0].twa;
  if (twa < minTwa) return 0;
  const maxTwa = polar.rows[polar.rows.length - 1].twa;
  const twaUsed = Math.min(twa, maxTwa);
  const winds = polar.winds;
  if (windSpeed < winds[0]) {
    return speedAtTwa(polar, twaUsed, 0, speedMultiplier) * (windSpeed / winds[0]);
  }
  if (windSpeed >= winds[winds.length - 1]) {
    return speedAtTwa(polar, twaUsed, winds.length - 1, speedMultiplier);
  }
  let index = 0;
  while (index < winds.length - 1 && windSpeed > winds[index + 1]) index += 1;
  const span = winds[index + 1] - winds[index];
  const t = (windSpeed - winds[index]) / span;
  return lerp(
    speedAtTwa(polar, twaUsed, index, speedMultiplier),
    speedAtTwa(polar, twaUsed, index + 1, speedMultiplier),
    t,
  );
}
