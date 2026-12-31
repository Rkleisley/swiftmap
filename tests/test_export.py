"""
Static HTML export: the whole map in one file, no backend.

Structure is asserted here; that the file actually RENDERS is tier 3's job
("a static export renders without any backend"), which generates an export through
scripts/export_demo.py and drives it in a real browser.
"""
import base64

import pytest

from swiftmap import Map


def small_map():
    m = Map(show_logo=False)
    m.add_circle_markers(
        {"lat": [36.0, 36.1], "lon": [-5.3, -5.2], "value": [1.0, 9.0]},
        name="Sites", color_col="value")
    return m


def test_the_export_carries_state_buffers_and_bundle():
    m = small_map()
    html = m.to_html(title="Patrol Picture")
    layer = m.layers[-1]

    assert "<title>Patrol Picture</title>" in html
    assert '"Sites"' in html, "the layer configs ride as JSON"
    coords_b64 = base64.b64encode(m.coordinate_buffers[layer.id]).decode("ascii")
    assert coords_b64 in html, "coordinate buffers ride as base64"
    colors_b64 = base64.b64encode(
        m.coordinate_buffers[f"{layer.id}::colors"]).decode("ascii")
    assert colors_b64 in html, "data-driven colour buffers ride too"
    assert "renderMergedGlLayer" in html or "glify" in html, "the bundle is inlined"


def test_nothing_in_the_payload_can_close_the_script_tag():
    # The bundle and the JSON both contain "</..." sequences; unescaped, the browser
    # ends the <script> there and the export is garbage from that byte on.
    html = small_map().to_html()
    body = html.split("<script type=\"module\">", 1)[1]
    closes = body.count("</script>")
    assert closes == 1, f"exactly the one real close tag, found {closes}"


def test_save_writes_the_file_and_chains(tmp_path):
    out = tmp_path / "picture.html"
    m = small_map()
    assert m.save(out) is m
    text = out.read_text(encoding="utf-8")
    assert text.startswith("<!doctype html>")
    assert "<title>picture</title>" in text, "the filename is the default title"


def test_the_bridge_is_opt_in():
    # A plain export keeps its interaction in the page; nothing is posted anywhere.
    plain = small_map().to_html()
    assert "swiftmap:events" not in plain
    assert "postMessage" not in plain.split("const widgetSrc", 1)[0]


def test_the_bridge_posts_the_st_swiftmap_event_keys():
    from swiftmap.streamlit import EVENT_KEYS
    html = small_map().to_html(bridge=True)
    head = html.split("const widgetSrc", 1)[0] + html.split("const widgetSrc", 1)[1][-6000:]
    assert 'type: "swiftmap:events"' in head
    for key in EVENT_KEYS:
        assert f"{key}:" in head, f"the bridge reports {key}, like st_swiftmap"
    assert '"target": "parent"' in html and '"origin": "*"' in html


def test_bridge_options():
    html = small_map().to_html(bridge={"target": "top", "origin": "https://app.example",
                                       "id": "map-1"})
    assert '"target": "top"' in html and '"origin": "https://app.example"' in html
    assert '"id": "map-1"' in html
    assert '"target": "top"' in small_map().to_html(bridge="top")
    with pytest.raises(ValueError, match="target"):
        small_map().to_html(bridge={"target": "opener"})
    with pytest.raises(ValueError, match="unknown keys"):
        small_map().to_html(bridge={"targetOrigin": "*"})
    with pytest.raises(ValueError):
        small_map().to_html(bridge="sideways")


def test_save_passes_the_bridge_through(tmp_path):
    out = tmp_path / "bridged.html"
    small_map().save(out, bridge=True)
    assert "swiftmap:events" in out.read_text(encoding="utf-8")


def test_the_bridge_cannot_close_the_script_tag():
    html = small_map().to_html(bridge={"id": "</script><b>"})
    body = html.split("<script type=\"module\">", 1)[1]
    assert body.count("</script>") == 1


def test_the_bridge_takes_commands_only_when_asked_for():
    plain, bridged = small_map().to_html(), small_map().to_html(bridge=True)
    assert 'addEventListener("message"' not in plain.rsplit("const url =", 1)[1]
    assert 'data.type !== "swiftmap:command"' in bridged.rsplit("const url =", 1)[1]
