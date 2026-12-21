# Deploying swiftmap on your own network

swiftmap's code is network-agnostic; its *tile facts* are not. Which basemaps
exist, what they're called, which WMS services answer, and what a bare `Map()`
shows are different on every network — so all of it lives in one module,
[`swiftmap/basemap_registry.py`](swiftmap/basemap_registry.py), as plain
dictionaries. Resolution logic reads that module's **current** attributes on
every lookup (and `Map()` reads the defaults at construction), so there are two
ways to make swiftmap native to a network, and neither touches anything else.

This document describes shapes and hooks only. The actual values for a given
network — hostnames, service lists, catalogues — live on that network, not in
this repository.

## Route 1: override at startup (no fork)

Because every lookup reads live, an application can extend or replace the
registry when it boots. Do it before building maps; everything created
afterwards sees the new facts.

```python
from swiftmap import basemap_registry

# Add WMS services callable by name (extend in place, or reassign wholesale):
basemap_registry.WMS_PROVIDERS["mynet"] = {
    "Ops Imagery": {
        "url": "https://<endpoint>/wms", "layers": "0",
        "name": "Ops Imagery", "attribution": "…", "aliases": ["ops"],
    },
}

# Swap the XYZ catalogue for the network's own (see "The catalogue" below):
basemap_registry.SERVICES = basemap_registry.build_services("providers.json")

# Decide what a bare Map() shows, per CRS:
basemap_registry.DEFAULT_BASEMAPS = {
    "EPSG:3857": [("Ops Imagery", True)],
}
```

This is the recommended route: it survives swiftmap upgrades untouched, and it
composes — a shared internal module can apply the overrides for every app on
the network with one import.

## Route 2: ship a network copy of the file

For a network that distributes its own wheel (`npm run wheel` builds one),
replace `basemap_registry.py` itself in the internal distribution — or patch it
in place, if the receiving side already rewrites files on ingest. The module is
deliberately self-contained: no other file in the package holds tile data, and
`swiftmap/layers/basemap.py` is pure resolution logic over it.

## Re-packaging or vendoring swiftmap

A network that rebuilds swiftmap into its own wheel, including under another
package name (`swiftmap_vendor`, say, with a thin `swiftmap` package on top that
re-exports it), has to carry swiftmap's built files along with its `.py` files:

| Directory | What breaks without it |
| --- | --- |
| `static/` | The widget and `to_html()`: `widget.js` is the whole renderer. |
| `streamlit/frontend/` | `st_swiftmap` renders blank and warns that the frontend is missing. |
| `streamlit/bridge/` | `st_swiftmap_html` has no listener page, so the export's clicks and drawings never reach Python. |
| `skills/` | `python -m swiftmap.skills install`. |

They are package data, not Python, so setuptools leaves them out unless the
re-packaging's own `pyproject.toml` lists them. Under the vendored name:

```toml
[tool.setuptools.package-data]
swiftmap_vendor = ["static/*", "streamlit/frontend/*", "streamlit/bridge/*", "skills/**/*"]
```

Then check the installed result, not the tree you built from:

```bash
pip install dist/<your-wheel>.whl
python -m swiftmap_vendor.verify
```

`verify` checks whichever copy runs it, so it works under any package name. It
exits 1 when a file is missing and prints the `package-data` block for that name.
Run it in the network's CI after the wheel builds.

A copy that lost `static/` can't be imported at all, so `python -m` can't reach
`verify` either. Its import error names the file instead; run it by path, which
needs only the standard library:

```bash
python /path/to/site-packages/swiftmap_vendor/verify.py
```

When a swiftmap release adds a shipped directory, `verify`'s list and the table
above gain it in the same release, so re-run `verify` after each upgrade.

Tile facts (default basemaps, provider URLs, WMS services) don't need a copy:
Route 1 above changes them from a small module of the network's own, and the
stock wheel ships unchanged.

## What the registry holds

| Attribute | What it is |
| --- | --- |
| `BASEMAPS` | Hand-defined XYZ presets the catalogue cannot supply. Entry keys: `url` (a `{z}/{x}/{y}` template), `attribution`, `max_zoom`, `max_native_zoom`. The public repo keeps exactly one: an EPSG:4326-tiled imagery layer, because every catalogue template is web-mercator. |
| `ALIASES` | Friendly spellings forwarded into the catalogue, names only (`"Dark Matter" → "CartoDB.DarkMatter"`). For forms the catalogue's own tolerant lookup would miss. |
| `WMS_PROVIDERS` | WMS services callable by name: `category → name → entry`, mirroring StructMap's `WmsProviders` structure so an existing registry pastes straight in. Entry keys: `url` (the endpoint, no template), `layers`, `name`, `attribution`, `aliases`; optional `format`, `version`, `transparent`, `styles`, `max_zoom`. The name/alias index is rebuilt per lookup, case-insensitively. |
| `SERVICES` | The XYZ catalogue behind bare provider names. See below. |
| `DEFAULT_BASEMAPS` | What a bare `Map()` adds, per CRS: `(name, initially_visible)` pairs resolved through `add_basemap`, so any name form above works here — including WMS entries, for a network where WMS is the primary source. A CRS with no row falls back to the `EPSG:3857` row. |

## The catalogue

`SERVICES` is an `xyzservices.Bunch`. The public build uses the bundled
catalogue (~880 providers); a network with its own builds one instead:

```python
SERVICES = build_services("providers.json")   # or a nested dict
```

`build_services` accepts a nested dict — or the path to a JSON file of the same
shape — where anything with a `"url"` is a provider and anything else nests
(categories). Providers need at least `url` and `attribution`; the result
answers `query_name`, tolerant lookup, and token warnings exactly like the
bundled catalogue, because it *is* the same machinery.

## Verifying a deployment

`Map().list_basemaps()` lists every name `add_basemap` will accept on this
install — presets, WMS registry, and catalogue together — and
`list_basemaps("imagery")` filters. An unknown name warns and adds nothing;
there is no silent fallback, so a misconfigured registry announces itself
instead of quietly serving OpenStreetMap.

## The other network-specific fact: view-time JavaScript

There isn't one. Leaflet, glify, and Leaflet-Geoman ride inside the bundle
that ships in the wheel — the widget, the Streamlit component, and every
static export carry them — so viewing a map fetches no JavaScript from
anywhere. The only network traffic a map generates is tiles and WMS, and
that goes wherever the registry points it, which is the point of this file.
