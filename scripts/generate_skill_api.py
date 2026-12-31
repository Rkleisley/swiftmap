"""
Regenerates swiftmap/skills/swiftmap/references/api.md from the live signatures.

The agent skills quote the public API; this file is the part that must never drift, so it
is generated rather than hand-kept. Run after changing any public Map method:

    python scripts/generate_skill_api.py          # rewrite the file
    python scripts/generate_skill_api.py --check  # exit 1 if it is stale
"""
import inspect
import sys
import warnings
from pathlib import Path

warnings.simplefilter("ignore")

import anywidget  # noqa: E402

import swiftmap  # noqa: E402
from swiftmap import Map  # noqa: E402

OUT = Path(__file__).resolve().parent.parent / "swiftmap/skills/swiftmap/references/api.md"

GROUPS = {
    "Construct": ["__init__"],
    "Add layers": ["add_circle_markers", "add_markers", "add_line", "add_polyline", "add_arc", "add_polygon",
                   "add_polygons", "add_shape", "add_shapes", "add_circle", "add_collection",
                   "add_geojson", "add_geostructures", "add_heatmap", "add_basemap", "add_imagery",
                   "add_child", "add_layer", "list_basemaps"],
    "Find and act on layers": ["find_layers", "get_layer", "bounds_of", "fit_bounds", "select", "show",
                               "hide", "highlight", "set_feature_styles", "set_layer_visibility",
                               "set_layers_visibility", "update_layer", "remove_layer",
                               "remove_layers", "clicked_feature"],
    "Controls and marginalia": ["configure_layers_control", "configure_group", "configure_legend",
                                "legend_add", "legend_remove", "legend_clear", "configure_scale",
                                "configure_logo", "configure_draw", "clear_drawings"],
    "Time": ["make_time_layer", "configure_time", "clear_time_layer"],
    "Sync and export": ["batch", "sync", "resync", "to_html", "save"],
}
ALIASES = {"add_polyline": "add_line", "add_polygons": "add_polygon", "add_shape": "add_polygon",
           "add_shapes": "add_polygon", "add_geojson": "add_collection",
           "add_geostructures": "add_collection"}
FUNCTIONS = ["hexbin", "geohash_bin", "read_mvt", "read_wfs", "register_colormap"]


def first_line(doc):
    for line in (doc or "").strip().splitlines():
        if line.strip():
            return line.strip()
    return ""


def clean(sig):
    s = str(sig).replace("(self, ", "(").replace("(self)", "()")
    for noise in ("typing.", "swiftmap._infra.", "pathlib._local.", "pathlib."):
        s = s.replace(noise, "")
    return s.replace(" -> 'Map'", "")


def render():
    lines = ["# swiftmap API reference (Python)", "",
             "Signatures of the public `Map` methods and module functions, generated from the "
             "installed package by `scripts/generate_skill_api.py`.",
             "Full parameter docs: `help(Map.<method>)`. Every `add_*` and `configure_*` returns "
             "the map, so calls chain.", ""]
    listed = set()
    for title, names in GROUPS.items():
        lines += [f"## {title}", ""]
        for name in names:
            listed.add(name)
            if name in ALIASES:
                lines.append(f"- `m.{name}(...)`: alias of `{ALIASES[name]}`, same signature.")
                continue
            fn = getattr(Map, name)
            label = "Map" if name == "__init__" else f"m.{name}"
            doc = ("The map widget. No `center`/`zoom` means the view fits the data."
                   if name == "__init__" else first_line(fn.__doc__))
            lines += [f"- `{label}{clean(inspect.signature(fn))}`  ", f"  {doc}"]
        lines.append("")
    base = set(dir(anywidget.AnyWidget))
    missing = [n for n in dir(Map) if not n.startswith("_") and n not in base and n not in listed
               and callable(getattr(Map, n)) and not isinstance(getattr(Map, n), type)]
    if missing:
        sys.exit(f"public Map methods not placed in a group: {missing}")
    lines += ["## Synced traits", "",
              "Read them, observe them with `m.observe(fn, names=...)`, and assign the writable ones.",
              "",
              "- Viewport: `center` ([lat, lon]), `zoom`, `height`, `crs`",
              "- Clicks: `click_seq` (bumps every click), `clicked_layer_id`, `selected_index`, "
              "`clicked_latlng`",
              "- Drawing: `drawings` (GeoJSON features), `draw_seq`",
              "- Time: `time_current` (epoch ms)",
              "- Toggles: `show_legend`, `show_scale`, `show_logo`, `show_draw`, "
              "`show_click_coordinates`",
              "- `auto_sync` (default True; set False and call `m.sync()` to push manually)",
              "", "## Module functions", ""]
    for name in FUNCTIONS:
        fn = getattr(swiftmap, name)
        lines += [f"- `swiftmap.{name}{clean(inspect.signature(fn))}`  ", f"  {first_line(fn.__doc__)}"]
    lines += ["", "Hosts: `swiftmap.shiny.map_effect(source, *, event=None, batch=True, "
              "ignore_none=True, ignore_init=False)`, `swiftmap.shiny.resolve_map(source)`, "
              "`swiftmap.streamlit.st_swiftmap(m, key=None, height=None)`.", ""]
    return "\n".join(lines)


if __name__ == "__main__":
    text = render()
    if "--check" in sys.argv:
        if OUT.read_text(encoding="utf-8") != text:
            sys.exit(f"{OUT} is stale: run python scripts/generate_skill_api.py")
        print("api.md is current")
    else:
        OUT.write_text(text, encoding="utf-8")
        print(f"wrote {OUT}")
