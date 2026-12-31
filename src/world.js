// Where the world is cut open: the longitude the map wraps at, and what follows.
//
// Map(wrap_lon=180) is the ordinary map, running -180 to 180 with its edge on the
// dateline. wrap_lon=0 puts the edge on the prime meridian, so the map runs 0 to 360
// with the Pacific whole in the middle; any longitude will do. Map(no_wrap=True) draws
// that one world and nothing beside it. A line or polygon layer may carry a wrap_lon
// other than its map's: it is then placed in the world cut there.
//
// Points move into the world as they are added (their buffers hold the map's own
// longitudes), and lines, polygons and circles keep their stated vertices and carry
// `wrap_lon`, from which the renderer places each one, drawing a shape that lies over
// the edge once at either side. A map with neither option records nothing and behaves
// as it always has. Python's half is swiftmap/layers/_world.py; the authoring goldens
// hold the two together.

// Any longitude as the equivalent one in (-180, 180].
export function normalizeWrapLon(value, fallback = 180) {
    const lon = typeof value === "string" && !value.trim() ? NaN : Number(value ?? fallback);
    if (!Number.isFinite(lon)) {
        console.warn(`swiftmap: wrap_lon must be a longitude in degrees (180 is the `
            + `dateline, 0 the prime meridian) -- got ${JSON.stringify(value)}. Using ${fallback}.`);
        return fallback;
    }
    const turned = lon - 360 * Math.ceil((lon - 180) / 360);
    return turned === 0 ? 0 : turned;       // never -0
}

// The world's western edge. It spans [west, west + 360], chosen so that its middle is
// itself an ordinary longitude: -180 for the dateline, 0 for the prime meridian.
export function worldWest(wrapLon) {
    return wrapLon > 0 ? wrapLon - 360 : wrapLon;
}

// A longitude as the map shows it. Both edges are in the world, and stay as stated.
export function intoWorld(lon, west) {
    return lon < west || lon > west + 360
        ? lon - 360 * Math.floor((lon - west) / 360) : lon;
}

// How far a leg's far end moves, in degrees, for the leg to run the short way. A gap
// of exactly 180 has no short way, and one of 360 or more already states a trip
// round the world (a parallel from -180 to 180): both stay as written.
export function legShift(lonA, lonB) {
    const delta = lonB - lonA;
    const size = Math.abs(delta);
    return size > 180 && size < 360 ? (delta > 0 ? -360 : 360) : 0;
}

// The shift that starts a shape spanning [min, max] inside the world. Its far end may
// still pass the eastern edge.
export function worldShift(min, max, west) {
    return min >= west && max <= west + 360 ? 0 : 0 - 360 * Math.floor((min - west) / 360);
}

// Every shift at which a shape spanning [min, max] shows in the world.
export function worldShifts(min, max, west) {
    const out = [];
    let shift = worldShift(min, max, west);
    do {
        out.push(shift);
        shift -= 360;
    } while (max + shift > west);
    return out;
}

// A ring's longitudes as one continuous run. On the ordinary map a polygon means the
// numbers it states -- a box from -170 to 170 is a wide one. A map cut elsewhere has no
// such reading (that box runs over its middle), so there each edge goes the short way.
function continuousLons(lons, wrapLon) {
    if (wrapLon === 180) return lons;
    let shift = 0;
    return lons.map((lon, i) => lon + (shift += i ? legShift(lons[i - 1], lon) : 0));
}

const spanOf = (lons) => {
    let min = Infinity, max = -Infinity;
    for (const v of lons) {
        if (v < min) min = v;
        if (v > max) max = v;
    }
    return [min, max];
};

// Polygon parts ([[outer, ...holes], ...] of [lon, lat] rings) as the map draws them:
// a part over the edge appears once at either side.
export function placeParts(parts, wrapLon) {
    const west = worldWest(wrapLon);
    const out = [];
    for (const rings of parts) {
        const runs = rings.map(ring => continuousLons(ring.map(p => p[0]), wrapLon));
        const [min, max] = spanOf(runs[0]);
        // Holes were made continuous on their own; bring each to its outer ring.
        for (let r = 1; r < runs.length; r++) {
            const [lo, hi] = spanOf(runs[r]);
            if (lo < min || hi > max) {
                const s = -360 * Math.floor((lo - min) / 360);
                runs[r] = runs[r].map(v => v + s);
            }
        }
        for (const s of worldShifts(min, max, west)) {
            out.push(rings.map((ring, r) => ring.map((p, i) => [runs[r][i] + s, p[1]])));
        }
    }
    return out;
}

// The box polygons fill, from their outer rings of [lat, lon]. Like a line's, it starts
// inside the world and may end past the eastern edge.
export function outerBounds(rings, wrapLon) {
    const west = worldWest(wrapLon);
    let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
    for (const ring of rings) {
        if (!ring.length) continue;
        const [min, max] = spanOf(continuousLons(ring.map(p => p[1]), wrapLon));
        const s = worldShift(min, max, west);
        minLon = Math.min(minLon, min + s);
        maxLon = Math.max(maxLon, max + s);
        for (const p of ring) {
            if (p[0] < minLat) minLat = p[0];
            if (p[0] > maxLat) maxLat = p[0];
        }
    }
    return minLat === Infinity ? null : [[minLat, minLon], [maxLat, maxLon]];
}

// The outer rings of one polygon's flat [lat, lon] run, by its ring table.
export function outerRings(pairs, table) {
    if (!table) return [pairs];
    const out = [];
    let at = 0;
    for (const lens of table) {
        out.push(pairs.slice(at, at + lens[0]));
        for (const n of lens) at += n;
    }
    return out;
}

// A box moved east or west, whole, so that it starts inside the world.
export function boxIntoWorld([[south, w], [north, e]], west) {
    const s = worldShift(w, e, west);
    return [[south, w + s], [north, e + s]];
}

// Bounds to fit, as this map can show them: moved to the world it draws, and the whole
// world when they lie over the edge of a map that ends there.
export function fitIntoWorld(bounds, west, noWrap) {
    const [[south, w0], [north, e0]] = bounds;
    const whole = [[south, west], [north, west + 360]];
    let w = Number(w0), e = Number(e0);
    if (!(e - w < 360)) return whole;
    if (w < west || w >= west + 360) {
        if (e - w > 180) return whole;
        // Lying over the edge, it is already beside this world: a layer that wraps
        // elsewhere may be drawn there and nowhere else.
        const s = w < west && e > west ? 0 : worldShift(w, e, west);
        w += s;
        e += s;
    }
    return noWrap && (w < west || e > west + 360) ? whole : [[south, w], [north, e]];
}

// Hides what a map of one world draws beyond its edges: the rest of a tile the edge
// cuts through, and the far end of a line or polygon that lies over it (its other end
// is drawn at the other side). Done to the panes, so the shapes keep their vertices and
// everything counted from them.
//
// Leaflet zooms by sliding the panes' contents on a CSS transition, and the clip has to
// keep its pace. A transition of its own does not: Chromium computes one on these
// zero-sized panes and never paints it. So the edges are moved here, frame by frame.
const ZOOM_MS = 250;

// Leaflet's zoom timing, cubic-bezier(0, 0, 0.25, 1), at `x` of the way through.
export function zoomEase(x) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 20; i++) {
        const t = (lo + hi) / 2;
        if (0.75 * t * t + 0.25 * t * t * t < x) lo = t; else hi = t;
    }
    return 3 * lo * lo - 2 * lo * lo * lo;
}

export function clipToWorld(map, west, paneNames) {
    const panes = paneNames.map(name => map.getPane(name));
    const edges = [[0, west], [0, west + 360]];
    const far = 1e6;
    let shown = null;
    let flight = 0;
    const clip = ([left, right]) => {
        shown = [left, right];
        const path = `polygon(${left}px ${-far}px, ${right}px ${-far}px, `
            + `${right}px ${far}px, ${left}px ${far}px)`;
        for (const pane of panes) pane.style.clipPath = path;
    };
    const place = () => {
        if (map._animatingZoom) return;
        flight++;
        clip(edges.map(p => map.latLngToLayerPoint(p).x));
    };
    map.on("viewreset zoom zoomend moveend", place);
    map.on("zoomanim", (e) => {
        const from = shown;
        const to = edges.map(p => map._latLngToNewLayerPoint(p, e.zoom, e.center).x);
        const mine = ++flight;
        let start = null;
        const step = (now) => {
            if (mine !== flight) return;
            start = start ?? now;
            const x = Math.min(1, (now - start) / ZOOM_MS);
            const k = zoomEase(x);
            clip(from.map((v, i) => v + (to[i] - v) * k));
            if (x < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    });
    map.whenReady(place);
}
