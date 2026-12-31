# swiftmap recipes

Complete scripts for common jobs. Each one runs as written with only `swiftmap` and
`pandas` installed (unless noted), and ends with the check from "Before you say the map
is done". Copy the closest one and change the data, rather than starting from scratch.

## 1. Points from a table, coloured by a value, saved to HTML

```python
import pandas as pd
from swiftmap import Map

df = pd.DataFrame({
    "lat": [51.507, 48.857, 52.520, 40.417, 41.903],
    "lon": [-0.128, 2.352, 13.405, -3.704, 12.496],
    "city": ["London", "Paris", "Berlin", "Madrid", "Rome"],
    "visitors_m": [21.7, 19.1, 13.9, 10.4, 10.3],
})

m = Map(crs="EPSG:3857", height="600px")
m.add_circle_markers(df, name="Cities", color_col="visitors_m", colormap="viridis",
                     radius_col="visitors_m", radius_range=(6, 20),
                     popup_fields=["city", "visitors_m"],
                     popup_names=["City", "Visitors (M)"])
m.configure_legend(show=True, title="Visitors")
m.save("cities.html")

print(m.crs, [(l.name, l.visible) for l in m.find_layers()])
print(m.bounds_of("Cities"))
```

## 2. Sites and the routes between them

A table of sites plus a table of origin/destination pairs. Join the coordinates onto the
pairs and add every route in **one** `add_arc` call: one arc per row.

```python
import pandas as pd
from swiftmap import Map

sites = pd.DataFrame({
    "site": ["Mumbai", "Guatemala City", "Lisbon", "Tokyo"],
    "lat": [19.08, 14.63, 38.72, 35.68],
    "lon": [72.88, -90.51, -9.14, 139.69],
})
pairs = pd.DataFrame({"route": ["R1", "R2", "R3"],
                      "origin": ["Mumbai", "Lisbon", "Tokyo"],
                      "dest": ["Guatemala City", "Mumbai", "Guatemala City"],
                      "tonnes": [120, 80, 45]})

pos = sites.set_index("site")
pairs["from_lat"] = pairs["origin"].map(pos["lat"])
pairs["from_lon"] = pairs["origin"].map(pos["lon"])
pairs["to_lat"] = pairs["dest"].map(pos["lat"])
pairs["to_lon"] = pairs["dest"].map(pos["lon"])

m = Map(crs="EPSG:3857")
m.add_arc(pairs, name="Routes", color_col="tonnes", weight=3, arrows="end",
          popup_fields=["route", "tonnes"])
m.add_circle_markers(sites, name="Sites", color="navy", fill_color="white",
                     weight=3, radius=7, label="site", popup=False, tooltip=False)
m.save("routes.html")

print([(l.name, l.type, l.visible) for l in m.find_layers(exclude_types=["basemap"])])
print(m.bounds_of("Routes"))
```

Arcs are great circles and cross the dateline the short way on their own (Tokyo to
Guatemala goes over the Pacific). Do not shift longitudes. Pass `bend=0.2` for drawn
bows instead, so a route and its return do not overlap.

## 2b. A sea route that has to go around land

Arcs know nothing about coastlines. Give a shipping lane its waypoints (straits, canals,
capes) in order; each leg between them is curved.

```python
from swiftmap import Map

m = Map()
m.add_arc([[18.9, 72.8],      # Mumbai
           [12.6, 43.3],      # Bab-el-Mandeb
           [29.9, 32.6],      # Suez
           [36.0, -5.4]],     # Gibraltar
          name="Mumbai - Gibraltar", color="#1f77b4", weight=3, arrows="end",
          popup=False, tooltip=False)
m.save("sea_route.html")
print(m.bounds_of("Mumbai - Gibraltar"))
```

## 3. Regions coloured by a value (choropleth) from GeoJSON

```python
from swiftmap import Map

regions = {"type": "FeatureCollection", "features": [
    {"type": "Feature", "properties": {"region": "West", "score": 12},
     "geometry": {"type": "Polygon", "coordinates": [[[-5.5, 36.0], [-5.3, 36.0],
                                                      [-5.3, 36.2], [-5.5, 36.2], [-5.5, 36.0]]]}},
    {"type": "Feature", "properties": {"region": "East", "score": 47},
     "geometry": {"type": "Polygon", "coordinates": [[[-5.3, 36.0], [-5.1, 36.0],
                                                      [-5.1, 36.2], [-5.3, 36.2], [-5.3, 36.0]]]}},
]}   # GeoJSON is lon, lat: leave it that way

m = Map()
m.add_polygon(regions, name="Regions", color_col="score", colormap="blues",
              color="#333333", weight=1, fill_opacity=0.7, label="region")
m.configure_legend(show=True, title="Score")
m.save("regions.html")

print(m.bounds_of("Regions"))   # [[36.0, -5.5], [36.2, -5.1]]: latitude first
```

## 4. Tracks animated over time

```python
import pandas as pd
from swiftmap import Map

pings = pd.DataFrame({
    "vessel": ["A"] * 4 + ["B"] * 4,
    "lat": [36.00, 36.02, 36.04, 36.06, 35.95, 35.96, 35.97, 35.98],
    "lon": [-5.40, -5.35, -5.30, -5.25, -5.20, -5.25, -5.30, -5.35],
    "timestamp": pd.to_datetime(["2026-01-01 00:00", "2026-01-01 01:00",
                                 "2026-01-01 02:00", "2026-01-01 03:00"] * 2, utc=True),
})

m = Map()
m.add_circle_markers(pings, name="Pings", color_col="vessel", radius=6)
m.make_time_layer("Pings", period="PT1H", duration=None, fade=True)   # accumulate, fade old
m.configure_time(auto_play=False, loop=True)
m.save("tracks.html")

print(m.find_layers("Pings")[0].visible, m.bounds_of("Pings"))
```

## 5. Density of many points as hexagons (needs `h3`)

```python
import numpy as np
import pandas as pd
import swiftmap
from swiftmap import Map

rng = np.random.default_rng(0)
df = pd.DataFrame({"lat": 36.0 + rng.normal(0, 0.05, 20_000),
                   "lon": -5.3 + rng.normal(0, 0.05, 20_000)})

cells = swiftmap.hexbin(df, resolution=8)          # h3 + count columns
m = Map()
m.add_polygon(cells, name="Density", color_col="count", colormap="inferno",
              weight=0, fill_opacity=0.8)
m.configure_legend(show=True, title="Points per cell")
m.save("density.html")

print(len(cells), "cells", m.bounds_of("Density"))
```

Without `h3`, use `m.add_heatmap(df)` instead: no extra dependency, screen-space blobs.

## 6. Click a feature in a notebook and read its row

```python
import pandas as pd
from swiftmap import Map

df = pd.DataFrame({"lat": [36.01, 36.03], "lon": [-5.36, -5.34], "site": ["A", "B"]})
m = Map(height="400px")
m.add_circle_markers(df, name="Sites", radius=10)

def on_click(change):
    feature = m.clicked_feature()      # None for a click on open map
    print(feature["properties"] if feature else m.clicked_latlng)

m.observe(on_click, names="click_seq")
m          # last line of the cell displays the map
```

## 7. Switch the basemap

```python
from swiftmap import Map

m = Map()
m.add_basemap("Esri.WorldImagery", visible=True)   # shows it, hides the default
print([(b.name, b.visible) for b in m.find_layers(group="Basemaps")])
m.select("Open Street Map", scope="Basemaps")      # switch back to one already added
```
