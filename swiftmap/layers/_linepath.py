"""
Curved lines, dateline crossings, and the box they fill.

The renderer draws a line's path from its stated vertices (src/linepath.js, where the
rules are explained): a leg may be curved, and a leg whose longitudes are more than 180
degrees apart runs the short way, over the dateline. Python resolves the options here,
and needs the geometry itself for one thing -- bounds -- which must frame what is drawn.
"""
import math
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from .._warnings import warn
from ..parsers.sources._tabular import iter_row_dicts
from ._world import run_shift, short_way, world_west

DEFAULT_BEND = 0.2
_MAX_LAT = 89.5
_SAMPLES = 64


# --- options ---------------------------------------------------------------------------
def resolve_curve(curve: Any, bend: Any, method: str) -> Dict[str, Any]:
    """`curve=` / `bend=` as the config fields the renderer reads; {} for a straight line."""
    if bend is not None:
        try:
            bend = float(bend)
            if not math.isfinite(bend):
                raise ValueError
        except (TypeError, ValueError):
            warn(f"{method}: bend must be a number, the arc's height as a fraction of its "
                 f"length (0.2) -- got {bend!r}. Using {DEFAULT_BEND}.")
            bend = DEFAULT_BEND
    if curve is None:
        curve = "bow" if bend is not None else None
    if not curve:
        return {}
    if curve not in ("great_circle", "bow"):
        if curve is not True:
            warn(f"{method}: curve must be 'great_circle' or 'bow' -- got {curve!r}. "
                 f"Drawing great circles.")
        curve = "great_circle"
    if curve == "bow":
        return {"curve": "bow", "bend": DEFAULT_BEND if bend is None else bend}
    if bend is not None:
        warn(f"{method}: bend applies to curve='bow' only; a great circle's shape is "
             f"fixed by its ends. Ignored.")
    return {"curve": "great_circle"}


# --- origin / destination tables -------------------------------------------------------
ENDPOINT_KEYS = ("from_lat_col", "from_lon_col", "to_lat_col", "to_lon_col")
_END_NAMES = (("from", "to"), ("start", "end"), ("origin", "destination"),
              ("origin", "dest"), ("orig", "dest"), ("source", "target"),
              ("source", "dest"), ("src", "dst"))
_LAT = ("lat", "latitude")
_LON = ("lon", "lng", "long", "longitude")


def _plain(name: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(name).lower())


def guess_endpoint_columns(columns: Sequence[Any]) -> Optional[List[Any]]:
    """[from lat, from lon, to lat, to lon] among the columns, or None."""
    by_name = {_plain(c): c for c in columns}

    def find(end, axis):
        for a in axis:
            hit = by_name.get(end + a, by_name.get(a + end))
            if hit is not None:
                return hit
        return None

    for start, stop in _END_NAMES:
        found = [find(start, _LAT), find(start, _LON), find(stop, _LAT), find(stop, _LON)]
        if all(c is not None for c in found):
            return found
    return None


def _rows_of(data: Any) -> Optional[Tuple[List[Any], List[Dict[Any, Any]]]]:
    """(columns, row dicts) of a table in any of its shapes, or None for anything else."""
    if isinstance(data, dict) and "type" not in data:
        cols = {k: list(v) for k, v in data.items()
                if isinstance(v, (list, tuple, np.ndarray))}
        n = min((len(v) for v in cols.values()), default=0)
        return list(cols), [{k: v[i] for k, v in cols.items()} for i in range(n)]
    if isinstance(data, (list, tuple)) and data and all(isinstance(r, dict) for r in data):
        if "type" in data[0] and ("geometry" in data[0] or "coordinates" in data[0]):
            return None
        return list(dict.fromkeys(k for r in data for k in r)), list(data)
    if hasattr(data, "columns") and (hasattr(data, "iter_rows") or hasattr(data, "itertuples")):
        return list(data.columns), list(iter_row_dicts(data))
    return None


def endpoint_lines(data: Any, columns: Dict[str, Any], guess: bool, method: str):
    """
    One two-vertex line per row of an origin/destination table: (lines, props), or None
    when the data is not one and the ordinary line parsers should read it.

    `columns` are the caller's *_col options. Without them the usual names are
    recognised (from_lat, origin_lon, lat_dest, ...) when `guess` is set, which only a
    curved layer does -- a plain add_line keeps reading a table exactly as it always has.
    """
    named = [columns.get(k) for k in ENDPOINT_KEYS]
    if not any(named) and not guess:
        return None
    table = _rows_of(data)
    if table is None:
        if any(named):
            warn(f"{method}: {', '.join(ENDPOINT_KEYS)} name columns of a table, and the "
                 f"data is a {type(data).__name__}. Ignored.")
        return None
    names, rows = table
    guessed = guess_endpoint_columns(names)
    if any(named):
        cols = [n if n else (guessed[i] if guessed else None) for i, n in enumerate(named)]
        absent = [k if c is None else repr(c) for k, c in zip(ENDPOINT_KEYS, cols)
                  if c is None or c not in names]
        if absent:
            warn(f"{method}: an origin/destination table needs all four of "
                 f"{', '.join(ENDPOINT_KEYS)}; not found: {', '.join(absent)}. "
                 f"The table has {', '.join(map(repr, names))}.")
            return [], {}
    elif guessed:
        cols = guessed
    else:
        return None

    lines, kept = [], []
    for row in rows:
        try:
            values = [float(row.get(c)) for c in cols]
        except (TypeError, ValueError):
            continue
        if all(math.isfinite(v) for v in values):
            lines.append([values[:2], values[2:]])
            kept.append(row)
    if len(kept) < len(rows):
        warn(f"{method}: skipped {len(rows) - len(kept)} of {len(rows)} rows with a "
             f"missing or unreadable coordinate.")
    props = {c: [r.get(c) for r in kept] for c in names if c not in cols}
    return lines, props


# --- bounds ----------------------------------------------------------------------------
def _round6(v: np.ndarray) -> np.ndarray:
    return np.floor(v * 1e6 + 0.5) / 1e6


def _merc_y(lat: np.ndarray) -> np.ndarray:
    return np.log(np.tan(np.pi / 4 + np.radians(np.clip(lat, -_MAX_LAT, _MAX_LAT)) / 2))


def _curve_samples(config: Any, a: np.ndarray, b: np.ndarray):
    """(lats, lons) sampled along legs a[k] -> b[k], ends excluded: legCurve in linepath.js."""
    t = (np.arange(1, _SAMPLES) / _SAMPLES)[None, :]
    if config.get("curve") == "great_circle":
        p1, p2 = np.radians(a[:, 0]), np.radians(b[:, 0])
        dl = np.radians(b[:, 1] - a[:, 1])
        c1, s1, c2, s2 = np.cos(p1), np.sin(p1), np.cos(p2), np.sin(p2)
        bx, by = c2 * np.cos(dl), c2 * np.sin(dl)
        cross = np.sqrt((s1 * by) ** 2 + (s1 * bx - c1 * s2) ** 2 + (c1 * by) ** 2)
        d = np.arctan2(cross, c1 * bx + s1 * s2)
        ok = (d >= 1e-9) & (d <= np.pi - 1e-6) & (np.abs(b[:, 1] - a[:, 1]) < 360)
        if not ok.any():
            return None
        d, c1, s1, s2, bx, by, lon0 = (v[ok][:, None]
                                       for v in (d, c1, s1, s2, bx, by, a[:, 1]))
        k1, k2 = np.sin((1 - t) * d) / np.sin(d), np.sin(t * d) / np.sin(d)
        x, y, z = k1 * c1 + k2 * bx, k2 * by, k1 * s1 + k2 * s2
        lats = np.degrees(np.arctan2(z, np.hypot(x, y)))
        lons = lon0 + np.degrees(np.arctan2(y, x))
        return np.clip(lats, -_MAX_LAT, _MAX_LAT), lons
    bend = config.get("bend")
    bend = DEFAULT_BEND if bend is None else bend
    x0, y0 = np.radians(a[:, 1]), _merc_y(a[:, 0])
    x1, y1 = np.radians(b[:, 1]), _merc_y(b[:, 0])
    ok = ((x1 != x0) | (y1 != y0)) & bool(bend)
    if not ok.any():
        return None
    x0, y0, x1, y1 = (v[ok][:, None] for v in (x0, y0, x1, y1))
    cx = (x0 + x1) / 2 - 2 * bend * (y1 - y0)
    cy = (y0 + y1) / 2 + 2 * bend * (x1 - x0)
    u = 1 - t
    x = u * u * x0 + 2 * u * t * cx + t * t * x1
    y = u * u * y0 + 2 * u * t * cy + t * t * y1
    lats = np.degrees(np.arctan(np.sinh(y)))
    return np.clip(lats, -_MAX_LAT, _MAX_LAT), np.degrees(x)


def line_bounds(config: Any, coords: np.ndarray,
                lengths: Sequence[int]) -> Optional[List[List[float]]]:
    """
    The box a line layer's DRAWN path fills. `coords` is (n, 2) stated [lat, lon],
    `lengths` the vertex count of each disjoint run in it.

    A path over the dateline takes its eastward copy, so its box may pass 180: Tokyo to
    Los Angeles is [139, 242], and a fit frames the Pacific rather than the world. A
    layer with `wrap_lon` starts each path inside its map's world instead (_world.py).
    """
    coords = np.asarray(coords, dtype=np.float64).reshape(-1, 2)
    if not len(coords):
        return None
    lats, lons = coords[:, 0], coords[:, 1]
    curve = config.get("curve")
    lo_lat, hi_lat, lo_lon, hi_lon = lats.min(), lats.max(), lons.min(), lons.max()
    crosses = hi_lon - lo_lon > 180
    wrap_lon = config.get("wrap_lon")
    if crosses or curve or wrap_lon is not None:
        lengths = np.asarray([n for n in lengths if n > 0], dtype=np.int64)
        starts = np.concatenate([[0], np.cumsum(lengths)[:-1]])
        run = np.repeat(np.arange(len(lengths)), lengths)
        leg = np.flatnonzero(run[1:] == run[:-1])      # leg k joins vertex k and k + 1
        shift = np.zeros(len(coords))
        if crosses:
            shift = short_way(lons, run, starts)
            shift -= np.minimum.reduceat(shift, starts)[run]
        if wrap_lon is not None:
            placed = lons + shift
            shift += run_shift(np.minimum.reduceat(placed, starts),
                               np.maximum.reduceat(placed, starts),
                               world_west(wrap_lon))[run]
        path = np.column_stack((lats, lons + shift))
        lo_lon, hi_lon = path[:, 1].min(), path[:, 1].max()
        sampled = _curve_samples(config, path[leg], path[leg + 1]) if curve and len(leg) else None
        if sampled is not None:
            c_lats, c_lons = _round6(sampled[0]), _round6(sampled[1])
            lo_lat, hi_lat = min(lo_lat, c_lats.min()), max(hi_lat, c_lats.max())
            lo_lon, hi_lon = min(lo_lon, c_lons.min()), max(hi_lon, c_lons.max())
    return [[float(lo_lat), float(lo_lon)], [float(hi_lat), float(hi_lon)]]
