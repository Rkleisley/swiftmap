/**
 * Tier 1: the path a line is drawn along (src/linepath.js), and how one point looks
 * (pointStyler). Both are decisions, answerable without a pixel.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { lineRuns, lineBounds } from "../src/linepath.js";
import { buildVectorTimeMeta, expandPerFeature } from "../src/gputime.js";
import { buildArrowPoints } from "../src/linedeco.js";
import { pointStyler } from "../src/layers.js";
import { colorAlpha } from "../src/utils.js";

const TOKYO = [35.6, 139.8], LA = [33.7, -118.2];
const line = (locations, extra = {}) => ({ id: "L", type: "polyline", locations, ...extra });
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
const longestStep = (run) => Math.max(...run.coords.slice(1).map(
    (p, i) => Math.abs(p[1] - run.coords[i][1])));

test("a plain line is drawn from its own vertices, once", () => {
    const layer = line([[0, 0], [1, 170], [2, 185]]);
    const runs = lineRuns(layer, {});
    assert.equal(runs.length, 1);
    assert.equal(runs[0].coords, layer.locations);
    assert.equal(runs[0].legs, null);
});

test("a leg over the dateline runs the short way and meets both ends as stated", () => {
    for (const ends of [[TOKYO, LA], [LA, TOKYO]]) {
        const runs = lineRuns(line(ends), {});
        assert.equal(runs.length, 2);
        for (const run of runs) near(longestStep(run), 102, 1e-6);
        for (const p of ends) {
            assert.ok(runs.some(r => r.coords.some(
                c => c[0] === p[0] && Math.abs(c[1] - p[1]) < 1e-9)), `${p} is met`);
        }
    }
});

test("out and back over the dateline needs two copies, not three", () => {
    const runs = lineRuns(line([[0, 170], [0, -170], [0, 175]]), {});
    // The copy whose middle is in the primary world leads: a label anchors there.
    assert.deepEqual(runs.map(r => r.coords.map(c => c[1])),
        [[-190, -170, -185], [170, 190, 175]]);
});

test("round-the-world and half-world legs are drawn as written", () => {
    assert.equal(lineRuns(line([[0, -180], [0, 180]]), {}).length, 1);
    assert.equal(lineRuns(line([[0, -90], [0, 90]]), {}).length, 1);
    assert.equal(lineRuns(line([TOKYO, LA], { wrap_dateline: false }), {}).length, 1);
});

test("a great circle passes through the known midpoint", () => {
    const run = lineRuns(line([[0, 0], [0, 90]], { curve: "great_circle" }), {})[0];
    for (const c of run.coords) near(c[0], 0);
    const up = lineRuns(line([[45, 0], [45, 90]], { curve: "great_circle" }), {})[0];
    const mid = up.coords[Math.floor(up.coords.length / 2)];
    near(mid[0], Math.atan(Math.SQRT2) * 180 / Math.PI, 0.02);     // 54.7356 N
    near(mid[1], 45, 1);
});

test("degenerate great circles stay finite", () => {
    for (const ends of [[[10, 20], [10, 20]], [[0, 0], [0, 180]], [[89, 0], [89, 180]],
                        [[90, 0], [-90, 0]]]) {
        for (const run of lineRuns(line(ends, { curve: "great_circle" }), {})) {
            assert.ok(run.coords.flat().every(Number.isFinite));
        }
    }
});

test("a bow and its return are two arcs, the outward one to the left", () => {
    const mid = (ends) => {
        const { coords } = lineRuns(line(ends, { curve: "bow", bend: 0.2 }), {})[0];
        return coords[(coords.length - 1) / 2];
    };
    near(mid([[0, 0], [0, 10]])[0], 2, 0.01);
    near(mid([[0, 10], [0, 0]])[0], -2, 0.01);
});

test("bounds hold every drawn vertex of one copy", () => {
    for (const extra of [{}, { curve: "great_circle" }, { curve: "bow", bend: 0.3 }]) {
        const layer = line([TOKYO, [21.3, -157.9], LA], extra);
        const [[south, west], [north, east]] = lineBounds(layer, [layer.locations]);
        const inside = lineRuns(layer, {}).filter(r => r.coords.every(([lat, lon]) =>
            lat >= south - 0.01 && lat <= north + 0.01 && lon >= west - 0.01 && lon <= east + 0.01));
        assert.equal(inside.length, 1);
        assert.ok(east > 180);
    }
});

test("per-vertex times follow their leg through curves, copies and parts", () => {
    const locations = [[0, 0], [0, 1], TOKYO, LA, [30, -110]];
    const layer = line(locations, { parts: [2, 3], curve: "great_circle",
                                    time: { duration: null } });
    const times = new Float64Array([0, 1, 2, 3, 4].flatMap(t => [t * 1000, t * 1000]));
    const buffers = { "L::times": new DataView(times.buffer) };
    const meta = buildVectorTimeMeta([layer], buffers, null);
    const runs = lineRuns(layer, buffers);
    const count = runs.reduce((sum, r) => sum + 2 * (r.coords.length - 1), 0);
    assert.equal(meta.perFeature[0].seg.length, count, "one span per drawn segment");
    const { spans } = expandPerFeature(meta.perFeature, [count]);
    let v = 0;
    for (const run of runs) {
        for (let k = 0; k < run.coords.length - 1; k++, v += 2) {
            const start = [0, 2, 3][run.legs[k]];      // leg -> its first vertex's time
            assert.equal(spans[v * 2], start);
            assert.equal(spans[v * 2 + 1], start + 1);
        }
    }
});

test("'segments' puts one arrow on each leg of a curve", () => {
    const layer = line([[0, 0], [10, 40], [0, 80]], { curve: "great_circle", arrows: "segments" });
    const features = lineRuns(layer, {}).map(run => ({
        geometry: { coordinates: run.coords.map(c => [c[1], c[0]]) },
        properties: { layer, legs: run.legs, colorRGB: { r: 0, g: 0, b: 0 }, weight: 3 },
    }));
    const { latlngs } = buildArrowPoints(features);
    assert.equal(latlngs.length, 3, "two legs and the end cap");
    near(latlngs[0][1], 20, 1);
    near(latlngs[1][1], 60, 1);
});

// --- points --------------------------------------------------------------------------
const point = (extra) => ({ id: "P", type: "circle_markers", color: "#ff0000", radius: 10, ...extra });
const look = (extra, buffers = {}) => pointStyler(point(extra), buffers, "circle_markers")(0);
const RED = { r: 1, g: 0, b: 0 }, WHITE = { r: 1, g: 1, b: 1 }, BLUE = { r: 0, g: 0, b: 1 };

test("a point given only a colour is glify's plain disc", () => {
    assert.deepEqual(look({}), { colorRGB: RED, size: 10, ring: null, ringPx: 0 });
});

test("fill and outline are separate, and fill_opacity 0 is hollow", () => {
    assert.deepEqual(look({ fillOpacity: 0 }),
        { colorRGB: { ...RED, a: 0 }, size: 10, ring: { ...RED, a: 1 }, ringPx: 2 });
    assert.deepEqual(look({ fillColor: "#ffffff", weight: 3, opacity: 0.5 }),
        { colorRGB: { ...WHITE, a: 1 }, size: 10, ring: { ...RED, a: 0.5 }, ringPx: 3 });
});

test("opacity, or an alpha in the colour, fades a plain point", () => {
    assert.deepEqual(look({ opacity: 0.4 }).colorRGB, { ...RED, a: 0.4 });
    near(look({ color: "#ff000033" }).colorRGB.a, 0.2);
    assert.equal(look({ color: "#ff000033" }).ring, null);
    near(colorAlpha("rgba(1, 2, 3, 0.25)"), 0.25);
    assert.equal(colorAlpha("rgb(1, 2, 3)"), null);
    assert.equal(colorAlpha("red"), null);
});

test("a pin is one glyph whatever fill it is handed", () => {
    const pin = pointStyler(point({ fillColor: "#ffffff", weight: 3 }), {}, "markers")(0);
    assert.equal(pin.ring, null);
});

test("color_col colours what the caller left unsaid", () => {
    const buffers = { "P::colors": new DataView(new Uint8Array([0, 0, 255, 255]).buffer) };
    const rings = look({ fillOpacity: 0, color_col_stroke: true }, buffers);
    assert.deepEqual(rings.ring, { ...BLUE, a: 1 });
    const bordered = look({ weight: 1 }, buffers);           // color= given
    assert.deepEqual([bordered.colorRGB, bordered.ring], [{ ...BLUE, a: 1 }, { ...RED, a: 1 }]);
    const filled = look({ fillColor: "#ffffff", color_col_stroke: true }, buffers);
    assert.deepEqual([filled.colorRGB, filled.ring], [{ ...WHITE, a: 1 }, { ...BLUE, a: 1 }]);
});

test("a highlight recolours a hollow point's ring and keeps it hollow", () => {
    const lit = look({ fillOpacity: 0, highlight_style: { color: "#0000ff" } });
    assert.deepEqual([lit.ring, lit.colorRGB.a], [{ ...BLUE, a: 1 }, 0]);
    // A filled one turns whole, unless the highlight says otherwise.
    const whole = look({ fillColor: "#ffffff", highlight_style: { color: "#0000ff" } });
    assert.deepEqual(whole.colorRGB, { ...BLUE, a: 1 });
    const kept = look({ fillColor: "#ffffff",
                        highlight_style: { color: "#0000ff", fillColor: "#ffffff" } });
    assert.deepEqual(kept.colorRGB, { ...WHITE, a: 1 });
    assert.equal(look({ highlight_style: { color: "#0000ff" } }).ring, null);
});
