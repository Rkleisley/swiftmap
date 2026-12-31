---
name: swiftmap-hosts
description: Put a swiftmap map into an app - Jupyter/VS Code notebooks (anywidget, observe), Shiny for Python (render_widget + map_effect), Streamlit (st_swiftmap), React (swiftmap-core, SwiftMap component, createMapModel), static HTML export, or a custom JS host. Use when wiring swiftmap into any of these, reacting to clicks/draws, or when a map rebuilds or loses state on every interaction.
license: MIT
---

# swiftmap: hosts

Official, free guide from the swiftmap project. See the **swiftmap** skill for the
authoring API.

One JS renderer runs in every host. Map state (viewport, layer visibility, clicks, draws,
time slider) syncs both ways wherever there is a Python side.

**The rule for every reactive host: build the map once, then mutate the live instance.**
Rebuilding throws the map away, re-uploads every coordinate buffer, and resets the user's
toggles, zoom and time position. After the first render every mutation is a small patch.

## Jupyter, JupyterLab, VS Code, Colab-style notebooks

A `Map` is an anywidget (an ipywidget). Put it last in a cell to display it.

```python
from swiftmap import Map
m = Map(height="500px").add_circle_markers(df, name="Sites")
m
```

Mutate `m` in later cells and the displayed map updates in place. React to the user with
`observe`, always on the `*_seq` counter:

```python
import ipywidgets as widgets
out = widgets.Output()

def on_click(change):
    with out:
        out.clear_output()
        print(m.clicked_feature() or m.clicked_latlng)

m.observe(on_click, names="click_seq")
m.observe(lambda c: print(len(m.drawings), "drawings"), names="draw_seq")
widgets.VBox([m, out])
```

ipywidgets `interact`, `link`, and layout containers all work with a Map directly.

## Shiny for Python

Needs `shiny` and `shinywidgets`.

```python
from shiny import App, render, ui
from shinywidgets import output_widget, render_widget, reactive_read
from swiftmap import Map
from swiftmap.shiny import map_effect

app_ui = ui.page_sidebar(
    ui.sidebar(ui.input_select("status", "Status", ["All", "Active", "Idle"]),
               ui.input_action_button("refresh", "Refresh")),
    output_widget("mapview"),
    ui.output_text("clicked"),
)

def server(input, output, session):
    @render_widget
    def mapview():
        m = Map()                                   # no input.* in here, ever
        m.add_circle_markers(df, name="Sensors", layer_group=["Sensors", "status"])
        return m

    @map_effect(mapview)
    def filter_status(m):
        if input.status() == "All":
            m.select(None, scope="Sensors")
        else:
            m.select(group=f"Sensors/{input.status()}", scope="Sensors")

    @map_effect(mapview, event=input.refresh)      # event= instead of @reactive.event
    def refresh(m):
        m.update_layer("Sensors", data=load_latest())

    @render.text
    def clicked():
        w = mapview.widget
        if w is None:
            return ""
        reactive_read(w, "click_seq")              # re-runs on every click
        f = w.clicked_feature()
        return f["properties"]["site"] if f else "open map"

app = App(app_ui, server)
```

- `@render_widget` must read **no** reactive inputs. Any dependency rebuilds the map.
- `@map_effect(renderer)` replaces `@reactive.effect`: it resolves the live map, skips if
  not rendered yet, and batches the body into one message. `async def` works.
- **Never stack `@reactive.event` under `@map_effect`**: it raises `TypeError` at import.
  Use `event=`.
- Read map state with `reactive_read(mapview.widget, "click_seq")` (or `"draw_seq"`,
  `"time_current"`, `"zoom"`), then the data traits.
- Live feeds: `m.update_layer(name, data=rows, append=True)` inside a timed
  `map_effect`. The layer keeps its toggles and the time playhead.

Runnable apps: `examples/shiny/` in the swiftmap repo (basic filter, linked table, draw an
AOI, live feed).

## Streamlit

Needs `pip install swiftmap[streamlit]`.

```python
import streamlit as st
from swiftmap import Map
from swiftmap.streamlit import st_swiftmap

@st.cache_resource                      # shared, read-only map
def build():
    m = Map(height="600px")
    m.add_circle_markers(df, name="Sensors", color_col="reading")
    return m

events = st_swiftmap(build(), key="map")
if events["clicked_layer_id"]:
    st.write(events["clicked_layer_id"], events["selected_index"], events["clicked_latlng"])
aoi = events["drawings"]
```

- The script reruns on every interaction. Build the map once: `@st.cache_resource` for a
  shared read-only map, `st.session_state` when each session mutates its own:

```python
if "m" not in st.session_state:
    st.session_state["m"] = build_map()
m = st.session_state["m"]
if wanted != st.session_state.get("status"):
    st.session_state["status"] = wanted
    m.select(group=f"Sensors/{wanted}", scope="Sensors")   # mutate only on change
events = st_swiftmap(m, key="map")
```

- Always pass a stable `key`. Each call carries a state fingerprint, so a rerun that
  changed nothing costs a comparison, not a rebuild.
- The returned dict always has every key, empty until the user interacts:
  `clicked_layer_id`, `selected_index`, `clicked_latlng`, `click_seq`, `drawings`,
  `draw_seq`, `center`, `zoom`, `time_current`, `layer_visibility`.
- Do not mutate a `@st.cache_resource` map per user: every session shares it.
- Static, no-interaction embed: `st.components.v1.html(m.to_html(), height=600)`.
- `st_swiftmap_html(m, key="map")` (same module) returns the same dict through the
  static export in an iframe. Use it where the bundled component is unavailable, or to
  show exactly the page `m.save()` writes. Pans do not rerun the script unless
  `rerun_on_view=True`.

## React (npm `swiftmap-core`)

```bash
npm install swiftmap-core leaflet leaflet.glify @geoman-io/leaflet-geoman-free react
```

The unscoped npm name `swiftmap` is an unrelated package; always use `swiftmap-core`.

```jsx
import "leaflet/dist/leaflet.css";
import "@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css";
import "swiftmap-core/swiftmap.css";
import { useRef } from "react";
import { createMapModel } from "swiftmap-core";
import { SwiftMap, useSwiftMapFeed } from "swiftmap-core/react";

function build() {
  const m = createMapModel();                       // same rules as Python's Map()
  m.addCircleMarkers({ lat: [36.02, 36.05], lon: [-5.28, -5.25], site: ["A", "B"],
                       value: [10, 90], timestamp: ["2026-01-01", "2026-01-02"] },
                     { name: "Sites", layerGroup: "Feeds/Active", colorCol: "value" });
  m.addLine([[36.0, -5.3], [36.1, -5.2]], { name: "Track", color: "#0055ff" });
  m.makeTimeLayer("Sites", { period: "P1D" });
  return m;
}

export function MapView() {
  const mapRef = useRef(null);
  const modelRef = useRef(null);
  if (!modelRef.current) modelRef.current = build();
  const initial = useRef(null);
  if (!initial.current) initial.current = modelRef.current.props();   // snapshot ONCE
  useSwiftMapFeed(modelRef.current, mapRef);                          // later changes = patches

  return (
    <div style={{ height: 520 }}>
      <SwiftMap ref={mapRef} {...initial.current} showLegend
                onFeatureClick={(c) => console.log(c)}
                onDrawChange={(d) => console.log(d)}
                onViewChange={(v) => console.log(v)}
                onTimeChange={(t) => console.log(t.timeCurrent)} />
    </div>
  );
}
// later: modelRef.current.updateLayer("Sites", { data: newRows, append: true });
```

- `createMapModel` mirrors Python's `Map` in camelCase (`addCircleMarkers`, `addMarkers`,
  `addLine`, `addArc`, `addPolygon`, `addCircle`, `addCollection`, `addHeatmap`, `addBasemap`,
  `select`, `hide`, `show`, `highlight`, `setFeatureStyles`, `updateLayer`,
  `makeTimeLayer`, `configureLegend`, ...) and options (`layerGroup`, `colorCol`,
  `fillColor`). Output is held byte-identical to Python by a conformance suite.
- Two patterns, never mixed for the same change: **feed** (snapshot `props()` once, drive
  changes through the model with `useSwiftMapFeed`) or **snapshot**
  (`useSwiftMapModel(build)` returns `[model, mutate]`; spread fresh `model.props()`).
- No imagery in JS (`add_imagery` is Python only).
- `mapRef.current.applyPatch(ops, buffers)` is the low-level incremental path.
- Peer deps (`leaflet`, `leaflet.glify`, Geoman, `react`) are the app's to install. The
  container needs a height.

## Static export

```python
m.save("map.html", title="Survey")      # or html = m.to_html()
```

One self-contained file: layer configs, base64 buffers (~4/3 of binary size), the JS
bundle, CSS, legend, drawings, time slider. Opens from disk with no server; basemap
tiles are its only network fetch. It opens on the last view you stated (`Map(center=,
zoom=)`, `fit_bounds`, or assigning `m.center`/`m.zoom` before saving).

### The bridge: talk to an exported map from the page around it

Interaction stays in the page unless you ask for the bridge, which runs both ways:

```python
html = m.to_html(bridge=True)                     # posts to window.parent
html = m.to_html(bridge={"target": "top", "origin": "https://app.example", "id": "map1"})
```

**Map to page.** Every click, draw, pan, slider move and sidebar toggle is posted as
`{"type": "swiftmap:events", "version": 1, "id": ..., "events": {...}, "clicked_feature": ...}`.
`events` has the same keys `st_swiftmap` returns; `clicked_feature` is
`{layer, name, index, properties}`, or `null` for a click on open map.

**Page to map.** Post a command into the export's iframe:

```js
const frame = document.querySelector("iframe");      // <iframe srcdoc=...> or src="map.html"
let ready = false;
addEventListener("message", (e) => {
  if (e.source !== frame.contentWindow || e.data.type !== "swiftmap:events") return;
  ready = true;                                      // map is listening now
  const f = e.data.clicked_feature;                  // the clicked row, or null
});
function selectSites(ids) {
  if (!ready) return;                                // wait for the first events message
  frame.contentWindow.postMessage({
    type: "swiftmap:command", version: 1, command: "select",
    args: { target: "Sites", where: ids.length ? { id: ids } : null, zoom: true },
  }, "*");
}
```

- Commands: `select`, `highlight`, `hide`, `show`, `set_feature_styles`, `fit_bounds`.
  `args` uses the Python argument names. An unknown command warns in the browser console.
- Send nothing until the first `swiftmap:events` message arrives.
- To clear a selection and zoom back out, send `select` with the target, `zoom: true`
  and no `where` (as above). An empty `where` list restores the features but leaves the
  view where it is.
- Commands are accepted only from the window the bridge posts to, and only from
  `origin` when you set one. Name `origin` in production.
- A complete single-file example (table and map, linked both ways) is
  `examples/html/linked_table.py` in the swiftmap repo.

## Custom hosts (any other framework)

The core runs over a five-method host interface (`get`, `set`, `on`, `send`,
`save_changes`), documented in `src/host.js` of the repo. `createHostStub` is the
reference implementation; `createSwiftMap({ host, el })` mounts a map over one.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| Map resets zoom/toggles on every interaction | Map is being rebuilt; build once and mutate |
| Shiny `TypeError` at import | `@reactive.event` stacked under `@map_effect`; use `event=` |
| Shiny effect never fires | Effect reads no reactive input, or map not rendered yet (skips quietly) |
| Streamlit map flickers or re-uploads | No `key=`, or map built outside cache/session_state |
| Blank React map | Missing CSS imports or the container has no height |
| Notebook shows text instead of a map | Widget frontend not enabled; update `anywidget`/`ipywidgets` and restart the kernel |
