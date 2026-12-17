export async function fetchWind(latitude, longitude, fetchImpl = fetch) {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(latitude));
  url.searchParams.set("longitude", String(longitude));
  url.searchParams.set("current", "wind_speed_10m,wind_direction_10m");
  url.searchParams.set("wind_speed_unit", "kn");
  url.searchParams.set("models", "ecmwf_ifs");

  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`wind fetch failed: ${response.status}`);
  }
  const data = await response.json();
  const speed = data.current?.wind_speed_10m;
  const direction = data.current?.wind_direction_10m;
  if (typeof speed !== "number" || typeof direction !== "number") {
    throw new Error("wind response missing wind_speed_10m or wind_direction_10m");
  }
  return { speed, direction };
}
