/**
 * Tier 2: the sidebar tree, in jsdom.
 *
 * renderSidebarControls is 426 lines of DOM construction that only touches Leaflet to call
 * fitBounds, so a stubbed model and map cover all of it without a browser: the folder tree,
 * checkbox vs radio, propagated visibility, and what gets written back on a toggle.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { renderSidebarControls } from "../src/sidebar.js";
import { sendLayerWrite } from "../src/core.js";
import { makeModel, makeMap, layer } from "./helpers.mjs";

// What the core hands the sidebar, built over the test model so the existing
// assertions on model.sent / model.sets / model.saves keep reading the wire.
function contextFor(model) {
    return {
        groupConfigs: model.get("group_configs") || {},
        coordinateBuffers: model.get("coordinate_buffers") || {},
        onLayerWrite: (changes) => sendLayerWrite(model, changes),
        onGroupConfigsChange: (cfg) => {
            model.set("group_configs", { ...cfg });
            model.save_changes();
        },
    };
}

function mount(layers, groupConfigs = {}) {
    const dom = new JSDOM("<!doctype html><div id='sidebar'></div>");
    // sidebar.js reaches for document/Event at module level of the call, not import time.
    globalThis.document = dom.window.document;
    globalThis.Event = dom.window.Event;

    const model = makeModel({ layers, group_configs: groupConfigs });
    const map = makeMap();
    const el = dom.window.document.getElementById("sidebar");
    const toggles = [];
    renderSidebarControls(el, layers, contextFor(model), map, () => toggles.push(true));
    return { el, model, map, toggles, dom };
}

const labels = el => [...el.querySelectorAll("span")]
    .map(s => s.textContent).filter(t => t && !["▸", "▾"].includes(t));

const inputs = el => [...el.querySelectorAll("input")];

// --- tree construction ------------------------------------------------------------
test("a flat list renders one entry per layer", () => {
    const { el } = mount([
        layer({ id: "1", name: "Alpha", layer_group: "Layers" }),
        layer({ id: "2", name: "Bravo", layer_group: "Layers" }),
    ]);
    const text = labels(el);
    assert.ok(text.includes("Alpha") && text.includes("Bravo"));
});

test("a slash path becomes nested folders", () => {
    const { el } = mount([layer({ id: "1", name: "Ping", layer_group: "Feeds/Active" })]);
    const text = labels(el);
    assert.ok(text.includes("Feeds"), "the top folder is rendered");
    assert.ok(text.includes("Active"), "the nested folder is rendered");
    assert.ok(text.includes("Ping"), "the layer itself is rendered");
});

test("arbitrarily deep paths nest all the way down", () => {
    const { el } = mount([layer({ id: "1", name: "Leaf", layer_group: "A/B/C/D" })]);
    const text = labels(el);
    for (const part of ["A", "B", "C", "D", "Leaf"]) {
        assert.ok(text.includes(part), `${part} should appear in the tree`);
    }
});

test("layers sharing a folder are siblings under one header", () => {
    const { el } = mount([
        layer({ id: "1", name: "One", layer_group: "Feeds" }),
        layer({ id: "2", name: "Two", layer_group: "Feeds" }),
    ]);
    assert.equal(labels(el).filter(t => t === "Feeds").length, 1, "one folder header, not two");
});

// --- checkbox vs radio ------------------------------------------------------------
test("a multi-select group renders checkboxes", () => {
    const { el } = mount(
        [layer({ id: "1", name: "A", layer_group: "Overlays" })],
        { "Overlays": { multi_select: true } });
    assert.ok(inputs(el).some(i => i.type === "checkbox"));
});

test("a single-select group renders radios for its children", () => {
    const { el } = mount([
        layer({ id: "1", name: "A", layer_group: "Base" }),
        layer({ id: "2", name: "B", layer_group: "Base" }),
    ], { "Base": { multi_select: false } });
    const radios = inputs(el).filter(i => i.type === "radio");
    assert.ok(radios.length >= 2, "each member of a single-select group is a radio");
});

test("checked state mirrors the layer's visibility", () => {
    const { el } = mount([
        layer({ id: "1", name: "On", layer_group: "L", visible: true }),
        layer({ id: "2", name: "Off", layer_group: "L", visible: false }),
    ]);
    const boxes = inputs(el).filter(i => i.type === "checkbox");
    assert.ok(boxes.some(i => i.checked), "a visible layer is checked");
    assert.ok(boxes.some(i => !i.checked), "a hidden layer is unchecked");
});

// --- interaction writes back ------------------------------------------------------
// A toggle reaches Python as a swiftmap_write custom message naming only the flipped
// ids, and mutates the rendered list in place. It must NEVER set the layers trait:
// serialising the whole list made one checkbox click a 36 MB websocket frame at
// 25 tracks x 200k vertices -- past uvicorn's 16 MB cap, which closes the connection
// and ends the Shiny session. A model.set without save is just as fatal, because the
// dirty trait rides out with the next save_changes (any pan).

const visibilityOps = model => model.sent
    .filter(m => m.content && m.content.kind === "swiftmap_write")
    .flatMap(m => m.content.ops);

test("unticking a layer sends a targeted write, not the layers trait", () => {
    const rendered = [layer({ id: "L1", name: "Alpha", layer_group: "Feeds" })];
    const { el, model } = mount(rendered);
    const box = inputs(el).find(i => i.type === "checkbox" && i.name.includes("L1"));
    assert.ok(box, "the layer has its own checkbox");

    box.checked = false;
    box.dispatchEvent(new globalThis.Event("change"));

    assert.deepEqual(visibilityOps(model),
        [{ op: "set", id: "L1", fields: { visible: false } }],
        "exactly one field-level op crosses the wire");
    assert.equal(rendered[0].visible, false, "the rendered list is flipped in place");
    assert.ok(!model.sets.some(([k]) => k === "layers"),
        "the layers trait is never written -- that write scales with the map");
    assert.ok(model.saves > 0, "group_configs still commits through the trait");
});

test("toggling a layer runs the re-render callback", () => {
    const { el, toggles } = mount([layer({ id: "L1", name: "Alpha", layer_group: "Feeds" })]);
    const box = inputs(el).find(i => i.type === "checkbox" && i.name.includes("L1"));
    box.checked = false;
    box.dispatchEvent(new globalThis.Event("change"));
    assert.equal(toggles.length, 1, "the map is asked to redraw");
});

test("selecting one radio turns its siblings off", () => {
    const layers = [
        layer({ id: "B1", name: "Streets", layer_group: "Base", visible: true }),
        layer({ id: "B2", name: "Satellite", layer_group: "Base", visible: false }),
    ];
    const { el, model } = mount(layers, { "Base": { multi_select: false } });

    const radios = inputs(el).filter(i => i.type === "radio");
    const target = radios[radios.length - 1];
    target.checked = true;
    target.dispatchEvent(new globalThis.Event("change"));

    assert.equal(layers.filter(l => l.visible).length, 1,
        "exactly one member of a single-select group stays on");
    assert.deepEqual(visibilityOps(model), [
        { op: "set", id: "B1", fields: { visible: false } },
        { op: "set", id: "B2", fields: { visible: true } },
    ], "the write names both flips and nothing else");
});

test("ticking a folder writes its visibility into group_configs", () => {
    const { el, model } = mount([layer({ id: "1", name: "Ping", layer_group: "Feeds" })]);
    const folderBox = inputs(el).find(i => i.name.startsWith("group_"));
    assert.ok(folderBox, "the folder has its own checkbox");

    folderBox.checked = false;
    folderBox.dispatchEvent(new globalThis.Event("change"));

    const written = model.sets.filter(([k]) => k === "group_configs").pop();
    assert.ok(written, "folder visibility lives in group_configs, not on the layer");
    assert.equal(written[1]["Feeds"].visible, false);
});

test("checking a layer fits the map to its bounds", () => {
    const { el, map } = mount([
        layer({ id: "L1", name: "Alpha", layer_group: "Feeds",
                visible: false, bounds: [[35.9, -5.4], [36.2, -5.1]] }),
    ]);
    const box = inputs(el).find(i => i.type === "checkbox" && i.name.includes("L1"));
    box.checked = true;
    box.dispatchEvent(new globalThis.Event("change"));
    assert.deepEqual(map.calls.fitBounds.pop(), [[35.9, -5.4], [36.2, -5.1]]);
});

// --- visual inheritance -----------------------------------------------------------
test("entries under a switched-off folder are dimmed", () => {
    const { el } = mount(
        [layer({ id: "1", name: "Ping", layer_group: "Feeds" })],
        { "Feeds": { visible: false } });
    const dimmed = [...el.querySelectorAll("div")].filter(d => d.style.opacity === "0.5");
    assert.ok(dimmed.length > 0, "a hidden parent greys out what is beneath it");
});

test("the basemaps folder has no checkbox of its own", () => {
    // Basemaps are mutually exclusive by construction, so the folder is not toggleable.
    const { el } = mount([layer({ id: "1", name: "OSM", type: "basemap", layer_group: "Basemaps" })]);
    assert.ok(!inputs(el).some(i => i.name === "group_Basemaps"));
});

// --- rendering is repeatable ------------------------------------------------------
test("re-rendering replaces the tree rather than appending to it", () => {
    const layers = [layer({ id: "1", name: "Alpha", layer_group: "Feeds" })];
    const { el, model, map } = mount(layers);
    const before = el.querySelectorAll("input").length;
    renderSidebarControls(el, layers, model, map, () => {});
    assert.equal(el.querySelectorAll("input").length, before, "no duplicated controls");
});

// --- toggles target the rendered list, not the trait --------------------------------
// The sidebar renders from the list core.js keeps locally, which patches update in place.
// Python's _set_trait_quietly deliberately skips the notification, so the frontend's copy
// of the `layers` trait never advances past the initial state message. A handler that
// worked from the trait would silently drop every layer added after display: the toggle
// matches no id and the layer never hides. The rendered list is flipped in place and the
// flip crosses the wire as a swiftmap_write op naming just that id.

/** Mounts with the rendered list deliberately ahead of the model, as a patch leaves it. */
function mountDiverged(rendered, inModel, groupConfigs = {}) {
    const dom = new JSDOM("<!doctype html><div id='sidebar'></div>");
    globalThis.document = dom.window.document;
    globalThis.Event = dom.window.Event;
    const model = makeModel({ layers: inModel, group_configs: groupConfigs });
    const el = dom.window.document.getElementById("sidebar");
    renderSidebarControls(el, rendered, contextFor(model), makeMap(), () => {});
    return { el, model, rendered };
}

const boxFor = (el, name) => inputs(el).find(
    i => i.parentElement.textContent.includes(name));

test("toggling a patch-added layer targets that layer, not the stale trait", () => {
    const base = layer({ id: "a", name: "Base", layer_group: "Layers" });
    const added = layer({ id: "s1", name: "Search Result", layer_group: "Layers" });
    const { el, model, rendered } = mountDiverged([base, added], [base]);

    boxFor(el, "Search Result").click();

    assert.deepEqual(visibilityOps(model),
        [{ op: "set", id: "s1", fields: { visible: false } }],
        "the write names the patch-added id the trait has never heard of");
    assert.equal(rendered.find(l => l.id === "s1").visible, false, "and it actually hides");
});

test("a toggle never writes the layers trait at all", () => {
    // The old failure was subtler -- writing the trait's stale copy dropped every
    // patch-added layer. Now any layers write is wrong twice over: it can carry the
    // stale list, and at scale the frame alone ends the session.
    const base = layer({ id: "a", name: "Base", layer_group: "Layers" });
    const added = layer({ id: "s1", name: "Search Result", layer_group: "Layers" });
    const { el, model } = mountDiverged([base, added], [base]);

    boxFor(el, "Search Result").click();

    assert.ok(!model.sets.some(([k]) => k === "layers"),
        "nothing may write the layers trait on a toggle");
});

test("untoggling a patch-added layer leaves its siblings alone", () => {
    const base = layer({ id: "a", name: "Base", layer_group: "Layers" });
    const added = layer({ id: "s1", name: "Search Result", layer_group: "Layers" });
    const { el, model, rendered } = mountDiverged([base, added], [base]);

    boxFor(el, "Search Result").click();

    assert.equal(rendered.find(l => l.id === "a").visible, true);
    assert.equal(visibilityOps(model).length, 1, "and no op touches the sibling");
});

test("a radio layer added by patch can still be selected", () => {
    // Radios route through the same write-back, so they failed identically -- the symptom
    // just looked like radio semantics rather than a stale read.
    const first = layer({ id: "a", name: "Alpha", layer_group: "Modes" });
    const added = layer({ id: "b", name: "Bravo", layer_group: "Modes", visible: false });
    const { el, model, rendered } = mountDiverged([first, added], [first],
        { Modes: { visible: true, multi_select: false } });

    boxFor(el, "Bravo").click();

    assert.equal(rendered.find(l => l.id === "b").visible, true, "the selected radio turns on");
    assert.equal(rendered.find(l => l.id === "a").visible, false, "and its sibling turns off");
    assert.deepEqual(visibilityOps(model).map(o => o.id).sort(), ["a", "b"],
        "both flips cross the wire");
});

test("toggling still works when the trait and the rendered list agree", () => {
    // The undiverged path, so the fix is not just moving the failure somewhere else.
    const layers = [layer({ id: "a", name: "Alpha", layer_group: "Layers" })];
    const { el, model, rendered } = mountDiverged(layers, layers);

    boxFor(el, "Alpha").click();

    assert.equal(rendered.find(l => l.id === "a").visible, false);
    assert.deepEqual(visibilityOps(model),
        [{ op: "set", id: "a", fields: { visible: false } }]);
});

// --- the time control -------------------------------------------------------------
// Pure DOM like the sidebar, so jsdom covers it: creation, teardown, seeking, and the
// handler contract. Playback timing and WebGL filtering live in tiers 1 and 3.
import { renderTimeControl } from "../src/timecontrol.js";

function mountTime(state, handlers = {}) {
    const dom = new JSDOM("<!doctype html><div id='host'></div>");
    globalThis.document = dom.window.document;
    const host = dom.window.document.getElementById("host");
    const el = renderTimeControl(host, state, {
        onSeek: () => {}, onPlayToggle: () => {}, onLoopToggle: () => {}, onSpeed: () => {},
        ...handlers,
    });
    return { host, el, dom };
}

const T0 = Date.UTC(2026, 0, 1);
const DAY = 24 * 3600 * 1000;

test("the control renders once ticks exist", () => {
    const { el } = mountTime({ ticks: [T0, T0 + DAY], index: 0, playing: false, speed: 1 });
    assert.ok(el.querySelector(".swiftmap-time-slider"));
    assert.equal(el.querySelector(".swiftmap-time-slider").max, "1");
    assert.equal(el.querySelector(".swiftmap-time-label").textContent,
        "2026-01-01 00:00:00Z", "dates display in UTC with the Z said out loud");
});

test("no ticks means no control, and an existing one is torn down", () => {
    const { host } = mountTime({ ticks: [T0], index: 0 });
    assert.ok(host.querySelector(".swiftmap-time-control"));
    renderTimeControl(host, { ticks: [] }, {});
    assert.equal(host.querySelector(".swiftmap-time-control"), null,
        "clearing the last time layer removes the slider");
});

test("re-rendering updates the one control rather than stacking a second", () => {
    const { host } = mountTime({ ticks: [T0, T0 + DAY], index: 0 });
    renderTimeControl(host, { ticks: [T0, T0 + DAY], index: 1 }, {});
    assert.equal(host.querySelectorAll(".swiftmap-time-control").length, 1);
    assert.equal(host.querySelector(".swiftmap-time-slider").value, "1");
});

test("dragging the slider reports the tick index", () => {
    const seeks = [];
    const { el, dom } = mountTime({ ticks: [T0, T0 + DAY, T0 + 2 * DAY], index: 0 },
        { onSeek: i => seeks.push(i) });
    const slider = el.querySelector(".swiftmap-time-slider");
    slider.value = "2";
    slider.dispatchEvent(new dom.window.Event("input"));
    assert.deepEqual(seeks, [2]);
});

test("play state is reflected, not owned, by the button", () => {
    const { el } = mountTime({ ticks: [T0], index: 0, playing: true });
    assert.equal(el.querySelector(".swiftmap-time-play").getAttribute("aria-label"), "Pause");
    renderTimeControl(el.parentElement, { ticks: [T0], index: 0, playing: false }, {});
    assert.equal(el.querySelector(".swiftmap-time-play").getAttribute("aria-label"), "Play");
});

test("the loop button reads as a toggle, not a reset", () => {
    // It was a bare ↻ -- the refresh glyph -- and got read as "send time back to the
    // start". Pressed styling plus aria-pressed make it legible as a mode that stays on.
    const { el } = mountTime({ ticks: [T0], index: 0, loop: false });
    const loop = el.querySelector(".swiftmap-time-loop");
    assert.equal(loop.getAttribute("aria-pressed"), "false");
    assert.equal(loop.title, "Loop: off");
    renderTimeControl(el.parentElement, { ticks: [T0], index: 0, loop: true }, {});
    assert.equal(loop.getAttribute("aria-pressed"), "true");
    assert.equal(loop.title, "Loop: on");
    assert.ok(loop.classList.contains("active"));
});

test("the step buttons ask the handlers to move one tick", () => {
    const seeks = [];
    const { el } = mountTime({ ticks: [T0, T0 + DAY, T0 + 2 * DAY], index: 1 }, {
        onStepBack: () => seeks.push("back"),
        onStepForward: () => seeks.push("fwd"),
    });
    el.querySelector(".swiftmap-time-back").click();
    el.querySelector(".swiftmap-time-fwd").click();
    assert.deepEqual(seeks, ["back", "fwd"]);
});

test("the button bar carries the timedimension layout", () => {
    // back | play | forward | loop as one joined group, then date, slider, speed --
    // the shape users of the folium apps already know.
    const { el } = mountTime({ ticks: [T0], index: 0 });
    const kids = [...el.querySelector(".swiftmap-time-buttons").children]
        .map(b => b.className);
    assert.deepEqual(kids, ["swiftmap-time-back", "swiftmap-time-play",
                            "swiftmap-time-fwd", "swiftmap-time-loop"]);
});

test("one slider serves however many time layers exist", () => {
    // The control renders from merged state -- ticks spanning every layer -- so a second
    // time layer widens the range instead of adding a second control.
    const { host } = mountTime({ ticks: [T0, T0 + DAY], index: 0 });
    renderTimeControl(host, { ticks: [T0, T0 + DAY, T0 + 9 * DAY], index: 0 }, {});
    assert.equal(host.querySelectorAll(".swiftmap-time-control").length, 1);
    assert.equal(host.querySelector(".swiftmap-time-slider").max, "2");
});

test("the control sits where the config says", () => {
    const { el } = mountTime({ ticks: [T0], index: 0, position: "bottom-right" });
    assert.equal(el.style.bottom, "10px");
    assert.equal(el.style.right, "10px");
    assert.equal(el.style.top, "");
});

test("moving the control clears the previous anchor", () => {
    // Every position writes every property, so bottom-right to top-center cannot leave
    // a stale `right` pinning it to the corner.
    const { host } = mountTime({ ticks: [T0], index: 0, position: "bottom-right" });
    renderTimeControl(host, { ticks: [T0], index: 0, position: "top-center" }, {});
    const el = host.querySelector(".swiftmap-time-control");
    assert.equal(el.style.right, "");
    assert.equal(el.style.bottom, "");
    assert.equal(el.style.top, "10px");
    assert.equal(el.style.left, "50%");
});

test("no position means top-center, and nonsense falls back to it", () => {
    const { el } = mountTime({ ticks: [T0], index: 0 });
    assert.equal(el.style.top, "10px");
    const { el: el2 } = mountTime({ ticks: [T0], index: 0, position: "over-there" });
    assert.equal(el2.style.top, "10px");
    assert.equal(el2.style.left, "50%");
});

// --- the track: span, ruler, trail handle -------------------------------------------
const H = 3600 * 1000;
const trackState = (over = {}) => ({
    ticks: [T0, T0 + H, T0 + 2 * H, T0 + 3 * H], index: 3,
    periodMs: H, gridMs: H / 2, window: null, ...over,
});

test("the window span shows one period by default", () => {
    const { el } = mountTime(trackState());
    const span = el.querySelector(".swiftmap-time-span");
    // thumb at 3h of a 3h bar; one 1h period back = 2/3 of the track
    assert.equal(span.style.left, "66.67%");
    assert.equal(span.style.width, "33.33%");
    assert.ok(!span.classList.contains("override"));
});

test("a dragged window widens the span and marks it as an override", () => {
    const { el } = mountTime(trackState({ window: "PT2H30M" }));
    const span = el.querySelector(".swiftmap-time-span");
    assert.equal(span.style.left, "16.67%", "2.5h back on a 3h bar");
    assert.ok(span.classList.contains("override"));
});

test("the trail handle parks on the thumb until a window is dragged out", () => {
    const { el } = mountTime(trackState());
    const trail = el.querySelector(".swiftmap-time-trail");
    assert.equal(parseFloat(trail.style.left), 100, "on the thumb: not grabbed");
    assert.ok(!trail.classList.contains("active"));
    renderTimeControl(el.parentElement, trackState({ window: "PT1H" }), {});
    assert.equal(trail.style.left, "66.67%");
    assert.ok(trail.classList.contains("active"));
    assert.equal(trail.getAttribute("aria-valuetext"), "PT1H");
});

test("the ruler draws labelled majors and silent minors", () => {
    const { el } = mountTime(trackState());
    const marks = el.querySelectorAll(".swiftmap-time-mark");
    const majors = el.querySelectorAll(".swiftmap-time-mark.major");
    const labels = el.querySelectorAll(".swiftmap-time-mark-label");
    assert.equal(majors.length, 4, "one per interval boundary");
    assert.equal(marks.length - majors.length, 3, "one 30-min minor inside each hour");
    assert.ok(labels.length >= 1 && labels.length <= 4);
    assert.ok([...labels].every(l => /^\d\d:\d\d$/.test(l.textContent)),
        "hourly intervals label as HH:MM");
});

test("keyboard on the trail handle steps the window one grid at a time", () => {
    const commits = [];
    const { el, dom } = mountTime(trackState(),
        { onWindowCommit: iso => commits.push(iso) });
    const trail = el.querySelector(".swiftmap-time-trail");
    trail.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowLeft" }));
    renderTimeControl(el.parentElement, trackState({ window: "PT30M" }),
        { onWindowCommit: iso => commits.push(iso) });
    trail.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Delete" }));
    assert.deepEqual(commits, ["PT30M", null],
        "one 30-min grid step out, then cleared back to per-layer control");
});

test("a calendar period hides the trail handle rather than lying", () => {
    const { el } = mountTime(trackState({ periodMs: null, gridMs: null }));
    assert.equal(el.querySelector(".swiftmap-time-trail").style.display, "none",
        "months have no fixed width, so there is no honest grid to drag on");
});


// --- collapse state is per sidebar --------------------------------------------------
test("two sidebars on one page keep separate collapse state", () => {
    // collapsedPaths lived at module scope, so two maps on one page shared it:
    // collapsing a folder in one collapsed it in the other. Now keyed per sidebar
    // element, as the legend keeps its own, and surviving the re-render every sync
    // performs.
    const dom = new JSDOM("<!doctype html><div id='a'></div><div id='b'></div>");
    globalThis.document = dom.window.document;
    globalThis.Event = dom.window.Event;
    const layers = [layer({ id: "1", name: "Ping", layer_group: "Feeds/Active" })];
    const ctx = () => ({ groupConfigs: {}, coordinateBuffers: {},
                         onLayerWrite() {}, onGroupConfigsChange() {} });
    const a = dom.window.document.getElementById("a");
    const b = dom.window.document.getElementById("b");
    const render = () => {
        renderSidebarControls(a, layers, ctx(), makeMap(), () => {});
        renderSidebarControls(b, layers, ctx(), makeMap(), () => {});
    };
    const arrowOf = el => [...el.querySelectorAll("span")]
        .find(s => ["▸", "▾"].includes(s.textContent)).textContent;

    render();
    assert.equal(arrowOf(a), "▾");
    assert.equal(arrowOf(b), "▾");

    // Collapse "Feeds" in A by clicking its header row.
    [...a.querySelectorAll("span")].find(s => s.textContent === "Feeds").parentElement.click();
    render();                                       // every sync re-renders both
    assert.equal(arrowOf(a), "▸", "A's folder stays collapsed across a re-render");
    assert.equal(arrowOf(b), "▾", "B's folder is untouched -- the state is per sidebar");
});

test("a merged entry's checkbox cascades into its members (round-3 gap H)", () => {
    // The renderer draws a member when the group AND its own flag agree, so a
    // box that wrote only the group flag was a dead control once select() had
    // left the members false -- re-checking it brought nothing back.
    const group = layer({
        id: "dw1", type: "group", name: "Dwell 1", layer_group: "Dwells", visible: true,
        layers: [
            { id: "a", type: "polygon", name: "Dwell 1", visible: false },
            { id: "b", type: "markers", name: "Dwell 1", visible: false },
        ],
    });
    const { el, model } = mount([group]);
    const box = inputs(el).find(i => i.type === "checkbox" && i.name.includes("dw1"));
    assert.ok(box, "the merged entry renders one checkbox");
    assert.equal(box.checked, false,
        "and it starts unchecked -- the entry draws nothing (round-4 gap J)");

    box.checked = true;
    box.dispatchEvent(new globalThis.Event("change"));

    assert.deepEqual(visibilityOps(model), [
        { op: "set", id: "a", fields: { visible: true } },
        { op: "set", id: "b", fields: { visible: true } },
    ], "the members flip with the entry (the group flag was already true)");
    assert.ok(group.layers.every(sub => sub.visible), "members draw again");
});

test("a merged entry's checkbox reads what the entry draws (round-4 gap J)", () => {
    // select() leaves members false with the group flag true; a box read from
    // the group flag alone claims layers that are dark, and the first click on
    // the lie is a visual no-op.
    const dark = layer({
        id: "dk1", type: "group", name: "Dwell 1", layer_group: "Dwells", visible: true,
        layers: [{ id: "a", type: "polygon", name: "Dwell 1", visible: false },
                 { id: "b", type: "markers", name: "Dwell 1", visible: false }],
    });
    const lit = layer({
        id: "lt1", type: "group", name: "Dwell 2", layer_group: "Dwells", visible: true,
        layers: [{ id: "c", type: "polygon", name: "Dwell 2", visible: true }],
    });
    const { el } = mount([dark, lit]);
    const box = (id) => inputs(el).find(i => i.type === "checkbox" && i.name.includes(id));
    assert.equal(box("dk1").checked, false, "an entry drawing nothing reads unchecked");
    assert.equal(box("lt1").checked, true, "an entry drawing something reads checked");
});
// --- collapsing the whole control to its title ----------------------------------------
test("the control collapses to its title and stays collapsed across re-renders", () => {
    const layers = [layer({ id: "1", name: "Alpha", layer_group: "Layers" })];
    const { el, model, map, dom } = mount(layers);
    const toggle = () => el.querySelector(".swiftmap-panel-toggle");
    assert.equal(toggle().getAttribute("aria-expanded"), "true");
    toggle().dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    assert.ok(el.textContent.includes("Layers Control"), "the title stays");
    assert.ok(!el.textContent.includes("Alpha"), "the tree is gone");
    assert.equal(inputs(el).length, 0);
    assert.equal(el.style.width, "auto", "the box takes the title's width, not the tree's");
    assert.equal(toggle().getAttribute("aria-expanded"), "false");
    // Every sync re-renders the control from scratch; the fold must survive it.
    renderSidebarControls(el, layers, contextFor(model), map, () => {});
    assert.ok(!el.textContent.includes("Alpha"), "still collapsed after a sync");
    toggle().dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    assert.ok(el.textContent.includes("Alpha"), "expanding brings the tree back");
    assert.equal(el.style.width, "", "and the stylesheet's width");
});

test("collapsing one map's control leaves another map's open", () => {
    const layers = [layer({ id: "1", name: "Alpha", layer_group: "Layers" })];
    const a = mount(layers);
    const b = mount(layers);
    a.el.querySelector(".swiftmap-panel-toggle")
        .dispatchEvent(new a.dom.window.Event("click", { bubbles: true }));
    assert.ok(!a.el.textContent.includes("Alpha"));
    assert.ok(b.el.textContent.includes("Alpha"));
});

test("two maps on one page each keep their own radio selection", () => {
    // Radios sharing a name in one document are one set to the browser, and the
    // name was only the folder path: rendering a second map's Basemaps unticked
    // the first's, whose basemap was still drawn.
    const dom = new JSDOM("<!doctype html><div id='a'></div><div id='b'></div>");
    globalThis.document = dom.window.document;
    globalThis.Event = dom.window.Event;
    const mountIn = (id) => {
        const layers = [
            layer({ id: "1", name: "Light", layer_group: "Basemaps", visible: true }),
            layer({ id: "2", name: "Dark", layer_group: "Basemaps", visible: false }),
        ];
        const model = makeModel({ layers, group_configs: { "Basemaps": { multi_select: false } } });
        const el = dom.window.document.getElementById(id);
        const render = () => renderSidebarControls(el, layers, contextFor(model), makeMap(), () => {});
        render();
        return { el, render };
    };
    const picked = ({ el }) => inputs(el).map(i => i.checked);

    const a = mountIn("a");
    const b = mountIn("b");
    assert.deepEqual(picked(a), [true, false], "A keeps its selection once B renders");
    assert.deepEqual(picked(b), [true, false]);

    inputs(b.el)[1].click();
    assert.deepEqual(picked(b), [false, true], "within one map the radios stay exclusive");
    assert.deepEqual(picked(a), [true, false], "picking in B leaves A alone");

    a.render();                                     // every sync re-renders
    assert.deepEqual(picked(a), [true, false]);
    assert.deepEqual(picked(b), [false, true], "A's re-render leaves B alone");
});
