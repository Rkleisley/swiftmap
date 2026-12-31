"""
Golden fixtures for the authoring conformance suite.

Phase 3 makes the JS side an authoring surface of its own (createMapModel), with
Python's Map as the specification. There is no runtime bridge between the two --
the server has no JS engine, the browser no Python -- so the thing that keeps two
implementations of one rulebook from drifting is this file: canonical scenarios
built through the REAL Python Map, their exact resulting state and buffers
committed under test/goldens/authoring/.

Both suites pin to the same committed files:
- pytest (tests/test_authoring_goldens.py) rebuilds the scenarios and asserts the
  output still matches -- a Python-side change to the rules breaks it loudly and
  the fix is to regenerate (`python scripts/authoring_goldens.py`) and review the
  diff like any other code change.
- tier 1 (test/tier1-model.test.mjs) builds the same scenarios through the JS
  model and asserts byte-identical buffers and equal configs.

`added_with` is stripped from the goldens -- state and op payloads alike: it
is Python's update_layer bookkeeping; the JS model keeps its own equivalent
internally and never puts it on the wire.

Since stage 3 every golden also carries the OP STREAM: each `_emit` during the
scenario, in order, with its buffer as base64. That is the wire itself -- adds,
replaces, targeted sets, removals, and the append deltas with their
tail-versus-full buffer decisions -- so the JS model's emissions are pinned as
tightly as its state.
"""
import base64
import json
import sys
import warnings
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from swiftmap import Map  # noqa: E402
from swiftmap.export import compose_state  # noqa: E402

OUT = Path(__file__).resolve().parent.parent / "test" / "goldens" / "authoring"


def scenario_empty_map():
    """Map() alone: the seeded basemaps and their radio group."""
    return Map(show_logo=False)


def scenario_points_defaults():
    """Column-dict points with every styling default."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.01, 36.05, 36.09], "lon": [-5.31, -5.25, -5.19],
         "site": ["Alpha", "Bravo", "Charlie"], "value": [10, 55, 90]},
        name="Sites")
    return m


def scenario_points_styled():
    """Explicit style, a folder path, radius, and named tooltip fields."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.02, 36.06], "lon": [-5.28, -5.22], "site": ["A", "B"]},
        name="Beacons", layer_group="Feeds/Active", radius=14, color="#ff8800",
        tooltip_fields=["site"], tooltip_names=["Site"])
    return m


def scenario_pin_markers():
    """The other point family."""
    m = Map(show_logo=False)
    m.add_markers([[36.03, -5.27], [36.07, -5.21]], name="Pins")
    return m


def scenario_line():
    """A single polyline from nested pairs."""
    m = Map(show_logo=False)
    m.add_line([[36.00, -5.30], [36.05, -5.25], [36.10, -5.20]],
               name="Track", color="#0055ff", weight=6,
               properties={"vessel": "Swift One"})
    return m


def scenario_polygon():
    """A plain ring."""
    m = Map(show_logo=False)
    m.add_polygon([[36.00, -5.30], [36.00, -5.20], [36.10, -5.20]],
                  name="Zone", color="#ff0000", fill_color="#00ff00",
                  fill_opacity=0.5, weight=5)
    return m


def scenario_merge_promotion():
    """Same name + same group: the polygon and the marker become one collection."""
    m = Map(show_logo=False)
    m.add_polygon([[36.0, -5.3], [36.0, -5.2], [36.1, -5.2]], name="Dwell 1",
                  layer_group="Dwells")
    m.add_circle_markers([[36.05, -5.25]], name="Dwell 1", layer_group="Dwells")
    return m


def scenario_radio_group():
    """multi_select=False: the folder renders as radios, later layers start hidden."""
    m = Map(show_logo=False)
    m.add_circle_markers([[36.01, -5.29]], name="Plan A", layer_group="Plans",
                         group_multi_select=False)
    m.add_circle_markers([[36.02, -5.28]], name="Plan B", layer_group="Plans")
    return m


def scenario_ramp_default():
    """color_col over the default viridis ramp, extremes from the data.

    A 0..100 sweep, so the interpolation and its rounding are exercised across
    the whole ramp -- the half-to-even cases included."""
    m = Map(show_logo=False)
    n = 101
    m.add_circle_markers(
        {"lat": [36.0 + i * 0.001 for i in range(n)],
         "lon": [-5.3 + i * 0.001 for i in range(n)],
         "value": list(range(n))},
        name="Sweep", color_col="value")
    return m


def scenario_ramp_named_clamped():
    """A named map with fixed extremes; values outside them clamp."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1, 36.2, 36.3], "lon": [-5.3, -5.2, -5.1, -5.0],
         "reading": [5.0, 20.0, 62.5, 95.0]},
        name="Readings", color_col="reading", colormap="turbo", vmin=20, vmax=80)
    return m


def scenario_ramp_list():
    """A list of colours is a ramp for numbers."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1, 36.2], "lon": [-5.3, -5.2, -5.1],
         "value": [0.0, 2.5, 10.0]},
        name="TwoTone", color_col="value", colormap=["#000000", "#ffffff"])
    return m


def scenario_color_bins():
    """Bin edges make discrete classes, and the legend states them."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1, 36.2, 36.3, 36.4], "lon": [-5.3, -5.2, -5.1, -5.0, -4.9],
         "value": [1.0, 3.0, 4.5, 6.0, 9.0]},
        name="Classed", color_col="value", colormap="plasma", color_bins=[3, 6])
    return m


def scenario_categorical_auto():
    """A non-numeric column takes the categorical palette, cycling."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1, 36.2, 36.3], "lon": [-5.3, -5.2, -5.1, -5.0],
         "status": ["Idle", "Active", "Fault", "Active"]},
        name="Status", color_col="status")
    return m


def scenario_categorical_spread():
    """Naming a sequential map spreads it evenly across the categories."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1, 36.2, 36.3], "lon": [-5.3, -5.2, -5.1, -5.0],
         "grade": ["a", "b", "c", "d"]},
        name="Grades", color_col="grade", colormap="viridis")
    return m


def scenario_categorical_dict():
    """A {value: colour} mapping: its order in the legend, a declared value the
    data has not delivered still listed, an unmapped value on the fallback."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1, 36.2], "lon": [-5.3, -5.2, -5.1],
         "risk": ["high", "medium", "zzz"]},
        name="Risk", color_col="risk", color="#123456",
        colormap={"high": "#ff0000", "medium": "#ffaa00", "low": "#00ff00"})
    return m


def scenario_mut_hide_show():
    """hide by name, then by target, then show: targeted set ops, never the trait."""
    m = Map(show_logo=False)
    m.add_circle_markers({"lat": [36.0, 36.1], "lon": [-5.3, -5.2]}, name="Sites")
    m.add_line([[36.0, -5.3], [36.1, -5.2]], name="Track")
    m.hide("Sites")
    m.hide("Track")
    m.show("Track")
    return m


def scenario_mut_select():
    """select is declarative within its scope; None restores the scope whole."""
    m = Map(show_logo=False)
    m.add_circle_markers([[36.0, -5.3]], name="A", layer_group="Fleet")
    m.add_circle_markers([[36.1, -5.3]], name="B", layer_group="Fleet")
    m.add_circle_markers([[36.2, -5.3]], name="C", layer_group="Fleet")
    m.select("B", scope="Fleet")
    m.select(None, scope="Fleet")
    return m


def scenario_mut_remove():
    """Removing a layer drops it and every buffer keyed under its id."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1], "lon": [-5.3, -5.2], "value": [1.0, 9.0]},
        name="Sites", color_col="value")
    m.add_circle_markers([[36.3, -5.1]], name="Keep")
    m.remove_layer("Sites")
    return m


def scenario_mut_update_attrs():
    """update_layer without data: the attributes set, one replace per match."""
    m = Map(show_logo=False)
    m.add_circle_markers([[36.0, -5.3]], name="Sites")
    m.update_layer("Sites", color="#112233", radius=6)
    return m


def scenario_mut_update_replace():
    """update_layer(data=...): same identity, new data, every derived piece
    re-derived -- buffers in full, one replace."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1], "lon": [-5.3, -5.2], "value": [1.0, 9.0]},
        name="Feed", color_col="value")
    m.update_layer("Feed", data={"lat": [36.2, 36.3, 36.4], "lon": [-5.1, -5.0, -4.9],
                                 "value": [2.0, 5.0, 8.0]})
    return m


def scenario_mut_update_append_tail():
    """Append under a FIXED colour range: existing values cannot move, so the
    colors buffer ships as a tail beside the coordinates."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1], "lon": [-5.3, -5.2], "value": [10.0, 90.0]},
        name="Feed", color_col="value", vmin=0, vmax=100)
    m.update_layer("Feed", data={"lat": [36.2], "lon": [-5.1], "value": [50.0]},
                   append=True)
    return m


def scenario_mut_update_append_full():
    """Append that MOVES an auto range: every existing colour changes, so the
    colors buffer goes in full while the coordinates still append."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1], "lon": [-5.3, -5.2], "value": [10.0, 90.0]},
        name="Feed", color_col="value")
    m.update_layer("Feed", data={"lat": [36.2], "lon": [-5.1], "value": [200.0]},
                   append=True)
    return m


def scenario_mut_update_line():
    """A single line's data replaced in place."""
    m = Map(show_logo=False)
    m.add_line([[36.0, -5.3], [36.1, -5.2]], name="Track", color="#0055ff",
               properties={"vessel": "Swift One"})
    m.update_layer("Track", data=[[36.0, -5.3], [36.05, -5.25], [36.2, -5.1]])
    return m


def scenario_radius_col():
    """radius_col sizes by the square root over a range; both buffers, both keys."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1, 36.2, 36.3], "lon": [-5.3, -5.2, -5.1, -5.0],
         "tonnage": [900.0, 12000.0, 44100.0, 78900.0]},
        name="Fleet", color_col="tonnage", radius_col="tonnage",
        radius_range=(4, 20))
    return m


def scenario_time_points():
    """A timestamp column animates the layer: ::times packed (a null row stays
    timeless -- NaN bytes), the meta set, the period on the shared config."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1, 36.2], "lon": [-5.3, -5.2, -5.1],
         "timestamp": ["2026-01-01T00:00:00", "2026-01-02T12:30:00Z", None]},
        name="Feed")
    m.make_time_layer("Feed", period="PT1H")
    return m


def scenario_time_epoch_pairs():
    """Detected start/end epoch-second columns: the s->ms rule, the pair field,
    a fixed duration, fade."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1], "lon": [-5.3, -5.2],
         "datetime_start": [1767225600, 1767312000],
         "datetime_end": [1767229200, 1767315600]},
        name="Dwells")
    m.make_time_layer("Dwells", duration="PT2H", fade=True)
    return m


def scenario_time_reference():
    """reference_time through make_time_layer, then re-set via configure_time
    as epoch seconds: both normalise to epoch ms on the shared config."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1], "lon": [-5.3, -5.2],
         "timestamp": ["2026-01-01T00:00:00Z", "2026-01-03T00:00:00Z"]},
        name="Feed")
    m.make_time_layer("Feed", period="PT6H", reference_time="2026-01-02T18:00:00Z")
    m.configure_time(reference_time=1767312000)
    return m


def scenario_time_epoch_origin():
    """Epoch zero and negative epochs are instants, not junk: seconds vs ms
    still told apart by |magnitude|, nothing reads as timeless."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1, 36.2, 36.3], "lon": [-5.3, -5.2, -5.1, -5.0],
         "timestamp": [0, -1000, -14182980000, 1767225600]},
        name="Origin")
    m.make_time_layer("Origin", period="P10Y")
    return m


def scenario_cluster_time_refusal():
    """make_time_layer refuses a clustered layer -- both models must decline
    identically: no time config, no times buffer, the warning instead. The
    period is passed deliberately: a fully declined call must not leave it
    behind in time_config as residue."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.01, 36.011, 36.4], "lon": [-5.31, -5.311, -5.0],
         "timestamp": [1767225600, 1767312000, 1767398400]},
        name="CT", cluster=True)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        m.make_time_layer("CT", period="PT1H")
    return m


def scenario_time_clear():
    """clear_time_layer removes the animation and ONLY the ::times buffer."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1], "lon": [-5.3, -5.2], "value": [1.0, 9.0],
         "timestamp": ["2026-01-01T00:00:00", "2026-01-02T00:00:00"]},
        name="Feed", color_col="value")
    m.make_time_layer("Feed", period="P1D")
    m.clear_time_layer("Feed")
    return m


def scenario_time_append():
    """Appending to a timed layer ships the ::times tail with the coordinates."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1], "lon": [-5.3, -5.2],
         "timestamp": ["2026-01-01T00:00:00", "2026-01-02T00:00:00"]},
        name="Feed")
    m.make_time_layer("Feed", period="P1D")
    m.update_layer("Feed", data={"lat": [36.2], "lon": [-5.1],
                                 "timestamp": ["2026-01-03T00:00:00"]}, append=True)
    return m


def scenario_time_config():
    """configure_time merges validated options into the shared config."""
    m = Map(show_logo=False)
    m.configure_time(period="PT15M", speed=2, loop=True, window="PT2H30M",
                     position="bottom-center")
    return m


def scenario_basemap_names():
    """Aliases, canonical dots and bare names all resolve; a second visible
    basemap in the radio group starts hidden."""
    m = Map(show_logo=False)
    m.add_basemap("CartoDB positron", visible=True)
    m.add_basemap("Esri.WorldImagery")
    m.add_basemap("OpenTopoMap")
    return m


def scenario_basemap_wms():
    """A WMS registry entry by alias: the canonical name, the wms request block."""
    m = Map(show_logo=False)
    m.add_basemap("usgs imagery wms")
    return m


def scenario_basemap_url():
    """A raw tile template is its own definition."""
    m = Map(show_logo=False)
    m.add_basemap("https://tiles.example.test/{z}/{x}/{y}.png",
                  attribution="Example tiles", max_zoom=19)
    return m


def scenario_crs_4326_defaults():
    """EPSG:4326 seeds its own default basemap row."""
    return Map(show_logo=False, crs="EPSG:4326")


FC_MIXED = {"type": "FeatureCollection", "features": [
    {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-5.3, 36.0]},
     "properties": {"site": "A"}},
    {"type": "Feature", "geometry": {"type": "LineString",
                                     "coordinates": [[-5.3, 36.0], [-5.2, 36.1]]},
     "properties": {"site": "B"}},
    {"type": "Feature", "geometry": {"type": "Polygon",
                                     "coordinates": [[[-5.3, 36.0], [-5.2, 36.0],
                                                      [-5.2, 36.1], [-5.3, 36.0]]]},
     "properties": {"site": "C"}},
]}

WKT_HOLE = ("POLYGON ((-5.3 36.0, -5.1 36.0, -5.1 36.2, -5.3 36.2, -5.3 36.0), "
            "(-5.25 36.05, -5.15 36.05, -5.15 36.15, -5.25 36.05))")
WKT_ML = "MULTILINESTRING ((-5.3 36.0, -5.2 36.1), (-5.1 36.0, -5.0 36.1))"


def scenario_collection_geojson():
    """A mixed FeatureCollection: one layer per kind, merged into one entry."""
    m = Map(show_logo=False)
    m.add_collection(FC_MIXED, name="Survey", layer_group="Field")
    return m


def scenario_polygon_hole_wkt():
    """A WKT polygon with a hole: the rings table over one flat buffer.
    Python reads it from a WKT column; JS parses the same WKT string."""
    import pandas as pd
    m = Map(show_logo=False)
    m.add_polygon(pd.DataFrame({"geometry": [WKT_HOLE], "zone": ["N"]}), name="Zone")
    return m


def scenario_multiline_wkt():
    """A WKT multi-line: one feature with parts."""
    import pandas as pd
    m = Map(show_logo=False)
    m.add_line(pd.DataFrame({"geometry": [WKT_ML], "route": ["R1"]}), name="Route")
    return m


def scenario_line_fan_geojson():
    """Several line features FAN into numbered sibling layers."""
    m = Map(show_logo=False)
    m.add_line({"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "LineString",
                                         "coordinates": [[-5.3, 36.0], [-5.2, 36.1]]},
         "properties": {"n": 1}},
        {"type": "Feature", "geometry": {"type": "LineString",
                                         "coordinates": [[-5.1, 36.0], [-5.0, 36.1]]},
         "properties": {"n": 2}}]}, name="Tracks")
    return m


def scenario_points_geojson():
    """A Point FeatureCollection: properties become columns."""
    m = Map(show_logo=False)
    m.add_circle_markers({"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-5.3, 36.0]},
         "properties": {"site": "Alpha", "value": 10}},
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-5.2, 36.1]},
         "properties": {"site": "Bravo", "value": 55}}]}, name="Sites")
    return m


def scenario_labels():
    """label= as a column (a null row labels empty) and as a literal."""
    m = Map(show_logo=False)
    m.add_circle_markers({"lat": [36.0, 36.1], "lon": [-5.3, -5.2],
                          "site": ["Alpha", None]}, name="Sites", label="site")
    m.add_polygon([[36.0, -5.3], [36.0, -5.2], [36.1, -5.2]], name="Zone",
                  label="Restricted")
    return m


def scenario_style_column():
    """A `style` property column styles per feature; a uniform one collapses
    back onto the layer and ships nothing extra."""
    m = Map(show_logo=False)
    m.add_circle_markers({"lat": [36.0, 36.1, 36.2], "lon": [-5.3, -5.2, -5.1],
                          "style": ["red", {"color": "#00ff00", "radius": 14}, None]},
                         name="Mixed")
    m.add_circle_markers({"lat": [36.3, 36.4], "lon": [-5.0, -4.9],
                          "style": ["blue", "blue"]}, name="Uniform")
    return m


def scenario_static_style():
    """static_style overrides the data's style column outright."""
    m = Map(show_logo=False)
    m.add_circle_markers({"lat": [36.0, 36.1], "lon": [-5.3, -5.2],
                          "style": ["red", "green"]},
                         name="Fixed", static_style={"color": "#123456"})
    return m


def scenario_feature_style_ops():
    """set_feature_styles: apply then clear, each a `style` op."""
    m = Map(show_logo=False)
    m.add_circle_markers({"lat": [36.0, 36.1], "lon": [-5.3, -5.2]}, name="Sites")
    m.set_feature_styles("Sites", {1: {"color": "#ffcc00", "radius": 14}})
    m.set_feature_styles("Sites", {})
    return m


def scenario_highlight():
    """highlight states the whole selection: per-family styles over the shared
    ones, and the previous highlight goes dark on the next call."""
    m = Map(show_logo=False)
    m.add_collection(FC_MIXED, name="Survey", layer_group="Field")
    m.add_circle_markers([[36.5, -5.5]], name="Other")
    m.highlight("Survey", color="#ffcc00", markers={"radius": 14},
                polygons={"fill_opacity": 0.5})
    m.highlight("Other", color="#00ffff")
    return m


def scenario_styled_replace():
    """A data replace re-resolves the style column and clears feature overrides
    (indices do not survive)."""
    m = Map(show_logo=False)
    m.add_circle_markers({"lat": [36.0, 36.1], "lon": [-5.3, -5.2],
                          "style": ["red", "yellow"]}, name="Feed")
    m.set_feature_styles("Feed", {0: {"radius": 20}})
    m.update_layer("Feed", data={"lat": [36.2, 36.3, 36.4], "lon": [-5.1, -5.0, -4.9],
                                 "style": ["green", None, "red"]})
    return m


def scenario_labels_append():
    """An append ships the new labels in the append op's lists."""
    m = Map(show_logo=False)
    m.add_circle_markers({"lat": [36.0, 36.1], "lon": [-5.3, -5.2],
                          "site": ["Alpha", "Bravo"]}, name="Feed", label="site")
    m.update_layer("Feed", data={"lat": [36.2], "lon": [-5.1], "site": ["Charlie"]},
                   append=True)
    return m


def scenario_circle():
    """A geodesic circle: metres radius, the cos(lat)-widened box, no buffer."""
    m = Map(show_logo=False)
    m.add_circle([36.05, -5.25], 500, name="Perimeter", color="#ff0000")
    return m


def scenario_point_fanout():
    """A column-backed folder part fans one call into a layer per value, with
    the data-driven colours ranged over the WHOLE dataset and sliced."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1, 36.2, 36.3], "lon": [-5.3, -5.2, -5.1, -5.0],
         "status": ["Active", "Idle", "Active", "Fault"],
         "value": [1.0, 2.0, 3.0, 4.0]},
        name="Feed", layer_group=["Sensors", "status"], color_col="value")
    return m


def scenario_point_name_column():
    """A name matching a property key names each layer from its own value."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1, 36.2], "lon": [-5.3, -5.2, -5.1],
         "site": ["A", "B", "A"]}, name="site")
    return m


def scenario_configures():
    """The marginalia surface: legend, scale, draw, group, logo, the Layers
    Control -- only the options given change, validated as in the frontend."""
    m = Map(show_logo=False)
    m.configure_legend(show=True, title="Key", position="bottom-right", scope="visible",
                       collapsed=True)
    m.configure_layers_control(collapsed=True, position="bottom-right")
    m.configure_scale(show=True, units="nautical", max_width=160)
    m.configure_draw(show=True, tools=["rectangle", "polygon"], position="top-right")
    m.configure_group("Feeds", collapsed=True)
    m.configure_logo("https://example.test/logo.png", position="bottom-right",
                     height=40, show=True)
    return m


def scenario_fit_bounds():
    """An explicit fit is a command, and it disarms the data's steering: the
    add after it must not move the request."""
    m = Map(show_logo=False)
    m.add_circle_markers([[36.0, -5.3]], name="A")
    m.fit_bounds([[35.9, -5.5], [36.2, -5.0]], zoom_offset=-1, max_zoom=16, padding=20)
    m.add_circle_markers([[36.1, -5.2]], name="B")
    return m


def scenario_bare_wkt():
    """Bare WKT strings straight into the adders -- the same input both sides."""
    m = Map(show_logo=False)
    m.add_polygon(WKT_HOLE, name="Zone")
    m.add_line(WKT_ML, name="Route")
    return m


def scenario_mut_merged_visibility():
    """Visibility on a merged entry lands on the GROUP -- the only flag the
    renderer draws; matched children promote to their parent (round-2 gap B)."""
    m = Map(show_logo=False)
    for i, lat in [(1, 36.0), (2, 36.1), (3, 36.2)]:
        m.add_polygon([[lat, -5.3], [lat, -5.2], [lat + 0.05, -5.2]],
                      name=f"Dwell {i}", layer_group="Dwells")
        m.add_circle_markers([[lat + 0.02, -5.25]], name=f"Dwell {i}",
                             layer_group="Dwells")
    m.select("Dwell 2", scope="Dwells")
    m.hide("Dwell 2")
    m.show("Dwell 2")
    return m


def scenario_select_zoom():
    """select(zoom=True) forwards the fit options and fits the matched leaves."""
    m = Map(show_logo=False)
    m.add_circle_markers([[36.0, -5.3]], name="A", layer_group="Fleet")
    m.add_circle_markers([[36.1, -5.2]], name="B", layer_group="Fleet")
    m.select("A", scope="Fleet", zoom=True, zoom_offset=-1, max_zoom=16, padding=10)
    return m


def scenario_select_where():
    """where= selects FEATURES: select draws only the matching features of the
    layers in scope carrying the column and fits them; hide(where) drops the
    matching features of one layer; show(target) clears a layer's filter."""
    m = Map(show_logo=False)
    m.add_polygon(
        {"geometry": ["POLYGON ((-5.31 36.00, -5.30 36.00, -5.30 36.01, -5.31 36.00))",
                      "POLYGON ((-5.29 36.00, -5.28 36.00, -5.28 36.01, -5.29 36.00))",
                      "POLYGON ((-5.27 36.00, -5.26 36.00, -5.26 36.01, -5.27 36.00))"],
         "zone": ["a", "b", "a"]},
        name="Zones", layer_group="Field")
    m.add_circle_markers({"lat": [36.0, 36.1, 36.2], "lon": [-5.3, -5.2, -5.1],
                          "zone": ["a", "b", "b"]}, name="Sites", layer_group="Field")
    m.select(where={"zone": ["a"]}, scope="Field", zoom=True)
    m.hide("Sites", where={"zone": "b"})
    m.show("Zones")
    m.select(None, scope="Field")
    return m


def scenario_radio_merge():
    """A merged entry is one radio unit: a joining child inherits the entry's
    visibility, and a later entry radio-hides whole (round-2 gap G)."""
    m = Map(show_logo=False)
    m.add_polygon([[36.0, -5.3], [36.0, -5.2], [36.1, -5.2]], name="Dwell 1",
                  layer_group="Dwells", group_multi_select=False)
    m.add_circle_markers([[36.05, -5.25]], name="Dwell 1", layer_group="Dwells")
    m.add_polygon([[36.2, -5.3], [36.2, -5.2], [36.3, -5.2]], name="Dwell 2",
                  layer_group="Dwells")
    m.add_circle_markers([[36.25, -5.25]], name="Dwell 2", layer_group="Dwells")
    return m


def scenario_heatmap_basic():
    """A blob heatmap straight from data, default ramp."""
    m = Map(show_logo=False)
    m.add_heatmap(
        {"lat": [36.01, 36.05, 36.09], "lon": [-5.31, -5.25, -5.19]},
        name="Density")
    return m


def scenario_heatmap_weighted_from_layer():
    """Heat derived from an existing point layer, weighted by its own column."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.01, 36.05, 36.09], "lon": [-5.31, -5.25, -5.19],
         "reading": [4.0, 9.5, 2.25]},
        name="Sites")
    m.add_heatmap("Sites", weight_col="reading", radius=30, colormap="turbo",
                  max_intensity=12, layer_group="Analysis")
    return m


def scenario_heatmap_time():
    """Data-path heat animated by its own timestamp column, fading."""
    m = Map(show_logo=False)
    m.add_heatmap(
        {"lat": [36.01, 36.05, 36.09], "lon": [-5.31, -5.25, -5.19],
         "timestamp": ["2026-01-01T00:00:00", "2026-01-01T01:00:00",
                       "2026-01-01T02:00:00"]},
        name="Density")
    m.make_time_layer("Density", period="PT1H", duration="PT2H", fade=True)
    return m


def scenario_polygon_fan_color_col():
    """GeoJSON polygons fanned with a data-driven fill and one shared legend."""
    m = Map(show_logo=False)
    fc = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"count": 4},
         "geometry": {"type": "Polygon", "coordinates":
                      [[[-5.31, 36.00], [-5.30, 36.00], [-5.30, 36.01], [-5.31, 36.00]]]}},
        {"type": "Feature", "properties": {"count": 21},
         "geometry": {"type": "Polygon", "coordinates":
                      [[[-5.29, 36.00], [-5.28, 36.00], [-5.28, 36.01], [-5.29, 36.00]]]}},
        {"type": "Feature", "properties": {"count": 40},
         "geometry": {"type": "Polygon", "coordinates":
                      [[[-5.27, 36.00], [-5.26, 36.00], [-5.26, 36.01], [-5.27, 36.00]]]}},
    ]}
    m.add_polygon(fc, name="Cells", color_col="count", colormap="viridis")
    return m


def scenario_polygon_table_wkt_color_col():
    """A columnar table with a WKT column, ramped -- the front door JS gained."""
    m = Map(show_logo=False)
    m.add_polygon(
        {"geometry": ["POLYGON ((-5.31 36.00, -5.30 36.00, -5.30 36.01, -5.31 36.00))",
                      "POLYGON ((-5.29 36.00, -5.28 36.00, -5.28 36.01, -5.29 36.00))"],
         "count": [3, 9]},
        name="Cells", color_col="count")
    return m


def scenario_polygon_name_column_packs():
    """A name taken from a column, several features per name: one PACKED layer per
    name (the points rule) -- never one layer per feature merged member by member,
    which re-sent the growing group per feature (MAST: 1.8 GB for 6,000 hexes)."""
    m = Map(show_logo=False)
    m.add_polygon(
        {"geometry": ["POLYGON ((-5.31 36.00, -5.30 36.00, -5.30 36.01, -5.31 36.00))",
                      "POLYGON ((-5.29 36.00, -5.28 36.00, -5.28 36.01, -5.29 36.00))",
                      "POLYGON ((-5.27 36.00, -5.26 36.00, -5.26 36.01, -5.27 36.00))"],
         "hub": ["port", "anchorage", "port"], "score": [1, 2, 3]},
        name="hub", layer_group="Hubs")
    return m


def scenario_polygon_packed_with_hole():
    """A packed layer where one feature has a hole: per-feature ring tables, null
    for the simple feature."""
    m = Map(show_logo=False)
    m.add_polygon(
        {"geometry": [WKT_HOLE,
                      "POLYGON ((-5.0 36.0, -4.9 36.0, -4.9 36.1, -5.0 36.0))"],
         "zone": ["holed", "plain"]},
        name="Zones", label="zone")
    return m


def scenario_clustered_points():
    """Clustering flags on the config; the clustering itself is client-side."""
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.01, 36.011, 36.4], "lon": [-5.31, -5.311, -5.0]},
        name="Sites", cluster=True, cluster_radius=50, cluster_max_zoom=15)
    return m


def scenario_line_arrows_dash():
    """Direction and pattern decoration on a track."""
    m = Map(show_logo=False)
    m.add_line([[36.00, -5.30], [36.05, -5.25], [36.10, -5.20]],
               name="Flow", arrows=True, dash="8 4", color="#0055ff")
    return m


def scenario_line_arrow_modes():
    """The arrow placement vocabulary: end caps, per-segment, tuned spacing."""
    m = Map(show_logo=False)
    track = [[36.00, -5.30], [36.05, -5.25], [36.10, -5.20]]
    m.add_line(track, name="Caps", arrows="end")
    m.add_line(track, name="Legs", arrows="segments")
    m.add_line(track, name="Sparse", arrows=True, arrow_spacing=200)
    m.add_line(track, name="Metric", arrows=True, arrow_spacing="2km")
    return m


def scenario_line_arrow_color():
    """Arrows in the line's colour by default; arrow_color sets one for the layer;
    arrow_style='chevron' cuts them into the stroke (recorded only when chosen)."""
    m = Map(show_logo=False)
    track = [[36.00, -5.30], [36.05, -5.25], [36.10, -5.20]]
    m.add_line(track, name="Own", arrows=True, color="#d62728")
    m.add_line(track, name="White", arrows="end", color="#d62728", arrow_color="white")
    m.add_line(track, name="Cut", arrows="segments", color="#d62728", arrow_style="chevron")
    return m


def scenario_arcs():
    """add_arc: a great circle over the dateline, a waypoint route, a bow."""
    m = Map(show_logo=False)
    m.add_arc([[35.6, 139.8], [33.7, -118.2]], name="Pacific", arrows="end")
    m.add_arc([[18.9, 72.8], [12.6, 43.3], [29.9, 32.6], [36.0, -5.4]], name="Suez")
    m.add_arc([[[1.3, 103.8], [22.3, 114.2]], [[22.3, 114.2], [1.3, 103.8]]],
              name="Pair", curve="bow")
    m.add_arc([[-18.1, 178.4], [-13.8, -171.8]], name="Fiji", bend=-0.35)
    return m


def scenario_arc_table():
    """An origin/destination table: one arc per row, updated through the same reading."""
    m = Map(show_logo=False)
    m.add_arc({"origin_lat": [20.0, 51.9, None], "origin_lon": [77.0, 4.5, 1.0],
               "dest_lat": [15.0, 40.7, 2.0], "dest_lon": [-90.0, -74.0, 3.0],
               "tonnes": [10, 30, 5]}, name="Trade", color_col="tonnes")
    m.add_arc([{"a": 1.0, "b": 170.0, "c": 4.0, "d": -170.0, "v": "x"}], name="Named",
              from_lat_col="a", from_lon_col="b", to_lat_col="c", to_lon_col="d")
    m.update_layer("Named", data=[{"a": 2.0, "b": 10.0, "c": 5.0, "d": 40.0, "v": "y"}])
    return m


def scenario_line_dateline():
    """Straight lines over the dateline: both ways, multi-part, and a parallel."""
    m = Map(show_logo=False)
    m.add_line([[35.6, 139.8], [21.3, -157.9], [33.7, -118.2]], name="East")
    m.add_line([[10.0, -170.1], [12.0, 175.3], [11.0, -179.2]], name="West")
    m.add_line("MULTILINESTRING ((179 1, -179 2), (-178 3, -177 4))", name="Parts")
    m.add_line([[0.0, -180.0], [0.0, 180.0]], name="Equator")
    return m


def _add_around_the_world(m):
    """Every kind of layer that is placed, at and over the edges of a world."""
    pts = {"lat": [35.6, 33.7, 0.0], "lon": [139.8, -118.2, 0.0], "v": [1, 2, 3]}
    m.add_circle_markers(pts, name="Sites")
    m.add_markers([[10.5, -30.25], [11.0, 179.5]], name="Pins")
    m.add_line([[35.6, 139.8], [33.7, -118.2]], name="Pacific")
    m.add_line([[51.5, -0.1], [48.8, 2.3]], name="Channel")
    m.add_line([[0.0, -180.0], [0.0, 180.0]], name="Equator")
    m.add_arc([[40.6, -73.8], [51.5, 0.5]], name="Atlantic")
    m.add_arc([[-18.1, 178.4], [-13.8, -171.8]], name="Fiji", bend=0.35)
    m.add_polygon([[10.0, -10.0], [10.0, 10.0], [-10.0, 10.0], [-10.0, -10.0]], name="Gulf")
    m.add_polygon("MULTIPOLYGON (((170 -20, -170 -20, -170 -10, 170 -10, 170 -20), "
                  "(178 -16, -178 -16, -178 -14, 178 -14, 178 -16)), "
                  "((5 5, 6 5, 6 6, 5 5)))", name="Parts")
    m.add_circle([20.0, -156.0], radius=50000, name="Near")
    m.add_circle([1.0, 0.1], radius=50000, name="Edge")
    m.add_heatmap(pts, name="Heat")
    m.update_layer("Pins", data=[[12.0, -40.0]], append=True)
    m.update_layer("Channel", data=[[51.5, -0.3], [48.8, 2.5]])
    m.update_layer("Gulf", data=[[9.0, -9.0], [9.0, 9.0], [-9.0, 9.0]])
    return m


def scenario_wrap_prime_meridian():
    """A world from 0 to 360, everything placed in it."""
    return _add_around_the_world(Map(show_logo=False, wrap_lon=0))


def scenario_wrap_atlantic():
    """Any longitude will do, and it may be given a turn out."""
    return _add_around_the_world(Map(show_logo=False, wrap_lon=330, no_wrap=True))


def scenario_no_wrap():
    """The ordinary world, drawn once."""
    return _add_around_the_world(Map(show_logo=False, no_wrap=True))


def scenario_wrap_own():
    """Lines and polygons that wrap somewhere other than their map does."""
    m = Map(show_logo=False)
    m.add_line([[35.6, 139.8], [33.7, -118.2]], name="Whole", wrap_lon=0)
    m.add_line([[35.6, 139.8], [33.7, -118.2]], name="Same", wrap_lon=180)
    m.add_arc([[35.6, 139.8], [33.7, -118.2]], name="Arc", wrap_lon=360)
    m.add_polygon([[-20.0, 170.0], [-20.0, -170.0], [-10.0, -170.0], [-10.0, 170.0]],
                  name="Zone", wrap_lon=-30)
    m.update_layer("Whole", data=[[34.0, 140.0], [33.0, -120.0]])
    return m


def scenario_points_outlined():
    """Hollow, filled and faded points, and which part color_col colours."""
    m = Map(show_logo=False)
    pts = {"lat": [36.01, 36.05], "lon": [-5.31, -5.25], "v": [1, 2]}
    m.add_circle_markers(pts, name="Hollow", color="#d62728", fill_opacity=0)
    m.add_circle_markers(pts, name="Ports", color="#000080", fill_color="#ffffff", weight=3)
    m.add_circle_markers(pts, name="Faded", opacity=0.4)
    m.add_circle_markers(pts, name="Rings", color_col="v", fill_opacity=0)
    m.add_circle_markers(pts, name="Bordered", color_col="v", color="#222222", weight=1)
    return m


def scenario_basemap_visible():
    """visible=True shows that basemap, displacing whichever was showing."""
    m = Map(show_logo=False)
    m.add_basemap("Esri.WorldImagery", visible=True)
    m.add_basemap("OpenTopoMap")
    return m


SCENARIOS = [
    scenario_arcs,
    scenario_arc_table,
    scenario_line_dateline,
    scenario_wrap_prime_meridian,
    scenario_wrap_atlantic,
    scenario_no_wrap,
    scenario_wrap_own,
    scenario_points_outlined,
    scenario_basemap_visible,
    scenario_empty_map,
    scenario_points_defaults,
    scenario_points_styled,
    scenario_pin_markers,
    scenario_line,
    scenario_polygon,
    scenario_merge_promotion,
    scenario_radio_group,
    scenario_ramp_default,
    scenario_ramp_named_clamped,
    scenario_ramp_list,
    scenario_color_bins,
    scenario_categorical_auto,
    scenario_categorical_spread,
    scenario_categorical_dict,
    scenario_radius_col,
    scenario_mut_hide_show,
    scenario_mut_select,
    scenario_mut_remove,
    scenario_mut_update_attrs,
    scenario_mut_update_replace,
    scenario_mut_update_append_tail,
    scenario_mut_update_append_full,
    scenario_mut_update_line,
    scenario_time_points,
    scenario_time_epoch_pairs,
    scenario_time_epoch_origin,
    scenario_time_reference,
    scenario_cluster_time_refusal,
    scenario_time_clear,
    scenario_time_append,
    scenario_time_config,
    scenario_basemap_names,
    scenario_basemap_wms,
    scenario_basemap_url,
    scenario_crs_4326_defaults,
    scenario_collection_geojson,
    scenario_polygon_hole_wkt,
    scenario_multiline_wkt,
    scenario_line_fan_geojson,
    scenario_points_geojson,
    scenario_labels,
    scenario_style_column,
    scenario_static_style,
    scenario_feature_style_ops,
    scenario_highlight,
    scenario_styled_replace,
    scenario_labels_append,
    scenario_circle,
    scenario_point_fanout,
    scenario_point_name_column,
    scenario_configures,
    scenario_fit_bounds,
    scenario_bare_wkt,
    scenario_mut_merged_visibility,
    scenario_select_zoom,
    scenario_select_where,
    scenario_radio_merge,
    scenario_heatmap_basic,
    scenario_heatmap_weighted_from_layer,
    scenario_heatmap_time,
    scenario_polygon_fan_color_col,
    scenario_polygon_table_wkt_color_col,
    scenario_polygon_name_column_packs,
    scenario_polygon_packed_with_hole,
    scenario_line_arrows_dash,
    scenario_line_arrow_modes,
    scenario_line_arrow_color,
    scenario_clustered_points,
]


def strip_added_with(layer):
    layer = dict(layer)
    layer.pop("added_with", None)
    if isinstance(layer.get("layers"), list):
        layer["layers"] = [strip_added_with(sub) for sub in layer["layers"]]
    return layer


def _strip_op(op):
    op = dict(op)
    if isinstance(op.get("layer"), dict):
        op["layer"] = strip_added_with(op["layer"])
    return op


def golden_of(build):
    """Builds a scenario with every _emit captured: the wire, op by op."""
    captured = []
    orig = Map._emit

    def spy(self, op, buffer=None):
        captured.append({
            "op": _strip_op(op),
            "buffer": (base64.b64encode(buffer).decode("ascii")
                       if buffer is not None else None),
        })
        orig(self, op, buffer)

    Map._emit = spy
    try:
        m = build()
    finally:
        Map._emit = orig
    state = compose_state(m)
    state.pop("coordinate_buffers", None)
    state["layers"] = [strip_added_with(l) for l in state["layers"]]
    state = json.loads(json.dumps(state, default=str))
    buffers = {key: base64.b64encode(raw).decode("ascii")
               for key, raw in m.coordinate_buffers.items()}
    ops = json.loads(json.dumps(captured, default=str))
    return {"state": state, "buffers": buffers, "ops": ops}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for build in SCENARIOS:
        name = build.__name__.removeprefix("scenario_")
        golden = {"scenario": name, "doc": build.__doc__.strip(), **golden_of(build)}
        path = OUT / f"{name}.json"
        path.write_text(json.dumps(golden, indent=1, sort_keys=True) + "\n",
                        encoding="utf-8")
        print(f"wrote {path.relative_to(OUT.parent.parent.parent)}")


if __name__ == "__main__":
    main()
