"""
Map(wrap_lon=...) and Map(no_wrap=True), through the public Map: where layers are placed.

The authoring goldens hold these rules identical on the JS side for every kind of layer;
these say what the rules are. How a placed layer is drawn is test/tier1-world.test.mjs.
"""
import json
import re
import warnings

import numpy as np
import pytest

from swiftmap import Map
from swiftmap._warnings import SwiftMapWarning
from swiftmap.layers._packed import map_features

TOKYO, LA = [35.6, 139.8], [33.7, -118.2]


def coords(m, name):
    raw = m.coordinate_buffers[m.get_layer(name)["id"]]
    return np.frombuffer(raw, dtype=np.float64).reshape(-1, 2)


def lon_span(m, name):
    (_, west), (_, east) = m.bounds_of(name)
    return [round(west, 6), round(east, 6)]


def test_an_ordinary_map_records_nothing():
    m = Map().add_line([TOKYO, LA], name="L").add_circle_markers([[0, 190]], name="P")
    assert "wrap_lon" not in m.get_layer("L")
    assert coords(m, "P").tolist() == [[0, 190]]


@pytest.mark.parametrize("given, meant", [
    (180, 180), (-180, 180), (0, 0), (360, 0), (330, -30), (-30, -30), ("0", 0), (None, 180)])
def test_any_longitude_names_the_edge(given, meant):
    assert Map(wrap_lon=given).wrap_lon == meant


@pytest.mark.parametrize("junk", ["dateline", float("nan"), [0]])
def test_an_edge_that_is_no_longitude_warns_and_changes_nothing(junk):
    with pytest.warns(SwiftMapWarning, match="wrap_lon must be a longitude"):
        assert Map(wrap_lon=junk).wrap_lon == 180


def test_points_take_the_maps_longitudes():
    m = Map(wrap_lon=0).add_circle_markers([TOKYO, LA], name="P")
    assert coords(m, "P")[:, 1] == pytest.approx([139.8, 241.8])
    assert lon_span(m, "P") == [139.8, 241.8]
    m.update_layer("P", data=[[0, -10]], append=True)
    assert coords(m, "P")[:, 1] == pytest.approx([139.8, 241.8, 350])


def test_a_line_keeps_its_vertices_and_is_framed_where_it_is_drawn():
    m = Map(wrap_lon=0).add_line([LA, TOKYO], name="L")
    assert coords(m, "L").tolist() == [LA, TOKYO]
    assert lon_span(m, "L") == [139.8, 241.8]


def test_a_polygon_over_the_dateline_is_whole_on_a_pacific_map():
    ring = [[-20, 170], [-20, -170], [-10, -170], [-10, 170]]
    m = Map(wrap_lon=0).add_polygon(ring, name="Fiji")
    assert lon_span(m, "Fiji") == [170, 190]
    (feature,) = map_features(m, "Fiji")
    assert feature["bounds"] == m.bounds_of("Fiji")


def test_a_polygon_on_the_ordinary_world_still_means_its_numbers():
    ring = [[-20, 170], [-20, -170], [-10, -170], [-10, 170]]
    assert lon_span(Map(no_wrap=True).add_polygon(ring, name="Wide"), "Wide") == [-170, 170]


def test_a_filtered_selection_is_framed_on_the_same_map():
    pytest.importorskip("pandas")
    import pandas as pd
    df = pd.DataFrame({"k": ["a", "b"], "wkt": [
        "POLYGON ((170 0, -170 0, -170 5, 170 0))", "POLYGON ((-100 0, -90 0, -90 5, -100 0))"]})
    m = Map(wrap_lon=0).add_polygon(df, name="Areas")
    m.select("Areas", where={"k": "a"}, zoom=True)
    (_, west), (_, east) = m.fit_bounds_request["bounds"]
    assert (west, east) == (170, 190)


def test_a_binned_heatmap_reads_the_cells_where_the_points_are():
    m = Map(wrap_lon=0).add_heatmap([LA, LA], cells="geohash", length=3, base=32, name="Heat")
    west, east = lon_span(m, "Heat")
    assert west <= 241.8 <= east and east - west < 2


def test_changing_it_afterwards_says_so():
    m = Map()
    with pytest.warns(SwiftMapWarning, match=r"pass it to Map\(\)"):
        m.wrap_lon = 0


@pytest.mark.parametrize("map_lon, own, span", [
    (180, 0, [139.8, 241.8]), (0, 180, [139.8, 241.8]), (180, 100, [-220.2, -118.2])])
def test_a_lines_own_wrap_lon_wins_and_says_so(map_lon, own, span):
    for add in ("add_line", "add_arc"):
        with pytest.warns(SwiftMapWarning, match=f"wraps at {own} and the map at {map_lon}"):
            m = getattr(Map(wrap_lon=map_lon), add)([TOKYO, LA], name="L", wrap_lon=own)
        assert m.get_layer("L")["wrap_lon"] == own
        if add == "add_line":
            assert lon_span(m, "L") == pytest.approx(span)
        m.update_layer("L", data=[LA, TOKYO])
        assert m.get_layer("L")["wrap_lon"] == own


def test_a_polygon_can_cross_the_dateline_whole_on_an_ordinary_map():
    ring = [[-20, 170], [-20, -170], [-10, -170], [-10, 170]]
    with pytest.warns(SwiftMapWarning, match="wraps at 0 and the map at 180"):
        m = Map().add_polygon(ring, name="Fiji", wrap_lon=0)
    assert lon_span(m, "Fiji") == [170, 190]


def test_one_world_says_that_the_rest_is_hidden():
    with pytest.warns(SwiftMapWarning, match="outside its one world is hidden"):
        Map(no_wrap=True).add_line([TOKYO, LA], wrap_lon=0)


def test_the_same_wrap_lon_as_the_map_is_no_news():
    with warnings.catch_warnings():
        warnings.simplefilter("error", SwiftMapWarning)
        assert "wrap_lon" not in Map().add_line([TOKYO, LA], name="L", wrap_lon=-180).get_layer("L")


def test_an_unreadable_wrap_lon_leaves_the_maps():
    with pytest.warns(SwiftMapWarning, match="add_line: wrap_lon must be a longitude"):
        m = Map(wrap_lon=0).add_line([TOKYO, LA], name="L", wrap_lon="x")
    assert m.get_layer("L")["wrap_lon"] == 0


def test_layers_that_cannot_wrap_apart_say_so():
    plain = Map(wrap_lon=0).add_circle_markers([TOKYO, LA], name="X").get_layer("X").to_dict()
    with pytest.warns(SwiftMapWarning, match="add_circle_markers does not take wrap_lon"):
        m = Map(wrap_lon=0).add_circle_markers([TOKYO, LA], name="X", wrap_lon=180)
    assert m.get_layer("X").to_dict() == plain
    with pytest.warns(SwiftMapWarning, match="add_line does not take no_wrap"):
        Map().add_line([TOKYO, LA], no_wrap=True)
    with pytest.warns(SwiftMapWarning, match="update_layer does not take wrap_lon"):
        m.update_layer("X", wrap_lon=180)


def test_a_saved_page_carries_both():
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        page = Map(wrap_lon=0, no_wrap=True).to_html()
    assert re.search(r'"wrap_lon":\s*0(\.0)?\b', page) and re.search(r'"no_wrap":\s*true', page)
