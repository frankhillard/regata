import * as maplibregl from "https://unpkg.com/maplibre-gl@6.20.0/dist/maplibre-gl.mjs";

const OMWeatherMapLayer = await import("https://unpkg.com/@openmeteo/weather-map-layer@0.3.3/dist/index.mjs");

maplibregl.addProtocol("om", OMWeatherMapLayer.omProtocol);

const PROXIED_ORIGINS = ["https://tiles.open-meteo.com/", "https://openmeteo.s3.amazonaws.com/"];

function proxyUrl(url) {
  return new URL(`/proxy?url=${encodeURIComponent(url)}`, window.location.origin).href;
}

function shouldProxy(url) {
  return PROXIED_ORIGINS.some((origin) => url.startsWith(origin));
}

const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? String(input) : input.url;
  if (!shouldProxy(url)) return nativeFetch(input, init);
  const proxied = proxyUrl(url);
  if (input instanceof Request) return nativeFetch(new Request(proxied, input));
  return nativeFetch(proxied, init);
};

const POLARS = {
  j_70: "J/70",
  j_80: "J/80",
  j_109: "J/109",
  melges_24: "Melges 24",
  first_36_7: "First 36.7",
  first_40_7: "First 40.7",
  platu_25: "Platu 25",
};

let polarTables = {};
let placement = null;
let fittedKey = "";

const map = new maplibregl.Map({
  container: "map",
  style: "https://static-assets.open-meteo.com/map-assets/styles/minimal-planet-maps.json",
  center: [0, 0],
  zoom: 2,
  transformRequest(url) {
    return shouldProxy(url) ? { url: proxyUrl(url) } : { url };
  },
});

map.addControl(new maplibregl.NavigationControl(), "top-right");

const KT_PER_MS = 1.943844;

function arrowGeometryPoint(geometry) {
  const coordinates = geometry?.coordinates;
  if (!coordinates) return null;
  if (geometry.type === "LineString") return coordinates[Math.floor(coordinates.length / 2)];
  if (geometry.type === "MultiLineString") {
    const line = coordinates[0];
    return line ? line[Math.floor(line.length / 2)] : null;
  }
  return null;
}

function mapWindAt(boat) {
  if (!map.getLayer("wind-arrows")) return null;
  const origin = map.project(coord(boat));
  const pad = 140;
  const features = map.queryRenderedFeatures(
    [
      [origin.x - pad, origin.y - pad],
      [origin.x + pad, origin.y + pad],
    ],
    { layers: ["wind-arrows"] },
  );
  let best = null;
  let bestDistance = Infinity;
  for (const feature of features) {
    const sample = arrowGeometryPoint(feature.geometry);
    const direction = Number(feature.properties?.direction);
    const speed = Number(feature.properties?.value);
    if (!sample || !Number.isFinite(direction) || !Number.isFinite(speed)) continue;
    const projected = map.project({ lng: sample[0], lat: sample[1] });
    const distance = Math.hypot(projected.x - origin.x, projected.y - origin.y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { speed, direction };
    }
  }
  if (!best) return null;
  const blowingTo = ((best.direction * 180) / Math.PI + 360) % 360;
  return { speed: best.speed * KT_PER_MS, direction: (blowingTo + 180) % 360 };
}

async function sendMapWind(name, wind) {
  const boat = await request(`/api/boats/${encodeURIComponent(name)}/wind`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(wind),
  });
  if (!game) return;
  const index = game.boats.findIndex((item) => item.name === name);
  if (index === -1) return;
  if (pendingHeadings.has(name)) boat.heading = pendingHeadings.get(name);
  game.boats[index] = boat;
  render();
}

let publishingWind = false;

function publishMapWind() {
  if (!mapReady || !game || publishingWind) return;
  const jobs = [];
  for (const boat of game.boats) {
    if (boat.status === "finished") continue;
    const wind = mapWindAt(boat);
    if (!wind) continue;
    const delta = boat.wind ? Math.abs(signedWindAngle(boat.wind.direction, wind.direction)) : 180;
    if (boat.wind && delta < 4 && Math.abs(boat.wind.speed - wind.speed) < 0.8) continue;
    jobs.push(sendMapWind(boat.name, wind));
  }
  if (jobs.length === 0) return;
  publishingWind = true;
  Promise.all(jobs)
    .catch((error) => setMessage(error.message))
    .finally(() => {
      publishingWind = false;
    });
}

const omUrl = "https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs/latest.json?time_step=current_time_1H&variable=wind_u_component_10m";

let game = null;
let selectedName = null;
let mapReady = false;
const pendingHeadings = new Map();
const patchTimers = new Map();

function destination(latitude, longitude, headingDeg, distanceNm) {
  const heading = (headingDeg * Math.PI) / 180;
  const north = distanceNm * Math.cos(heading);
  const east = distanceNm * Math.sin(heading);
  const cosLat = Math.cos((latitude * Math.PI) / 180);
  return {
    latitude: latitude + north / 60,
    longitude: longitude + (cosLat === 0 ? 0 : east / (60 * cosLat)),
  };
}

function bearing(fromLat, fromLon, toLat, toLon) {
  const cosLat = Math.cos((((fromLat + toLat) / 2) * Math.PI) / 180);
  const east = (toLon - fromLon) * cosLat;
  const north = toLat - fromLat;
  return (Math.atan2(east, north) * 180) / Math.PI;
}

function normalize(deg) {
  return ((deg % 360) + 360) % 360;
}

function trueWindAngle(heading, windFrom) {
  const diff = Math.abs(heading - windFrom) % 360;
  return diff > 180 ? 360 - diff : diff;
}

function coord(point) {
  return [point.longitude, point.latitude];
}

function selectedBoat() {
  return game?.boats.find((boat) => boat.name === selectedName) ?? null;
}

function setMessage(text) {
  document.querySelector("#message").textContent = text || "";
}

async function request(url, options) {
  const response = await fetch(url, options);
  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
  return body;
}

function applyServerBoat(boat) {
  pendingHeadings.delete(boat.name);
  const index = game.boats.findIndex((item) => item.name === boat.name);
  if (index === -1) game.boats.push(boat);
  else game.boats[index] = boat;
}

function courseFeatures(course) {
  if (!course?.start || !Array.isArray(course.ends)) return [];
  const features = [
    {
      type: "Feature",
      properties: { kind: "start" },
      geometry: { type: "Point", coordinates: coord(course.start) },
    },
  ];
  if (course.ends.length === 2) {
    features.push({
      type: "Feature",
      properties: { kind: "line" },
      geometry: { type: "LineString", coordinates: course.ends.map(coord) },
    });
  }
  return features;
}

function drawCourse() {
  const features = courseFeatures(game.course);
  if (placement?.start) {
    features.push({
      type: "Feature",
      properties: { kind: "start" },
      geometry: { type: "Point", coordinates: coord(placement.start) },
    });
  }
  if (placement?.ends.length === 2) {
    features.push({
      type: "Feature",
      properties: { kind: "line" },
      geometry: { type: "LineString", coordinates: placement.ends.map(coord) },
    });
  }
  map.getSource("course").setData({ type: "FeatureCollection", features });
}

function arrowFeatures(boat) {
  const distance = boat.speed * (game.stepMs / 3_600_000);
  if (distance < 0.005) return [];
  const tip = destination(boat.latitude, boat.longitude, boat.heading, distance);
  const head = Math.min(Math.max(distance * 0.28, 0.02), 0.08);
  const left = destination(tip.latitude, tip.longitude, boat.heading + 160, head);
  const right = destination(tip.latitude, tip.longitude, boat.heading - 160, head);
  const lines = [
    [coord(boat), coord(tip)],
    [coord(tip), coord(left)],
    [coord(tip), coord(right)],
  ];
  return lines.map((coordinates) => ({
    type: "Feature",
    properties: { name: boat.name },
    geometry: { type: "LineString", coordinates },
  }));
}

function drawBoats() {
  map.getSource("boats").setData({
    type: "FeatureCollection",
    features: game.boats.map((boat) => ({
      type: "Feature",
      properties: { name: boat.name, status: boat.status },
      geometry: { type: "Point", coordinates: coord(boat) },
    })),
  });
  map.getSource("arrows").setData({
    type: "FeatureCollection",
    features: game.boats.flatMap(arrowFeatures),
  });
  if (map.getLayer("boats")) {
    map.setPaintProperty("boats", "circle-stroke-width", ["case", ["==", ["get", "name"], selectedName ?? ""], 3, 1]);
  }
}

function courseMiddle(course) {
  const [first, second] = course.ends;
  const finishLat = (first.latitude + second.latitude) / 2;
  const finishLon = (first.longitude + second.longitude) / 2;
  return {
    latitude: (course.start.latitude + finishLat) / 2,
    longitude: (course.start.longitude + finishLon) / 2,
  };
}

function fitCourse() {
  const course = game.course;
  if (course?.start && course.ends?.length === 2) {
    const middle = courseMiddle(course);
    const points = [course.start, ...course.ends];
    let latSpan = 0;
    let lonSpan = 0;
    for (const point of points) {
      latSpan = Math.max(latSpan, Math.abs(point.latitude - middle.latitude));
      lonSpan = Math.max(lonSpan, Math.abs(point.longitude - middle.longitude));
    }
    const bounds = new maplibregl.LngLatBounds(
      [middle.longitude - lonSpan, middle.latitude - latSpan],
      [middle.longitude + lonSpan, middle.latitude + latSpan],
    );
    map.fitBounds(bounds, { padding: { top: 48, right: 48, bottom: 48, left: 360 }, maxZoom: 12.5, duration: 0 });
    return;
  }
  if (game.boats.length === 0) return;
  const bounds = new maplibregl.LngLatBounds();
  for (const boat of game.boats) bounds.extend(coord(boat));
  map.fitBounds(bounds, { padding: { top: 48, right: 48, bottom: 48, left: 360 }, maxZoom: 12.5, duration: 0 });
}

function formatPoint(point) {
  if (!point) return "—";
  return `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`;
}

function renderCountdown() {
  if (!game) return;
  const countdown = document.querySelector("#countdown");
  if (game.course?.status !== "Running") {
    countdown.textContent = "Paused";
    return;
  }
  const remaining = Math.max(0, new Date(game.nextTickAt).getTime() - Date.now());
  const total = Math.ceil(remaining / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = String(total % 60).padStart(2, "0");
  countdown.textContent = `Next move ${minutes}:${seconds}`;
}

const playIcon = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M4.5 2.8v10.4L13.2 8 4.5 2.8z"/></svg>`;
const pauseIcon = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M3.5 2.5h3.2v11H3.5zm5.8 0h3.2v11H9.3z"/></svg>`;

function renderCourse() {
  const course = game?.course;
  const name = document.querySelector("#regata-name");
  name.textContent = course?.name || "";
  document.title = course?.name ? `Regata ${course.name}` : "Regata";
  const running = course?.status === "Running";
  const run = document.querySelector("#run");
  run.disabled = !course;
  const action = running ? "pause" : "play";
  run.setAttribute("aria-label", action);
  run.title = action;
  run.innerHTML = running ? pauseIcon : playIcon;
  const hasCourse = Boolean(course);
  run.hidden = !hasCourse;
  document.querySelector("#fit").hidden = !hasCourse;
  document.querySelector("#create-course").hidden = hasCourse;
  document.querySelector("#clean").hidden = !hasCourse;
  document.querySelector("#speed").hidden = !hasCourse;
  document.querySelector("#new-course").hidden = hasCourse;
  const points = document.querySelector("#course-points");
  if (placement) {
    points.textContent = `Start ${formatPoint(placement.start)} · Ends ${placement.ends.map(formatPoint).join(" · ") || "—"}`;
  } else if (course) {
    points.textContent = `Start ${formatPoint(course.start)} · Finish ${course.ends.map(formatPoint).join(" · ")}`;
  } else {
    points.textContent = "";
  }
  const addButton = document.querySelector("#add-boat button[type=submit]");
  if (addButton) addButton.disabled = !course;
}

const POLAR_CX = 100;
const POLAR_CY = 100;
const POLAR_R = 78;
const POLAR_SPEED_MAX = 15;
const POLAR_SPEEDS = [3, 6, 9, 12, 15];
const POLAR_ANGLES = [0, 45, 90, 135, 180, -135, -90, -45];
const POLAR_COLORS = ["#8ecae6", "#4ea8de", "#7ee0da", "#90be6d", "#f9c74f", "#f8961e", "#e85d4c"];

function svgEl(name) {
  return document.createElementNS("http://www.w3.org/2000/svg", name);
}

function polarXY(angleDeg, radius) {
  const rad = (angleDeg * Math.PI) / 180;
  return [POLAR_CX + radius * Math.sin(rad), POLAR_CY - radius * Math.cos(rad)];
}

function polarRadius(speedKt) {
  return (speedKt / POLAR_SPEED_MAX) * POLAR_R;
}

function polarFrame(svg) {
  const frame = svgEl("g");
  frame.setAttribute("class", "polar-frame");
  const outer = polarRadius(POLAR_SPEED_MAX);
  for (const speed of POLAR_SPEEDS) {
    const circle = svgEl("circle");
    circle.setAttribute("cx", String(POLAR_CX));
    circle.setAttribute("cy", String(POLAR_CY));
    circle.setAttribute("r", polarRadius(speed).toFixed(2));
    frame.appendChild(circle);
    const [x, y] = polarXY(0, polarRadius(speed));
    const speedLabel = svgEl("text");
    speedLabel.setAttribute("x", (x + 3).toFixed(1));
    speedLabel.setAttribute("y", (y + 1).toFixed(1));
    speedLabel.textContent = String(speed);
    frame.appendChild(speedLabel);
  }
  for (const angle of POLAR_ANGLES) {
    const [x, y] = polarXY(angle, outer);
    const line = svgEl("line");
    line.setAttribute("x1", String(POLAR_CX));
    line.setAttribute("y1", String(POLAR_CY));
    line.setAttribute("x2", x.toFixed(2));
    line.setAttribute("y2", y.toFixed(2));
    frame.appendChild(line);
    const [lx, ly] = polarXY(angle, outer + 10);
    const angleLabel = svgEl("text");
    angleLabel.setAttribute("x", lx.toFixed(1));
    angleLabel.setAttribute("y", ly.toFixed(1));
    angleLabel.setAttribute("text-anchor", angle > 0 && angle < 180 ? "start" : angle < 0 ? "end" : "middle");
    angleLabel.textContent = String(angle);
    frame.appendChild(angleLabel);
  }
  svg.appendChild(frame);
}

function signedWindAngle(heading, windFrom) {
  const diff = (((windFrom - heading) % 360) + 360) % 360;
  return diff > 180 ? diff - 360 : diff;
}

function curvePath(table, windIndex) {
  return curveFromSpeeds(table.rows.map((row) => ({ twa: row.twa, speed: row.speeds[windIndex] })));
}

function speedOnRow(table, row, windSpeed) {
  const winds = table.winds;
  if (!(windSpeed > 0)) return 0;
  if (windSpeed < winds[0]) return row.speeds[0] * (windSpeed / winds[0]);
  if (windSpeed >= winds[winds.length - 1]) return row.speeds[winds.length - 1];
  let index = 0;
  while (index < winds.length - 1 && windSpeed > winds[index + 1]) index += 1;
  const span = winds[index + 1] - winds[index];
  const t = (windSpeed - winds[index]) / span;
  return row.speeds[index] + (row.speeds[index + 1] - row.speeds[index]) * t;
}

function interpolatedSpeed(table, twa, windSpeed) {
  const rows = table.rows;
  if (!(windSpeed > 0) || twa < rows[0].twa) return 0;
  if (twa >= rows[rows.length - 1].twa) return speedOnRow(table, rows[rows.length - 1], windSpeed);
  for (let i = 0; i < rows.length - 1; i += 1) {
    const left = rows[i];
    const right = rows[i + 1];
    if (twa < left.twa || twa > right.twa) continue;
    const t = (twa - left.twa) / (right.twa - left.twa);
    return speedOnRow(table, left, windSpeed) * (1 - t) + speedOnRow(table, right, windSpeed) * t;
  }
  return 0;
}

function curveFromSpeeds(samples) {
  const port = [];
  const starboard = [];
  for (const sample of samples) {
    const radius = polarRadius(sample.speed);
    port.push(polarXY(-sample.twa, radius));
    starboard.push(polarXY(sample.twa, radius));
  }
  const subpath = (points) => points.map((point, index) => `${index === 0 ? "M" : "L"}${point[0].toFixed(1)} ${point[1].toFixed(1)}`).join(" ");
  return `${subpath(port.reverse())} ${subpath(starboard)}`;
}

function liveCurvePath(table, windSpeed) {
  const samples = table.rows.map((row) => ({ twa: row.twa, speed: speedOnRow(table, row, windSpeed) }));
  const last = samples[samples.length - 1];
  samples.push({ twa: 180, speed: last.speed });
  return curveFromSpeeds(samples);
}

function drawWindArrow(boat) {
  const group = document.querySelector("#boats .selected .polar-wind");
  if (!group) return;
  group.replaceChildren();
  if (!boat?.wind) return;
  const angle = signedWindAngle(boat.heading, boat.wind.direction);
  const table = polarTables[boat.polar];
  const twa = Math.abs(angle);
  const targetSpeed = table ? interpolatedSpeed(table, twa, boat.wind.speed) : 0;
  const tail = Math.min(POLAR_R, Math.max(52, polarRadius(targetSpeed) + 10));
  const [x1, y1] = polarXY(angle, tail);
  const [x2, y2] = polarXY(angle, 10);
  const rad = (angle * Math.PI) / 180;
  const px = Math.cos(rad) * 5;
  const py = Math.sin(rad) * 5;
  const line = svgEl("line");
  line.setAttribute("x1", x1.toFixed(1));
  line.setAttribute("y1", y1.toFixed(1));
  line.setAttribute("x2", x2.toFixed(1));
  line.setAttribute("y2", y2.toFixed(1));
  line.setAttribute("stroke", "#f4e7b2");
  line.setAttribute("stroke-width", "2");
  line.setAttribute("stroke-linecap", "round");
  const head = svgEl("polygon");
  head.setAttribute(
    "points",
    `${POLAR_CX},${POLAR_CY} ${(x2 + px).toFixed(1)},${(y2 + py).toFixed(1)} ${(x2 - px).toFixed(1)},${(y2 - py).toFixed(1)}`,
  );
  head.setAttribute("fill", "#f4e7b2");
  group.append(line, head);
  if (!table || targetSpeed <= 0) return;
  const [mx, my] = polarXY(angle, polarRadius(targetSpeed));
  const mark = svgEl("circle");
  mark.setAttribute("cx", mx.toFixed(1));
  mark.setAttribute("cy", my.toFixed(1));
  mark.setAttribute("r", "3.2");
  mark.setAttribute("fill", "#f4e7b2");
  mark.setAttribute("stroke", "#1c2a30");
  mark.setAttribute("stroke-width", "1");
  group.appendChild(mark);
}

function polarDiagram(boat) {
  const svg = svgEl("svg");
  svg.setAttribute("class", "polar");
  svg.setAttribute("viewBox", "0 0 200 200");
  polarFrame(svg);
  const table = polarTables[boat.polar];
  if (table) {
    table.winds.forEach((_, index) => {
      const path = svgEl("path");
      path.setAttribute("d", curvePath(table, index));
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", POLAR_COLORS[index % POLAR_COLORS.length]);
      path.setAttribute("stroke-width", "1.6");
      path.setAttribute("stroke-linejoin", "round");
      svg.appendChild(path);
    });
    if (boat.wind) {
      const live = svgEl("path");
      live.setAttribute("class", "polar-live");
      live.setAttribute("d", liveCurvePath(table, boat.wind.speed));
      live.setAttribute("fill", "none");
      live.setAttribute("stroke", "#f7f7f7");
      live.setAttribute("stroke-width", "2.2");
      live.setAttribute("stroke-linejoin", "round");
      svg.appendChild(live);
    }
  }
  const wind = svgEl("g");
  wind.setAttribute("class", "polar-wind");
  svg.appendChild(wind);
  const wrap = document.createElement("div");
  wrap.className = "polar-wrap";
  wrap.appendChild(svg);
  if (table) {
    const legend = document.createElement("div");
    legend.className = "polar-legend";
    table.winds.forEach((speed, index) => {
      const item = document.createElement("span");
      const swatch = document.createElement("i");
      swatch.style.background = POLAR_COLORS[index % POLAR_COLORS.length];
      item.append(swatch, document.createTextNode(String(speed)));
      legend.appendChild(item);
    });
    wrap.appendChild(legend);
  }
  return wrap;
}

function renderBoats() {
  const list = document.querySelector("#boats");
  list.innerHTML = "";
  for (const boat of game.boats) {
    const row = document.createElement("div");
    row.className = `boat${boat.name === selectedName ? " selected" : ""}`;
    row.tabIndex = 0;
    const name = document.createElement("strong");
    name.textContent = boat.name;
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = `${POLARS[boat.polar] || boat.polar} · ${boat.speed.toFixed(1)} kt · ${boat.status === "finished" ? "Finished" : "Sailing"}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove";
    remove.textContent = "Remove";
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      removeBoat(boat.name);
    });
    row.addEventListener("click", () => selectBoat(boat.name));
    row.append(name, meta, remove);
    if (boat.name === selectedName) row.appendChild(polarDiagram(boat));
    list.appendChild(row);
  }
  const selected = selectedBoat();
  if (selected) drawWindArrow(selected);
}

function renderHelm() {
  const helm = document.querySelector("#helm");
  const boat = selectedBoat();
  if (!boat) {
    helm.dataset.boat = "";
    helm.innerHTML = `<p class="hint">Select a boat, then drag the heading or click the map to aim it.</p>`;
    return;
  }
  const slider = helm.querySelector("#heading");
  const dragging = slider && document.activeElement === slider;
  if (helm.dataset.boat !== boat.name || !slider) {
    helm.dataset.boat = boat.name;
    const disabled = boat.status === "finished" ? "disabled" : "";
    const shownHeading = Math.round(boat.heading) % 360;
    helm.innerHTML = `
      <div class="heading-row"><h2 id="helm-name"></h2><span id="heading-value">${shownHeading}°</span></div>
      <input id="heading" type="range" min="0" max="359" step="1" value="${shownHeading}" ${disabled} />
      <p class="meta" id="helm-stats"></p>
      <p class="hint">Click the map to aim this boat. Inside 52° of the wind it is in irons and does not move.</p>
    `;
    helm.querySelector("#helm-name").textContent = boat.name;
    helm.querySelector("#heading").addEventListener("input", (event) => {
      const heading = Number(event.target.value);
      helm.querySelector("#heading-value").textContent = `${heading}°`;
      const current = selectedBoat();
      if (!current) return;
      current.heading = heading;
      pendingHeadings.set(current.name, heading);
      drawWindArrow(current);
      if (mapReady) drawBoats();
      scheduleHeading(current.name, heading);
    });
  } else if (!dragging && !pendingHeadings.has(boat.name)) {
    const shownHeading = Math.round(boat.heading) % 360;
    slider.value = String(shownHeading);
    slider.disabled = boat.status === "finished";
    helm.querySelector("#heading-value").textContent = `${shownHeading}°`;
  }
  const wind = boat.wind;
  const angle = wind ? trueWindAngle(boat.heading, wind.direction).toFixed(0) : "—";
  const windText = wind ? `${wind.speed.toFixed(1)} kt from ${Math.round(wind.direction)}°` : "wind pending";
  const stats = helm.querySelector("#helm-stats");
  if (stats) stats.textContent = `${boat.speed.toFixed(2)} kt · TWA ${angle}° · ${windText}`;
}

function render() {
  renderCountdown();
  renderCourse();
  if (!game) return;
  renderBoats();
  renderHelm();
  if (!mapReady) return;
  drawCourse();
  drawBoats();
  const key = game.course ? JSON.stringify([game.course.start, game.course.ends]) : "";
  if (key !== fittedKey) {
    fittedKey = key;
    if (key) fitCourse();
  }
  publishMapWind();
}

function selectBoat(name) {
  selectedName = name;
  render();
  const boat = selectedBoat();
  if (!mapReady || !boat) return;
  map.easeTo({
    center: coord(boat),
    padding: { top: 48, right: 48, bottom: 48, left: 360 },
    duration: 400,
  });
}

function scheduleHeading(name, heading) {
  clearTimeout(patchTimers.get(name));
  patchTimers.set(
    name,
    setTimeout(() => {
      patchHeading(name, heading);
    }, 200),
  );
}

async function patchHeading(name, heading) {
  try {
    const boat = await request(`/api/boats/${encodeURIComponent(name)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ heading }),
    });
    if (pendingHeadings.get(name) === heading) applyServerBoat(boat);
    setMessage("");
    render();
  } catch (error) {
    setMessage(error.message);
  }
}

async function removeBoat(name) {
  try {
    await request(`/api/boats/${encodeURIComponent(name)}`, { method: "DELETE" });
    game.boats = game.boats.filter((boat) => boat.name !== name);
    if (selectedName === name) selectedName = game.boats[0]?.name ?? null;
    setMessage("");
    render();
  } catch (error) {
    setMessage(error.message);
  }
}

let pollSerial = 0;

async function poll() {
  const serial = ++pollSerial;
  try {
    const next = await request("/api/state");
    if (serial !== pollSerial) return;
    for (const boat of next.boats) {
      if (pendingHeadings.has(boat.name)) boat.heading = pendingHeadings.get(boat.name);
    }
    game = next;
    if (!selectedName || !game.boats.some((boat) => boat.name === selectedName)) {
      selectedName = game.boats[0]?.name ?? null;
    }
    if (pendingMultiplier == null) showMultiplier(game.speedMultiplier ?? 1);
    const headingInput = document.querySelector("#add-boat [name=heading]");
    if (headingInput && game.course && headingInput.dataset.touched !== "yes") {
      const [first, second] = game.course.ends;
      const midLat = (first.latitude + second.latitude) / 2;
      const midLon = (first.longitude + second.longitude) / 2;
      headingInput.value = String(Math.round(normalize(bearing(game.course.start.latitude, game.course.start.longitude, midLat, midLon))));
    }
    setMessage("");
    render();
  } catch (error) {
    setMessage(error.message);
  }
}

function addWindLayers() {
  map.addSource("wind-raster", { type: "raster", url: `om://${omUrl}` });
  const raster = {
    id: "wind-raster",
    type: "raster",
    source: "wind-raster",
    paint: { "raster-opacity": 0.75 },
  };
  if (map.getLayer("waterway-tunnel")) map.addLayer(raster, "waterway-tunnel");
  else map.addLayer(raster);

  map.addSource("wind-arrows", { type: "vector", url: `om://${omUrl}&arrows=true` });
  const arrows = {
    id: "wind-arrows",
    type: "line",
    source: "wind-arrows",
    "source-layer": "wind-arrows",
    paint: {
      "line-color": [
        "interpolate",
        ["linear"],
        ["to-number", ["get", "value"]],
        2,
        "rgba(0,0,0,0.25)",
        5,
        "rgba(0,0,0,0.65)",
      ],
      "line-width": 2,
    },
    layout: { "line-cap": "round" },
  };
  if (map.getLayer("place_label_other")) map.addLayer(arrows, "place_label_other");
  else map.addLayer(arrows);
}

function addGameLayers() {
  map.addSource("course", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({
    id: "course-line",
    type: "line",
    source: "course",
    filter: ["==", ["get", "kind"], "line"],
    paint: { "line-color": "#f4e7b2", "line-width": 3 },
  });
  map.addLayer({
    id: "course-start",
    type: "circle",
    source: "course",
    filter: ["==", ["get", "kind"], "start"],
    paint: {
      "circle-radius": 6,
      "circle-color": "#f4e7b2",
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 2,
    },
  });
  map.addSource("arrows", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({
    id: "boat-arrows",
    type: "line",
    source: "arrows",
    paint: { "line-color": "#ffffff", "line-width": 2 },
  });

  map.addSource("boats", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  const fontLayer = map.getStyle().layers.find((layer) => Array.isArray(layer.layout?.["text-font"]));
  map.addLayer({
    id: "boats",
    type: "circle",
    source: "boats",
    paint: {
      "circle-radius": 7,
      "circle-color": ["match", ["get", "status"], "prestart", "#e3b341", "finished", "#8aa0a6", "#3ec7c2"],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1,
    },
  });
  if (fontLayer) {
    map.addLayer({
      id: "boat-names",
      type: "symbol",
      source: "boats",
      layout: {
        "text-field": ["get", "name"],
        "text-font": fontLayer.layout["text-font"],
        "text-size": 12,
        "text-offset": [0, 1.1],
        "text-anchor": "top",
      },
      paint: {
        "text-color": "#ffffff",
        "text-halo-color": "#102027",
        "text-halo-width": 1.2,
      },
    });
  }
}

map.on("load", () => {
  try {
    addWindLayers();
  } catch (error) {
    console.error(error);
  }
  addGameLayers();
  mapReady = true;
  map.on("idle", publishMapWind);
  map.on("mouseenter", "boats", () => {
    map.getCanvas().style.cursor = "pointer";
  });
  map.on("mouseleave", "boats", () => {
    map.getCanvas().style.cursor = "";
  });
  const windTip = document.querySelector("#wind-tip");
  watchWindTip();

  function geometrySample(geometry) {
    const coordinates = geometry?.coordinates;
    if (!coordinates) return null;
    if (geometry.type === "LineString") return coordinates[Math.floor(coordinates.length / 2)];
    if (geometry.type === "MultiLineString") {
      const line = coordinates[0];
      return line ? line[Math.floor(line.length / 2)] : null;
    }
    if (geometry.type === "Point") return coordinates;
    return null;
  }

  function nearestWindSpeed(point) {
    if (!map.getLayer("wind-arrows")) return null;
    const features = map.queryRenderedFeatures({ layers: ["wind-arrows"] });
    let best = null;
    let bestDistance = Infinity;
    for (const feature of features) {
      const speed = Number(feature.properties?.value);
      const sample = geometrySample(feature.geometry);
      if (!Number.isFinite(speed) || !sample) continue;
      const projected = map.project({ lng: sample[0], lat: sample[1] });
      const distance = Math.hypot(projected.x - point.x, projected.y - point.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = speed;
      }
    }
    return best;
  }

  function hideWindTip() {
    windTip.hidden = true;
  }

  function showWindTip(hover) {
    const speed = nearestWindSpeed(hover);
    if (speed == null) {
      hideWindTip();
      return;
    }
    const knots = speed * 1.943844;
    windTip.textContent = `${knots.toFixed(1)} kt`;
    windTip.style.left = `${hover.clientX}px`;
    windTip.style.top = `${hover.clientY}px`;
    windTip.hidden = false;
  }

  function watchWindTip() {
    let windTipTimer = null;
    let windTipAnchor = null;
    map.on("mousemove", (event) => {
      if (windTipAnchor && Math.hypot(event.point.x - windTipAnchor.x, event.point.y - windTipAnchor.y) < 4) return;
      hideWindTip();
      clearTimeout(windTipTimer);
      windTipAnchor = {
        x: event.point.x,
        y: event.point.y,
        clientX: event.originalEvent.clientX,
        clientY: event.originalEvent.clientY,
      };
      windTipTimer = setTimeout(() => showWindTip(windTipAnchor), 2000);
    });
    map.on("mouseout", () => {
      clearTimeout(windTipTimer);
      windTipAnchor = null;
      hideWindTip();
    });
  }

  map.on("click", (event) => {
    if (placement) {
      const point = { latitude: event.lngLat.lat, longitude: event.lngLat.lng };
      if (!placement.start) placement.start = point;
      else if (placement.ends.length < 2) placement.ends.push(point);
      if (placement.start && placement.ends.length === 2) {
        submitNewCourse();
        return;
      }
      render();
      return;
    }
    if (!map.getLayer("boats")) return;
    const hits = map.queryRenderedFeatures(event.point, { layers: ["boats"] });
    if (hits.length > 0) {
      selectBoat(hits[0].properties.name);
      return;
    }
    const boat = selectedBoat();
    if (!boat || boat.status === "finished") return;
    const heading = normalize(bearing(boat.latitude, boat.longitude, event.lngLat.lat, event.lngLat.lng));
    boat.heading = heading;
    pendingHeadings.set(boat.name, heading);
    render();
    patchHeading(boat.name, heading);
  });
  if (game) render();
});

document.querySelector("#fit").addEventListener("click", () => {
  if (game && mapReady) fitCourse();
});

document.querySelector("#place-points").addEventListener("click", () => {
  placement = { start: null, ends: [] };
  render();
});

document.querySelector("#add-boat [name=heading]").addEventListener("input", (event) => {
  event.currentTarget.dataset.touched = "yes";
});

const multiplierInput = document.querySelector("#speed-multiplier");
let pendingMultiplier = null;
let multiplierTimer = null;

function showMultiplier(value) {
  multiplierInput.value = String(value);
  document.querySelector("#speed-multiplier-value").textContent = `×${value}`;
}

multiplierInput.addEventListener("input", () => {
  const value = Number(multiplierInput.value);
  showMultiplier(value);
  pendingMultiplier = value;
  clearTimeout(multiplierTimer);
  multiplierTimer = setTimeout(() => patchMultiplier(value), 200);
});

async function patchMultiplier(value) {
  try {
    const next = await request("/api/speed", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ speedMultiplier: value }),
    });
    if (pendingMultiplier === value) pendingMultiplier = null;
    for (const boat of next.boats) {
      if (pendingHeadings.has(boat.name)) boat.heading = pendingHeadings.get(boat.name);
    }
    game = next;
    setMessage("");
    render();
  } catch (error) {
    setMessage(error.message);
  }
}

async function submitNewCourse() {
  if (!placement?.start || placement.ends.length !== 2) {
    setMessage("Place the start and both finish ends on the map.");
    render();
    return;
  }
  const form = document.querySelector("#new-course");
  try {
    game = await request("/api/course", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: form.name.value, start: placement.start, ends: placement.ends }),
    });
    placement = null;
    form.name.value = "";
    fittedKey = "";
    setMessage("");
    render();
  } catch (error) {
    setMessage(error.message);
    render();
  }
}

document.querySelector("#new-course").addEventListener("submit", (event) => {
  event.preventDefault();
  submitNewCourse();
});

document.querySelector("#run").addEventListener("click", () => {
  if (!game?.course) return;
  setCourseRunning(game.course.status !== "Running");
});

document.querySelector("#clean").addEventListener("click", async () => {
  if (!window.confirm("Delete the course, all boats, and the saved wind?")) return;
  try {
    game = await request("/api/clean", { method: "POST" });
    selectedName = null;
    placement = null;
    fittedKey = "";
    setMessage("");
    render();
  } catch (error) {
    setMessage(error.message);
  }
});

async function setCourseRunning(running) {
  try {
    game = await request(running ? "/api/course/run" : "/api/course/pause", { method: "POST" });
    setMessage("");
    render();
  } catch (error) {
    setMessage(error.message);
  }
}

document.querySelector("#add-boat").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const body = {
    name: form.name.value,
    polar: form.polar.value,
    heading: Number(form.heading.value),
  };
  try {
    const boat = await request("/api/boats", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    game.boats.push(boat);
    selectedName = boat.name;
    form.name.value = "";
    setMessage("");
    render();
  } catch (error) {
    setMessage(error.message);
  }
});

try {
  polarTables = await request("/api/polars");
} catch (error) {
  setMessage(error.message);
}
await poll();
setInterval(renderCountdown, 1000);
setInterval(poll, 5000);
