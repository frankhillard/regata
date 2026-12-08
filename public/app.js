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
};

const LEGS = ["Pre-start", "To the mark", "To the finish", "Finished"];

const map = new maplibregl.Map({
  container: "map",
  style: "https://static-assets.open-meteo.com/map-assets/styles/minimal-planet-maps.json",
  center: [-27.659278, 53.399667],
  zoom: 11,
  transformRequest(url) {
    return shouldProxy(url) ? { url: proxyUrl(url) } : { url };
  },
});

map.addControl(new maplibregl.NavigationControl(), "top-right");

const omUrl = "https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs/latest.json?time_step=current_time_1H&variable=wind_u_component_10m";

let game = null;
let selectedName = null;
let mapReady = false;
let fitted = false;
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

function drawCourse() {
  const { line, windwardMark } = game.course;
  map.getSource("course").setData({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { kind: "line" },
        geometry: { type: "LineString", coordinates: line.map(coord) },
      },
      {
        type: "Feature",
        properties: { kind: "mark" },
        geometry: { type: "Point", coordinates: coord(windwardMark) },
      },
    ],
  });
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

function fitCourse() {
  const bounds = new maplibregl.LngLatBounds();
  const { line, windwardMark, spawn } = game.course;
  for (const point of [...line, windwardMark, spawn, ...game.boats]) bounds.extend(coord(point));
  map.fitBounds(bounds, { padding: { top: 48, right: 48, bottom: 48, left: 360 }, maxZoom: 12.5, duration: 0 });
  fitted = true;
}

function renderCountdown() {
  if (!game) return;
  const remaining = Math.max(0, new Date(game.nextTickAt).getTime() - Date.now());
  const total = Math.ceil(remaining / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = String(total % 60).padStart(2, "0");
  document.querySelector("#countdown").textContent = `Next move ${minutes}:${seconds}`;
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
    meta.textContent = `${POLARS[boat.polar] || boat.polar} · ${boat.speed.toFixed(1)} kt · ${LEGS[boat.leg] || boat.status}`;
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
    list.appendChild(row);
  }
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
  renderBoats();
  renderHelm();
  if (!mapReady || !game) return;
  drawCourse();
  drawBoats();
  if (!fitted) fitCourse();
}

function selectBoat(name) {
  selectedName = name;
  render();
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
    const headingInput = document.querySelector("#add-boat [name=heading]");
    if (headingInput && headingInput.dataset.ready !== "yes") {
      headingInput.value = String(Math.round(game.course.upwind));
      headingInput.dataset.ready = "yes";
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
    id: "course-mark",
    type: "circle",
    source: "course",
    filter: ["==", ["get", "kind"], "mark"],
    paint: {
      "circle-radius": 7,
      "circle-color": "#ff7a45",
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
  map.on("mouseenter", "boats", () => {
    map.getCanvas().style.cursor = "pointer";
  });
  map.on("mouseleave", "boats", () => {
    map.getCanvas().style.cursor = "";
  });
  map.on("click", (event) => {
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

await poll();
setInterval(renderCountdown, 1000);
setInterval(poll, 5000);
