// The path a line is DRAWN along, from the vertices it is stated with.
//
// Two things separate them. A leg may be curved (`curve`: a great circle, or a bow
// for flow maps), and a leg may cross the dateline: from 139 to -118 the short way
// is east over 180, while joining the two numbers draws a line the long way round
// the world. Both are resolved here, at draw time, so a layer's buffer keeps the
// vertices its author gave -- per-vertex times, properties, clicks and data updates
// all still speak about those -- and a curved layer costs two points on the wire,
// not sixty.
//
// A path over the dateline continues past +-180 rather than being cut there, and is
// drawn once per world copy it needs so that EVERY vertex also appears at the
// longitude it was stated at: Tokyo -> Los Angeles draws 139 -> 242 and
// -221 -> -118. Both ends meet their markers, and panned to the dateline the line is
// whole, where a cut one would stop at the edge.
//
// Python needs the same geometry for one thing, a layer's bounds
// (swiftmap/layers/_linepath.py); the authoring goldens hold the two together.

const RAD = Math.PI / 180;
const BOW_SEGMENTS = 48;
const BOUNDS_SAMPLES = 64;
export const DEFAULT_BEND = 0.2;
// Past this web mercator runs to infinity; a great circle over a pole stays finite.
const MAX_DRAWN_LAT = 89.5;

// A vector layer's coordinates: the binary buffer under its id when Python built it
// (the layers JSON then carries no coordinates at all), or inline `locations` for
// hand-built configs and fixtures. Materialised only on rebuild, which vector buckets
// on the GPU path rarely do.
export function vectorCoords(layer, coordinateBuffers) {
    if (layer.locations) return layer.locations;
    // A packed layer's feature view holds its own slice of the layer's buffer; the
    // buffer under its id is every feature's (src/packed.js).
    let flat = layer.__coords;
    if (!flat) {
        const raw = coordinateBuffers[layer.id];
        if (!raw) return null;
        flat = new Float64Array(raw.buffer || raw, raw.byteOffset || 0,
            (raw.byteLength || raw.length) / 8);
    }
    const out = new Array(flat.length / 2);
    for (let i = 0; i < out.length; i++) {
        out[i] = [flat[i * 2], flat[i * 2 + 1]];
    }
    return out;
}

// How far a leg's far end moves, in degrees, for the leg to run the short way. A gap
// of exactly 180 has no short way, and one of 360 or more already states a trip
// round the world (a parallel from -180 to 180): both stay as written.
export function legShift(lonA, lonB) {
    const delta = lonB - lonA;
    const size = Math.abs(delta);
    return size > 180 && size < 360 ? (delta > 0 ? -360 : 360) : 0;
}

function shiftFor(layer, lonA, lonB) {
    // A great circle IS the short way; there is no long one to opt back into.
    if (layer.wrap_dateline === false && layer.curve !== "great_circle") return 0;
    return legShift(lonA, lonB);
}

const mercY = (lat) => Math.log(Math.tan(Math.PI / 4
    + Math.max(-MAX_DRAWN_LAT, Math.min(MAX_DRAWN_LAT, lat)) * RAD / 2));
const mercLat = (y) => Math.atan(Math.sinh(y)) / RAD;

// A leg as a function of t in [0, 1] -> [lat, lon], or null for a straight one. `b`
// is already shifted to the short way.
export function legCurve(layer, a, b) {
    if (layer.curve === "great_circle") {
        const p1 = a[0] * RAD, p2 = b[0] * RAD, dl = (b[1] - a[1]) * RAD;
        const c1 = Math.cos(p1), s1 = Math.sin(p1), c2 = Math.cos(p2), s2 = Math.sin(p2);
        const bx = c2 * Math.cos(dl), by = c2 * Math.sin(dl);
        const dot = c1 * bx + s1 * s2;
        const cross = Math.hypot(s1 * by, s1 * bx - c1 * s2, c1 * by);
        const d = Math.atan2(cross, dot);
        // Coincident ends have no direction, antipodal ones have every direction.
        if (d < 1e-9 || d > Math.PI - 1e-6 || Math.abs(b[1] - a[1]) >= 360) return null;
        const at = (t) => {
            const k1 = Math.sin((1 - t) * d) / Math.sin(d), k2 = Math.sin(t * d) / Math.sin(d);
            const x = k1 * c1 + k2 * bx, y = k2 * by, z = k1 * s1 + k2 * s2;
            const lat = Math.atan2(z, Math.hypot(x, y)) / RAD;
            return [Math.max(-MAX_DRAWN_LAT, Math.min(MAX_DRAWN_LAT, lat)),
                    a[1] + Math.atan2(y, x) / RAD];
        };
        return { at, segments: Math.max(8, Math.ceil(d / RAD)) };
    }
    if (layer.curve === "bow") {
        // A quadratic whose peak stands `bend` of the leg's length off its middle, to
        // the left of travel -- so A -> B and B -> A are two arcs, not one. Built in
        // the mercator plane, where it is symmetric on screen.
        const bend = layer.bend ?? DEFAULT_BEND;
        const x0 = a[1] * RAD, y0 = mercY(a[0]), x1 = b[1] * RAD, y1 = mercY(b[0]);
        const dx = x1 - x0, dy = y1 - y0;
        if (!bend || (dx === 0 && dy === 0)) return null;
        const cx = (x0 + x1) / 2 - 2 * bend * dy, cy = (y0 + y1) / 2 + 2 * bend * dx;
        const at = (t) => {
            const u = 1 - t;
            const x = u * u * x0 + 2 * u * t * cx + t * t * x1;
            const y = u * u * y0 + 2 * u * t * cy + t * t * y1;
            return [Math.max(-MAX_DRAWN_LAT, Math.min(MAX_DRAWN_LAT, mercLat(y))), x / RAD];
        };
        return { at, segments: BOW_SEGMENTS };
    }
    return null;
}

// The stated vertices, cut at the layer's part boundaries. A multi-part line --
// MULTILINESTRING, MultiLineString -- is ONE layer drawn as disjoint runs; nothing may
// ever draw a segment from one part's last vertex to the next part's first.
function statedParts(layer, coordinateBuffers) {
    const locs = vectorCoords(layer, coordinateBuffers) || [];
    const lengths = Array.isArray(layer.parts) && layer.parts.length > 1 ? layer.parts : null;
    if (!lengths) return locs.length ? [{ part: locs, firstLeg: 0 }] : [];
    const out = [];
    let offset = 0, firstLeg = 0;
    for (const n of lengths) {
        const part = locs.slice(offset, offset + n);
        if (part.length >= 2) out.push({ part, firstLeg });
        offset += n;
        firstLeg += Math.max(0, n - 1);
    }
    return out;
}

// What a line layer draws: disjoint runs of [lat, lon], each with `legs` -- for every
// drawn segment, the stated leg it belongs to, numbered across the layer's parts as
// buildVectorTimeMeta numbers them -- or null when the run is the stated part itself.
export function lineRuns(layer, coordinateBuffers) {
    const runs = [];
    for (const { part, firstLeg } of statedParts(layer, coordinateBuffers)) {
        let crosses = false;
        for (let i = 1; i < part.length && !crosses; i++) {
            crosses = shiftFor(layer, part[i - 1][1], part[i][1]) !== 0;
        }
        if (!crosses && !layer.curve) {
            runs.push({ coords: part, legs: null, firstLeg });
            continue;
        }
        const coords = [part[0]];
        const legs = [];
        const shifts = new Set([0]);
        let shift = 0;
        for (let i = 1; i < part.length; i++) {
            shift += shiftFor(layer, part[i - 1][1], part[i][1]);
            shifts.add(shift);
            const from = coords[coords.length - 1];
            const to = [part[i][0], part[i][1] + shift];
            const curve = legCurve(layer, from, to);
            if (curve) {
                for (let k = 1; k < curve.segments; k++) {
                    coords.push(curve.at(k / curve.segments));
                    legs.push(firstLeg + i - 1);
                }
            }
            coords.push(to);
            legs.push(firstLeg + i - 1);
        }
        // The copy whose middle lies in the primary world leads: a label anchors
        // on the first of equals, and that is the one in view.
        const middle = coords[Math.floor((coords.length - 1) / 2)][1];
        const copies = [...shifts].sort((p, q) =>
            Math.abs(middle - p) - Math.abs(middle - q));
        for (const s of copies) {
            runs.push({ coords: s ? coords.map(c => [c[0], c[1] - s]) : coords, legs, firstLeg });
        }
    }
    return runs;
}

// The drawn runs' coordinates alone: disjoint parts, for whoever needs no legs.
export function lineParts(layer, coordinateBuffers) {
    return lineRuns(layer, coordinateBuffers).map(run => run.coords);
}

// Per-leg values [start, end] of a layer's stated legs, laid out per DRAWN segment.
export function spreadLegs(perLeg, layer, coordinateBuffers) {
    const runs = lineRuns(layer, coordinateBuffers);
    if (runs.every(run => !run.legs)) return perLeg;
    const out = [];
    for (const run of runs) {
        const n = Math.max(0, run.coords.length - 1);
        for (let k = 0; k < n; k++) {
            const leg = run.legs ? run.legs[k] : run.firstLeg + k;
            out.push(perLeg[leg * 2], perLeg[leg * 2 + 1]);
        }
    }
    return Float64Array.from(out);
}

const round6 = (v) => Math.floor(v * 1e6 + 0.5) / 1e6;

// The box a line layer's drawn path fills, over disjoint runs of stated [lat, lon]
// pairs: [[minLat, minLon], [maxLat, maxLon]], or null. A path over the dateline
// takes its eastward copy, so Tokyo -> Los Angeles is [139, 242] and a fit frames
// the Pacific, not the world. Curves are sampled, and rounded to 1e-6 so Python's
// arithmetic (_linepath.py line_bounds) lands on the same number.
export function lineBounds(layer, runs) {
    let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
    for (const run of runs) {
        let shift = 0;
        const shifts = run.map((p, i) =>
            (shift += i ? shiftFor(layer, run[i - 1][1], p[1]) : 0));
        const low = shifts.reduce((a, b) => Math.min(a, b), 0);
        const path = run.map((p, i) => [p[0], p[1] + (shifts[i] - low)]);
        const take = ([lat, lon], exact) => {
            const la = exact ? lat : round6(lat), lo = exact ? lon : round6(lon);
            if (la < minLat) minLat = la;
            if (la > maxLat) maxLat = la;
            if (lo < minLon) minLon = lo;
            if (lo > maxLon) maxLon = lo;
        };
        path.forEach((p, i) => {
            take(p, true);
            const curve = i ? legCurve(layer, path[i - 1], p) : null;
            if (!curve) return;
            for (let k = 1; k < BOUNDS_SAMPLES; k++) take(curve.at(k / BOUNDS_SAMPLES), false);
        });
    }
    return minLat === Infinity ? null : [[minLat, minLon], [maxLat, maxLon]];
}
