# Regata

I want to implement a game with ailing boats. It is a regata where boats moves depending on the wind. Once the boat has a direction the boat gain speed depending on wind (direction and power) and polar diagrams of boat.

# Launch server

```
nvm use 22
node server.js
```

Go to http://localhost:3000/

# Winds

Display a web page which contains a map displaying winds around point 53°23'58.8"N 27°39'33.4"W
The winds are displayed using Weather map layer

# boat

A boat has attributes

- position (lattitude longitude)
- current speed (in kts)
- name (a unique string)
- a current direction
- polar (j_70, j_80, j_109, melges_24)
  A boat is considered as a single point in the map.
  Display a boat point at 53°23'58.8"N 27°39'33.4"W
  the boat speed should be displayed as an arrow on boat position.

The boat next position is computed with a boat polar table and takes only the wind speed and direction and the boat direction into account.

the polar is selected depending on the polar diagram associated to the boat

## Polar

The polar of a boat is a table that gives the effective speed of a boat depending on the wind incidence with the boat direction. For exemple, for a wind speed of 8 knot and 52 degrees the boat will move at a speed of 6.77

the directory _polars_ contains CSV files of polar diagrams

| type      | polar path                  |
| --------- | --------------------------- |
| j_70      | polars/j_70-polars.csv      |
| j_80      | polars/j_80-polars.csv      |
| j_109     | polars/j_109-polars.csv     |
| melges_24 | polars/melges-24-polars.csv |

[](polar-example.jpg)

the angle between the boat direction and the wind direction is called the true wind angle.
The speed of the boat is given by the wind speed and is true wind angle

For example , a boat with polar melges_24 for a wind speed of 8 kts with a true angle of 52° would have a boat speed of 6.05
For example , a boat with polar melges_24 for a wind speed of 6 kts with a true angle of 52° would have a boat speed of 5.16

### interpolates boat speed from polar diagrams

Since the polar diagrams provides boat speed for some specific wind speed (6, 8, 10, 12, 14, 16, 18, 20), the boat speed should be interpolated. For example, a boat with polar melges_24 for a wind speed of 7 kts with a true angle of 52° would have a boat speed of 5.605

## Display using Weather map layer

### Display winds

Display map and winds with `maplibre-gl`. An example is provided in https://github.com/open-meteo/weather-map-layer/blob/main/examples/vector/wind-arrows.html

### Data are fetch from openmeteo S3

https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs/latest.json?time_step=current_time_1H&variable=wind_u_component_10m

### Install of Weather map layer

```
npm install @openmeteo/weather-map-layer
```

### Example of Weather map layer

<script type="module">
	import * as maplibregl from 'https://unpkg.com/maplibre-gl@6.10.0/dist/maplibre-gl.mjs';
	import * as OMWeatherMapLayer from 'https://unpkg.com/@openmeteo/weather-map-layer@0.3.3/dist/index.mjs'; // x-release-please-version

	// Standard MapLibre GL JS setup
	// ...

	maplibregl.addProtocol('om', OMWeatherMapLayer.omProtocol);

	const omUrl = `https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs/latest.json?variable=temperature_2m`;

	map.on('load', () => {
		map.addSource('omFileSource', {
			url: 'om://' + omUrl,
			type: 'raster'
		});

		map.addLayer({
			id: 'omFileLayer',
			type: 'raster',
			source: 'omFileSource',
			paint: {
				'raster-opacity': 0.75
			}
		});
	});
</script>

### Example of MapLibre GL JS

```
<link rel="stylesheet" href="https://unpkg.com/maplibre-gl@^6.21.0/dist/maplibre-gl.css" />
<div id="map" style="height: 400px"></div>
<script type="module">
    import * as maplibregl from 'https://unpkg.com/maplibre-gl@^6.21.0/dist/maplibre-gl.mjs';

    const map = new maplibregl.Map({
        container: 'map', // container id
        style: 'https://demotiles.maplibre.org/globe.json', // style URL
        center: [0, 0], // starting position [lng, lat]
        zoom: 2 // starting zoom
    });
</script>
```
