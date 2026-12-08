/**
 * Tier 1: the renderer's decisions, tested as pure functions.
 *
 * Most "does it render" risk is not about pixels -- it is about which layer lands in which
 * draw pass, whether a nested folder's visibility is inherited, which row a click maps to,
 * and which feature wins when three overlap. All of that is data in, data out, so it runs
 * in Node in milliseconds with no browser.
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";

import {
    applySwiftmapPatch, isLayerEffectiveVisible, collectWebglLayers,
    normalizeRadioLayers, getLayerBounds, styleFor, getIndexedProperties,
    parseColor, formatPropertiesHTML, escapeHtml, safeUrl,
} from "../src/index.js";
import { renderContent } from "../src/utils.js";
import { registerClickMatch, registerHoverMatch } from "../src/layers.js";
import { layer, A, B } from "./helpers.mjs";

// --- visibility inheritance -------------------------------------------------------
test("a layer is visible when nothing above it is switched off", () => {
    assert.equal(isLayerEffectiveVisible(layer({ layer_group: "Feeds/Active" }), {}), true);
});

test("its own visible:false hides it", () => {
    assert.equal(isLayerEffectiveVisible(layer({ visible: false }), {}), false);
});

test("an ancestor folder switched off hides it", () => {
    const l = layer({ layer_group: "Feeds/Active" });
    assert.equal(isLayerEffectiveVisible(l, { "Feeds": { visible: false } }), false,
        "the top folder should hide everything beneath it");
    assert.equal(isLayerEffectiveVisible(l, { "Feeds/Active": { visible: false } }), false,
        "the immediate folder should hide it too");
});

test("a sibling folder being off does not hide it", () => {
    const l = layer({ layer_group: "Feeds/Active" });
    assert.equal(isLayerEffectiveVisible(l, { "Feeds/Idle": { visible: false } }), true);
});

test("visibility inheritance reaches arbitrarily deep paths", () => {
    const l = layer({ layer_group: "A/B/C/D" });
    assert.equal(isLayerEffectiveVisible(l, { "A/B": { visible: false } }), false);
    assert.equal(isLayerEffectiveVisible(l, { "A/B/C/D": { visible: false } }), false);
});

// --- WebGL bucketing --------------------------------------------------------------
test("each geometry type lands in its own draw pass", () => {
    const buckets = collectWebglLayers([
        layer({ id: "1", type: "markers" }),
        layer({ id: "2", type: "circle_markers" }),
        layer({ id: "3", type: "polyline" }),
        layer({ id: "4", type: "polygon" }),
    ], {});
    assert.deepEqual(Object.keys(buckets).map(k => buckets[k].length), [1, 1, 1, 1]);
});

test("circles are drawn in the polygon pass", () => {
    const buckets = collectWebglLayers([layer({ type: "circle" })], {});
    assert.equal(buckets.polygon.length, 1);
});

test("a hidden layer is not collected", () => {
    const buckets = collectWebglLayers([layer({ type: "markers", visible: false })], {});
    assert.equal(buckets.markers.length, 0);
});

test("a layer under a switched-off folder is not collected", () => {
    const buckets = collectWebglLayers(
        [layer({ type: "markers", layer_group: "Feeds" })],
        { "Feeds": { visible: false } });
    assert.equal(buckets.markers.length, 0);
});

test("a merged group contributes its children", () => {
    const group = layer({
        type: "group",
        layers: [layer({ id: "a", type: "markers" }), layer({ id: "b", type: "polygon" })],
    });
    const buckets = collectWebglLayers([group], {});
    assert.equal(buckets.markers.length, 1);
    assert.equal(buckets.polygon.length, 1);
});

test("a switched-off group contributes nothing, whatever its children say", () => {
    const group = layer({
        type: "group", visible: false,
        layers: [layer({ id: "a", type: "markers", visible: true })],
    });
    assert.equal(collectWebglLayers([group], {}).markers.length, 0);
});

test("a merged child draws only when the group and its own flag agree", () => {
    // The group toggled off wins outright; a child flagged false by the API --
    // hide("Survey", types="polyline") -- stays off the screen too. Child flags
    // used to be ignored entirely, a relic of the radio bug that once left
    // merges with spurious visible:false members (round-2 report, gaps B and G).
    const group = layer({
        type: "group",
        layers: [layer({ id: "a", type: "markers", visible: false }),
                 layer({ id: "b", type: "markers", visible: true })],
    });
    const buckets = collectWebglLayers([group], {});
    assert.deepEqual(buckets.markers.map(l => l.id), ["b"]);
    const groupOff = collectWebglLayers([layer({
        type: "group", visible: false,
        layers: [layer({ id: "c", type: "markers", visible: true })],
    })], {});
    assert.equal(groupOff.markers.length, 0, "the group toggled off still wins");
});

// --- radio (single-select) groups -------------------------------------------------
test("a single-select group keeps only its first visible layer", () => {
    const layers = [
        layer({ id: "1", layer_group: "Base", visible: true }),
        layer({ id: "2", layer_group: "Base", visible: true }),
        layer({ id: "3", layer_group: "Base", visible: true }),
    ];
    const { changes } = normalizeRadioLayers(layers, { "Base": { multi_select: false } });
    assert.deepEqual(changes, [
        { id: "2", visible: false },
        { id: "3", visible: false },
    ], "the correction reports exactly the flips to write back");
    assert.deepEqual(layers.map(l => l.visible), [true, false, false]);
});

test("a multi-select group is left alone", () => {
    const layers = [
        layer({ id: "1", layer_group: "Overlays", visible: true }),
        layer({ id: "2", layer_group: "Overlays", visible: true }),
    ];
    assert.deepEqual(normalizeRadioLayers(layers, { "Overlays": { multi_select: true } }),
        { changes: [], groupsChanged: false });
    assert.deepEqual(layers.map(l => l.visible), [true, true]);
});

// --- bounds -----------------------------------------------------------------------
test("bounds come straight from a layer's own bounds", () => {
    assert.deepEqual(getLayerBounds(layer({ bounds: [[1, 2], [3, 4]] }), {}), [[1, 2], [3, 4]]);
});

test("bounds are derived from locations when absent", () => {
    const b = getLayerBounds(layer({ type: "polygon", locations: [A, B] }), {});
    assert.deepEqual(b, [[A[0], A[1]], [B[0], B[1]]]);
});

test("bounds are read from the coordinate buffer as a last resort", () => {
    const buf = new Float64Array([A[0], A[1], B[0], B[1]]);
    const bounds = getLayerBounds(layer({ id: "L" }), { L: buf });
    assert.deepEqual(bounds, [[A[0], A[1]], [B[0], B[1]]]);
});

test("a layer with no geometry has no bounds", () => {
    assert.equal(getLayerBounds(layer(), {}), null);
});

// --- per-feature style ------------------------------------------------------------
test("a uniform layer resolves to its own style", () => {
    assert.equal(styleFor({ color: "red" }, 0).color, "red");
});

test("each feature takes its own entry when styles vary", () => {
    const l = { color: "grey", weight: 3, feature_styles: [{ color: "red" }, { color: "blue", weight: 8 }] };
    assert.equal(styleFor(l, 0).color, "red");
    assert.equal(styleFor(l, 1).color, "blue");
    assert.equal(styleFor(l, 1).weight, 8);
    assert.equal(styleFor(l, 0).weight, 3, "unset options fall back to the layer");
    assert.equal(styleFor(l, 99).color, "grey", "an index past the end falls back too");
});

// --- click-to-row mapping ---------------------------------------------------------
test("a click maps to that row's values, not the whole column", () => {
    const props = { city: ["Tarifa", "Ceuta"], pop: [18000, 84000] };
    assert.deepEqual(getIndexedProperties(props, 1), { city: "Ceuta", pop: 84000 });
});

test("scalar properties are shared by every feature", () => {
    assert.deepEqual(getIndexedProperties({ zone: "North" }, 5), { zone: "North" });
});

// --- patch application ------------------------------------------------------------
test("add, replace and remove apply by layer id", () => {
    let s = { layers: [], buffers: {} };
    s = applySwiftmapPatch(s, [{ op: "add", layer: layer({ id: "a" }) }]);
    s = applySwiftmapPatch(s, [{ op: "add", layer: layer({ id: "b" }) }]);
    assert.deepEqual(s.layers.map(l => l.id), ["a", "b"]);

    s = applySwiftmapPatch(s, [{ op: "replace", layer: layer({ id: "a", name: "renamed" }) }]);
    assert.equal(s.layers[0].name, "renamed");
    assert.equal(s.layers.length, 2, "replace must not append");

    s = applySwiftmapPatch(s, [{ op: "remove", id: "a" }]);
    assert.deepEqual(s.layers.map(l => l.id), ["b"]);
});

test("add is an upsert, so a patch racing the snapshot cannot duplicate a layer", () => {
    let s = { layers: [layer({ id: "a", name: "first" })], buffers: {} };
    s = applySwiftmapPatch(s, [{ op: "add", layer: layer({ id: "a", name: "again" }) }]);
    assert.equal(s.layers.length, 1);
    assert.equal(s.layers[0].name, "again");
});

test("removing an unknown id is a no-op", () => {
    const s = applySwiftmapPatch({ layers: [layer({ id: "a" })], buffers: {} },
                                 [{ op: "remove", id: "ghost" }]);
    assert.equal(s.layers.length, 1);
});

test("buffers are keyed by layer id and removable", () => {
    const buf = new Float64Array([1, 2]);
    let s = applySwiftmapPatch({ layers: [], buffers: {} },
                               [{ op: "buffer", id: "a", buffer_index: 0 }], [buf]);
    assert.equal(s.buffers.a, buf);
    s = applySwiftmapPatch(s, [{ op: "buffer_remove", id: "a" }]);
    assert.equal("a" in s.buffers, false, "a removed buffer must not linger on the client");
});

test("a snapshot replaces everything", () => {
    const s = applySwiftmapPatch(
        { layers: [layer({ id: "old" })], buffers: { old: 1 } },
        [{ op: "snapshot", layers: [layer({ id: "new" })], buffer_ids: ["new"] }],
        [new Float64Array([1])]);
    assert.deepEqual(s.layers.map(l => l.id), ["new"]);
    assert.deepEqual(Object.keys(s.buffers), ["new"]);
});

test("buffer ops never mutate the map they were handed", () => {
    const kept = new Float64Array([1]);
    const before = { kept, gone: new Float64Array([2]) };
    const s = applySwiftmapPatch({ layers: [], buffers: before }, [
        { op: "buffer", id: "a", buffer_index: 0 },
        { op: "buffer", id: "b", buffer_index: 1 },
        { op: "buffer_append", id: "kept", buffer_index: 0 },
        { op: "buffer_remove", id: "gone" },
    ], [new Float64Array([3]), new Float64Array([4])]);
    assert.deepEqual(Object.keys(before), ["kept", "gone"],
        "the previous state is somebody's last render -- writing into it is a mutation");
    assert.equal(before.kept, kept);
    assert.notEqual(s.buffers, before);
    assert.deepEqual(Object.keys(s.buffers).sort(), ["a", "b", "kept"]);
});

test("a patch without buffer ops hands back the same buffer map", () => {
    const before = { a: new Float64Array([1]) };
    const s = applySwiftmapPatch({ layers: [layer({ id: "a" })], buffers: before },
        [{ op: "set", id: "a", fields: { visible: false } }], []);
    assert.equal(s.buffers, before, "identity unchanged means nothing downstream rebuilds");
});

test("set, replace, set on one id land in op order", () => {
    const s = applySwiftmapPatch({ layers: [layer({ id: "a", name: "first" })], buffers: {} }, [
        { op: "set", id: "a", fields: { visible: false, color: "#111" } },
        { op: "replace", id: "a", layer: layer({ id: "a", name: "second" }) },
        { op: "set", id: "a", fields: { color: "#222" } },
    ], []);
    const a = s.layers[0];
    assert.equal(a.name, "second", "the replace came after the first set");
    assert.equal(a.visible, true, "...so the first set's visible:false is gone with it");
    assert.equal(a.color, "#222", "the last set lands on the replaced layer");
});

test("a set and a style on one id in one run both apply", () => {
    const s = applySwiftmapPatch({ layers: [layer({ id: "a" })], buffers: {} }, [
        { op: "set", id: "a", fields: { visible: false } },
        { op: "style", id: "a", overrides: { 2: { color: "#f00" } } },
        { op: "set", id: "a", fields: { opacity: 0.5 } },
    ], []);
    assert.equal(s.layers[0].visible, false);
    assert.equal(s.layers[0].opacity, 0.5);
    assert.deepEqual(s.layers[0].style_overrides, { 2: { color: "#f00" } });
});

test("a run of set ops leaves untouched siblings and groups alone", () => {
    const keep = layer({ id: "k" });
    const members = [layer({ id: "m1" }), layer({ id: "m2" })];
    const group = { id: "g", type: "group", layers: members };
    const s = applySwiftmapPatch({ layers: [keep, group], buffers: {} }, [
        { op: "set", id: "m2", fields: { visible: false } },
        { op: "set", id: "ghost", fields: { visible: false } },
    ], []);
    assert.equal(s.layers[0], keep, "an untouched top-level layer keeps its identity");
    assert.equal(s.layers[1].layers[0], members[0], "an untouched member keeps its identity");
    assert.equal(s.layers[1].layers[1].visible, false, "the nested id still lands");
    const none = applySwiftmapPatch({ layers: [keep], buffers: {} },
        [{ op: "set", id: "ghost", fields: { visible: false } }], []);
    assert.equal(none.layers.length, 1);
});

test("a run of set ops is one walk, not one walk per op", () => {
    // select() over half a fan sends one set per member. Each op walked the tree and
    // copied the group's member array: 2,078 ms for this patch, against ~10 ms in one
    // walk. The bound sits far from both, so it fails only on the per-op walk.
    const members = Array.from({ length: 20000 }, (_, i) => layer({ id: `m${i}` }));
    const state = { layers: [{ id: "g", type: "group", layers: members }], buffers: {} };
    const ops = Array.from({ length: 10000 },
        (_, i) => ({ op: "set", id: `m${i * 2}`, fields: { visible: false } }));
    const t0 = performance.now();
    const s = applySwiftmapPatch(state, ops, []);
    const ms = performance.now() - t0;
    assert.equal(s.layers[0].layers.filter(l => l.visible === false).length, 10000);
    assert.ok(ms < 300, `10k set ops took ${ms.toFixed(0)} ms`);
});

test("a fan's buffers apply in linear time", () => {
    // One coordinate buffer per member of a 10k-polygon fan, in one patch. The
    // map was copied per op, O(n^2): 11 s for this patch, against ~5 ms copied
    // once. The bound sits far from both, so it fails only on the quadratic.
    const n = 10000;
    const ops = [];
    const bufs = [];
    for (let i = 0; i < n; i++) {
        ops.push({ op: "buffer", id: `layer_${i}`, buffer_index: i });
        bufs.push(new Float64Array(14));
    }
    const t0 = performance.now();
    const s = applySwiftmapPatch({ layers: [], buffers: {} }, ops, bufs);
    const ms = performance.now() - t0;
    assert.equal(Object.keys(s.buffers).length, n);
    assert.ok(ms < 1000, `10k buffer ops took ${ms.toFixed(0)} ms`);
});

// --- colour ------------------------------------------------------------------------
test("hex colours parse without a DOM", () => {
    assert.deepEqual(parseColor("#ff0000"), { r: 1, g: 0, b: 0 });
    assert.deepEqual(parseColor("#f00"), { r: 1, g: 0, b: 0 });
});

test("an unparseable colour falls back rather than throwing", () => {
    assert.deepEqual(parseColor("not-a-colour"), parseColor("#3388ff"));
});

test("parsed colours are cached, but every caller gets its own copy", () => {
    const first = parseColor("#00ff00");
    first.r = 0.5;
    first.a = 0.3;
    assert.deepEqual(parseColor("#00ff00"), { r: 0, g: 1, b: 0 },
        "a caller writing to its colour changes no one else's");
    assert.notEqual(parseColor("#00ff00"), parseColor("#00ff00"));
});

// --- popup content ------------------------------------------------------------------
test("values are escaped on the way into innerHTML", () => {
    const html = formatPropertiesHTML({ note: '<img src=x onerror="alert(1)">' });
    assert.ok(!html.includes("<img"), "markup in data must not survive as markup");
    assert.ok(html.includes("&lt;img"));
});

test("field names are escaped too", () => {
    assert.ok(!formatPropertiesHTML({ "<b>x</b>": "v" }).includes("<b>x</b>:"));
});

test("aliases replace the raw column names", () => {
    const html = formatPropertiesHTML({ pop_2020: 1 }, ["pop_2020"], ["Population"]);
    assert.ok(html.includes("<b>Population</b>"));
    assert.ok(!html.includes("pop_2020"));
});

test("mismatched aliases fall back to column names rather than failing", () => {
    const html = formatPropertiesHTML({ a: 1, b: 2 }, ["a", "b"], ["Only One"]);
    assert.ok(html.includes("<b>a</b>") && html.includes("<b>b</b>"));
});

test("a layer with no properties pops up empty instead of throwing", () => {
    // Both authoring APIs always set properties: {}; a hand-built config may not,
    // and the TypeError it threw on every click took the map's clicks with it.
    assert.equal(renderContent(undefined, {}, "popup"), "");
    assert.equal(renderContent(null, { popup_template: "<b>{name}</b>{*}" }, "popup"),
        "<b></b>");
});

// --- click and hover arbitration -----------------------------------------------------
test("a click or hover action that throws loses that event, not every one after it", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
        for (const register of [registerClickMatch, registerHoverMatch]) {
            const map = {};
            const ran = [];
            register(map, 99, () => ran.push("open map"));
            register(map, 2, () => { throw new Error("boom"); });
            assert.throws(() => mock.timers.tick(0), /boom/,
                "the lowest priority wins, and its error still surfaces");
            register(map, 99, () => ran.push("open map"));
            register(map, 2, () => ran.push("line"));
            mock.timers.tick(0);
            assert.deepEqual(ran, ["line"], `${register.name}: the next event is answered`);
        }
    } finally {
        mock.timers.reset();
    }
});

test("escapeHtml covers every character that can break out", () => {
    assert.equal(escapeHtml(`<>&"'`), "&lt;&gt;&amp;&quot;&#39;");
});

test("safeUrl passes real links and blocks script schemes", () => {
    assert.equal(safeUrl("https://example.com/a"), "https://example.com/a");
    assert.equal(safeUrl("data:image/png;base64,AA"), "data:image/png;base64,AA");
    assert.equal(safeUrl("javascript:alert(1)"), "");
    assert.equal(safeUrl("java\tscript:alert(1)"), "", "obfuscation with control chars");
});

// --- field and style ops -------------------------------------------------------------
// "replace" carries the whole layer, so flipping `visible` on a large layer resent every
// property it held. These two ops address a field and a feature-style map instead.

const groupWith = (...subs) => ({ id: "g1", type: "group", name: "Survey", layers: subs });

test("a set op changes only the named fields", () => {
    const before = { id: "a", type: "circle_markers", visible: true, radius: 8, properties: { k: [1] } };
    const { layers } = applySwiftmapPatch({ layers: [before] },
        [{ op: "set", id: "a", fields: { visible: false } }], []);
    assert.equal(layers[0].visible, false);
    assert.equal(layers[0].radius, 8, "untouched fields survive");
    assert.deepEqual(layers[0].properties, { k: [1] }, "properties are not resent or lost");
});

test("a set op reaches a layer nested in a group", () => {
    // add_collection nests its parts, so an op addressed at a nested id must descend.
    const { layers } = applySwiftmapPatch(
        { layers: [groupWith({ id: "s1", type: "polyline", visible: true })] },
        [{ op: "set", id: "s1", fields: { visible: false } }], []);
    assert.equal(layers[0].layers[0].visible, false);
    assert.equal(layers[0].type, "group", "the wrapper is rebuilt, not replaced");
});

test("a set op for an unknown id leaves the array identical", () => {
    const state = { layers: [{ id: "a", type: "circle_markers" }] };
    const { layers } = applySwiftmapPatch(state, [{ op: "set", id: "nope", fields: { visible: false } }], []);
    assert.equal(layers, state.layers, "same reference -- an unmatched op costs no re-render");
});

test("a style op replaces overrides rather than merging them", () => {
    // A selection describes its whole state, so no caller tracks what the last one touched.
    const first = applySwiftmapPatch({ layers: [{ id: "a", type: "circle_markers" }] },
        [{ op: "style", id: "a", overrides: { 3: { color: "#f00" }, 9: { color: "#f00" } } }], []);
    assert.deepEqual(Object.keys(first.layers[0].style_overrides), ["3", "9"]);

    const second = applySwiftmapPatch(first, [{ op: "style", id: "a", overrides: { 5: { color: "#0f0" } } }], []);
    assert.deepEqual(Object.keys(second.layers[0].style_overrides), ["5"],
        "the previous highlight is gone without being undone");
});

test("an empty style op clears the highlight", () => {
    const on = applySwiftmapPatch({ layers: [{ id: "a", type: "circle_markers" }] },
        [{ op: "style", id: "a", overrides: { 3: { color: "#f00" } } }], []);
    const off = applySwiftmapPatch(on, [{ op: "style", id: "a", overrides: {} }], []);
    assert.deepEqual(off.layers[0].style_overrides, {});
});

test("style overrides outrank both the layer style and per-feature styles", () => {
    const layer = {
        id: "a", type: "circle_markers", color: "#111", radius: 5,
        feature_styles: [{ color: "#222", radius: 7 }],
        style_overrides: { 0: { color: "#ffcc00" } },
    };
    const style = styleFor(layer, 0);
    assert.equal(style.color, "#ffcc00", "the selection wins");
    assert.equal(style.radius, 7, "what it does not override still comes from the data");
});

test("styleFor falls back cleanly when a feature has no override", () => {
    const layer = {
        id: "a", type: "circle_markers", color: "#111",
        feature_styles: [{ color: "#222" }, { color: "#333" }],
        style_overrides: { 0: { color: "#ffcc00" } },
    };
    assert.equal(styleFor(layer, 1).color, "#333");
});

test("a whole-layer highlight sits above the data styling", () => {
    const layer = {
        id: "a", type: "circle_markers", color: "#111", radius: 5,
        feature_styles: [{ color: "#222", radius: 7 }],
        highlight_style: { color: "#ffcc00" },
    };
    const style = styleFor(layer, 0);
    assert.equal(style.color, "#ffcc00", "the highlight wins over the data");
    assert.equal(style.radius, 7, "what it does not set still comes from the data");
});

test("a per-feature override outranks a whole-layer highlight", () => {
    // Most specific wins: the layer is selected, but this one feature is THE selection.
    const layer = {
        id: "a", type: "circle_markers", color: "#111",
        highlight_style: { color: "#ffcc00" },
        style_overrides: { 0: { color: "#ff0000" } },
    };
    assert.equal(styleFor(layer, 0).color, "#ff0000");
    assert.equal(styleFor(layer, 1).color, "#ffcc00", "other features keep the highlight");
});

test("clearing a highlight restores the layer's own style", () => {
    const lit = { id: "a", type: "circle_markers", color: "#111", highlight_style: { color: "#ffcc00" } };
    const { layers } = applySwiftmapPatch({ layers: [lit] },
        [{ op: "set", id: "a", fields: { highlight_style: {} } }], []);
    assert.equal(styleFor(layers[0], 0).color, "#111", "nothing had to be remembered");
});


test("buffer_append concatenates onto the existing buffer and yields a new object", () => {
    const head = new DataView(new Float64Array([1, 2]).buffer);
    const tail = new DataView(new Float64Array([3, 4]).buffer);
    let s = { layers: [], buffers: { p: head } };
    s = applySwiftmapPatch(s, [{ op: "buffer_append", id: "p", buffer_index: 0 }], [tail]);
    const grown = s.buffers.p;
    assert.notEqual(grown, head, "a grown buffer is a new object -- the GL meta key keys on identity");
    assert.deepEqual([...new Float64Array(grown.buffer, grown.byteOffset, 4)], [1, 2, 3, 4]);
    s = applySwiftmapPatch({ layers: [], buffers: {} },
        [{ op: "buffer_append", id: "q", buffer_index: 0 }], [tail]);
    assert.equal(s.buffers.q.byteLength, 16, "with nothing to grow, the tail is the buffer");
});

test("append extends property lists with null-fill and named list fields", () => {
    let s = { layers: [{ id: "p", type: "circle_markers",
                         properties: { v: [1, 2], name: ["a", "b"] }, labels: ["a", "b"] }],
              buffers: {} };
    s = applySwiftmapPatch(s, [{ op: "append", id: "p", base: 2, count: 2,
        properties: { v: [3, 4], extra: ["x", "y"] }, lists: { labels: ["c", "d"] } }]);
    const l = s.layers[0];
    assert.deepEqual(l.properties.v, [1, 2, 3, 4]);
    assert.deepEqual(l.properties.name, ["a", "b", null, null],
        "a column missing from the new rows fills null");
    assert.deepEqual(l.properties.extra, [null, null, "x", "y"],
        "a new column back-fills the existing rows");
    assert.deepEqual(l.labels, ["a", "b", "c", "d"]);
});
