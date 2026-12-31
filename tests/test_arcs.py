"""
Arcs, dateline crossings, outlined points and basemap choice, through the public Map.

What is drawn is the renderer's (test/tier1-linepath.test.mjs); these pin what Python
decides: the options on the config, origin/destination tables, and bounds that frame the
path as drawn. The authoring goldens hold the same rules on the JS side.
"""
import warnings

import pandas as pd
import pytest

from swiftmap import Map
from swiftmap._warnings import SwiftMapWarning
from swiftmap.layers._packed import map_features

TOKYO, LA = [35.6, 139.8], [33.7, -118.2]


def last(m):
    return m.layers[-1]


def basemaps(m):
    return {l["name"]: l["visible"] for l in m.layers if l["type"] == "basemap"}


def test_a_line_over_the_dateline_frames_the_short_way():
    assert last(Map().add_line([TOKYO, LA]))["bounds"] == [[33.7, 139.8], [35.6, 241.8]]


def test_direction_does_not_change_the_frame():
    there, back = (last(Map().add_line(p))["bounds"] for p in ([TOKYO, LA], [LA, TOKYO]))
    assert there[0] == pytest.approx(back[0]) and there[1] == pytest.approx(back[1])


def test_the_long_way_round_is_still_available():
    layer = last(Map().add_line([TOKYO, LA], wrap_dateline=False))
    assert layer["wrap_dateline"] is False
    assert layer["bounds"] == [[33.7, -118.2], [35.6, 139.8]]


@pytest.mark.parametrize("lons", [(-180, 180), (-90, 90), (170, 185, 200)])
def test_what_does_not_jump_is_left_alone(lons):
    box = last(Map().add_line([[0, lon] for lon in lons]))["bounds"]
    assert box == [[0, min(lons)], [0, max(lons)]]


def test_the_stated_vertices_are_what_is_stored():
    m = Map().add_arc([TOKYO, LA], name="A")
    (feature,) = map_features(m, "A")
    assert feature["coords"] == [TOKYO, LA]
    assert feature["bounds"] == last(m)["bounds"]


def test_an_arc_is_a_great_circle_by_default():
    layer = last(Map().add_arc([TOKYO, LA]))
    assert layer["curve"] == "great_circle" and "bend" not in layer
    # The known top of the Tokyo - Los Angeles great circle: about 47.7 N.
    assert layer["bounds"][1][0] == pytest.approx(47.7, abs=0.05)


def test_india_to_guatemala_goes_the_short_way():
    box = last(Map().add_arc([[20.0, 77.0], [15.0, -90.0]]))["bounds"]
    assert box[0][1] == -90.0 and box[1][1] == 77.0


def test_bend_alone_means_a_bow():
    layer = last(Map().add_arc([[0, 0], [0, 10]], bend=0.2))
    assert (layer["curve"], layer["bend"]) == ("bow", 0.2)
    # Left of travel, so eastbound bows north, a fifth of its length.
    assert layer["bounds"][1][0] == pytest.approx(2.0, abs=0.01)
    assert last(Map().add_arc([[0, 0], [0, 10]], bend=-0.2))["bounds"][0][0] < -1.9


@pytest.mark.parametrize("names", [
    ("from_lat", "from_lon", "to_lat", "to_lon"),
    ("start_lat", "start_lng", "end_lat", "end_lng"),
    ("Origin Latitude", "Origin Longitude", "Dest Latitude", "Dest Longitude"),
    ("lat_src", "lon_src", "lat_dst", "lon_dst"),
])
def test_endpoint_columns_are_recognised(names):
    table = {n: [v, v + 1] for n, v in zip(names, (1, 2, 3, 4))}
    table["tonnes"] = [5, 6]
    for data in (table, pd.DataFrame(table)):
        m = Map().add_arc(data, name="A")
        assert [f["coords"] for f in map_features(m, "A")] == [
            [[1, 2], [3, 4]], [[2, 3], [4, 5]]]
        assert last(m)["properties"] == {"tonnes": [5, 6]}


def test_a_missing_endpoint_column_is_named():
    with pytest.warns(SwiftMapWarning, match="'nope'"):
        m = Map().add_arc({"a": [1], "b": [2], "c": [3]}, from_lat_col="a",
                          from_lon_col="b", to_lat_col="c", to_lon_col="nope")
    assert last(m)["type"] == "basemap"


def test_rows_without_coordinates_are_skipped_out_loud():
    df = pd.DataFrame({"from_lat": [1, None], "from_lon": [2, 2],
                       "to_lat": [3, 3], "to_lon": [4, 4]})
    with pytest.warns(SwiftMapWarning, match="skipped 1 of 2 rows"):
        assert last(Map().add_arc(df))["feature_count"] == 1


def test_where_zoom_frames_the_drawn_path():
    df = pd.DataFrame({"from_lat": [35.6, 1], "from_lon": [139.8, 1], "to_lat": [33.7, 2],
                       "to_lon": [-118.2, 2], "k": ["p", "q"]})
    m = Map().add_arc(df, name="A")
    m.select("A", where={"k": "p"}, zoom=True)
    (_, west), (_, east) = m.fit_bounds_request["bounds"]
    assert (west, east) == pytest.approx((139.8, 241.8))


def test_bad_curve_options_warn_and_still_draw():
    with pytest.warns(SwiftMapWarning, match="curve must be"):
        assert last(Map().add_arc([TOKYO, LA], curve="loop"))["curve"] == "great_circle"
    with pytest.warns(SwiftMapWarning, match="bend must be"):
        assert last(Map().add_arc([TOKYO, LA], bend="high"))["bend"] == 0.2
    with pytest.warns(SwiftMapWarning, match="bend applies to"):
        Map().add_arc([TOKYO, LA], curve="great_circle", bend=0.3)


def test_a_plain_point_states_only_its_colour():
    layer = last(Map().add_circle_markers([[36.0, -5.3]], color="red"))
    assert not {"fillColor", "fillOpacity", "weight", "opacity"} & set(layer.to_dict())


def test_a_hollow_point_is_silent_and_recorded():
    with warnings.catch_warnings():
        warnings.simplefilter("error", SwiftMapWarning)
        layer = last(Map().add_circle_markers([[36.0, -5.3]], color="red", fill_opacity=0))
    assert layer["fillOpacity"] == 0


def test_an_explicitly_visible_basemap_shows():
    m = Map().add_basemap("Esri.WorldImagery", visible=True)
    shown = [n for n, v in basemaps(m).items() if v]
    assert shown == ["Esri.WorldImagery"]
    m.add_basemap("OpenTopoMap")
    assert [n for n, v in basemaps(m).items() if v] == ["Esri.WorldImagery"]


def test_basemaps_in_a_checkbox_folder_stack():
    m = Map().add_basemap("Esri.WorldImagery", layer_group="Tiles", visible=True)
    assert [n for n, v in basemaps(m).items() if v] == ["Open Street Map", "Esri.WorldImagery"]


@pytest.mark.parametrize("color,rgb", [("black", (0, 0, 0)), ("#0f0", (0, 255, 0)),
                                       ("rebeccapurple", (51, 136, 255))])
def test_a_css_colour_beside_color_col_does_not_lose_the_layer(color, rgb):
    m = Map().add_circle_markers({"lat": [1, 2], "lon": [1, 2], "v": [1.0, float("nan")]},
                                 color_col="v", color=color)
    layer = last(m)
    assert tuple(m.coordinate_buffers[f"{layer['id']}::colors"][4:7]) == rgb
