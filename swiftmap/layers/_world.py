"""
Where the world is cut open: `Map(wrap_lon=...)` and `Map(no_wrap=True)`.

src/world.js explains the rules and draws by them. Python's half: points move into the
map's own longitudes as they are added; lines, polygons and circles keep their stated
vertices and carry `wrap_lon`; and every layer's bounds say where it is drawn. A map
with neither option goes through none of this.
"""
import math
from typing import Any, Collection, Dict, List, Optional, Sequence

import numpy as np

from .._warnings import warn


def normalize_wrap_lon(value: Any, method: str = "Map", fallback: float = 180.0) -> float:
    """Any longitude as the equivalent one in (-180, 180]."""
    try:
        lon = float(fallback if value is None else value)
        if not math.isfinite(lon):
            raise ValueError
    except (TypeError, ValueError):
        warn(f"{method}: wrap_lon must be a longitude in degrees (180 is the dateline, 0 "
             f"the prime meridian) -- got {value!r}. Using {fallback:g}.")
        return fallback
    return lon - 360.0 * math.ceil((lon - 180.0) / 360.0) + 0.0


def world_west(wrap_lon: float) -> float:
    """The world's western edge; it spans [west, west + 360]."""
    return wrap_lon - 360.0 if wrap_lon > 0 else wrap_lon


def world_fields(self) -> Dict[str, Any]:
    """The `wrap_lon` a line, polygon or circle carries; {} on an ordinary map."""
    return {"wrap_lon": self.wrap_lon} if self.no_wrap or self.wrap_lon != 180 else {}


def layer_world_fields(self, wrap_lon: Any, method: str) -> Dict[str, Any]:
    """
    `world_fields` for a line or polygon layer given a `wrap_lon` of its own. The layer's
    wins, with a warning when the two differ: it is cut at a longitude where the map is
    not, so it can lie apart from what the map placed.
    """
    fields = world_fields(self)
    if wrap_lon is None:
        return fields
    own = normalize_wrap_lon(wrap_lon, method, self.wrap_lon)
    if own == self.wrap_lon:
        return fields
    hidden = (" The map has no_wrap, so whatever falls outside its one world is hidden."
              if self.no_wrap else "")
    warn(f"{method}: this layer wraps at {own:g} and the map at {self.wrap_lon:g}. The "
         f"layer keeps its own, so it may not line up with the map's points.{hidden}")
    return {"wrap_lon": own}


def drop_world_options(kwargs: Dict[str, Any], method: str,
                       own: Collection[str] = ()) -> None:
    """Warns about, and removes, world options a method does not take (`own` it does)."""
    given = [k for k in ("wrap_lon", "no_wrap")
             if k not in own and kwargs.pop(k, None) is not None]
    if given:
        warn(f"{method} does not take {' or '.join(given)}: pass it to Map(). Ignored."
             + (" Lines and polygons take a wrap_lon of their own when they are added."
                if "wrap_lon" in given else ""))


def into_world(self, lons: Any) -> Any:
    """Longitudes as this map shows them: an array for an array, a float for a number."""
    if not world_fields(self):
        return lons
    return shift_into(lons, world_west(self.wrap_lon))


def shift_into(lons: Any, west: float) -> Any:
    arr = np.asarray(lons, dtype=np.float64)
    out = np.where((arr < west) | (arr > west + 360),
                   arr - 360 * np.floor((arr - west) / 360), arr)
    return out if arr.ndim else float(out)


def box_into_world(self, box: List[List[float]]) -> List[List[float]]:
    """A box moved east or west, whole, so that it starts inside this map's world."""
    if not world_fields(self):
        return box
    (south, w), (north, e) = box
    s = float(run_shift(np.array([w]), np.array([e]), world_west(self.wrap_lon))[0])
    return [[south, w + s], [north, e + s]]


def run_shift(lo: np.ndarray, hi: np.ndarray, west: float) -> np.ndarray:
    """The shift that starts each shape spanning [lo, hi] inside the world."""
    return np.where((lo >= west) & (hi <= west + 360), 0.0,
                    0.0 - 360 * np.floor((lo - west) / 360))


def short_way(lons: np.ndarray, run: np.ndarray, starts: np.ndarray) -> np.ndarray:
    """
    Per vertex, the shift that makes every leg of its run go the short way. `run` is each
    vertex's run and `starts` the first vertex of each run.
    """
    leg = np.flatnonzero(run[1:] == run[:-1])      # leg k joins vertex k and k + 1
    shift = np.zeros(len(lons))
    delta = lons[leg + 1] - lons[leg]
    turn = (np.abs(delta) > 180) & (np.abs(delta) < 360)
    shift[leg + 1] = np.where(turn, -360.0 * np.sign(delta), 0.0)
    shift = np.cumsum(shift)
    return shift - shift[starts][run]


def area_bounds(wrap_lon: float, coords: np.ndarray, tables: Sequence[Any],
                counts: Sequence[int]) -> Optional[List[List[float]]]:
    """
    The box polygons fill on a map that wraps at `wrap_lon`, from their outer rings.
    `tables` is each feature's ring table (None for one plain ring), `counts` its vertices.
    """
    lengths, outer = [], []
    for table, count in zip(tables, counts):
        for part in (table or [[int(count)]]):
            lengths.extend(part)
            outer.extend([True] + [False] * (len(part) - 1))
    lengths = np.asarray(lengths, dtype=np.int64)
    keep = lengths > 0
    lengths, outer = lengths[keep], np.asarray(outer, dtype=bool)[keep]
    if not outer.any():
        return None
    starts = np.concatenate([[0], np.cumsum(lengths)[:-1]])
    lats, lons = coords[:, 0], coords[:, 1]
    if wrap_lon != 180:
        lons = lons + short_way(lons, np.repeat(np.arange(len(lengths)), lengths), starts)
    lo = np.minimum.reduceat(lons, starts)[outer]
    hi = np.maximum.reduceat(lons, starts)[outer]
    s = run_shift(lo, hi, world_west(wrap_lon))
    return [[float(np.minimum.reduceat(lats, starts)[outer].min()), float((lo + s).min())],
            [float(np.maximum.reduceat(lats, starts)[outer].max()), float((hi + s).max())]]
