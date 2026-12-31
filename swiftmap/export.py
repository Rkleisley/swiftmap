"""
Static HTML export: one self-contained file, no Python, no kernel, no server --
and since the widget bundle carries Leaflet, glify and Geoman inside it, no
network either: the file opens from disk on a closed network as-is.

The tier-3 test fixtures proved this shape long before it was a feature: the real
widget bundle driven by a stubbed model renders everything -- WebGL layers, the
sidebar, time playback -- entirely client-side. An export is that pattern with the
map's actual state baked in: the layer configs as JSON, every coordinate/time/style
buffer base64-encoded, the bundle and its CSS inlined, and a model stub whose
write-backs stay in the page unless `bridge=` posts them out (see `to_html`). The bridge
runs both ways: the page it posts to can send commands back.

`to_html()` returns the document as a string -- the static Streamlit embed,
`st.components.v1.html(m.to_html(), height=600)` -- and `save()` writes it to disk.
The bidirectional Streamlit component (swiftmap.streamlit) composes its state with
`compose_state` and `encode_buffers` from here, so the two stacks cannot drift.
"""
import base64
import json
from pathlib import Path
from typing import Any, Optional

from ._infra import _load_esm, _widget_css_path

# "</" inside inlined JSON or JS would end the surrounding <script> tag early; the
# escaped form is identical once parsed. Applied to every inlined payload.
def _script_safe(text: str) -> str:
    return text.replace("</", "<\\/")


_TEMPLATE = """<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>html,body,#swiftmap{{margin:0;height:100%;width:100%}}</style>
<style>{css}</style>
</head>
<body>
<div id="swiftmap"></div>
<script type="module">
const state = {state_json};
const BUFFERS = {buffers_json};
const widgetSrc = {widget_src_json};
const url = URL.createObjectURL(new Blob([widgetSrc], {{ type: "text/javascript" }}));
const {{ default: widget, createHostStub, decodeBase64Buffers,
         runMapCommand, applyToHostLayers, clickedFeature }} = await import(url);
// The bundle's own decoder (src/transport.js): the Streamlit component decodes
// the same encoding with the same function.
Object.assign(state.coordinate_buffers, decodeBase64Buffers(BUFFERS));
// The host: the bundle's own reference stub (src/host.js), no kernel behind it --
// reads come from the baked state, writes update it locally (and fire its live
// `change:<key>` listeners), sends reach only the hook below. The same
// five methods every embedding drives the core with; an export is one with no
// kernel behind it.
// Sidebar toggles leave through send(); the bridge (below, when asked for) keeps them.
const toggles = {{}};
const model = createHostStub(state, {{
  onSend(content) {{
    const ops = (content && content.kind === "swiftmap_write" && content.ops) || [];
    if (ops.length && window.__swiftmapBridge) applyToHostLayers(model, ops);
    for (const op of ops) {{
      if (op.op === "set" && op.fields && "visible" in op.fields) toggles[op.id] = op.fields.visible;
    }}
    if (window.__swiftmapBridge) window.__swiftmapBridge();
  }},
}});
window.__model = model;   // console access for whoever opens the file
{bridge}
await widget.render({{ model, el: document.getElementById("swiftmap") }});
window.__ready = true;
</script>
</body>
</html>
"""


# The opt-in event bridge: `to_html(bridge=True)`. The stub's on() is live (set()
# fires `change:<key>` synchronously), so the bridge subscribes to every key the core
# writes back and posts one snapshot per interaction to the embedding page:
#
#     {"type": "swiftmap:events", "version": 1, "id": <bridge id>, "events": {...},
#      "clicked_feature": {"layer", "name", "index", "properties"} or null}
#
# `events` holds exactly the keys and defaults `st_swiftmap` returns (EVENT_KEYS in
# swiftmap.streamlit). A click sets four keys in a row, so posts are coalesced to one
# per task and skipped when nothing changed. One post also goes out once the map is
# up, so the listener has the opening state. That message shape is the contract;
# `swiftmap.streamlit.st_swiftmap_html` is one listener for it.
#
# The other direction is the same window's to use: it posts
#
#     {"type": "swiftmap:command", "version": 1, "command": "select", "args": {...}}
#
# and src/commands.js runs the verb. Only the window the bridge reports to is heard,
# and only from its origin when one was named.
_BRIDGE = """const BRIDGE = {config_json};
const EVENT_DEFAULTS = {{
  clicked_layer_id: "", selected_index: -1, clicked_latlng: null, click_seq: 0,
  drawings: [], draw_seq: 0, center: null, zoom: null, time_current: null,
  layer_visibility: {{}},
}};
const page = BRIDGE.target === "top" ? window.top : window.parent;
let lastSent = null, queued = false;
const snapshot = () => {{
  const events = {{ ...EVENT_DEFAULTS, layer_visibility: {{ ...toggles }} }};
  for (const key of Object.keys(EVENT_DEFAULTS)) {{
    if (key === "layer_visibility") continue;
    const value = model.get(key);
    if (value !== undefined) events[key] = value;
  }}
  // A map with no time axis still carries time_current: 0 in its state; report
  // null, as st_swiftmap does before any slider moves.
  const timeConfig = model.get("time_config");
  if (!timeConfig || !Object.keys(timeConfig).length) events.time_current = null;
  return events;
}};
const flush = () => {{
  queued = false;
  const events = snapshot();
  const text = JSON.stringify(events);
  if (text === lastSent) return;
  lastSent = text;
  if (!page || page === window) return;   // opened on its own: nobody to tell
  page.postMessage({{ type: "swiftmap:events", version: 1, id: BRIDGE.id, events,
                      clicked_feature: clickedFeature(model) }}, BRIDGE.origin);
}};
window.__swiftmapBridge = () => {{
  if (!queued) {{ queued = true; setTimeout(flush, 0); }}
}};
for (const key of Object.keys(EVENT_DEFAULTS)) model.on("change:" + key, window.__swiftmapBridge);
window.addEventListener("message", (event) => {{
  const data = event.data;
  if (event.source !== page || !data || data.type !== "swiftmap:command") return;
  if (BRIDGE.origin !== "*" && event.origin !== new URL(BRIDGE.origin).origin) return;
  runMapCommand(model, data.command, data.args);
}});
// The opening snapshot, once the first render has settled.
setTimeout(window.__swiftmapBridge, 0);"""


# The state the frontend reads, as the live widget syncs it. One list, so the
# export, the Streamlit component and the Map's change counter agree on what "the
# map's state" is. Data-URI logos ride in logo_config (a branded export opens
# offline); the auto-fit union rides in fit_bounds_request (an export opens on its
# data exactly like the live widget).
STATE_KEYS = (
    "layers", "group_configs", "center", "zoom", "crs", "no_wrap", "wrap_lon",
    "show_logo", "logo_config", "show_legend", "show_click_coordinates", "show_scale", "scale_config", "show_draw",
    "draw_config", "drawings", "height", "legend_config", "fit_bounds_request",
    "time_config", "time_current", "layers_control_config",
)


def compose_state(m) -> dict:
    """The map's synced state as the frontend's host reads it, buffers left empty."""
    state = {key: getattr(m, key) for key in STATE_KEYS}
    state["layers"] = [l.to_dict() if hasattr(l, "to_dict") else l for l in m.layers]
    state["coordinate_buffers"] = {}
    state.update({"auto_sync": True, "sync_trigger": 0, "draw_seq": 0})
    return state


def encode_buffers(m) -> dict:
    """Every coordinate/time/style buffer as base64 text (roughly 4/3 of its size)."""
    return {key: base64.b64encode(raw).decode("ascii")
            for key, raw in m.coordinate_buffers.items()}


def _bridge_script(bridge: Any) -> str:
    """The bridge's JS for `to_html(bridge=...)`, or "" when it is off."""
    if not bridge:
        return ""
    config = {"target": "parent", "origin": "*", "id": ""}
    if bridge is True or bridge in ("parent", "top"):
        config["target"] = "parent" if bridge is True else bridge
    elif isinstance(bridge, dict):
        unknown = set(bridge) - set(config)
        if unknown:
            raise ValueError(f"to_html(bridge=...): unknown keys {sorted(unknown)}; "
                             f"expected {sorted(config)}")
        config.update({k: str(v) for k, v in bridge.items()})
        if config["target"] not in ("parent", "top"):
            raise ValueError("to_html(bridge=...): target is 'parent' or 'top', "
                             f"not {config['target']!r}")
    else:
        raise ValueError("to_html(bridge=...) takes True, 'parent', 'top', or a dict "
                         f"with target/origin/id; got {bridge!r}")
    return _BRIDGE.format(config_json=_script_safe(json.dumps(config)))


def to_html(self, title: str = "SwiftMap", bridge: Any = False) -> str:
    """
    Renders the map as one self-contained HTML document, returned as a string.

    Everything the map holds ships inside the file: layer configs, coordinate and
    time buffers (base64, so expect roughly 4/3 of their binary size), data-driven
    colours and sizes, and the widget bundle with its CSS -- Leaflet, glify and
    Geoman included, so the file opens from disk or a static host with no backend
    and NO NETWORK at all (basemap tiles remain the one runtime fetch, from
    whatever servers the map's basemap configs name). Time playback and the
    sidebar work fully client-side.

    Interaction state stays in the page unless `bridge` is set. With it, every click,
    draw, pan, slider move and sidebar toggle is posted to the embedding window as

        {"type": "swiftmap:events", "version": 1, "id": ..., "events": {...},
         "clicked_feature": {...}}

    where `events` has the same keys and defaults `st_swiftmap` returns
    (clicked_layer_id, selected_index, clicked_latlng, click_seq, drawings,
    draw_seq, center, zoom, time_current, layer_visibility) and `clicked_feature`
    is what `Map.clicked_feature()` would return: the clicked feature's own row, or
    null.

    The embedding window can drive the map too, by posting to the export's frame

        {"type": "swiftmap:command", "version": 1, "command": "select",
         "args": {"target": "Sites", "where": {"id": [3, 7]}, "zoom": true}}

    `command` is `select`, `highlight`, `hide`, `show`, `set_feature_styles` or
    `fit_bounds`, and `args` are that method's arguments by name. Wait for the first
    `swiftmap:events` message before sending: it says the map is up.
    `examples/html/linked_table.py` links a table to a map this way.

    Parameters
    ----------
    title : str
        The document's <title>.
    bridge : bool, str or dict, default False
        True (or "parent") posts to `window.parent`; "top" posts to `window.top`,
        for a listener that sits in a different frame. Commands are accepted from
        that same window only. A dict sets any of `target` ("parent"/"top"), `origin`
        (postMessage's targetOrigin, default "*"; name the embedding page's origin to
        keep the events to it and take commands from nowhere else) and `id`
        (echoed in every message, to tell several maps apart).

    For a static Streamlit embed: `st.components.v1.html(m.to_html(), height=600)`;
    for the export with its events returned to Python,
    `swiftmap.streamlit.st_swiftmap_html`; for the bundled bidirectional component,
    `swiftmap.streamlit.st_swiftmap`.
    """
    return _TEMPLATE.format(
        title=title,
        bridge=_bridge_script(bridge),
        css=_widget_css_path().read_text(encoding="utf-8"),
        state_json=_script_safe(json.dumps(compose_state(self), default=str)),
        buffers_json=_script_safe(json.dumps(encode_buffers(self))),
        widget_src_json=_script_safe(json.dumps(_load_esm())),
    )


def save(self, path: Any, title: Optional[str] = None, bridge: Any = False) -> "Map":
    """
    Writes the map to `path` as a self-contained static HTML file.

    The folium-shaped sharing story: hand the file to anyone and it opens in a
    browser with no server behind it. See `to_html` for what rides inside, and for
    `bridge`, which links the map to an embedding page: clicks out, commands in.

    >>> m.save("map.html")
    """
    path = Path(path)
    path.write_text(to_html(self, title=title or path.stem, bridge=bridge),
                    encoding="utf-8")
    return self
