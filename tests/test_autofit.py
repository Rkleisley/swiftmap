"""
Auto-fit: with no explicit view, the map follows the data.

Every layer already computes its bounds at add time, so the union is four
comparisons per add, refreshed into fit_bounds_request. It disarms the moment
anyone sets a view -- explicit center/zoom at construction, a fit_bounds() call,
or the pan a browser echoes back -- and never re-arms: build to the union,
fit once on display, then leave the user alone.
"""
import numpy as np
import pytest
import traitlets

from swiftmap import Map
from swiftmap._warnings import SwiftMapWarning
from swiftmap.export import compose_state

A = [[36.0, -5.3], [36.1, -5.2]]
B = [[35.0, -6.0], [35.5, -5.9]]


def test_a_fresh_map_fits_to_its_first_layer():
    m = Map()
    m.add_circle_markers(A, name="A")
    req = m.fit_bounds_request
    assert req["bounds"] == A
    assert req["max_zoom"] == 15, "a single-point layer must not fit to zoom 22"


def test_more_data_extends_the_union():
    m = Map()
    m.add_circle_markers(A, name="A")
    m.add_circle_markers(B, name="B")
    assert m.fit_bounds_request["bounds"] == [[35.0, -6.0], [36.1, -5.2]]


def test_an_explicit_center_disables_auto_fit():
    m = Map(center=[10.0, 10.0])
    m.add_circle_markers(A, name="A")
    assert m.fit_bounds_request == {}


def test_an_explicit_zoom_disables_auto_fit():
    m = Map(zoom=6)
    m.add_circle_markers(A, name="A")
    assert m.fit_bounds_request == {}


def test_a_pan_stops_the_following():
    m = Map()
    m.add_circle_markers(A, name="A")
    m.set_state({"center": [20.0, 0.0]})    # a browser pan's write-back
    m.add_circle_markers(B, name="B")
    assert m.fit_bounds_request["bounds"] == A, "the union stopped growing at the pan"


def test_an_explicit_fit_bounds_takes_over():
    m = Map()
    m.add_circle_markers(A, name="A")
    m.fit_bounds([[1.0, 1.0], [2.0, 2.0]])
    m.add_circle_markers(B, name="B")
    assert m.fit_bounds_request["bounds"] == [[1.0, 1.0], [2.0, 2.0]]


def test_a_map_with_no_data_requests_nothing():
    # The default basemaps carry no bounds, so a bare Map() still opens on the
    # documented fallback view rather than fitting to nothing.
    assert Map().fit_bounds_request == {}


def test_collections_feed_the_union_too():
    fc = {"type": "Feature", "geometry": {
        "type": "LineString", "coordinates": [[-5.3, 36.0], [-5.2, 36.1]]}}
    m = Map()
    m.add_polyline(fc, name="Route")
    assert m.fit_bounds_request["bounds"] == A


# --- The last view stated wins, in the saved file too --------------------------------
# The frontend applies fit_bounds_request over center/zoom when a view opens, so a
# request left standing would override a center or zoom stated after it.

PARIS = [[48.0, 2.0], [49.0, 3.0]]


def test_fit_bounds_reaches_the_saved_state():
    m = Map(center=[0.0, 0.0], zoom=3)
    m.add_circle_markers(A, name="A")
    m.fit_bounds(PARIS, zoom_offset=-1)
    req = compose_state(m)["fit_bounds_request"]
    assert (req["bounds"], req["zoom_offset"]) == (PARIS, -1)


def test_a_view_assigned_after_a_fit_replaces_it():
    for fit_first in (lambda m: m.fit_bounds(PARIS),
                      lambda m: m.add_circle_markers(A, name="A")):
        m = Map()
        fit_first(m)
        m.center, m.zoom = [10.0, 10.0], 4
        state = compose_state(m)
        assert state["fit_bounds_request"] == {}
        assert (state["center"], state["zoom"]) == ([10.0, 10.0], 4)


def test_zoom_alone_stays_on_what_the_fit_was_showing():
    m = Map(center=[0.0, 0.0])
    m.fit_bounds(PARIS)
    m.zoom = 10                     # the value it already holds is still a statement
    assert m.fit_bounds_request == {}
    assert m.center == [48.5, 2.5]


def test_the_order_holds_inside_a_batch():
    m = Map()
    with m.batch():
        m.center = [10.0, 10.0]
        m.fit_bounds(PARIS)
    assert m.fit_bounds_request["bounds"] == PARIS
    with m.batch():
        m.fit_bounds(A)
        m.center = [20.0, 20.0]
    assert m.fit_bounds_request == {}


def test_the_browser_echo_of_a_fit_keeps_the_request():
    m = Map()
    m.fit_bounds(PARIS)
    m.set_state({"center": [48.5, 2.5], "zoom": 9})
    assert m.fit_bounds_request["bounds"] == PARIS


# --- zoom takes any real number ------------------------------------------------------

def test_whole_zooms_of_any_numeric_type_are_taken_quietly(recwarn):
    for value in (5.0, np.int64(5), np.float32(5)):
        m = Map(zoom=value)
        assert m.zoom == 5 and type(m.zoom) is int
    assert not recwarn.list


def test_a_fractional_zoom_is_rounded_with_a_warning_at_the_callers_line():
    with pytest.warns(SwiftMapWarning, match="3.5 was rounded to 4") as caught:
        m = Map(zoom=3.5)
    assert m.zoom == 4
    assert caught[0].filename == __file__
    with pytest.warns(SwiftMapWarning, match="6.2 was rounded to 6") as caught:
        m.zoom = 6.2
    assert m.zoom == 6
    assert caught[0].filename == __file__


@pytest.mark.parametrize("value", ["3", float("nan"), None])
def test_a_zoom_that_is_not_a_number_still_raises(value):
    with pytest.raises(traitlets.TraitError):
        Map().zoom = value
