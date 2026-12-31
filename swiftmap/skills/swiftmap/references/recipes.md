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

A table of sites plus a table of origin/destination pairs. Build one long-format line
table (one row per vertex) and add it in **one** call.

```python
import pandas as pd
from swiftmap import Map

sites = pd.DataFrame({
    "site": ["Lisbon", "Dakar", "Recife", "Cape Town"],
    "lat": [38.72, 14.72, -8.05, -33.92],
    "lon": [-9.14, -17.47, -34.88, 18.42],
})
pairs = pd.DataFrame({"route": ["R1", "R2", "R3"],
                      "origin": ["Lisbon", "Dakar", "Recife"],
                      "dest": ["Dakar", "Recife", "Cape Town"]})

pos = sites.set_index("site")
rows = []
for r in pairs.itertuples():
    for order, place in enumerate([r.origin, r.dest]):
        rows.append({"route": r.route, "order": order,
                     "lat": pos.at[place, "lat"], "lon": pos.at[place, "lon"]})
legs = pd.DataFrame(rows)

m = Map(crs="EPSG:3857")
m.add_line(legs, line_id_col="route", order_col="order", name="Routes",
           color="#1f77b4", weight=3, arrows=True, popup=False, tooltip=False)
m.add_circle_markers(sites, name="Sites", color="#d62728", radius=7, label="site")
m.save("routes.html")

print([(l.name, l.type, l.visible) for l in m.find_layers(exclude_types=["basemap"])])
print(m.bounds_of(exclude_types=["basemap"]))
```

Each pair is drawn as a straight segment between its two points. For routes that should
curve, or that cross the 180th meridian, check `help(Map.add_line)` in your installed
version for arc and dateline options before adding intermediate points yourself.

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
m.add_basemap("Esri.WorldImagery")
m.select("Esri.WorldImagery", scope="Basemaps")
print([(b.name, b.visible) for b in m.find_layers(group="Basemaps")])
```
