---
name: swiftmap
description: Build interactive WebGL maps in Python with swiftmap (Map, add_markers, add_circle_markers, add_line, add_polygon, add_heatmap, layer_group sidebar folders, color_col, legend, popups, select/hide/highlight, time slider, draw tools, static HTML export). Use whenever code imports swiftmap or the user wants a fast Leaflet-style map of points, lines or polygons in Python.
license: MIT
---

# swiftmap: authoring maps

swiftmap is a Python mapping library with Leaflet's ergonomics and WebGL drawing, so a map
built from a few `add_*` calls stays smooth at millions of points. One JS renderer serves
Jupyter (anywidget), Shiny, Streamlit, React, and a static HTML export.

This skill is the official, free guide from the swiftmap project. It ships inside the
`swiftmap` package. Related skills in the same folder:

- **swiftmap-data**: what every `add_*` accepts (pandas, polars, GeoPandas, GeoJSON, WKT,
  H3/geohash, lists), column detection, long-format lines, MVT/WFS, imagery.
- **swiftmap-hosts**: Jupyter, Shiny, Streamlit, React (`swiftmap-core`), static export.
- **swiftmap-performance**: big data, live feeds, and what keeps a map fast.

Exact signatures for every public method: [references/api.md](references/api.md).
When something is unclear, `help(Map.add_markers)` (or any method) has the full docstring.

## Install

```bash
pip install swiftmap              # needs only anywidget, numpy, xyzservices
pip install swiftmap[streamlit]   # Streamlit component
pip install swiftmap[imagery]     # add_imagery (rasterio)
```

pandas, polars, geopandas, shapely, geostructures and h3 are all supported and none is
required. Never tell a user to install Node: the JS bundle ships in the wheel and nothing
is fetched from a CDN when a map is viewed (it works air-gapped).

## The shape of every map

```python
import pandas as pd
from swiftmap import Map

df = pd.DataFrame({
    "lat": [36.01, 36.02, 36.03],
    "lon": [-5.36, -5.35, -5.34],
    "name": ["A", "B", "C"],
    "value": [12.4, 8.2, 15.1],
})

m = Map(height="500px")              # no center/zoom: the view follows the data
m.add_circle_markers(df, name="Sites", color_col="value", layer_group="Survey")
m.configure_legend(show=True, title="Key")
m                                     # display in a notebook; m.save("map.html") anywhere
```

Rules that hold everywhere:

- Every `add_*` returns the map, so calls can chain: `Map().add_markers(df).add_line(track)`.
- `lat`/`lon` columns are found by name (`latitude`/`longitude`, `lng`, `x`/`y` work).
  Pass `lat_col=`/`lon_col=` only when names differ.
- A `Map()` with no `center`/`zoom` fits itself to the data and keeps following new layers
  until someone states a view (`center=`/`zoom=`, `fit_bounds()`, or the user pans).
- `height="500px"` fixes the height; unset it fills its container.
- Unreadable data **warns and adds nothing** (a `SwiftMapWarning` or `EmptyLayerWarning`),
  so a chain of `add_*` calls never loses earlier layers. Always surface warnings to the
  user instead of assuming a layer exists. Rows with missing coordinates are dropped with
  a warning. Exception: an explicit `lat_col=`/`lon_col=` naming a column that does not
  exist raises `KeyError`.
- Default basemaps ("Open Street Map", "World Gray Canvas") are added automatically.

## Choosing a method

| Want | Method | Notes |
| --- | --- | --- |
| Many points | `add_circle_markers` | `radius` in **pixels**. Default choice for points. `cluster=True` for count badges |
| Pin icons | `add_markers` | Heavier shader than circles; same inputs |
| Lines / tracks | `add_line` (= `add_polyline`) | `arrows=True`, `dash="8 4"`, `line_id_col`+`order_col` for long tables |
| Polygons | `add_polygon` (aliases `add_polygons`, `add_shape`, `add_shapes`) | Holes and MultiPolygons work |
| Geodesic circle | `add_circle(location=[lat, lon], radius=meters)` | `radius` in **meters**, unlike circle markers |
| Mixed GeoJSON / geostructures | `add_collection` (aliases `add_geojson`, `add_geostructures`) | One layer per geometry kind under one sidebar entry |
| Density | `add_heatmap` | Blobs, or `cells="h3"`/`"geohash"` |
| Tiles | `add_basemap` | xyzservices names, WMS, or `{z}/{x}/{y}` URLs |
| Raster overlay | `add_imagery` | GeoTIFF/COG; needs rasterio |

## Layers, names, and the sidebar

- Features that share a folder (`layer_group`) **and** a `name` land in **one layer**.
  Ten thousand polygons under `name="Zones"` is one layer of ten thousand features.
- `name="<column>"` makes one layer per distinct value. Great for a handful of categories,
  wrong for thousands (see swiftmap-performance).
- `layer_group` builds the sidebar tree. A string path (`"Feeds/Active"`) or a list where
  any item matching a column resolves per row:

```python
m.add_markers(df, name="site", layer_group=["Sensor Feeds", "region", "status"])
# -> Sensor Feeds / EMEA / Active, Sensor Feeds / EMEA / Inactive, ...
m.configure_group("Sensor Feeds", collapsed=True)
m.configure_group("Basemaps", multi_select=False)      # radio buttons
m.configure_layers_control(collapsed=True, position="top-right")
```

## Styling

Shared keywords on every `add_*`: `color`, `fill_color`, `fill_opacity`, `weight`,
`opacity`, `radius` (camelCase `fillColor` also works). Polygons fill with `fill_color`,
defaulting to `color`. Point layers take alpha from the colour (`"#rrggbbaa"`/`rgba()`),
not from `opacity`.

Data-driven colour and size (prefer these over computing hex codes yourself):

```python
m.add_circle_markers(df, name="Sensors", color_col="reading", colormap="plasma",
                     radius_col="volume", radius_range=(4, 20))
m.add_polygon(districts, color_col="income", color_bins=[20e3, 50e3, 90e3])
m.add_markers(df, color_col="status",
              colormap={"high": "#d7191c", "medium": "#fdae61", "low": "#1a9641"})
```

- Numeric columns ramp between data extremes or `vmin`/`vmax`; `color_bins` classifies.
- Non-numeric columns are categories (palette `swift10`); a dict pins value -> colour and
  legend order.
- Colormaps: `viridis` (default), `plasma`, `inferno`, `magma`, `turbo`, `coolwarm`,
  `blues`, `reds`, `greens`, `greys`; also a list of colours, a callable, a matplotlib
  Colormap, `"matplotlib:<name>"`, or `swiftmap.register_colormap("corp", [...])`.
- `radius_col` scales **area** with the value (radius ~ sqrt), across `radius_range`
  (default `(3, 18)`).
- Per-row style: a column named exactly `style` holding a colour or a dict. A column named
  `color` is data, not styling.
- Precedence: `static_style={...}` > keyword > `style` column > defaults.
- Misspelled options warn with a suggestion (`colour` -> `color`). Heed those warnings.

## Popups, tooltips, labels

```python
m.add_markers(df,
    popup_fields=["city", "pop"], popup_names=["City", "Population"],
    tooltip_fields=["city"],
    popup_template="<img src='{photo_url}' width=300><br>{*}",   # {*} = default field list
    popup_max_width=800)
m.add_polygon(zones, name="Zones", label="zone_id")   # permanent text chip per feature
```

Values from data are HTML-escaped (and `href`/`src` URL-checked); only your template is
markup. Labels are DOM elements: fine for sites and zones, warns past 1,000 features.

## Legend, scale bar, logo

```python
m.configure_legend(show=True, title="Key", position="bottom-right")  # derived from layers
m.legend_add("Planned", color="#999", shape="line")                    # manual row
m.show_scale = True; m.configure_scale(units="nautical")             # metric|imperial|both|nautical
m.configure_logo(company="assets/logo.png", show=True)               # local file is embedded
```

The legend derives itself from layer state (ramps, bins, categories, `radius_col`), so
do not hand-build entries that `color_col` already produces.

## Acting on layers after they exist

One targeting vocabulary everywhere: a layer name or id (or list), plus `types=`,
`exclude_types=`, `group=`.

```python
m.hide(group="Feeds/Inactive")
m.show("Survey")
m.select(["Dwell 3", "Dwell 7"], scope="Dwells", zoom=True, zoom_offset=-1)  # only these visible
m.select("Density", where={"h3_cell": chosen_cells}, zoom=True)   # features, not layers
m.hide("Sites", where={"status": ["closed", "retired"]})
m.highlight("Survey", color="#ffcc00", markers={"radius": 14})
m.set_feature_styles("Sites", {12: {"color": "#ffcc00"}})        # by feature index
m.fit_bounds(m.bounds_of("Sites"), zoom_offset=-1)
m.update_layer("Feed", data=latest_df)                # replace data, keep identity
m.update_layer("Feed", data=new_rows, append=True)    # grow a point layer
m.remove_layers(m.find_layers(group="Track"))
```

- `where={column: value_or_values}` filters **features** inside a layer; it is a rule
  stored on the layer, so it survives `update_layer(data=...)`. It is not a boolean mask.
- `select` and `highlight` are declarative: each call states the whole selection.
  `select(None)` / `highlight(None)` clear.
- A target that matches nothing warns. Check the warning before assuming success.
- Use `update_layer` for changing data, never remove-and-re-add: re-adding resets the
  user's visibility toggles, time position, and highlight.
- `set_feature_styles` overrides are cleared by a data replace (indices change).

## Clicks and drawing come back to Python

```python
def on_click(change):
    feat = m.clicked_feature()   # {"layer","name","index","properties"} or None (open map)
    print(feat or m.clicked_latlng)
m.observe(on_click, names="click_seq")         # click_seq bumps on every click

m.configure_draw(show=True, tools=["rectangle", "polygon"])
m.observe(lambda c: print(m.drawings), names="draw_seq")   # drawings are GeoJSON features
```

Traits: `clicked_layer_id`, `selected_index`, `clicked_latlng` (`[lat, lon]`), `click_seq`,
`drawings`, `draw_seq`, `center`, `zoom`, `time_current`. `m.drawings = [...]` seeds AOIs;
`m.clear_drawings()` empties them. Observe the `*_seq` counter, then read the data traits.

## Time

```python
m.add_circle_markers(df, name="Vessel")            # df has a timestamp column
m.make_time_layer("Vessel", period="PT1H")         # ISO-8601 period per tick
m.make_time_layer("Dwells", time_field="arrived", time_end_field="departed")
m.configure_time(auto_play=True, loop=True, speed=2, position="bottom-center")
```

- Time columns are probed by name (`times`, `datetime_start`/`datetime_end`, `timestamp`,
  `datetime`, `time`, `date`); otherwise pass `time_field=`.
- `duration="period"` (default) shows one tick; `duration=None` accumulates;
  `duration="PT6H"` is a trailing window; `fade=True` dims with age.
- One slider serves every time layer. `m.time_current` (epoch ms) syncs both ways.
  `reference_time=` marks a moment on the slider. `m.clear_time_layer()` removes it.

## Basemaps

```python
m.add_basemap("Esri.WorldImagery", visible=True)     # any xyzservices name, tolerant spelling
m.add_basemap("https://server/wms", wms_layers="0")  # WMS endpoint
m.add_basemap("https://tiles.example/{z}/{x}/{y}.png")
m.list_basemaps("dark")                              # search names
```

Unknown names warn and add nothing; key-requiring providers warn with the keyword they
expect (`apiKey=`, `accessToken=`). Basemaps default to hidden (`visible=False`) and live
in the radio-style "Basemaps" folder.

## Sharing

```python
m.save("map.html")        # one self-contained file: data, JS, CSS; opens offline
html = m.to_html()
```

## Common mistakes to avoid

1. Using `add_markers` for 100k+ points: use `add_circle_markers` (or a heatmap).
2. Confusing radius units: circle markers are pixels, `add_circle` is meters.
3. Pre-computing colours per row when `color_col`/`colormap` does it and feeds the legend.
4. Fanning out `name=<high-cardinality column>`: thousands of layers. Use one `name` and
   `where=`/`color_col` instead.
5. Rebuilding the map on every update in Shiny/Streamlit (see swiftmap-hosts).
6. Removing and re-adding a layer to refresh it instead of `update_layer`.
7. Passing GeoJSON/WKT in lat/lon order: those formats are lon/lat by spec and swiftmap
   reads them that way. Only raw coordinate lists use `coord_order=`.
8. Ignoring warnings: swiftmap reports problems as warnings, not exceptions.
