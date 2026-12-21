"""
The Streamlit component: the fourth stack over the one artifact.

`st_swiftmap(m)` renders a Map inside a Streamlit app and returns what the viewer
does with it -- clicks, draws, the viewport, the time slider, layer toggles -- as a
plain dict, on every script rerun. It is the React component (src/react.jsx)
wrapped in Streamlit's component protocol, over the same core the notebook widget,
the static export and the React component drive. The state it sends is composed
exactly as the export composes it (`swiftmap.export.compose_state`), buffers base64
(`encode_buffers`), decoded on the other side by the same decoder the export uses.

Unlike `st.components.v1.html(m.to_html())` -- still the right answer for a static
embed with no interaction -- this is bidirectional. `st_swiftmap_html(m)` is the
middle road: the static export itself, with `to_html(bridge=True)` posting its
clicks and drawings to a tiny hand-written listener component (bridge/index.html,
no build step) that returns them in the same dict. And it is the first stack that
needs NO network at all: Leaflet, glify and Geoman ship bundled inside the wheel
(swiftmap/streamlit/frontend/) instead of loading from unpkg at view time, which is
what a closed network wants.

THE CACHING PATTERN. Streamlit reruns the whole script on every interaction, so
build the map once -- `@st.cache_resource` for a map every session shares
read-only, `st.session_state` for one each session mutates -- and let the component
decide whether anything changed:

    @st.cache_resource
    def build():
        m = Map(height="600px")
        m.add_circle_markers(df, name="Sensors", color_col="reading")
        return m

    events = st_swiftmap(build(), key="map")
    if events["clicked_layer_id"]:
        st.write(events["clicked_layer_id"], events["selected_index"])
    aoi = events["drawings"]

Every call carries a fingerprint (a change counter the Map keeps: trait assignments
bump it through an observer, in-place layer and buffer patches through the
transport's `_emit`), and the frontend no-ops on a rerun whose fingerprint it has
already rendered. A click therefore reruns the script and costs a comparison, not a
rebuild. The composed args are cached on the Map against the same fingerprint, so
an unchanged map is not re-encoded either. Mutating the map by a path the counter
cannot see? `m.sync()` moves it.

HONEST LIMITS (v1):
- Interaction round-trips through the server: a click, a pan, a slider move each
  rerun the script. That is Streamlit's model, not a swiftmap choice.
- When the fingerprint moves, v1 sends the FULL state and Streamlit serialises it
  whole: for very large maps that ceiling is real until v2 sends incremental
  patches through the React host's applyPatch. (Unchanged buffers keep their GPU
  copies across a re-send; unchanged configs rebuild nothing.)
- The component runs in an iframe, so it cannot share the page's CSS, and its
  height is the map's -- `height=`, a pixel value, default 500px -- not the page's.
- Events flow one way: the returned dict is the channel. The Map is not written
  back to, because that would move the fingerprint and re-send the map.
"""
import json
import secrets
import warnings
from pathlib import Path
from typing import Any, Dict, Optional

from .._warnings import SwiftMapWarning
from ..export import compose_state, encode_buffers

_FRONTEND = Path(__file__).parent / "frontend"

# Every key the core writes back, with the value an app sees before anyone has
# interacted. The frontend (src/streamlit.jsx) starts from the same table.
EVENT_KEYS = ("clicked_layer_id", "selected_index", "clicked_latlng", "click_seq",
              "drawings", "draw_seq", "center", "zoom", "time_current", "layer_visibility")


def _defaults() -> Dict[str, Any]:
    return {"clicked_layer_id": "", "selected_index": -1, "clicked_latlng": None,
            "click_seq": 0, "drawings": [], "draw_seq": 0, "center": None, "zoom": None,
            "time_current": None, "layer_visibility": {}}


_BRIDGE_FRONTEND = Path(__file__).parent / "bridge"

# Which events rerun the script in st_swiftmap_html. A pan or zoom is left out by
# default: in an app that only cares about clicks and drawings, a rerun on every
# pan is pure cost. The returned dict still carries the latest center and zoom.
_INTERACTION_KEYS = ("click_seq", "draw_seq", "time_current", "layer_visibility")

_component = None
_bridge_component = None


def _bridge_component_func():
    """The export listener, declared once over its hand-written index.html."""
    global _bridge_component
    if _bridge_component is None:
        import streamlit.components.v1 as components
        _bridge_component = components.declare_component(
            "swiftmap_html", path=str(_BRIDGE_FRONTEND))
    return _bridge_component


def _height_px(m, height: Optional[str]) -> int:
    """A pixel height for the frame: `height`, else the map's own, else 500."""
    import re
    for candidate in (height, getattr(m, "height", None)):
        if isinstance(candidate, (int, float)):
            return int(candidate)
        match = re.match(r"^\s*(\d+(?:\.\d+)?)\s*px\s*$", str(candidate or ""))
        if match:
            return int(round(float(match.group(1))))
    return 500


def compose_html(m, height: Optional[str] = None) -> Dict[str, Any]:
    """
    The export listener's args: the bridged export and the fingerprint that
    names it. Cached on the map, re-rendered only when the fingerprint moves.
    """
    px = _height_px(m, height)
    fp = state_fingerprint(m, f"{px}px")
    cached = getattr(m, "_st_html_cache", None)
    if cached is not None and cached[0] == fp:
        return cached[1]
    from ..export import to_html
    # The export fills its document; the document is the frame, `px` tall.
    html = to_html(m, bridge=True)
    args = {"html": html, "fingerprint": fp, "height": px}
    m._st_html_cache = (fp, args)
    return args


def st_swiftmap_html(m, key: Optional[str] = None, height: Optional[str] = None,
                     rerun_on_view: bool = False) -> Dict[str, Any]:
    """
    Renders the map as its static export and returns the viewer's events.

    The same return value as `st_swiftmap`, through a different route: the map is
    `m.to_html(bridge=True)` in an iframe, and a small hand-written component
    (swiftmap/streamlit/bridge/index.html -- no build step, no bundle) listens for
    the export's `swiftmap:events` messages and returns them to Python. Use it
    where `st_swiftmap`'s bundled frontend is unavailable, or when you want
    exactly the page `m.save()` writes.

    Same caching pattern as `st_swiftmap`: build the map once, and the export is
    re-rendered only when the map's fingerprint moves. A rerun caused by a click
    does not reload the map. When it does reload (Python changed the map), the
    viewer's pan and drawings reset to what the Map holds -- assign
    `m.drawings = events["drawings"]` to keep a drawn filter on screen.

    Parameters
    ----------
    m : Map
    key : str, optional
        Streamlit's widget key; give one when the page holds several maps.
    height : str, optional
        Pixel height ("600px"); defaults to the map's own `height`, or 500px.
    rerun_on_view : bool, default False
        Rerun the script on every pan and zoom too. Off, only clicks, drawings,
        the time slider and sidebar toggles rerun; the latest center and zoom
        still ride along in the returned dict.

    Returns
    -------
    dict
        clicked_layer_id, selected_index, clicked_latlng, click_seq, drawings,
        draw_seq, center, zoom, time_current, layer_visibility -- the defaults
        before any interaction.
    """
    try:
        import streamlit  # noqa: F401
    except ImportError:
        warnings.warn(
            "st_swiftmap_html renders through Streamlit, which is not installed: "
            "pip install swiftmap[streamlit]. Returning the default events.",
            SwiftMapWarning, stacklevel=2)
        return _defaults()
    args = compose_html(m, height)
    report = None if rerun_on_view else list(_INTERACTION_KEYS)
    value = _bridge_component_func()(html=args["html"], fingerprint=args["fingerprint"],
                                     height=args["height"], report_keys=report,
                                     key=key, default=_defaults())
    events = _defaults()
    if isinstance(value, dict):
        events.update({k: v for k, v in value.items() if k in events})
    return events


def _component_func():
    """The declared component, once: release mode, over the frontend in this package."""
    global _component
    if _component is None:
        import streamlit.components.v1 as components
        _component = components.declare_component("swiftmap", path=str(_FRONTEND))
    return _component


def state_fingerprint(m, height: Optional[str] = None) -> str:
    """
    A cheap name for the map's current state: a per-instance token plus the change
    counter every mutation bumps. Equal fingerprints mean the frontend has nothing
    to do. The height rides in it because it is part of what the frontend shows.
    """
    token = getattr(m, "_st_token", None)
    if token is None:
        token = m._st_token = secrets.token_hex(4)
    return f"{token}:{getattr(m, '_state_seq', 0)}:{height or ''}"


def compose_args(m, height: Optional[str] = None) -> Dict[str, Any]:
    """
    The component's args: the export's state composition, the buffers base64, and
    the fingerprint -- JSON-safe, as Streamlit will serialise them. Cached on the
    map and recomposed only when the fingerprint moves.
    """
    fp = state_fingerprint(m, height)
    cached = getattr(m, "_st_args_cache", None)
    if cached is not None and cached[0] == fp:
        return cached[1]
    state = compose_state(m)
    if height:
        state["height"] = height
    # The same `default=str` the export applies, so numpy scalars and dates in
    # layer properties serialise identically in both stacks.
    state = json.loads(json.dumps(state, default=str))
    args = {"state": state, "buffers": encode_buffers(m), "fingerprint": fp}
    m._st_args_cache = (fp, args)
    return args


def st_swiftmap(m, key: Optional[str] = None, height: Optional[str] = None) -> Dict[str, Any]:
    """
    Renders the map as a Streamlit component and returns the viewer's events.

    Parameters
    ----------
    m : Map
        Built once (see the module docstring for the caching pattern).
    key : str, optional
        Streamlit's widget key; give one when the page holds several maps.
    height : str, optional
        Pixel height for the map and its frame ("600px"); defaults to the map's
        own `height`, or 500px when it has none.

    Returns
    -------
    dict
        Always the same keys, with null/empty defaults before any interaction:
        clicked_layer_id, selected_index, clicked_latlng, click_seq, drawings,
        draw_seq, center, zoom, time_current, layer_visibility ({layer id: bool}
        for every layer the viewer toggled).

    Streamlit is optional: without it this warns and returns the default events
    rather than raising, so an app that imports swiftmap still loads.
    """
    try:
        import streamlit  # noqa: F401
    except ImportError:
        warnings.warn(
            "st_swiftmap renders through Streamlit, which is not installed: "
            "pip install swiftmap[streamlit]. It stays an optional dependency so the "
            "core carries no Streamlit. Returning the default events.",
            SwiftMapWarning, stacklevel=2)
        return _defaults()
    if not (_FRONTEND / "index.html").exists():
        # Every published wheel and sdist carries the frontend (tests/test_packaging.py
        # holds that), so a missing one almost always means a copy of the package that
        # kept the .py files and dropped the built assets beside them.
        warnings.warn(
            f"The Streamlit component's frontend is missing ({_FRONTEND / 'index.html'} "
            "does not exist). `pip install swiftmap` ships it; if this copy of swiftmap "
            "was vendored or copied into another tree, copy its streamlit/frontend/ and "
            "static/ directories too, not only the .py files (`python -m "
            f"{__package__.rpartition('.')[0] or 'swiftmap'}.verify` lists what is missing "
            "and the package-data to add). In a source checkout, run `npm run build`. "
            "Returning the default events.",
            SwiftMapWarning, stacklevel=2)
        return _defaults()
    args = compose_args(m, height)
    value = _component_func()(state=args["state"], buffers=args["buffers"],
                              fingerprint=args["fingerprint"], key=key, default=_defaults())
    events = _defaults()
    if isinstance(value, dict):
        events.update({k: v for k, v in value.items() if k in events})
    return events


__all__ = ["st_swiftmap", "st_swiftmap_html", "compose_args", "compose_html",
           "state_fingerprint", "EVENT_KEYS"]
