"""
A dict of columns is a table, whatever its columns are called and however its values
are held. Through the public Map: the failures were layers that silently never appeared.
"""
import numpy as np
import pandas as pd
import pytest

from swiftmap import Map
from swiftmap._warnings import EmptyLayerWarning

LAT, LON = [1.0, 2.0, 3.0], [4.0, 5.0, 7.0]
BUILDERS = ["add_circle_markers", "add_markers", "add_heatmap", "add_line", "add_polygon"]


def added(builder, data, **kwargs):
    m = Map()
    before = len(m.layers)
    getattr(m, builder)(data, **kwargs)
    return [layer.to_dict() for layer in m.layers[before:]]


@pytest.mark.parametrize("builder", BUILDERS)
@pytest.mark.parametrize("data", [
    {"lat": LAT, "lon": LON},
    {"lat": np.array(LAT), "lon": np.array(LON)},
    {"lat": pd.Series(LAT, index=[7, 8, 9]), "lon": pd.Series(LON, index=[7, 8, 9])},
    {"Latitude": LAT, "Long": LON},
    {"type": ["cargo", "tug", "cargo"], "lat": LAT, "lon": LON},
    {"lat": LAT, "lon": LON, "fleet": "North"},
], ids=["lists", "arrays", "series", "long", "type-column", "scalar"])
def test_every_builder_draws_a_dict_of_columns(builder, data):
    assert len(added(builder, data)) == 1


def test_a_type_column_and_a_single_value_reach_the_properties():
    (layer,) = added("add_circle_markers", {"type": ["cargo", "tug", "cargo"], "lat": LAT,
                                            "lon": LON, "fleet": "North"})
    assert layer["properties"] == {"type": ["cargo", "tug", "cargo"], "fleet": ["North"] * 3}


def test_one_record_is_one_point():
    (layer,) = added("add_markers", {"type": "tug", "lat": 1.0, "lon": 4.0})
    assert layer["bounds"] == [[1.0, 4.0], [1.0, 4.0]]
    assert layer["properties"] == {"type": ["tug"]}


def test_a_row_without_a_coordinate_is_dropped_with_its_properties():
    (layer,) = added("add_markers", {"lat": [1.0, None, 3.0], "lon": LON, "id": [1, 2, 3]})
    assert layer["bounds"] == [[1.0, 4.0], [3.0, 7.0]]
    assert layer["properties"] == {"id": [1, 3]}


@pytest.mark.parametrize("builder", BUILDERS)
def test_unequal_columns_warn_instead_of_raising(builder):
    with pytest.warns(UserWarning, match="'lat' has 2, 'lon' has 3"):
        assert added(builder, {"lat": LAT[:2], "lon": LON}) == []


@pytest.mark.parametrize("builder", BUILDERS)
@pytest.mark.parametrize("data", [
    {"northing": LAT, "easting": LON},
    [{"northing": 1.0, "easting": 4.0}],
    pd.DataFrame({"northing": LAT, "easting": LON}),
], ids=["dict", "records", "pandas"])
def test_the_empty_warning_names_the_columns_and_the_way_out(builder, data):
    with pytest.warns(EmptyLayerWarning, match="'northing', 'easting'.*lat_col="):
        assert added(builder, data) == []


def test_naming_a_missing_column_warns_instead_of_raising():
    with pytest.warns(EmptyLayerWarning):
        assert added("add_markers", {"lat": LAT, "lon": LON}, lat_col="nope") == []
