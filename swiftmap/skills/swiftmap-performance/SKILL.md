---
name: swiftmap-performance
description: Keep swiftmap maps fast with large data (100k to millions of points, big polygon or H3 tables) and live feeds - choosing circle markers vs pins vs clusters vs heatmaps, packing features into few layers, batching updates, update_layer append, labels and popups at scale, export size. Use when a swiftmap map is slow, the payload is large, or the data is big.
license: MIT
---

# swiftmap: performance at scale

Official, free guide from the swiftmap project. See the **swiftmap** skill for the
authoring API and **swiftmap-hosts** for app wiring.

swiftmap is built so the default path is fast: coordinates travel as binary float64
buffers (never JSON), lines and polygons are packed one layer per (folder, name), data
colours and radii ride as compact buffers, every change after the first render is a
small patch (a sidebar toggle is about 100 bytes at any scale), and time filtering for
points runs on the GPU. Most slow maps come from working against those defaults.

## Pick the right primitive

| Data | Use | Avoid |
| --- | --- | --- |
| Up to millions of points | `add_circle_markers` | `add_markers` (pin shader is heavier) |
| Dense points where individuals do not matter | `add_heatmap(df)` (blobs) or `cells="h3"` | millions of overlapping circles |
| Dense points the user drills into | `add_circle_markers(df, cluster=True)` | per-point labels |
| Many polygons (zones, H3 cells) | one `add_polygon` with one `name` | one layer per feature |
| Counts per area | `swiftmap.hexbin(df, resolution=8)` then `add_polygon(..., color_col="count")` | heatmap when users need numbers or clicks |

## Keep features in few layers

Features sharing a `name` and `layer_group` pack into one layer: 10,000 H3 cells under
`name="Density"` are one layer, three buffers, and a small config.

```python
m.add_polygon(cells, name="Density", color_col="count")          # good: one layer
m.add_circle_markers(df, name="Sites", color_col="status")       # categories by colour
m.add_circle_markers(df, name="Sites", layer_group=["Sites", "status"])  # few folders: fine
m.add_polygon(cells, name="cell_id")                              # bad: one layer per cell
```

- `name=<column>` or a column in `layer_group` creates one layer per distinct value.
  Fine for a handful of categories; for high-cardinality columns use `color_col`, and
  `where=` to filter features:

```python
m.select("Density", where={"h3_cell": chosen_cells}, zoom=True)
m.hide("Sites", where={"status": ["closed"]})
```

- Fanned-out layers also cannot be refreshed with `update_layer(data=...)` (it warns).

## Batch mutations

Each `add_*` already batches internally. Group related calls into one message:

```python
with m.batch():
    m.hide(group="Feeds/Inactive")
    m.highlight("Sites", color="#ffcc00")
    m.update_layer("Feed", data=latest)
```

`batch()` is reentrant. In Shiny, `@map_effect` opens one for you. For scripts that build
a large map before display, `Map(auto_sync=False)` plus a final `m.sync()` also works;
`m.resync()` resends the full state if a view may have missed updates.

## Live feeds

```python
m.update_layer("Vessels", data=new_rows, append=True)   # only new rows cross the wire
m.update_layer("Sensors", data=window_df)               # replace, keeps identity
```

- Never `remove_layer` + `add_*` to refresh: that resends everything and resets the user's
  toggles, highlight, and time playhead.
- `append=True` is for point layers. Lines and polygons take a replace.
- Filters set with `where=` are stored rules and keep applying to new data.

## Things that do not scale

- **Labels** (`label=`) are DOM elements. Keep them under ~1,000 features (the builder
  warns past that). Label a summary layer instead of the point cloud.
- **Popups/tooltips**: properties ride as columns, so wide tables cost memory. Drop
  columns you will not show before adding, or narrow with `popup_fields=`.
- **Per-row `style` dicts**: use `color_col`/`radius_col`, which travel as binary buffers.
- **Static export** embeds every buffer as base64 (~4/3 of the binary size). A 5M-point
  map is a large HTML file; consider a heatmap or `hexbin` for exports.
- **Rasters**: `add_imagery` downsamples to `max_size=2048`; raise it only if needed.

## Rebuild avoidance in apps

Shiny's `@render_widget` and Streamlit scripts both rerun. A rebuild re-uploads every
buffer. Build once (`@render_widget` with no reactive reads; `@st.cache_resource` or
`st.session_state`) and mutate. Details in **swiftmap-hosts**.

## Diagnosing a slow map

1. Count layers: `len(m.find_layers())`. Hundreds or more usually means a column fan-out.
2. Check point primitive: `add_markers` -> `add_circle_markers` for large sets.
3. Check labels and popup width on big layers.
4. Check the app rebuilds: does zoom reset on each interaction?
5. Check whether a heatmap or `hexbin` answers the question better than raw points.
