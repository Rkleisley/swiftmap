/**
 * Tier 1: commands a page sends to a bridged export (src/commands.js).
 *
 * The verbs themselves are held to Python by the authoring goldens; what is asked
 * here is that running one over a HOST's state gives what the model that authored
 * the map would have given, that the core is told, and that the host stays current.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createMapModel } from "../src/model.js";
import { createHostStub } from "../src/host.js";
import { runMapCommand, applyToHostLayers, clickedFeature } from "../src/commands.js";

function setup() {
    const model = createMapModel();
    model.addCircleMarkers({ lat: [36, 36.1, 36.2], lon: [-5.3, -5.2, -5.1], site: ["a", "b", "c"] },
        { name: "Sites", layerGroup: "Feeds" });
    model.addLine([[36, -5.3], [36.1, -5.2]], { name: "Track", layerGroup: "Feeds" });
    const host = createHostStub(model.wireState());
    const patches = [];
    host.on("msg:custom", msg => patches.push(msg));
    return { model, host, patches };
}
const named = (host, name) => host.get("layers").find(l => l.name === name);

test("select over a host gives what the authoring model gives, and tells the core", () => {
    const { model, host, patches } = setup();
    const seq = host.get("fit_bounds_request").seq;
    runMapCommand(host, "select", { target: "Sites", where: { site: ["b", "c"] },
                                    scope: "Feeds", zoom: true, zoom_offset: -1 });
    model.select("Sites", { where: { site: ["b", "c"] }, scope: "Feeds", zoom: true, zoomOffset: -1 });
    assert.deepEqual(host.get("layers"), model.wireState().layers);
    assert.deepEqual(host.get("fit_bounds_request"), model.wireState().fit_bounds_request);
    assert.equal(host.get("fit_bounds_request").seq, seq + 1);
    assert.equal(patches.length, 1);
    assert.equal(patches[0].kind, "swiftmap_patch");
    assert.equal(named(host, "Track").visible, false);

    runMapCommand(host, "select", { scope: "Feeds" });
    assert.equal(named(host, "Track").visible, true, "a selection of nothing restores the scope");
    assert.equal(named(host, "Sites").feature_filter, null);
});

test("a command sees what the sidebar changed", () => {
    const { host, patches } = setup();
    applyToHostLayers(host, [{ op: "set", id: named(host, "Track").id, fields: { visible: false } }]);
    runMapCommand(host, "show", { target: "Track" });
    assert.equal(patches.length, 1, "showing a layer the viewer hid is a real change");
    assert.equal(named(host, "Track").visible, true);
});

test("every command reaches its verb with Python's argument names", () => {
    const { host } = setup();
    runMapCommand(host, "highlight", { target: "Sites", fill_color: "#ff0000" });
    assert.equal(named(host, "Sites").highlight_style.fillColor, "#ff0000");
    runMapCommand(host, "set_feature_styles", { target: "Sites", overrides: { 1: { color: "#0f0" } } });
    assert.deepEqual(named(host, "Sites").style_overrides, { 1: { color: "#0f0" } });
    runMapCommand(host, "hide", { target: "Sites", where: { site: "a" } });
    assert.deepEqual(named(host, "Sites").feature_filter, { where: { site: ["a"] }, keep: false });
    runMapCommand(host, "fit_bounds", { bounds: [[1, 2], [3, 4]], max_zoom: 9 });
    assert.equal(host.get("fit_bounds_request").max_zoom, 9);
});

test("an unknown command or a bad argument warns and changes nothing", () => {
    const { host, patches } = setup();
    const before = host.get("layers");
    const warn = console.warn, said = [];
    console.warn = m => said.push(m);
    try {
        runMapCommand(host, "removeLayers", {});
        runMapCommand(host, "constructor", {});
        runMapCommand(host, "hide", { target: "Sites", where: 7 });
        runMapCommand(host, "highlight", { target: "Nope", color: "red" });
    } finally { console.warn = warn; }
    assert.equal(said.length, 4, said.join("\n"));
    assert.equal(patches.length, 0);
    assert.equal(host.get("layers"), before);
});

test("clickedFeature reads the clicked row, null on open map", () => {
    const { host } = setup();
    assert.equal(clickedFeature(host), null);
    host.set("clicked_layer_id", named(host, "Sites").id);
    host.set("selected_index", 1);
    assert.deepEqual(clickedFeature(host).properties, { site: "b" });
});
