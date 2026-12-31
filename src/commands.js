// Driving an exported map from the page around it.
//
// A static export has no Python behind it, so the verbs that change what a map
// shows -- select, highlight, hide -- had nobody to run them: a page could hear a
// click through the bridge but not answer one. This runs those verbs in the page.
//
// The rules are not written a third time. Each command borrows createMapModel
// (src/model.js, held to Python's Map by the goldens) over the host's own state,
// takes the ops it emits, and feeds them to the core as the patch a kernel would
// have sent. Nothing is kept between commands, so there is no second copy of the
// map to fall out of step with the sidebar.
import { createMapModel } from "./model.js";
import { applySwiftmapPatch } from "./patch.js";

// The commands a page may send, by their Python names. Each states its complete
// result, as in Python: select with no rows restores the map.
const COMMANDS = {
    select: (m, { target, ...options }) => m.select(target, options),
    highlight: (m, { target, ...options }) => m.highlight(target, options),
    hide: (m, { target, ...criteria }) => m.hide(target, criteria),
    show: (m, { target, ...criteria }) => m.show(target, criteria),
    set_feature_styles: (m, { target, overrides, ...criteria }) =>
        m.setFeatureStyles(target, overrides, criteria),
    fit_bounds: (m, { bounds, ...options }) => m.fitBounds(bounds, options),
};

function modelOver(host) {
    return createMapModel({ from: host.state });
}

// Runs one command against a createHostStub host. An unknown command, or arguments
// the verb cannot use, warns and leaves the map as it was.
export function runMapCommand(host, command, args) {
    const run = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : null;
    if (!run) {
        console.warn(`swiftmap: unknown command ${JSON.stringify(command)}; expected one of `
            + `${Object.keys(COMMANDS).join(", ")}.`);
        return;
    }
    const model = modelOver(host);
    try {
        run(model, args || {});
    } catch (err) {
        console.warn(`swiftmap: command ${command} failed: ${err.message}`);
        return;
    }
    const ops = model.opLog.map(entry => entry.op);
    if (ops.length) {
        applyToHostLayers(host, ops);
        host.emit("msg:custom", { kind: "swiftmap_patch", ops }, []);
    }
    const fit = model.wireState().fit_bounds_request;
    if (fit !== host.get("fit_bounds_request")) host.set("fit_bounds_request", fit);
}

// Keeps the host's own `layers` current, for the next command to read: the core
// applies patches (and sidebar toggles) to a mirror of its own and never writes
// the list back. Assigned, not set(): the core already has the change.
export function applyToHostLayers(host, ops) {
    host.state.layers = applySwiftmapPatch({ layers: host.state.layers }, ops).layers;
}

// The clicked feature with its own row of properties -- Python's clicked_feature()
// -- or null for a click on open map.
export function clickedFeature(host) {
    return modelOver(host).featureAt(host.get("clicked_layer_id"), host.get("selected_index"));
}
