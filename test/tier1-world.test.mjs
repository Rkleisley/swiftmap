/**
 * Tier 1: where a map cuts the world open (src/world.js), and what that does to the
 * lines, polygons and fits drawn on it.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { fitIntoWorld, intoWorld, normalizeWrapLon, placeParts, worldShifts,
         worldWest, zoomEase } from "../src/world.js";
import { lineRuns, lineBounds } from "../src/linepath.js";
import { buildVectorTimeMeta } from "../src/gputime.js";
import { collectLabels } from "../src/labels.js";

const lonsOf = (runs) => runs.map(r => r.coords.map(c => Math.round(c[1] * 1e6) / 1e6));
const line = (locations, wrap_lon, extra = {}) =>
    ({ id: "L", type: "polyline", locations, wrap_lon, ...extra });

test("the world runs a full turn from its edge, its middle an ordinary longitude", () => {
    assert.deepEqual([180, 0, -30, 30].map(worldWest), [-180, 0, -30, -330]);
    assert.deepEqual([540, -180, 360, 330].map(normalizeWrapLon), [180, 180, 0, -30]);
    assert.ok(Object.is(normalizeWrapLon(-360), 0));
    assert.deepEqual([-118, 0, 360, 370, 139].map(v => intoWorld(v, 0)), [242, 0, 360, 10, 139]);
});

test("a line that stays off the edge is drawn once, whatever its numbers", () => {
    assert.deepEqual(lonsOf(lineRuns(line([[35, 139], [33, -118]], 0), {})), [[139, 242]]);
    assert.deepEqual(lonsOf(lineRuns(line([[0, -120], [0, -90]], 0), {})), [[240, 270]]);
});

test("a line over the edge is drawn at both sides of it", () => {
    const runs = lonsOf(lineRuns(line([[51, -10], [48, 20]], 0), {}));
    assert.deepEqual(runs.sort((a, b) => a[0] - b[0]), [[-10, 20], [350, 380]]);
    const pacific = lonsOf(lineRuns(line([[35, 139], [33, -118]], 180), {}));
    assert.deepEqual(pacific.sort((a, b) => a[0] - b[0]), [[-221, -118], [139, 242]]);
});

test("a line round the world covers this one", () => {
    const covered = lonsOf(lineRuns(line([[0, -180], [0, 180]], 0), {}));
    assert.deepEqual(covered.sort((a, b) => a[0] - b[0]), [[-180, 180], [180, 540]]);
    assert.deepEqual(worldShifts(-180, 180, -180), [0]);
});

test("each drawn segment still answers with its own leg's time", () => {
    const T = 1.7e12;
    const layer = line([[0, -20], [0, -10], [0, 10]], 0, { time: {} });
    const times = new Float64Array([0, 1, 2].flatMap(i => [T + i * 1000, T + i * 1000]));
    const meta = buildVectorTimeMeta([layer],
        { "L::times": new DataView(times.buffer) }, null);
    const drawn = lineRuns(layer, {}).reduce((n, r) => n + r.coords.length - 1, 0);
    assert.equal(meta.perFeature[0].seg.length, 2 * drawn);
});

test("bounds start inside the world and may end past it", () => {
    const lons = (box) => [box[0][1], box[1][1]];
    assert.deepEqual(lons(lineBounds({ wrap_lon: 0 }, [[[35, 139], [33, -118]]])), [139, 242]);
    assert.deepEqual(lons(lineBounds({ wrap_lon: 0 }, [[[51, -10], [48, 20]]])), [350, 380]);
});

test("a polygon and its holes are placed together, at both sides when over the edge", () => {
    const box = (w, e, s, n) => [[w, s], [e, s], [e, n], [w, n], [w, s]];
    const lons = (parts) => parts.map(rings => rings.map(r => [r[0][0], r[1][0]]))
        .sort((a, b) => a[0][0] - b[0][0]);
    // Over the dateline, the hole stated wholly on its far side.
    assert.deepEqual(lons(placeParts([[box(170, -170, 0, 9), box(-175, -172, 3, 6)]], 0)),
        [[[170, 190], [185, 188]]]);
    // Over the prime meridian.
    assert.deepEqual(lons(placeParts([[box(-10, 20, 0, 9), box(5, 8, 3, 6)]], 0)),
        [[[-10, 20], [5, 8]], [[350, 380], [365, 368]]]);
    // The ordinary world reads a polygon as written.
    assert.deepEqual(lons(placeParts([[box(-170, 170, 0, 9)]], 180)), [[[-170, 170]]]);
});

test("a polygon's label sits on the polygon, inside the world", () => {
    const layer = { id: "P", type: "polygon", name: "P", layer_group: "G", visible: true,
                    label: "Africa", wrap_lon: 0,
                    locations: [[0, -10], [0, 40], [10, 40], [10, -10], [0, -10]] };
    const [label] = collectLabels([layer], {}, {}, null);
    assert.deepEqual([label.lat, label.lng], [5, 15]);
});

test("a fit asks for what this map can show", () => {
    const lons = (w, e, west, once) => {
        const box = fitIntoWorld([[0, w], [1, e]], west, once);
        return [box[0][1], box[1][1]];
    };
    assert.deepEqual(lons(139, 242, 0, true), [139, 242]);
    assert.deepEqual(lons(-130, -110, 0, false), [230, 250]);      // stated the usual way
    assert.deepEqual(lons(-10, 20, 0, false), [-10, 20]);           // over the edge
    assert.deepEqual(lons(350, 380, 0, false), [350, 380]);
    assert.deepEqual(lons(-10, 20, 0, true), [0, 360]);             // ... of the only world
    assert.deepEqual(lons(-118, 139, 0, false), [0, 360]);
});

test("the edges of one world keep Leaflet's pace through a zoom", () => {
    assert.ok(zoomEase(0) < 1e-6 && zoomEase(1) > 1 - 1e-6);
    // t = 0.5 on cubic-bezier(0, 0, 0.25, 1): x = 0.21875, y = 0.5.
    assert.ok(Math.abs(zoomEase(0.21875) - 0.5) < 1e-4);
});
