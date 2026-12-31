# swiftmap examples

One notebook per topic, simple at the top and deeper as it goes, plus a runnable app
per stack (`shiny/`, `streamlit/`, `react/`). Every dataset is
generated in-cell — nothing to download, every notebook runs top-to-bottom on its
own. Numbered order is a reading journey for newcomers; each notebook also stands
alone for anyone arriving with a task.

| Notebook | What it shows | Key calls |
| --- | --- | --- |
| [01_quickstart](01_quickstart.ipynb) | DataFrame → map → color/size by value → sidebar folders → popups → export | `add_circle_markers`, `color_col`, `radius_col`, `layer_group`, `save` |
| [02_data_sources](02_data_sources.ipynb) | Every input format, one section each: Pandas, Polars, long/wide tables, origin/destination tables, WKT columns, GeoPandas, geostructures, GeoJSON, raw lists | every `add_*`, `add_arc`, `line_id_col`/`shape_id_col`, `coord_order`, `add_collection` |
| [03_styling](03_styling.ipynb) | Layer options → outlined and hollow points → line arrows and dashes → arcs and the dateline → per-feature `style` column → precedence → colormaps, bins, categorical, bubbles | `fill_color`, `fill_opacity=0`, `arrows=`, `dash=`, `add_arc`, `static_style`, `color_col`, `color_bins`, `radius_col` |
| [04_sidebar_groups](04_sidebar_groups.ipynb) | Folder trees from strings and from columns, radio groups, folding and placing the Layers Control, custom basemaps, collection merging | `layer_group`, `configure_group`, `configure_layers_control`, `add_basemap`, `add_collection` |
| [05_layer_control](05_layer_control.ipynb) | The targeting vocabulary: find, hide/show, select, highlight — on layers, and with `where=` on the features inside them — plus per-feature overrides, batch, remove | `find_layers`, `select(where=)`, `clicked_feature`, `highlight`, `set_feature_styles` |
| [06_time](06_time.ipynb) | Animating timestamps the data already carries: periods, durations, fade, playback, both-ways sync | `make_time_layer`, `configure_time`, `time_current`, `clear_time_layer` |
| [07_popups_tooltips](07_popups_tooltips.ipynb) | Narrowing, relabeling, templates, container styling, constant fields, permanent labels, the escaping story | `popup_fields`/`_names`/`_template`, `tooltip_style`, `popup=dict`, `label=` |
| [08_export](08_export.ipynb) | One self-contained file, which view it opens on, what works client-side, sizes, the Streamlit one-liner, talking to the page around it | `save`, `to_html`, `bridge=True` |
| [09_showcase](09_showcase.ipynb) | The capstone: sensors, marching tracks, lapsing dwells, labels, legend, a selection moment, shipped as one file | everything above, together |
| [10_ipywidgets](10_ipywidgets.ipynb) | Notebook-native reactivity: `observe`, `interact`, map traits driving widgets, layout, sizing — plus an honest findings section | `observe`, `batch`, `click_seq`, `time_current`, `height` |
| [11_legend](11_legend.ipynb) | The auto-derived legend: ramps/bins/categories/size rows, scope and dimming, manual entries, persistent suppression, full takeover, folding | `configure_legend`, `legend_add`, `legend_remove`, `legend_clear` |
| [12_draw_aoi](12_draw_aoi.ipynb) | The draw toolbar: shapes coming back as GeoJSON, seeding AOIs from Python, filtering data against them | `configure_draw`, `drawings`, `draw_seq`, `clear_drawings` |
| [13_imagery](13_imagery.ipynb) | Raster overlays authored in-cell: single band through colormaps, nodata transparency, and a UTM source landing on the same footprint as its 4326 twin | `add_imagery` |
| [14_density](14_density.ipynb) | Too many points to see: screen-space blobs, H3 and geohash cells, view-relative colour, clusters with counts, and `hexbin` for when you want numbers | `add_heatmap`, `cells=`, `weight_col`, `cluster=True`, `swiftmap.hexbin` |

## Apps, one per stack

Apps cannot be notebooks. The Shiny ones run with `shiny run <file>` from `shiny/`:

| App | What it shows |
| --- | --- |
| [shiny/01_basic_app.py](shiny/01_basic_app.py) | The build-once rule, `map_effect`, and a select-driven filter |
| [shiny/02_linked_table.py](shiny/02_linked_table.py) | Table ↔ map both ways: one layer holds every dwell, row selection drives `select(where=)`, and a click reads its own row back through `clicked_feature()` |
| [shiny/03_draw_filter.py](shiny/03_draw_filter.py) | Draw an AOI, filter the data: `draw_seq` + `drawings` feeding a table, a count, and a map spotlight |
| [shiny/04_live_feed.py](shiny/04_live_feed.py) | A timer-driven feed: `update_layer(append=True)` grows layers in place, so a sidebar choice and the time slider survive every tick |

Streamlit — `streamlit run streamlit/app.py`:

| App | What it shows |
| --- | --- |
| [streamlit/app.py](streamlit/app.py) | The bidirectional component: `st_swiftmap` returning clicks, draws and viewport on every rerun, with the map built once under `@st.cache_resource` |

React — `npm run build`, then serve `react/index.html`:

| App | What it shows |
| --- | --- |
| [react/app.jsx](react/app.jsx) | `<SwiftMap>` authored entirely through `createMapModel` — the JS authoring surface held byte-identical to Python's — with callbacks and a live feed |

Plain HTML — `python html/linked_table.py` writes one file that opens from disk, no server:

| Example | What it shows |
| --- | --- |
| [html/linked_table.py](html/linked_table.py) | Table ↔ map both ways in a saved file: ticking rows sends the export a `select` command, and a click on the map marks its row through `clicked_feature` |

## Conventions

- Notebooks are committed with outputs stripped; run them to see the maps.
- `python scripts/run_examples.py` (from the repo root) executes every code cell
  of every notebook as a smoke test — each notebook doubles as a regression check
  on the API surface it demonstrates.
- The quickstart and export notebooks write `*.html` files next to themselves
  when run — generated output, gitignored, not part of the repo.
