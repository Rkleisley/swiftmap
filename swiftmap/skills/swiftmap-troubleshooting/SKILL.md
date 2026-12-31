---
name: swiftmap-troubleshooting
description: Diagnose a swiftmap map that looks wrong - points or shapes in the wrong place, layers missing, a blank or grey map, the wrong basemap showing, a saved HTML file that opens at the wrong view, unexpected popups, or warnings on every build. Use before guessing at a cause or blaming the browser; it gives the order to check things in and the Python one-liners that check each.
license: MIT
---

# swiftmap: troubleshooting

Official, free guide from the swiftmap project. Pair it with the **swiftmap** skill.

**Rule one: check the map's state from Python before you theorise.** Most wrong-looking
maps have a cause you can print in one line. Do the checks below **in order**, and stop
at the first one that explains the symptom. Do not blame the browser, the GPU, caching,
or the dateline until every Python-side check has passed.

## Step 0: capture the warnings

swiftmap reports problems as warnings, not exceptions. Build the map inside this and
read every line before doing anything else:

```python
import warnings
with warnings.catch_warnings(record=True) as caught:
    warnings.simplefilter("always")
    m = Map()
    m.add_circle_markers(df, name="Sites")
for w in caught:
    print(w.category.__name__, w.message)
```

A `SwiftMapWarning` or `EmptyLayerWarning` usually names the cause outright: an
unreadable input, a misspelled option, a target that matched nothing, a basemap that
needs a key.

## Symptom: points or shapes are in the wrong place

Check in this order:

1. **The CRS.** `print(m.crs)`. The default is `"EPSG:3857"` (Web Mercator), which is
   what almost every web tile basemap uses. A deployment can ship different defaults,
   so never assume: print it. If the CRS is `"EPSG:4326"` and the basemap is a Mercator
   tile set (OpenStreetMap, Esri, Carto), overlays and tiles will disagree. Fix by
   stating it: `Map(crs="EPSG:3857")`. The CRS is fixed when the `Map` is built, so make
   a new map rather than assigning it later.
2. **The axis order.** Your data is always given as latitude/longitude degrees, whatever
   the CRS. Print a few values: `m.bounds_of("Sites")` returns `[[lat_min, lon_min],
   [lat_max, lon_max]]`. If latitude and longitude look swapped:
   - GeoJSON and WKT are **lon, lat** by specification. Do not pre-swap them.
   - Raw coordinate lists are guessed; pass `coord_order="lat_lon"` or `"lon_lat"`.
   - DataFrame columns are matched by name; pass `lat_col=`/`lon_col=` if names are odd.
3. **The units.** Coordinates must be degrees (WGS84). Projected metres (UTM, British
   National Grid, EPSG:3857 metres) must be converted first, for example with GeoPandas
   `gdf.to_crs(4326)`.
4. **The data itself.** `df[["lat", "lon"]].describe()`: look for zeros (null island at
   0, 0), sign errors (west longitudes must be negative), or values past +/-90 / +/-180.
5. Only now consider rendering. For lines across the 180th meridian see "Lines go the
   long way round" below.

## Symptom: a layer is missing

```python
for layer in m.find_layers():
    print(layer.name, layer.type, layer.layer_group, layer.visible)
print(m.bounds_of("Sites"))     # None means no such layer or no geometry
```

- Not listed: the `add_*` call added nothing. Read the Step 0 warnings.
- Listed with `visible False`: something hid it (`hide`, `select`, a radio folder).
  `m.show("Sites")`.
- Listed and visible but off screen: the view is elsewhere. `m.fit_bounds(m.bounds_of("Sites"))`.
- Listed, visible, in view, but nothing drawn: check colour alpha (`"#3388ff00"` is
  invisible) and `fill_opacity`.

## Symptom: the wrong basemap shows, or two basemaps fight

Basemaps live in the "Basemaps" folder, which is **radio-style**: only one is visible at
a time, and the map starts with a default one already on. `add_basemap(name,
visible=True)` shows it and hides the previous one; without `visible=True` it is only
added to the sidebar. To switch to one already added, select it in that folder:

```python
m.add_basemap("Esri.WorldImagery", visible=True)
m.select("Esri.WorldImagery", scope="Basemaps")                         # same effect, any time
print([(b.name, b.visible) for b in m.find_layers(group="Basemaps")])   # confirm
```

Always print the folder afterwards to confirm which one is on. An unknown name, or a
provider that needs an API key, warns and adds nothing.

## Symptom: the saved HTML file opens at the wrong view

`m.save()` / `m.to_html()` writes the map's state, and the file opens on the **last view
you stated**. Any of these works; the latest one wins:

```python
m = Map(center=[20.0, 0.0], zoom=2)           # at construction
m.fit_bounds(m.bounds_of("Sites"))            # or frame the data later
m.center = [20.0, 0.0]; m.zoom = 3            # or assign before saving
m.save("map.html")
```

- Assigning only `m.zoom` after a fit keeps the fit's centre.
- `m.center`/`m.zoom` do not reflect a `fit_bounds` until a browser reports back, so
  printing them right after a fit shows the old view. Check `m.fit_bounds_request`.
- With no stated view the file opens fitted to its data, which is usually right.

Then open the file and look, or screenshot it (see "Look at the result").

## Symptom: popups or tooltips appear that you did not ask for

By default a feature's properties are listed in its popup. Turn them off per layer, or
narrow them:

```python
m.add_line(routes, name="Routes", popup=False, tooltip=False)
m.add_line(routes, name="Routes", popup_fields=["route"], tooltip_fields=["route"])
```

Do not pass `popup=False` together with `popup_fields`/`popup_template`: the fields or
template turn the popup back on.

Properties come from the data's columns (or `properties=`). Drop columns you never want
shown before adding.

## Symptom: lines go the long way round

Line and arc legs whose longitudes jump more than 180 degrees are drawn the short way,
across the 180th meridian (India to Guatemala goes over the Pacific). If a line still
goes the long way round:

1. Check the data was not already shifted or split by hand. Undo that; pass the real
   longitudes (-180 to 180).
2. For a route that should follow the globe, use `add_arc` (great circle by default).
3. If the route must go the long way on purpose, add waypoints along it.

To see a Pacific route in one piece instead of leaving at one edge and returning at the
other, build the map with `Map(wrap_lon=0)`.

`bounds_of` for such a layer can pass 180 (Tokyo to LA is lon 139.7 to 241.8); that is
correct. Point markers are not repeated on world copies.

## Symptom: a polygon across the dateline is a band round the world

The default map reads a polygon's longitudes as written. Build the map with
`Map(wrap_lon=0)`, which cuts the world at the prime meridian instead; do not split the
polygon or add 360 to it.

## Symptom: the world repeats sideways

Build the map with `Map(no_wrap=True)`. It cannot be changed on an existing map.

## Symptom: a warning on every build

- "requires an API key" / key keyword warnings: that basemap provider needs a token
  (`apiKey=`, `accessToken=`). Pass it or choose another provider.
- A default basemap that this network cannot reach is harmless noise in the build, but
  shows grey tiles. Select a basemap the network serves (see the basemap section above).
- "did you mean": an option is misspelled. Fix it; it was passed through unused.
- "does not apply to": a real option that this geometry ignores. The warning says what
  to write instead (for points, alpha goes in the colour). Remove or replace it.

## Look at the result

You cannot see a notebook widget. To check a map visually, save it and screenshot it
with a headless browser (`pip install playwright && playwright install chromium` if it
is not already available):

```python
m.save("check.html")
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    page = p.chromium.launch().new_page(viewport={"width": 1000, "height": 700})
    page.goto("file://" + __import__("os").path.abspath("check.html"))
    page.wait_for_timeout(2000)
    page.screenshot(path="check.png")
```

Basemap tiles need network access; with none, the background is grey but your layers
still draw, which is enough to check positions.

## Reporting a bug

If every check above passes and the map is still wrong, it may be a swiftmap bug.
Report it at https://github.com/Rkleisley/swiftmap/issues with: `swiftmap` version
(`pip show swiftmap`), `m.crs`, the smallest data that shows it, the captured warnings,
and a screenshot.
