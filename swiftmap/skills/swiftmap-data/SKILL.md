---
name: swiftmap-data
description: Get data onto a swiftmap map - pandas, polars, GeoPandas, GeoJSON, WKT, shapely, geostructures, H3 and geohash cells, raw coordinate lists, long-format line/polygon tables, vector tiles (read_mvt), WFS (read_wfs), rasters (add_imagery), and hexbin aggregation. Use when a swiftmap add_* call needs the right input shape or column arguments, or adds nothing.
license: MIT
---

# swiftmap: getting data in

Official, free guide from the swiftmap project. See the **swiftmap** skill for map
authoring and styling.

Every `add_*` method accepts the same range of inputs and finds geometry itself. Pass the
data you have; reach for column arguments only when detection cannot know.

## Source types

| Source | Notes |
| --- | --- |
| pandas / polars DataFrame | lat/lon by column name; WKT geometry columns by value; H3 columns by value |
| GeoPandas GeoDataFrame / GeoSeries | geometry column used directly; other columns become properties |
| GeoJSON dict or string | Feature, FeatureCollection, or bare geometry. Always lon/lat by spec |
| WKT string | `m.add_polygon("POLYGON ((-5.4 36.0, -5.3 36.0, -5.3 36.1, -5.4 36.0))")` |
| shapely geometry, geostructures shape / FeatureCollection / Track | straight in |
| H3 cell id or list of ids | drawn as hexagons (needs `h3`) |
| dict of columns | `{"lat": [...], "lon": [...], "site": [...]}` works like a table. A single value repeats for every row; columns of unequal length warn |
| list of coordinate pairs | axis order guessed, or set with `coord_order=` |

None of pandas, polars, geopandas, shapely, geostructures, h3 is a dependency: swiftmap
parses whatever is installed. Never convert a polars frame to pandas just for swiftmap.

## Points

```python
m.add_circle_markers(df)                                     # lat/lon, latitude/longitude, lng/long, x/y
m.add_circle_markers(df, lat_col="Y_WGS84", lon_col="X_WGS84")
m.add_circle_markers([[36.0, -5.3], [36.1, -5.2]])           # lat-first guessed
m.add_circle_markers([[-5.3, 36.0], [-5.2, 36.1]], coord_order="lon_lat")
m.add_circle_markers(cells_df, geohash_col="h3_cell")        # H3 ids: cell centres
m.add_circle_markers(gh_df, geohash_col="gh", geohash_base=32)  # Niemeyer geohash needs its base
```

- `coord_order` (`"auto"`, `"lat_lon"`, `"lon_lat"`) only affects raw coordinate lists.
  `"auto"` reads lon-first only if some first value is beyond +/-90. For data near the
  equator and prime meridian, state the order explicitly.
- A geohash base (16, 32, 64) is never guessed; H3 ids identify themselves.
- An explicitly named column that does not exist raises `KeyError`; every other
  unreadable input warns and adds nothing.

## Lines

```python
# Long format: one row per vertex
m.add_line(pings, line_id_col="trip_id", order_col="seq", name="Trips")
# WKT / GeoJSON / GeoPandas: one feature per row
m.add_line(gdf_roads, name="Roads")
# A single path from coordinate pairs
m.add_line([[36.00, -5.30], [36.05, -5.25], [36.10, -5.20]], name="Track")
```

Without `line_id_col`, a lat/lon table is one line through every row in order. All
features under one `name` pack into one layer, with row columns kept as properties.

## Arcs (routes between places)

```python
m.add_arc([[19.08, 72.88], [14.63, -90.51]], name="Mumbai - Guatemala")   # one route
m.add_arc(od_table, name="Flows")       # from_lat/from_lon/to_lat/to_lon per row
m.add_arc(od_table2, from_lat_col="o_lat", from_lon_col="o_lon",
          to_lat_col="d_lat", to_lon_col="d_lon", name="Flows")
```

Origin/destination columns named `from_*`/`to_*`, `start`/`end`, `origin`/`destination`
or `source`/`target` are found by name. Waypoints go between the two ends of a route
list. Other columns become properties.

## Polygons

```python
m.add_polygon(zones_df, name="Zones")                            # WKT 'geometry' column found by value
m.add_polygon(verts_df, shape_id_col="zone", order_col="vertex") # long format: one row per vertex
m.add_polygon(gdf, name="Parcels", color_col="value")
m.add_polygon(cells_df, name="Density", color_col="count")       # H3 column: each cell a hexagon
m.add_polygon(gh_df, geohash_col="gh", geohash_base=32)          # geohash cells
```

- Holes and MultiPolygons render correctly; one MultiPolygon row is one feature.
- A row may hold a **list** of H3 cells: drawn as one multipolygon feature so properties
  stay per row.
- Wide vertex columns (`lat1, lon1, lat2, lon2, ...`) are read as one ring per row.
- A plain lat/lon table without `shape_id_col` is read as one polygon ring.
- If a WKT column's name would not be guessed, point at it with `shape_id_col=` (polygons)
  or `line_id_col=` (lines).

## Mixed collections

```python
m.add_collection(geojson_fc, name="Survey")             # points, lines, polygons in one go
m.add_geojson(geojson_fc, point_type="markers")         # pins instead of circles
```

One layer per geometry kind, merged under a single sidebar entry, toggled as one.

## Properties and time columns

- Every non-geometry column becomes a feature property: shown in popups, usable by
  `color_col`, `radius_col`, `label`, `where=`, and `clicked_feature()`.
- Timestamps, numpy scalars, and NaN are coerced to JSON-safe values for you.
- Time layers read timestamps from properties (`timestamp`, `time`, `datetime`, `date`,
  `times`, `datetime_start`/`datetime_end`). Name others with
  `make_time_layer(..., time_field=..., time_end_field=...)`.
- A column named exactly `style` is per-row styling; nothing else is.

## Fetching remote data (only these functions touch the network)

`add_*` never fetches. Fetch with a `read_*` function, which returns an ordinary table
(WKT `geometry` column plus every feature property) ready for any `add_*`:

```python
import swiftmap
tiles = swiftmap.read_mvt("https://tiles.example/{z}/{x}/{y}.pbf",
                          bounds=[[35.9, -5.5], [36.2, -5.1]], zoom=12)
m.add_polygon(tiles, name="Buildings")

feats = swiftmap.read_wfs("https://example.org/wfs", layer="ns:parcels")
m.add_collection(feats, name="Parcels")
```

- `read_mvt` takes an `{z}/{x}/{y}` template (http(s) or local directory; `{-y}` for TMS)
  and an optional `layers=` list. No extra dependency.
- `read_wfs` pages until the layer is complete, and raises rather than returning a
  truncated layer. `bounds=`, `max_features=`, `headers=`, `params=` are available.

## Rasters

```python
m.add_imagery("scene.tif", opacity=0.8)                               # RGB(A) as-is
m.add_imagery("elevation.tif", colormap="turbo", vmin=0, vmax=1500)   # single band
```

Needs `pip install swiftmap[imagery]` (rasterio). Reprojects into the map CRS, nodata is
transparent, downsampled to `max_size=2048` on the longest edge. Python only: the JS model
has no imagery.

## Aggregating before plotting

swiftmap draws; it does not compute statistics, apart from the heatmap and counting:

```python
import swiftmap
cells = swiftmap.hexbin(df, resolution=8)               # adds h3 + count columns; needs h3
m.add_polygon(cells, name="Counts", color_col="count")
gcells = swiftmap.geohash_bin(df, length=6, base=32)
m.add_heatmap(df, cells="h3", resolution=8)             # or bin on the fly as a heat layer
```

`hexbin` returns the frame type it was given (pandas in, pandas out; polars in, polars
out). Means, maxima and other statistics belong upstream (pandas/polars groupby), then
plot the result as polygons.

## When a layer does not appear

1. Read the warnings: `EmptyLayerWarning` means no geometry of that kind was found, and
   lists the columns it saw, so you can pass `lat_col=`/`lon_col=`; `SwiftMapWarning`
   names the unreadable input or the misspelled option.
2. Check axis order: GeoJSON/WKT are lon/lat; raw lists may need `coord_order=`.
3. Check the method matches the geometry: `add_line` on a point table with no
   `line_id_col` draws one line; `add_markers` on polygons finds no points.
4. Confirm with `m.find_layers()` and `m.bounds_of("Name")`.
