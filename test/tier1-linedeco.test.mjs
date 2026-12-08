/*
 * Line decoration's pure parts: the per-vertex distance ruler dashes measure
 * with, the per-segment arrow geometry, and the arrows' time attributes --
 * all in glify's exact vertex-walking order, tested away from any GL context.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { buildLineDistances, buildArrowPoints, arrowTimeAttrs, dashTriple,
         combineTimeHandles, arrowMode, arrowColor, strokeHalfWidthPx,
         DEFAULT_ARROW_SPACING_PX } from "../src/linedeco.js";
import { mercatorX, mercatorY } from "../src/heat.js";

const LAYER_A = { arrows: true, dash: [8, 4] };
const LAYER_B = {};

function feature(layer, coords, weight = 3) {
    return { geometry: { coordinates: coords },
             properties: { layer, weight, colorRGB: { r: 0, g: 0, b: 1, a: 1 } } };
}

// [lon, lat] pairs: a 3-vertex eastward line and a 2-vertex southward one.
const EAST = [[-5.30, 36.00], [-5.20, 36.00], [-5.10, 36.00]];
const SOUTH = [[-5.30, 36.00], [-5.30, 35.90]];

test("dashTriple: an on,off pair becomes period/duty/enabled; junk is solid", () => {
    assert.deepEqual(dashTriple([8, 4]), [12, 8, 1]);
    assert.deepEqual(dashTriple(null), [1, 1, 0]);
    assert.deepEqual(dashTriple([8]), [1, 1, 0]);
    assert.deepEqual(dashTriple([0, 4]), [1, 1, 0]);
});

test("distances run cumulatively per feature and reset between features", () => {
    const { dists, dash } = buildLineDistances([
        feature(LAYER_A, EAST), feature(LAYER_B, SOUTH)]);
    assert.equal(dists.length, (2 + 1) * 2);           // 2 segs + 1 seg, 2 verts each
    assert.equal(dists[0], 0);
    assert.ok(dists[1] > 0);
    assert.equal(dists[2], dists[1], "second segment starts where the first ended");
    assert.ok(dists[3] > dists[2]);
    assert.equal(dists[4], 0, "a new feature starts its own ruler at zero");
    assert.deepEqual([...dash.slice(0, 3)], [12, 8, 1]);
    assert.deepEqual([...dash.slice(12, 15)], [1, 1, 0], "the plain layer stays solid");
});

test("arrowMode: the placement vocabulary, legacy truthy included", () => {
    assert.equal(arrowMode({ arrows: true }), "spacing");
    assert.equal(arrowMode({ arrows: "spacing" }), "spacing");
    assert.equal(arrowMode({ arrows: "end" }), "end");
    assert.equal(arrowMode({ arrows: "segments" }), "segments");
    assert.equal(arrowMode({ arrows: 1 }), "spacing",
        "a hand-built config's legacy truthy value still means arrows");
    assert.equal(arrowMode({}), null);
    assert.equal(arrowMode(null), null);
});

test("arrows: one per segment plus the end cap; bearing in y-down screen space", () => {
    const arrows = buildArrowPoints([
        feature(LAYER_A, EAST), feature(LAYER_B, SOUTH)]);
    assert.equal(arrows.latlngs.length, 3,
        "only the flagged layer grows arrows: two segments and one end cap");
    assert.deepEqual(arrows.latlngs[0], [36.00, -5.25]);
    assert.ok(Math.abs(arrows.angles[0]) < 1e-9, "due east is angle zero");
    assert.deepEqual(arrows.latlngs[2], [36.00, -5.10],
        "the end cap anchors at the terminal vertex, not a midpoint");
    assert.ok(Math.abs(arrows.angles[2]) < 1e-9,
        "the end cap takes the last segment's bearing");
    assert.deepEqual([...arrows.segIndexInLayer], [0, 1, 1],
        "the cap carries its part's LAST segment index for the time meta");
    const south = buildArrowPoints([feature(LAYER_A, SOUTH)]);
    assert.ok(Math.abs(south.angles[0] - Math.PI / 2) < 1e-6,
        "due south points +90 degrees in a y-down plane");
    const expected = Math.hypot(
        mercatorX(-5.20) - mercatorX(-5.30), mercatorY(36) - mercatorY(36));
    assert.ok(Math.abs(arrows.segLens[0] - expected) < 1e-6);
});

test("gates: spacing rides distance spans, caps bypass everything", () => {
    const arrows = buildArrowPoints([feature(LAYER_A, EAST)]);
    // Segment arrows: gate 2 (screen-pixel spacing) at the default grid.
    assert.deepEqual([...arrows.gates.slice(0, 2)], [2, DEFAULT_ARROW_SPACING_PX]);
    // Their distance spans run cumulatively, second starting where the first ends.
    assert.equal(arrows.distSpans[0], 0);
    assert.ok(arrows.distSpans[1] > 0);
    assert.equal(arrows.distSpans[2], arrows.distSpans[1]);
    // The end cap: gate 0, unconditional.
    assert.deepEqual([...arrows.gates.slice(4, 6)], [0, 0]);

    const tuned = buildArrowPoints([
        feature({ arrows: "spacing", arrow_spacing_px: 200 }, EAST)]);
    assert.deepEqual([...tuned.gates.slice(0, 2)], [2, 200]);

    const segs = buildArrowPoints([feature({ arrows: "segments" }, EAST)]);
    assert.deepEqual([...segs.gates.slice(0, 2)], [1, 0],
        "per-segment mode keeps the minimum-screen-length gate");
    assert.deepEqual([...segs.gates.slice(4, 6)], [0, 0],
        "segmented arrows still carry the unconditional end cap");
});

test("end mode emits only the cap; metric spacing converts at mid-latitude", () => {
    const caps = buildArrowPoints([feature({ arrows: "end" }, EAST)]);
    assert.equal(caps.latlngs.length, 1);
    assert.deepEqual(caps.latlngs[0], [36.00, -5.10]);
    assert.deepEqual([...caps.gates], [0, 0]);
    assert.deepEqual([...caps.segIndexInLayer], [1]);

    const metric = buildArrowPoints([
        feature({ arrows: "spacing", arrow_spacing_m: 2000 }, EAST)]);
    assert.equal(metric.gates[0], 3, "a ground distance gates in world units");
    const expected = 2000 * 256
        / (40075016.686 * Math.cos(36 * Math.PI / 180));
    assert.ok(Math.abs(metric.gates[1] - expected) / expected < 1e-6,
        "2km at latitude 36 in mercator zoom-0 units");
});

test("arrow time attributes take per-segment spans, the cap its last leg's", () => {
    const arrows = buildArrowPoints([feature(LAYER_A, EAST)]);
    const layerPos = new Map([[LAYER_A, 0]]);
    const meta = { base: 1000, layerIds: ["l1"], perFeature: [
        { seg: new Float64Array([0, 10, 10, 20]), start: 0, end: 20, dur: 5, idx: 0 },
    ] };
    const attrs = arrowTimeAttrs(arrows, layerPos, meta);
    assert.deepEqual([...attrs.spans], [0, 10, 10, 20, 10, 20],
        "the end cap windows with the segment that arrives at it");
    assert.deepEqual([...attrs.durs], [5, 5, 5]);
    assert.equal(attrs.base, 1000);

    const whole = arrowTimeAttrs(arrows, layerPos, { base: 0, layerIds: ["l1"],
        perFeature: [{ start: 3, end: 7, dur: 2, idx: 0 }] });
    assert.deepEqual([...whole.spans], [3, 7, 3, 7, 3, 7],
        "no per-segment table means every arrow takes the whole span");
});

test("a combined handle fans window and visibility pushes to both instances", () => {
    const calls = [];
    const handle = (tag) => ({
        layerIds: [tag],
        setWindow: (t, o) => calls.push([tag, "win", t, o]),
        setLayerVisibility: (v) => calls.push([tag, "vis", v]),
    });
    const combined = combineTimeHandles(handle("line"), handle("arrow"));
    combined.setWindow(5, null);
    combined.setLayerVisibility([1, 0]);
    assert.deepEqual(calls.map(c => c.slice(0, 2)),
        [["line", "win"], ["arrow", "win"], ["line", "vis"], ["arrow", "vis"]]);
    assert.deepEqual(combined.layerIds, ["line"]);
    assert.equal(combineTimeHandles(handle("only"), null).layerIds[0], "only");
});

test("arrows take their line's colour, or the layer's arrow_color", () => {
    assert.deepEqual(arrowColor({ r: 0.8, g: 0.1, b: 0.2, a: 0.5 }),
        { r: 0.8, g: 0.1, b: 0.2, a: 0.5 }, "by default the line's own colour and opacity");
    assert.deepEqual(arrowColor({ r: 0.8, g: 0.1, b: 0.2, a: 0.5 }, { r: 1, g: 1, b: 1 }),
        { r: 1, g: 1, b: 1, a: 0.5 }, "an arrow_color keeps the line's opacity");

    const red = (layer) => ({ geometry: { coordinates: EAST },
        properties: { layer, weight: 3, colorRGB: { r: 1, g: 0, b: 0, a: 1 } } });
    const plain = buildArrowPoints([red({ arrows: "end" })]);
    assert.deepEqual(plain.colors[0], { r: 1, g: 0, b: 0, a: 1 });
    const own = buildArrowPoints([red({ arrows: "end", arrow_color: "#00ff00" })]);
    assert.deepEqual(own.colors[0], { r: 0, g: 1, b: 0, a: 1 });
    const junk = buildArrowPoints([red({ arrows: "end", arrow_color: "not-a-colour" })]);
    assert.deepEqual(junk.colors[0], { r: 1, g: 0, b: 0, a: 1 },
        "a colour nothing can parse leaves the arrows the line's colour");
});

test("chevrons: contrast by default, clipped to the stroke; heads never clipped", () => {
    assert.deepEqual(arrowColor({ r: 0.84, g: 0.15, b: 0.16, a: 1 }, null, true),
        { r: 1, g: 1, b: 1, a: 1 }, "a chevron on a dark line is near-white");
    assert.deepEqual(arrowColor({ r: 0.95, g: 0.78, b: 0.06, a: 0.5 }, null, true),
        { r: 0.08, g: 0.08, b: 0.08, a: 0.5 }, "on a light one near-black, at its opacity");
    assert.deepEqual(arrowColor({ r: 1, g: 0, b: 0, a: 1 }, { r: 0, g: 0, b: 1 }, true),
        { r: 0, g: 0, b: 1, a: 1 }, "an arrow_color still wins");

    // glify's square brush: 2w+2 px level, ~2.83w+2 at 45 degrees.
    assert.equal(strokeHalfWidthPx(4, 0), 5);
    assert.ok(Math.abs(strokeHalfWidthPx(4, Math.PI / 4) - (4 * Math.SQRT2 + 1)) < 1e-9);

    const line = (layer) => ({ geometry: { coordinates: EAST },
        properties: { layer, weight: 4, colorRGB: { r: 1, g: 0, b: 0, a: 1 } } });
    const heads = buildArrowPoints([line({ arrows: "segments" })]);
    assert.deepEqual([...heads.clips], [0, 0, 0, 0, 0, 0], "heads overhang the stroke");

    const cut = buildArrowPoints([line({ arrows: "segments", arrow_style: "chevron" })]);
    const size = cut.sizes[0];
    const half = 4.5 / size;    // due east: w * (1 + 0) + 1 px, less half a pixel
    assert.ok(Math.abs(cut.clips[0] - half) < 1e-6 && cut.clips[1] === 0,
        "a mid-line chevron is clipped across the stroke only");
    assert.ok(Math.abs(cut.clips[4] - half) < 1e-6 && Math.abs(cut.clips[5] - half) < 1e-6,
        "the end cap is clipped at the line's end too");
    assert.deepEqual(cut.colors[0], { r: 1, g: 1, b: 1, a: 1 });
});
