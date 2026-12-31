// createMapModel: the authoring surface in JS.
//
// Phase 3's first stage. The rendering core (createSwiftMap) has been
// framework-agnostic since Phase 2, but everything that BUILDS what it renders --
// add_circle_markers, the merge rule, bounds, the buffer packing -- lived only in
// Python, so a JS app hand-wrote configs at every call site or grew a model layer
// of its own (react_test_app/GAPS.md, gap 1). This is that layer, in the core,
// with Python's Map as its specification.
//
// CONFORMANCE, not translation: there is no runtime bridge between the two sides
// (the server has no JS engine, the browser no Python), so the rules exist twice
// and are held together by golden fixtures. scripts/authoring_goldens.py builds
// canonical scenarios through the real Python Map and commits the exact state and
// buffers; tests/test_authoring_goldens.py keeps Python matching them, and
// test/tier1-model.test.mjs keeps THIS FILE matching them, byte-for-byte on
// buffers. A rule changed on either side breaks a suite loudly.
//
// The shape is Python's, deliberately: mutate the model, then snapshot. Mutators
// rebuild the arrays they touch, so a snapshot's identities change exactly when
// something changed -- what React needs, and the same invariant Python's
// transport keeps for its own reasons.
//
// Covered so far: the builders (circle markers, pin markers, lines, polygons)
// over column-dict / row-object / coordinate-pair inputs; default folders and
// group_configs; radio seeding; the merge promotion; bounds and the auto-fit
// union; data-driven colour and size with their legend blocks; findLayers /
// getLayer; hide / show / select / setLayersVisibility; removeLayers; and
// updateLayer -- attributes, data replace, and the append delta whose wire cost
// is the batch, not the layer. Every mutation EMITS the same ops Python's
// transport emits (model.opLog records them; the onPatch option streams them),
// so a live consumer can forward deltas to applyPatch and the op-stream goldens
// pin the wire byte-for-byte. Still to come: WKT/GeoJSON ingestion,
// labels/feature styles/highlight, time layers, the basemap catalogue.

import { layersBoundsUnion } from "./utils.js";
import { featureMask } from "./packed.js";
import { resolveColormap, dataDrivenColors, dataDrivenRadii,
         dataDrivenLegend, dataDrivenSizeLegend, rgbHex,
         COLORMAPS, DEFAULT_COLORMAP } from "./colormaps.js";
import { isValidPeriod, normalizeLayerTimes, parseTimestamp, detectTimeFields } from "./times.js";
import { XYZ, ALIASES as BASEMAP_ALIASES, PRESETS, WMS,
         DEFAULT_BASEMAPS, queryKey } from "./basemap-catalog.js";
import { featuresOf, pointPairsOf, linePartsOf, polygonPartsOf, parseWKT,
         POINT_GEOMETRY, LINE_GEOMETRY, POLYGON_GEOMETRY } from "./geo.js";
import { lineBounds, DEFAULT_BEND } from "./linepath.js";
import { boxIntoWorld, intoWorld, normalizeWrapLon, outerBounds, outerRings,
         worldWest } from "./world.js";
import { POINTS, LINES, AREAS, STYLE_KEYS, normalizeStyle, popStyleOptions,
         resolveStyles, resolveFeatureLabels, resolveFeatureLabel,
         warnOnUndrawnOptions } from "./style.js";

// Per-type style defaults (Python's _STYLE_DEFAULTS): what a layer draws with
// when nothing is said. Polygon fill colour deliberately absent -- it appears
// on the config only when given.
// (A point's fill, outline and opacity are likewise absent: present on the config
// is what turns its solid disc into an outlined one.)
const STYLE_DEFAULTS = {
    circle_markers: { color: "#3388ff" },
    markers: { color: "#e61a26" },
    polyline: { color: "#3388ff", weight: 3, opacity: 1.0 },
    polygon: { color: "#3388ff", fill_opacity: 0.2, weight: 3, opacity: 1.0 },
};

// Mirrors TIME_POSITIONS in swiftmap/mapops/time.py and POSITIONS in
// src/timecontrol.js; the sets must not drift.
const TIME_POSITIONS = new Set([
    "top-left", "top-center", "top-right", "left-center", "right-center",
    "bottom-left", "bottom-center", "bottom-right",
]);

// An option under either naming convention: the JS surface takes camelCase, the
// wire and anyone porting Python code takes snake_case, both mean the same thing.
function opt(options, camel, snake, fallback) {
    if (options[camel] !== undefined) return options[camel];
    if (options[snake] !== undefined) return options[snake];
    return fallback;
}

function packPairs(pairs) {
    const flat = new Float64Array(pairs.length * 2);
    for (let i = 0; i < pairs.length; i++) {
        flat[i * 2] = pairs[i][0];
        flat[i * 2 + 1] = pairs[i][1];
    }
    return new DataView(flat.buffer);
}

function boundsOfPairs(pairs) {
    if (!pairs.length) return null;
    let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
    for (const [lat, lon] of pairs) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
    }
    return [[minLat, minLon], [maxLat, maxLon]];
}

const LAT_NAMES = ["lat", "latitude", "y"];
const LON_NAMES = ["lon", "lng", "long", "longitude", "x"];

function findColumn(keys, wanted, explicit) {
    if (explicit) return explicit;
    const lower = keys.map(k => k.toLowerCase());
    for (const name of wanted) {
        const i = lower.indexOf(name);
        if (i !== -1) return keys[i];
    }
    return null;
}

// A polygon or line layer in the packed format (src/packed.js).
function isPackedLayer(layer) {
    return (layer.type === "polygon" || layer.type === "polyline")
        && Number.isInteger(layer.feature_count);
}

function isGeometryInput(data) {
    return typeof data === "string"
        || (data && typeof data === "object" && !Array.isArray(data)
            && typeof data.type === "string");
}

// Python's WKT column-name guesses, verbatim; a candidate only counts when its
// values actually parse as WKT of the right family.
const WKT_COL_CANDIDATES = ["wkt", "geometry", "geom", "shape", "coords",
                            "coordinates", "locations"];

// The tabular front door for the vector builders: a columnar object or an
// array of row objects whose WKT column carries the geometry, mirrored from
// Python's tabular tier (React round-8 R: a table THREW from addPolygon where
// a point layer would warn). Returns a FeatureCollection, "warned" after
// telling the user why nothing was added, or null when the input is not
// tabular at all.
function tabularVectorInput(data, family, label) {
    let columns = null;
    if (Array.isArray(data) && data.length && typeof data[0] === "object"
            && data[0] !== null && !Array.isArray(data[0])) {
        const keys = [...new Set(data.flatMap(row => Object.keys(row)))];
        columns = Object.fromEntries(
            keys.map(k => [k, data.map(row => row[k] ?? null)]));
    } else if (data && typeof data === "object" && !Array.isArray(data)
            && Object.keys(data).length
            && Object.values(data).every(v => Array.isArray(v))) {
        columns = data;
    }
    if (!columns) return null;

    const names = Object.keys(columns);
    const wktCol = WKT_COL_CANDIDATES
        .map(c => names.find(n => n.toLowerCase() === c))
        .find(n => n && (columns[n] || []).some(
            v => typeof v === "string" && parseWKT(v)));
    if (!wktCol) {
        console.warn(`swiftmap: ${label}: the supplied table has no WKT geometry `
            + `column (looked for ${WKT_COL_CANDIDATES.join(", ")}). Tabular `
            + `lat/lon grouping and H3 cell columns are Python-side; in JS, hand `
            + `the builder WKT strings, GeoJSON, or coordinate rings. No layer `
            + `was added.`);
        return "warned";
    }
    const others = names.filter(n => n !== wktCol);
    const n = Math.max(...names.map(k => columns[k].length));
    const features = [];
    for (let i = 0; i < n; i++) {
        const geometry = typeof columns[wktCol][i] === "string"
            ? parseWKT(columns[wktCol][i]) : null;
        if (!geometry || !family.has(geometry.type)) continue;
        features.push({
            type: "Feature", geometry,
            properties: Object.fromEntries(
                others.map(k => [k, columns[k][i] ?? null])),
        });
    }
    return { type: "FeatureCollection", features };
}

// Origin/destination tables, mirrored from Python's _linepath.py: the usual names for
// the two ends of a row, in either order ("from_lat", "lat_from", "originLatitude").
const END_COLUMN_OPTIONS = [["fromLatCol", "from_lat_col"], ["fromLonCol", "from_lon_col"],
                            ["toLatCol", "to_lat_col"], ["toLonCol", "to_lon_col"]];
const END_COLUMN_NAMES = [["from", "to"], ["start", "end"], ["origin", "destination"],
                          ["origin", "dest"], ["orig", "dest"], ["source", "target"],
                          ["source", "dest"], ["src", "dst"]];

function guessEndColumns(names) {
    const byName = new Map(names.map(n => [n.toLowerCase().replace(/[^a-z0-9]/g, ""), n]));
    const find = (end, axis) => {
        for (const a of axis) {
            const hit = byName.get(end + a) ?? byName.get(a + end);
            if (hit !== undefined) return hit;
        }
        return null;
    };
    const lat = ["lat", "latitude"], lon = ["lon", "lng", "long", "longitude"];
    for (const [start, stop] of END_COLUMN_NAMES) {
        const found = [find(start, lat), find(start, lon), find(stop, lat), find(stop, lon)];
        if (found.every(c => c !== null)) return found;
    }
    return null;
}

function endColumnsOf(options) {
    return END_COLUMN_OPTIONS.map(([camel, snake]) => opt(options, camel, snake) ?? null);
}

// One two-vertex line per row, { feats, columns }, or null when `data` is not an
// origin/destination table. `ends.named` are the caller's column options; without
// them names are guessed only when `ends.guess` is set, as a curved layer does.
function endpointInput(data, ends, label) {
    const named = ends.named || [];
    const anyNamed = named.some(Boolean);
    if (!anyNamed && !ends.guess) return null;
    let rows = null;
    if (Array.isArray(data)) {
        if (data.length && data.every(r => r && typeof r === "object" && !Array.isArray(r))) {
            rows = data;
        }
    } else if (data && typeof data === "object" && !isGeometryInput(data)) {
        const cols = Object.entries(data).filter(([, v]) => Array.isArray(v));
        const n = cols.length ? Math.min(...cols.map(([, v]) => v.length)) : 0;
        rows = Array.from({ length: n }, (_, i) =>
            Object.fromEntries(cols.map(([k, v]) => [k, v[i]])));
    }
    if (!rows) return null;
    const names = [...new Set(rows.flatMap(r => Object.keys(r)))];
    const guessed = guessEndColumns(names);
    let cols = guessed;
    if (anyNamed) {
        cols = named.map((n, i) => n || (guessed ? guessed[i] : null));
        const absent = cols.map((c, i) => (c && names.includes(c)
            ? null : c || END_COLUMN_OPTIONS[i][0])).filter(Boolean);
        if (absent.length) {
            console.warn(`swiftmap: ${label}: an origin/destination table needs all four of `
                + `fromLatCol, fromLonCol, toLatCol, toLonCol; not found: `
                + `${absent.join(", ")}. The table has ${names.join(", ")}.`);
            return { feats: [], columns: {} };
        }
    }
    if (!cols) return null;
    const feats = [], kept = [];
    const num = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));
    for (const row of rows) {
        const [a, b, c, d] = cols.map(name => num(row[name]));
        if (![a, b, c, d].every(Number.isFinite)) continue;
        feats.push({ pairs: [[a, b], [c, d]], table: null });
        kept.push(row);
    }
    if (kept.length < rows.length) {
        console.warn(`swiftmap: ${label}: skipped ${rows.length - kept.length} of `
            + `${rows.length} rows with a missing or unreadable coordinate.`);
    }
    return { feats, columns: Object.fromEntries(names.filter(n => !cols.includes(n))
        .map(n => [n, kept.map(r => r[n] ?? null)])) };
}

// `curve` / `bend` as the config carries them -- Python's resolve_curve, verbatim.
function linePathOptions(options, label) {
    let curve = opt(options, "curve", "curve") ?? null;
    let bend = opt(options, "bend", "bend") ?? null;
    if (bend !== null) {
        const value = typeof bend === "string" && !bend.trim() ? NaN : Number(bend);
        if (!Number.isFinite(value)) {
            console.warn(`swiftmap: ${label}: bend must be a number, the arc's height as a `
                + `fraction of its length (0.2) -- got ${JSON.stringify(bend)}. `
                + `Using ${DEFAULT_BEND}.`);
        }
        bend = Number.isFinite(value) ? value : DEFAULT_BEND;
    }
    if (curve === null && bend !== null) curve = "bow";
    if (!curve) return {};
    if (curve !== "great_circle" && curve !== "bow") {
        if (curve !== true) {
            console.warn(`swiftmap: ${label}: curve must be 'great_circle' or 'bow' -- got `
                + `${JSON.stringify(curve)}. Drawing great circles.`);
        }
        curve = "great_circle";
    }
    if (curve === "bow") return { curve, bend: bend ?? DEFAULT_BEND };
    if (bend !== null) {
        console.warn(`swiftmap: ${label}: bend applies to curve='bow' only; a great `
            + `circle's shape is fixed by its ends. Ignored.`);
    }
    return { curve };
}

// Points from the three JS-native shapes: [[lat, lon], ...], a column dict
// ({lat: [...], lon: [...], other: [...]}), or rows of objects. Returns
// { pairs, properties } with the coordinate columns removed from properties.
function normalizePoints(data, options = {}) {
    const latCol = opt(options, "latCol", "lat_col");
    const lonCol = opt(options, "lonCol", "lon_col");
    if (isGeometryInput(data)) {
        const features = featuresOf(data)
            .filter(f => f.geometry && POINT_GEOMETRY.has(f.geometry.type));
        const keys = [...new Set(features.flatMap(f => Object.keys(f.properties)))];
        const pairs = [];
        const properties = Object.fromEntries(keys.map(k => [k, []]));
        for (const f of features) {
            for (const pair of pointPairsOf(f.geometry)) {
                pairs.push(pair);
                for (const k of keys) properties[k].push(f.properties[k] ?? null);
            }
        }
        return { pairs, properties };
    }
    if (Array.isArray(data) && data.length && Array.isArray(data[0])) {
        return { pairs: data.map(p => [Number(p[0]), Number(p[1])]), properties: {} };
    }
    let columns;
    if (Array.isArray(data)) {                        // rows of objects
        columns = {};
        for (const row of data) {
            for (const key of Object.keys(row)) (columns[key] = columns[key] || []);
        }
        for (const row of data) {
            for (const key of Object.keys(columns)) columns[key].push(row[key] ?? null);
        }
    } else if (data && typeof data === "object") {    // column dict
        columns = {};
        for (const [key, values] of Object.entries(data)) {
            columns[key] = Array.isArray(values) ? values.slice() : values;
        }
    } else {
        throw new Error("swiftmap model: unsupported data shape");
    }
    const keys = Object.keys(columns);
    const lat = findColumn(keys, LAT_NAMES, latCol);
    const lon = findColumn(keys, LON_NAMES, lonCol);
    if (!lat || !lon) throw new Error("swiftmap model: no lat/lon columns found");
    const n = columns[lat].length;
    const pairs = [];
    for (let i = 0; i < n; i++) pairs.push([Number(columns[lat][i]), Number(columns[lon][i])]);
    const properties = {};
    for (const key of keys) {
        if (key !== lat && key !== lon) properties[key] = columns[key];
    }
    return { pairs, properties };
}

export function createMapModel(options = {}) {
    // The same trait defaults Python's Map opens with; the auto-fit below makes
    // the opening view data-driven anyway, exactly as it does there.
    const state = {
        layers: [],
        group_configs: {},
        center: opt(options, "center", "center", [36.0, -5.35]),
        zoom: opt(options, "zoom", "zoom", 10),
        crs: opt(options, "crs", "crs", "EPSG:3857"),
        no_wrap: Boolean(opt(options, "noWrap", "no_wrap", false)),
        wrap_lon: normalizeWrapLon(opt(options, "wrapLon", "wrap_lon", 180)),
        height: opt(options, "height", "height", ""),
        auto_sync: true, sync_trigger: 0,
        show_logo: false, logo_config: {},
        show_legend: opt(options, "showLegend", "show_legend", false), legend_config: {},
        layers_control_config: {},
        show_scale: opt(options, "showScale", "show_scale", false), scale_config: {},
        show_draw: opt(options, "showDraw", "show_draw", false), draw_config: {},
        drawings: [], draw_seq: 0,
        show_click_coordinates: opt(options, "showClickCoordinates", "show_click_coordinates", false),
        time_config: {}, time_current: 0,
        fit_bounds_request: {},
    };
    let buffers = {};
    let counter = 0;
    let fitSeq = 0;
    let autoFitArmed = options.center === undefined && options.zoom === undefined;
    // Internal (src/commands.js): stand over a state some other Map authored, to run
    // the targeting verbs on its layers. Not for adding to it -- ids start at 0.
    if (options.from) {
        const { coordinate_buffers: held, ...rest } = options.from;
        Object.assign(state, rest);
        buffers = held || {};
        fitSeq = (state.fit_bounds_request || {}).seq || 0;
        autoFitArmed = false;
    }
    let autoFitBounds = null;

    // The wrap_lon a line, polygon or circle carries, and points moved into this map's
    // longitudes (src/world.js). Nothing at all on an ordinary map.
    const worldFields = () =>
        state.no_wrap || state.wrap_lon !== 180 ? { wrap_lon: state.wrap_lon } : {};
    // A line or polygon layer's own wrap_lon wins -- Python's layer_world_fields.
    const layerWorldFields = (options, label) => {
        const given = opt(options, "wrapLon", "wrap_lon") ?? null;
        if (given === null) return worldFields();
        const own = normalizeWrapLon(given, state.wrap_lon);
        if (own === state.wrap_lon) return worldFields();
        console.warn(`swiftmap: ${label}: this layer wraps at ${own} and the map at `
            + `${state.wrap_lon}. The layer keeps its own, so it may not line up with the `
            + `map's points.` + (state.no_wrap ? " The map has noWrap, so whatever falls "
            + "outside its one world is hidden." : ""));
        return { wrap_lon: own };
    };
    const pointsIntoWorld = (pairs) => (worldFields().wrap_lon === undefined ? pairs
        : pairs.map(([lat, lon]) => [lat, intoWorld(lon, worldWest(state.wrap_lon))]));

    const nextId = () => `layer_${counter++}`;

    // The wire. Every mutation emits the ops Python's transport would -- adds,
    // replaces, targeted sets, buffer (re)writes, append deltas -- in the same
    // order. opLog keeps them all; onPatch streams them to a live consumer.
    const opLog = [];
    // Bounded two ways: by count and by BUFFER BYTES -- 1000 ops of 10k-point
    // bursts held ~50 MB nothing would read again (round-3 gap I). And while a
    // consumer is attached (onPatch or a subscriber -- useSwiftMapFeed's case
    // by construction), each op has already been taken, so nothing is retained
    // at all unless retainOpLog says otherwise. clearOpLog() empties on demand.
    const maxOpLog = options.maxOpLog !== undefined ? options.maxOpLog : 1000;
    const maxOpLogBytes = options.maxOpLogBytes !== undefined
        ? options.maxOpLogBytes : 16 * 1024 * 1024;
    const retainOpLog = options.retainOpLog || false;
    let opLogBytes = 0;
    const onPatch = options.onPatch || null;
    const subscribers = new Set();
    function subscribe(fn) {
        subscribers.add(fn);
        return () => subscribers.delete(fn);
    }
    function clearOpLog() {
        opLog.length = 0;
        opLogBytes = 0;
    }
    function emit(op, buffer = null) {
        const consumed = onPatch != null || subscribers.size > 0;
        if (!consumed || retainOpLog) {
            opLog.push({ op, buffer });
            opLogBytes += buffer ? buffer.byteLength : 0;
            while (opLog.length
                    && ((Number.isFinite(maxOpLog) && opLog.length > maxOpLog)
                        || (Number.isFinite(maxOpLogBytes) && opLogBytes > maxOpLogBytes))) {
                const dropped = opLog.shift();
                opLogBytes -= dropped.buffer ? dropped.buffer.byteLength : 0;
            }
        }
        if (onPatch) onPatch(op, buffer);
        for (const fn of subscribers) fn(op, buffer);
    }

    const asBytes = (view) =>
        new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    function bytesEqual(a, b, length = null) {
        const ba = asBytes(a), bb = asBytes(b);
        const n = length != null ? length : Math.max(ba.length, bb.length);
        if (length == null && ba.length !== bb.length) return false;
        for (let i = 0; i < n; i++) if (ba[i] !== bb[i]) return false;
        return true;
    }

    // --- the rules Python's _add_child applies -------------------------------------

    function ensureGroupConfig(group, multiSelect, fallback = true) {
        const existing = state.group_configs[group];
        const isNew = !existing || existing.multi_select === undefined;
        if (isNew || multiSelect !== undefined) {
            state.group_configs = {
                ...state.group_configs,
                [group]: { ...existing,
                           multi_select: multiSelect !== undefined ? multiSelect : fallback },
            };
        }
    }

    // A single-select folder shows one layer at a time: a newcomer to a folder
    // that already shows something starts hidden -- unless it is about to JOIN a
    // same-named entry, which is one radio unit: the child inherits the entry's
    // visibility instead of splitting it against itself (round-2 gap G, shared
    // with Python and fixed there the same way).
    function radioAdjust(layer) {
        const info = state.group_configs[layer.layer_group] || {};
        if (info.multi_select !== false) return;
        const twin = state.layers.find(l => l.type !== "basemap"
            && l.name === layer.name && l.layer_group === layer.layer_group);
        if (twin) {
            layer.visible = twin.visible !== false;
            return;
        }
        const hasVisible = state.layers.some(l =>
            l.layer_group === layer.layer_group && l.visible !== false);
        if (hasVisible) layer.visible = false;
    }

    function autoFitExtend(bounds) {
        if (!autoFitArmed || !bounds) return;
        autoFitBounds = layersBoundsUnion([{ bounds }, autoFitBounds && { bounds: autoFitBounds }]);
        fitSeq += 1;
        state.fit_bounds_request = {
            bounds: [autoFitBounds[0].slice(), autoFitBounds[1].slice()],
            zoom_offset: 0, max_zoom: 15, padding: 30, seq: fitSeq,
        };
    }

    // Same name + same folder joins the existing layer: the two become one
    // collection -- a type "group" entry with the members nested under `layers`,
    // stripped of their own layer_group, and an id of the group's own. One
    // sidebar entry, selected as one unit (the merge rule Python applies).
    function place(layer) {
        const twinIndex = state.layers.findIndex(l =>
            l.type !== "basemap" && l.name === layer.name
            && l.layer_group === layer.layer_group);
        if (twinIndex === -1) {
            state.layers = [...state.layers, layer];
            emit({ op: "add", layer });
            return;
        }
        const twin = state.layers[twinIndex];
        const asMember = (config) => {
            const member = { ...config };
            delete member.layer_group;
            return member;
        };
        // A group child brings its MEMBERS to the merge (an assembled fan
        // joining an earlier entry of the same name); its own minted id is
        // discarded, exactly as Python's add_child discards it.
        const incoming = layer.type === "group"
            ? layer.layers : [asMember(layer)];
        let group;
        if (twin.type === "group") {
            group = { ...twin, layers: [...twin.layers, ...incoming] };
        } else {
            group = {
                id: nextId(), type: "group", name: layer.name,
                layer_group: layer.layer_group,
                // The group is built FROM the first member, its visibility
                // included -- a radio-hidden entry promotes to a hidden group.
                visible: twin.visible !== false,
                autobind_popup: true, autobind_tooltip: true,
                layers: [asMember(twin), ...incoming],
            };
        }
        state.layers = state.layers.map((l, i) => (i === twinIndex ? group : l));
        // Keyed by the TWIN -- the layer being replaced. A first promotion
        // mints the group a new id the mirror has never seen; keying the op
        // by it made applySwiftmapPatch append a duplicate (Python's
        // _layers_replace had the identical bug, fixed in step).
        emit({ op: "replace", id: twin.id, layer: group });
    }

    // Swaps one top-level config, emitting a whole-layer replace -- or the given
    // smaller ops when the change can be said in less (Python's _layers_replace).
    function replaceInState(existing, config, emitOps = null) {
        state.layers = state.layers.map(l => (l === existing ? config : l));
        for (const op of emitOps
                || [{ op: "replace", id: existing.id, layer: config }]) {
            emit(op);
        }
    }

    // layer_group parts, each (value, isColumn): a part naming a property key
    // resolves per feature, so one call fans into a folder tree the data drives.
    function buildGroupSpecs(layerGroup, props) {
        if (layerGroup == null) return [];
        const parts = Array.isArray(layerGroup) ? layerGroup : [layerGroup];
        return parts.filter(part => part != null)
            .map(part => [part, props != null && part in props]);
    }

    function staticGroupPath(specs, fallback) {
        if (!specs.length) return fallback;
        if (specs.some(([, isColumn]) => isColumn)) return null;
        return specs.map(([value]) => String(value)).join("/");
    }

    function resolveGroupPath(specs, props, index, fallback) {
        if (!specs.length) return fallback;
        return specs.map(([value, isColumn]) =>
            isColumn ? String(props[value][index]) : String(value)).join("/");
    }

    function applyDisplayOptions(layer, options) {
        const displayKeys = [
            ["popupFields", "popup_fields"], ["popupNames", "popup_names"],
            ["tooltipFields", "tooltip_fields"], ["tooltipNames", "tooltip_names"],
            ["popupTemplate", "popup_template"], ["tooltipTemplate", "tooltip_template"],
            ["popupStyle", "popup_style"], ["tooltipStyle", "tooltip_style"],
            ["popupMaxWidth", "popup_max_width"],
        ];
        for (const [camel, snake] of displayKeys) {
            const value = opt(options, camel, snake);
            if (value !== undefined) layer[snake] = value;
        }
    }

    // What each add was called with, so updateLayer(data=...) re-applies it to
    // new data exactly as the add did. Internal, never on the wire: Python
    // records added_with on the config; the frontend ignores it, so this side
    // keeps it out of the state instead.
    const addedWith = new Map();
    function recordAddedWith(layer, options, dataDrivenMethod, fanned = false, extras = {}) {
        const record = { parser: {}, data_opts: null, properties: null, fanned, ...extras };
        const latCol = opt(options, "latCol", "lat_col");
        const lonCol = opt(options, "lonCol", "lon_col");
        if (latCol) record.parser.lat_col = latCol;
        if (lonCol) record.parser.lon_col = lonCol;
        if (dataDrivenMethod) record.data_opts = dataOptsOf(options);
        if (options.properties) record.properties = options.properties;
        addedWith.set(layer.id, record);
    }

    // Buffer mutators REBUILD the object, as the layers list is rebuilt: props()
    // promises identities that move exactly when something changed, and an
    // in-place dict broke that promise -- a layer added after mount reached the
    // React host as config but never as geometry (round-2 gap A).
    function buffersSet(key, view) {
        buffers = { ...buffers, [key]: view };
        emit({ op: "buffer", id: key }, view);
    }

    function buffersAppend(key, tail) {
        const head = buffers[key];
        const joined = new Uint8Array((head ? head.byteLength : 0) + tail.byteLength);
        if (head) joined.set(asBytes(head), 0);
        joined.set(asBytes(tail), head ? head.byteLength : 0);
        buffers = { ...buffers, [key]: new DataView(joined.buffer) };
        emit({ op: "buffer_append", id: key }, tail);
    }

    function buffersRemove(ids) {
        const removed = Object.keys(buffers).filter(key =>
            ids.some(id => id != null && (key === id || key.startsWith(`${id}::`))));
        if (removed.length) {
            const next = { ...buffers };
            for (const key of removed) delete next[key];
            buffers = next;
        }
        for (const key of removed) emit({ op: "buffer_remove", id: key });
    }

    // Ships a recomputed per-point buffer as a TAIL when the head the client
    // holds is byte-identical, in full when the values moved, gone when there is
    // nothing left to ship -- Python's _grow_or_reset, decision and all.
    function growOrReset(key, payload, bytesPerPoint, nOld) {
        if (payload == null) {
            if (buffers[key]) buffersRemove([key]);
            return;
        }
        const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        const split = nOld * bytesPerPoint;
        const existing = buffers[key];
        if (existing && existing.byteLength === split && bytesEqual(existing, view, split)) {
            buffersAppend(key, new DataView(payload.buffer.slice(
                payload.byteOffset + split, payload.byteOffset + payload.byteLength)));
        } else {
            buffersSet(key, view);
        }
    }

    function setOrRemoveBuffer(key, payload) {
        if (payload != null) {
            const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
            if (!buffers[key] || !bytesEqual(buffers[key], view)) buffersSet(key, view);
        } else if (buffers[key]) {
            buffersRemove([key]);
        }
    }

    // --- builders --------------------------------------------------------------------

    // color_col / radius_col do three jobs in one call, exactly as in Python: the
    // buffer the GPU draws, and the legend block that describes it, from the same
    // arithmetic -- so the legend cannot disagree with the pixels (GAPS.md gap 4).
    function dataOptsOf(options) {
        return {
            color_col: opt(options, "colorCol", "color_col") ?? null,
            colormap: resolveColormap(opt(options, "colormap", "colormap") ?? null),
            vmin: opt(options, "vmin", "vmin") ?? null,
            vmax: opt(options, "vmax", "vmax") ?? null,
            color_bins: opt(options, "colorBins", "color_bins") ?? null,
            radius_col: opt(options, "radiusCol", "radius_col") ?? null,
            radius_range: opt(options, "radiusRange", "radius_range") ?? [3.0, 18.0],
        };
    }

    function addPointsLayer(type, defaultName, method, data, options) {
        const { pairs: stated, properties } = normalizePoints(data, options);
        const pairs = pointsIntoWorld(stated);
        const n = pairs.length;
        // `radius` is its own named option, as in Python, so it must not reach
        // the style pop and land twice.
        const { explicit, staticStyle } = popStyleOptions(
            { ...options, radius: undefined }, method, type);
        const { layerStyle, featureStyles } = resolveStyles(
            explicit, staticStyle, properties, n, STYLE_DEFAULTS[type]);
        // Everything data-derived resolves over the WHOLE dataset first -- an
        // auto-ranged colormap spans every point, not each folder's -- and each
        // fanned layer takes its slice, as Python's builders do.
        const dataOpts = dataOptsOf(options);
        const fallbackColor = layerStyle.color || STYLE_DEFAULTS[type].color;
        const colors = dataDrivenColors(properties, dataOpts, fallbackColor, method);
        const radii = dataDrivenRadii(properties, dataOpts, method);
        const legend = dataDrivenLegend(properties, dataOpts, fallbackColor);
        const sizeLegend = dataDrivenSizeLegend(properties, dataOpts);
        const labelOpt = opt(options, "label", "label") ?? null;
        const labels = resolveFeatureLabels(labelOpt, properties, n);
        if (labels && n > 1000) {
            console.warn(`swiftmap: ${method}: ${n} permanent labels means ${n} DOM `
                + `elements on the map. Labels are for site-scale layers.`);
        }

        // The fan: a layer_group part or a name that names a property column
        // splits the dataset into one layer per (folder path, name) -- the
        // sidebar tree the data drives. A single static group and literal name
        // is the whole-dataset fast path.
        const specs = buildGroupSpecs(opt(options, "layerGroup", "layer_group"), properties);
        const baseName = options.name;
        const nameIsColumn = baseName != null && properties != null && baseName in properties;
        const staticPath = staticGroupPath(specs, `${defaultName} Group`);
        const fanned = nameIsColumn || staticPath === null;
        const groups = new Map();
        if (!fanned) {
            groups.set("", { path: staticPath, name: baseName ?? defaultName, indices: null });
        } else {
            for (let i = 0; i < n; i++) {
                const path = staticPath !== null ? staticPath
                    : resolveGroupPath(specs, properties, i, `${defaultName} Group`);
                const name = nameIsColumn ? String(properties[baseName][i])
                    : (baseName ?? defaultName);
                const key = `${path}\u0000${name}`;
                if (!groups.has(key)) groups.set(key, { path, name, indices: [] });
                groups.get(key).indices.push(i);
            }
        }

        const multiSelect = opt(options, "multiSelect", "multi_select",
            opt(options, "groupMultiSelect", "group_multi_select"));
        for (const { path, name, indices } of groups.values()) {
            const whole = indices === null || indices.length === n;
            const subPairs = whole ? pairs : indices.map(i => pairs[i]);
            const subProps = {};
            for (const [k, v] of Object.entries(properties)) {
                subProps[k] = whole ? v : indices.map(i => v[i]);
            }
            const clusterOn = opt(options, "cluster", "cluster") || false;
            const layer = {
                id: nextId(), type, name, layer_group: path,
                visible: options.visible !== undefined ? options.visible : true,
                autobind_popup: true, autobind_tooltip: true,
                ...(type === "circle_markers"
                    ? { radius: options.radius !== undefined ? options.radius : 10 } : {}),
                ...(clusterOn ? {
                    cluster: true,
                    cluster_radius: opt(options, "clusterRadius", "cluster_radius", 60),
                    ...(opt(options, "clusterMaxZoom", "cluster_max_zoom") != null
                        ? { cluster_max_zoom: opt(options, "clusterMaxZoom", "cluster_max_zoom") }
                        : {}),
                } : {}),
                ...layerStyle,
                properties: subProps,
            };
            if (featureStyles) {
                layer.feature_styles = whole ? featureStyles
                    : indices.map(i => featureStyles[i]);
            }
            if (colors && type === "circle_markers" && !("color" in explicit)) {
                layer.color_col_stroke = true;
            }
            if (labels) layer.labels = whole ? labels : indices.map(i => labels[i]);
            if (legend) layer.legend = legend;
            if (sizeLegend) layer.legend_size = sizeLegend;
            ensureGroupConfig(path, multiSelect);
            radioAdjust(layer);
            applyDisplayOptions(layer, options);
            const bounds = boundsOfPairs(subPairs);
            if (bounds) layer.bounds = bounds;
            buffersSet(layer.id, packPairs(subPairs));
            if (colors) {
                const sub = whole ? colors : (() => {
                    const out = new Uint8Array(indices.length * 4);
                    indices.forEach((src, dst) => out.set(colors.subarray(src * 4, src * 4 + 4), dst * 4));
                    return out;
                })();
                buffersSet(`${layer.id}::colors`, new DataView(sub.buffer, sub.byteOffset, sub.byteLength));
            }
            if (radii) {
                const sub = whole ? radii
                    : Float32Array.from(indices, i => radii[i]);
                buffersSet(`${layer.id}::radii`, new DataView(sub.buffer, sub.byteOffset, sub.byteLength));
            }
            recordAddedWith(layer, options, method, fanned, {
                style: explicit, static_style: staticStyle, label: labelOpt,
            });
            place(layer);
            autoFitExtend(bounds);
        }
        return model;
    }

    function addCircleMarkers(data, options = {}) {
        addPointsLayer("circle_markers", "Circle Markers", "addCircleMarkers", data, options);
        return model;
    }

    function addMarkers(data, options = {}) {
        addPointsLayer("markers", "Markers", "addMarkers", data, options);
        return model;
    }

    // Vector input in both shapes the adders take, as features: raw coordinates are
    // ONE feature (a polygon ring closed), WKT / GeoJSON / a geometry table one per
    // feature with its multi-part structure. { feats: [{pairs, table}], columns }, or
    // null after a warning. `table` is the per-feature ring or part table, null for
    // a feature that is one ring or one run -- Python's pack_geometry rule.
    function vectorInput(type, data, label, ends = {}) {
        const family = type === "polyline" ? LINE_GEOMETRY : POLYGON_GEOMETRY;
        if (type === "polyline") {
            const table = endpointInput(data, ends, label);
            if (table) return table;
            // Several lines at once: a list of coordinate lists, as Python reads it.
            if (Array.isArray(data) && data.length && data.every(
                line => Array.isArray(line) && Array.isArray(line[0]))) {
                return { feats: data.map(line => ({
                    pairs: line.map(p => [Number(p[0]), Number(p[1])]), table: null,
                })), columns: {} };
            }
        }
        if (!isGeometryInput(data)) {
            const table = tabularVectorInput(data, family, label);
            if (table === "warned") return null;
            if (table) return vectorInput(type, table, label);
            if (!Array.isArray(data)) {
                console.warn(`swiftmap: ${label} could not read the supplied data -- `
                    + "expected coordinates, WKT/GeoJSON, or a table with a WKT "
                    + "geometry column. No layer was added.");
                return null;
            }
            const pairs = data.map(p => [Number(p[0]), Number(p[1])]);
            if (type === "polygon" && pairs.length) {
                const [f, l] = [pairs[0], pairs[pairs.length - 1]];
                if (f[0] !== l[0] || f[1] !== l[1]) pairs.push([f[0], f[1]]);
            }
            return { feats: [{ pairs, table: null }], columns: {} };
        }
        const partsOf = type === "polyline" ? linePartsOf : polygonPartsOf;
        const features = featuresOf(data)
            .filter(f => f.geometry && family.has(f.geometry.type));
        const keys = [...new Set(features.flatMap(f => Object.keys(f.properties)))];
        const columns = Object.fromEntries(
            keys.map(k => [k, features.map(f => f.properties[k] ?? null)]));
        const feats = features.map(feature => {
            const parts = partsOf(feature.geometry);
            if (type === "polyline") {
                return { pairs: parts.flat(),
                         table: parts.length > 1 ? parts.map(p => p.length) : null };
            }
            const plain = parts.length === 1 && parts[0].length === 1;
            return { pairs: parts.flat(2),
                     table: plain ? null : parts.map(part => part.map(r => r.length)) };
        });
        return { feats, columns };
    }

    // feats[indices] packed: every feature's coordinates one after another, the
    // n + 1 vertex offsets that split them, the per-feature tables (null when no
    // feature needs one) and the bounds -- Python's pack_geometry, byte for byte.
    // `path` holds the fields that decide where the features are drawn, which the bounds
    // follow: a line layer's curve and bend, and `wrap_lon` (src/world.js).
    function packFeatures(type, feats, indices, path) {
        let total = 0;
        for (const i of indices) total += feats[i].pairs.length;
        const flat = new Float64Array(total * 2);
        const offsets = new Uint32Array(indices.length + 1);
        let at = 0;
        indices.forEach((i, k) => {
            for (const [lat, lon] of feats[i].pairs) {
                flat[at * 2] = lat;
                flat[at * 2 + 1] = lon;
                at++;
            }
            offsets[k + 1] = at;
        });
        const tables = indices.map(i => feats[i].table);
        let bounds = null;
        if (total && type === "polyline") {
            bounds = lineBounds(path || {}, indices.flatMap(i => {
                const { pairs, table } = feats[i];
                let at = 0;
                return (table || [pairs.length]).map(n => pairs.slice(at, at += n));
            }));
        } else if (total && path && path.wrap_lon != null) {
            bounds = outerBounds(indices.flatMap(i =>
                outerRings(feats[i].pairs, feats[i].table)), path.wrap_lon);
        } else if (total) {
            let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
            for (let v = 0; v < total; v++) {
                const lat = flat[v * 2], lon = flat[v * 2 + 1];
                if (lat < minLat) minLat = lat;
                if (lat > maxLat) maxLat = lat;
                if (lon < minLon) minLon = lon;
                if (lon > maxLon) maxLon = lon;
            }
            bounds = [[minLat, minLon], [maxLat, maxLon]];
        }
        return { coords: new DataView(flat.buffer), offsets,
                 tables: tables.some(t => t != null) ? tables : null, bounds };
    }

    // Columnar properties for feats[indices], `properties` constants as columns.
    function subsetColumns(columns, indices, constants) {
        const out = {};
        for (const [k, v] of Object.entries(columns)) out[k] = indices.map(i => v[i]);
        for (const [k, v] of Object.entries(constants || {})) out[k] = indices.map(() => v);
        return out;
    }

    function rowsOf(colors, indices) {
        const out = new Uint8Array(indices.length * 4);
        indices.forEach((src, dst) => out.set(colors.subarray(src * 4, src * 4 + 4), dst * 4));
        return out;
    }

    // One PACKED layer per (folder, name) -- Python's layers/_packed.py and the rule
    // points follow, held identical by the goldens. A literal name is every feature
    // in one layer: one add, three buffers. A name or folder from a column splits
    // by its values; with no name, a feature's own "name" property names it.
    function addPackedVectors(type, data, options) {
        const method = type === "polyline" ? "addLine" : "addPolygon";
        const defaultName = type === "polyline" ? "Line" : "Polygon";
        const drawn = { ...(type === "polyline" ? linePathOptions(options, method) : {}),
                        ...layerWorldFields(options, method) };
        const ends = { named: endColumnsOf(options), guess: Boolean(drawn.curve) };
        const parsed = vectorInput(type, data, method, ends);
        if (!parsed) return model;
        const { feats, columns } = parsed;
        const n = feats.length;
        if (!n) {
            console.warn(`swiftmap: ${method} found no ${type} geometry in the supplied `
                + `data. No layer was added.`);
            return model;
        }
        const { explicit, staticStyle } = popStyleOptions(options, method, type);
        const { layerStyle, featureStyles } = resolveStyles(
            explicit, staticStyle, columns, n, STYLE_DEFAULTS[type]);
        // color_col: a polygon's fill AND stroke (zoomed out a polygon is mostly
        // border) unless an EXPLICIT color= keeps the uniform-border look; a
        // line's colour. Colours ride ::colors, the legend once on the layer.
        const dataOpts = dataOptsOf(options);
        const fallbackColor = layerStyle.color || STYLE_DEFAULTS[type].color;
        const colors = dataDrivenColors(columns, dataOpts, fallbackColor, method);
        const legend = dataDrivenLegend(columns, dataOpts, fallbackColor);
        const labelOpt = opt(options, "label", "label") ?? null;
        const deco = type === "polyline" ? lineDecoOptions(options) : {};

        const specs = buildGroupSpecs(opt(options, "layerGroup", "layer_group"), columns);
        const baseName = options.name;
        const hasColumns = Object.keys(columns).length > 0;
        const nameIsColumn = baseName != null && hasColumns && baseName in columns;
        const perFeatureName = nameIsColumn || (!baseName && "name" in columns);
        const defaultGroup = `${defaultName} Group`;
        const staticPath = staticGroupPath(specs, defaultGroup);
        const fanned = nameIsColumn || specs.some(([, isColumn]) => isColumn);
        const groups = new Map();
        if (staticPath !== null && !perFeatureName) {
            groups.set("", { path: staticPath, name: baseName || defaultName,
                             indices: feats.map((_, i) => i) });
        } else {
            for (let i = 0; i < n; i++) {
                const path = staticPath !== null ? staticPath
                    : resolveGroupPath(specs, columns, i, defaultGroup);
                const name = nameIsColumn ? String(columns[baseName][i])
                    : baseName ? baseName
                    : ("name" in columns ? String(columns.name[i]) : defaultName);
                const key = `${path}\u0000${name}`;
                if (!groups.has(key)) groups.set(key, { path, name, indices: [] });
                groups.get(key).indices.push(i);
            }
        }

        const multiSelect = opt(options, "multiSelect", "multi_select",
            opt(options, "groupMultiSelect", "group_multi_select"));
        for (const { path, name, indices } of groups.values()) {
            const { coords, offsets, tables, bounds } = packFeatures(type, feats, indices, drawn);
            const layer = {
                id: nextId(), type, name, layer_group: path,
                visible: options.visible !== undefined ? options.visible : true,
                feature_count: indices.length,
                ...deco,
                ...drawn,
                autobind_popup: true, autobind_tooltip: true,
                ...layerStyle,
                properties: subsetColumns(columns, indices, options.properties),
            };
            if (tables) layer[type === "polyline" ? "parts" : "rings"] = tables;
            if (featureStyles) layer.feature_styles = indices.map(i => featureStyles[i]);
            if (colors && type === "polygon" && !("color" in explicit)) {
                layer.color_col_stroke = true;
            }
            if (legend) layer.legend = legend;
            if (labelOpt != null) {
                layer.labels = indices.map(i => resolveFeatureLabel(labelOpt, columns, i));
            }
            ensureGroupConfig(path, multiSelect);
            radioAdjust(layer);
            applyDisplayOptions(layer, options);
            if (bounds) layer.bounds = bounds;
            buffersSet(layer.id, coords);
            buffersSet(`${layer.id}::offsets`, new DataView(offsets.buffer));
            if (colors) {
                const sub = rowsOf(colors, indices);
                buffersSet(`${layer.id}::colors`, new DataView(sub.buffer));
            }
            recordAddedWith(layer, options, method, fanned, {
                style: explicit, static_style: staticStyle, label: labelOpt,
                ends: ends.named,
            });
            place(layer);
            autoFitExtend(bounds);
        }
        return model;
    }

    // Python's dash normalisation, verbatim: an on,off pixel pair from a
    // string or a list, or null with the same warning. Golden-pinned.
    function normalizeDash(dash, label) {
        if (dash == null) return null;
        let parts;
        try {
            parts = (typeof dash === "string"
                ? dash.replace(/,/g, " ").split(/\s+/).filter(Boolean)
                : [...dash]).map(Number);
        } catch (err) {
            parts = [];
        }
        if (parts.length >= 2 && parts[0] > 0 && parts[1] > 0) {
            return parts.slice(0, 2);
        }
        console.warn(`swiftmap: ${label}: dash must give an on,off pixel pair -- `
            + `dash='8 4' or dash=[8, 4] -- got ${JSON.stringify(dash)}. `
            + `Drawing solid.`);
        return null;
    }

    // Python's arrow normalisation, verbatim: `arrows` is a placement
    // vocabulary (true = spaced, "end", "segments"), `arrow_spacing` a screen
    // pixel count or a ground distance with a unit suffix, `arrow_color` one
    // colour for every arrow (unset, each takes its line's). Golden-pinned.
    function normalizeArrows(options) {
        const a = opt(options, "arrows", "arrows");
        const spacingOpt = opt(options, "arrowSpacing", "arrow_spacing");
        const colorOpt = opt(options, "arrowColor", "arrow_color");
        const styleOpt = opt(options, "arrowStyle", "arrow_style");
        let mode = null;
        if (a) {
            if (a === true || a === "spacing") mode = "spacing";
            else if (a === "end" || a === "segments") mode = a;
            else {
                console.warn(`swiftmap: addLine: arrows must be true, 'end', `
                    + `or 'segments' -- got ${JSON.stringify(a)}. `
                    + `Drawing spaced arrows.`);
                mode = "spacing";
            }
        }
        let px = null, meters = null;
        if (spacingOpt != null) {
            if (mode !== "spacing") {
                console.warn("swiftmap: addLine: arrow_spacing applies to "
                    + "spaced arrows only (arrows=true). Ignored.");
            } else {
                if (typeof spacingOpt === "string") {
                    const s = spacingOpt.trim().toLowerCase().replace(/\s+/g, "");
                    if (s.endsWith("km")) meters = Number(s.slice(0, -2)) * 1000;
                    else if (s.endsWith("px")) px = Number(s.slice(0, -2));
                    else if (s.endsWith("m")) meters = Number(s.slice(0, -1));
                    else px = Number(s);
                } else {
                    px = Number(spacingOpt);
                }
                if (!(px > 0) && !(meters > 0)) {
                    console.warn(`swiftmap: addLine: arrow_spacing must be `
                        + `pixels (120, '120px') or a ground distance `
                        + `('500m', '2km') -- got ${JSON.stringify(spacingOpt)}. `
                        + `Using the default spacing.`);
                    px = meters = null;
                } else if (!(px > 0)) {
                    px = null;
                } else {
                    meters = null;
                }
            }
        }
        let color = null;
        if (colorOpt != null) {
            if (!mode) {
                console.warn("swiftmap: addLine: arrow_color applies only with "
                    + "arrows. Ignored.");
            } else if (typeof colorOpt !== "string" || !colorOpt.trim()) {
                console.warn(`swiftmap: addLine: arrow_color must be a colour `
                    + `string ('#ffffff', 'white') -- got ${JSON.stringify(colorOpt)}. `
                    + `The arrows take the line colour.`);
            } else {
                color = colorOpt.trim();
            }
        }
        let chevron = false;
        if (styleOpt != null) {
            if (!mode) {
                console.warn("swiftmap: addLine: arrow_style applies only with "
                    + "arrows. Ignored.");
            } else if (styleOpt === "chevron") {
                chevron = true;
            } else if (styleOpt !== "head") {
                console.warn(`swiftmap: addLine: arrow_style must be 'head' or `
                    + `'chevron' -- got ${JSON.stringify(styleOpt)}. Drawing heads.`);
            }
        }
        return {
            ...(mode ? { arrows: mode } : {}),
            ...(px ? { arrow_spacing_px: px } : {}),
            ...(meters ? { arrow_spacing_m: meters } : {}),
            ...(color ? { arrow_color: color } : {}),
            ...(chevron ? { arrow_style: "chevron" } : {}),
        };
    }

    function lineDecoOptions(options) {
        const dash = normalizeDash(opt(options, "dash", "dash"), "addLine");
        return {
            ...normalizeArrows(options),
            ...(dash ? { dash } : {}),
        };
    }

    function addLine(coords, options = {}) {
        return addPackedVectors("polyline", coords, options);
    }

    // Curved lines between places: great circles unless `curve` or `bend` says bow.
    // An arc knows nothing of land; a sea route takes its waypoints (Python's add_arc).
    function addArc(data, options = {}) {
        const straight = (options.curve ?? null) === null && (options.bend ?? null) === null;
        return addLine(data, straight ? { ...options, curve: "great_circle" } : options);
    }

    function addPolygon(coords, options = {}) {
        return addPackedVectors("polygon", coords, options);
    }

    // A mixed collection: one layer per geometry kind present, all sharing the
    // name so the merge machinery collapses them into a single sidebar entry
    // (Python's add_collection). Point features go to circles or pins by
    // pointType; lines and polygons keep their structure.
    function addCollection(data, options = {}) {
        const features = featuresOf(data);
        const pointType = opt(options, "pointType", "point_type", "circle_markers");
        const family = (set) => features.filter(f => f.geometry && set.has(f.geometry.type));
        const fc = (list) => ({
            type: "FeatureCollection",
            features: list.map(f => ({ type: "Feature", geometry: f.geometry,
                                       properties: f.properties })),
        });
        const points = family(POINT_GEOMETRY);
        const lines = family(LINE_GEOMETRY);
        const polys = family(POLYGON_GEOMETRY);
        if (!points.length && !lines.length && !polys.length) {
            console.warn("swiftmap: addCollection found no geometry. Nothing was added.");
            return model;
        }
        if (points.length) {
            (pointType === "markers" ? addMarkers : addCircleMarkers)(fc(points), options);
        }
        if (lines.length) addLine(fc(lines), options);
        if (polys.length) addPolygon(fc(polys), options);
        return model;
    }

    // The heat ramp's anchors: any continuous colormap spec, resolved through
    // the same machinery color_col uses so Python's config and this one carry
    // identical hex lists. Categorical mappings are refused -- heat is a ramp.
    function heatAnchors(spec) {
        if (spec == null) return [...COLORMAPS[DEFAULT_COLORMAP]];
        const resolved = resolveColormap(spec);
        if (resolved && typeof resolved === "object" && !Array.isArray(resolved)) {
            console.warn("swiftmap: addHeatmap: a {value: color} mapping is "
                + "categorical, and heat is a continuous ramp. Using the default "
                + "colormap.");
            return [...COLORMAPS[DEFAULT_COLORMAP]];
        }
        const anchors = Array.isArray(resolved) ? resolved.map(String)
            : (typeof resolved === "string"
                ? COLORMAPS[resolved.toLowerCase()] : null);
        return anchors ? [...anchors] : [...COLORMAPS[DEFAULT_COLORMAP]];
    }

    function heatWeights(values, count, weightCol, origin) {
        if (values == null) {
            console.warn(`swiftmap: addHeatmap: ${origin} has no '${weightCol}' `
                + `column; every point will weigh 1.`);
            return null;
        }
        const arr = Float32Array.from(values, v => Number(v));
        if (arr.length !== count) {
            console.warn(`swiftmap: addHeatmap: '${weightCol}' has ${arr.length} `
                + `values for ${count} points; every point will weigh 1.`);
            return null;
        }
        return arr;
    }

    // The blob heatmap: weights summed into screen-space cells, view-relative
    // colour. `data` is a point dataset OR the name/id of a point layer already
    // on the map -- the "too many points" workflow derives heat from that
    // layer's own buffer without re-uploading it. Python's add_heatmap, held to
    // it by the conformance goldens.
    function addHeatmap(data, options = {}) {
        const cellsOpt = opt(options, "cells", "cells");
        if (cellsOpt && cellsOpt !== "blobs") {
            // Documented asymmetry, like imagery and column fan-out: hex heat
            // needs H3 binning, which is Python-side breadth. The renderer
            // draws hand-built hex configs fine; the MODEL cannot author them.
            console.warn("swiftmap: addHeatmap: cells='h3' binning needs H3, "
                + "which swiftmap keeps Python-side. Author hex heat in Python, "
                + "or bin upstream and paint with addPolygon(df, { colorCol }). "
                + "No layer was added.");
            return model;
        }
        let radius = 25;
        if (options.radius !== undefined) {
            if (typeof options.radius === "number" && Number.isFinite(options.radius)
                    && options.radius > 0) {
                radius = options.radius;
            } else {
                console.warn(`swiftmap: addHeatmap: radius must be a positive `
                    + `number of pixels, got ${options.radius}. Using 25.`);
            }
        }
        const anchors = heatAnchors(opt(options, "colormap", "colormap") ?? null);
        const weightCol = opt(options, "weightCol", "weight_col") ?? null;
        const maxIntensity = opt(options, "maxIntensity", "max_intensity") ?? null;
        const opacity = options.opacity !== undefined ? options.opacity : 1.0;

        let sourceId = null;
        let weights = null;
        let bounds = null;
        let pairs = null;
        let props = null;
        const sourceLayer = typeof data === "string" ? getLayer(data) : null;
        if (sourceLayer) {
            if (sourceLayer.type !== "circle_markers" && sourceLayer.type !== "markers") {
                console.warn(`swiftmap: addHeatmap: layer '${data}' is a `
                    + `${sourceLayer.type} layer; heat derives from point layers. `
                    + `No layer was added.`);
                return model;
            }
            sourceId = sourceLayer.id;
            const raw = buffers[sourceId];
            const count = raw ? Math.floor(raw.byteLength / 16) : 0;
            bounds = sourceLayer.bounds ?? null;
            if (weightCol != null) {
                weights = heatWeights((sourceLayer.properties || {})[weightCol],
                    count, weightCol, `layer '${data}'`);
            }
        } else {
            const { pairs: p, properties } = normalizePoints(data, options);
            if (!p.length) {
                console.warn("swiftmap: addHeatmap found no point geometry in the "
                    + "supplied data. No layer was added.");
                return model;
            }
            pairs = pointsIntoWorld(p);
            props = properties;
            if (weightCol != null) {
                weights = heatWeights(properties[weightCol], p.length, weightCol,
                    "the supplied data");
            }
            bounds = boundsOfPairs(pairs);
        }

        const specs = buildGroupSpecs(opt(options, "layerGroup", "layer_group"), null);
        const layer = {
            id: nextId(), type: "heatmap",
            name: options.name || "Heatmap",
            layer_group: staticGroupPath(specs, "Heatmap Group"),
            visible: options.visible !== undefined ? options.visible : true,
            auto_normalize: opt(options, "autoNormalize", "auto_normalize", true) !== false,
            radius, opacity,
            max_intensity: maxIntensity,
            ramp: [...anchors],
            ...(sourceId ? { source: sourceId } : {}),
            // Data-path heat keeps its columns so makeTimeLayer can probe them;
            // source-referenced heat animates through its source layer's time.
            ...(sourceId ? {} : { properties: props || {} }),
            ...(bounds ? { bounds } : {}),
            legend: { kind: "ramp", field: weightCol || "density",
                      anchors: [...anchors], vmin: "low", vmax: "high" },
        };
        const multiSelect = opt(options, "multiSelect", "multi_select",
            opt(options, "groupMultiSelect", "group_multi_select"));
        ensureGroupConfig(layer.layer_group, multiSelect);
        radioAdjust(layer);
        if (pairs) buffersSet(layer.id, packPairs(pairs));
        if (weights) {
            buffersSet(`${layer.id}::weights`,
                new DataView(weights.buffer, weights.byteOffset, weights.byteLength));
        }
        recordAddedWith(layer, options, null, false);
        place(layer);
        autoFitExtend(bounds);
        return model;
    }

    // A geodesic circle: a centre and a physical radius in metres -- one
    // feature, no buffer, its box widened east-west by 1/cos(lat) exactly as
    // Python computes it (the last-bit parity needs lat * (PI/180) as one
    // constant, the way math.radians multiplies).
    const DEG2RAD = Math.PI / 180;
    function addCircle(location, radius, options = {}) {
        const { explicit, staticStyle } = popStyleOptions(options, "addCircle", "circle");
        const { layerStyle } = resolveStyles(explicit, staticStyle, {}, 1,
            { color: "#3388ff", fill_color: "#3388ff", fill_opacity: 0.2 });
        const [[lat, lon]] = pointsIntoWorld([[Number(location[0]), Number(location[1])]]);
        const dLat = radius / 111320.0;
        const dLon = radius / (111320.0 * Math.max(Math.cos(lat * DEG2RAD), 1e-6));
        let bounds = [[lat - dLat, lon - dLon], [lat + dLat, lon + dLon]];
        const world = worldFields();
        if (world.wrap_lon !== undefined) bounds = boxIntoWorld(bounds, worldWest(state.wrap_lon));
        const layer = {
            id: nextId(), type: "circle",
            name: options.name || "Circle",
            visible: options.visible !== undefined ? options.visible : true,
            autobind_popup: true, autobind_tooltip: true,
            location: [lat, lon], radius: Number(radius), bounds, ...world,
            ...layerStyle,
            properties: options.properties || {},
        };
        layer.layer_group = opt(options, "layerGroup", "layer_group", "Circle Group");
        const multiSelect = opt(options, "multiSelect", "multi_select",
            opt(options, "groupMultiSelect", "group_multi_select"));
        ensureGroupConfig(layer.layer_group, multiSelect);
        radioAdjust(layer);
        applyDisplayOptions(layer, options);
        place(layer);
        autoFitExtend(bounds);
        return model;
    }

    // --- the marginalia: legend, scale, draw, logo, groups, the viewport ----------------

    const CORNERS = new Set(["top-left", "top-right", "bottom-left", "bottom-right"]);
    const SCALE_UNITS = new Set(["metric", "imperial", "both", "nautical"]);
    const DRAW_TOOLS = new Set(["marker", "polyline", "rectangle", "polygon", "circle"]);

    // The Layers Control's settings -- Python's configure_layers_control.
    // `collapsed` is the starting fold (the core applies it when it changes);
    // `position` is one of the legend's eight anchors.
    function configureLayersControl(options = {}) {
        const cfg = { ...state.layers_control_config };
        if (options.collapsed != null) cfg.collapsed = !!options.collapsed;
        if (options.position != null) {
            if (!TIME_POSITIONS.has(options.position)) {
                console.warn(`swiftmap: configureLayersControl: unknown position `
                    + `'${options.position}'. Ignored.`);
            } else {
                cfg.position = options.position;
            }
        }
        state.layers_control_config = cfg;
        return model;
    }

    function configureLegend(options = {}) {
        const cfg = { ...state.legend_config };
        if (options.title != null) cfg.title = options.title;
        if (options.position != null) {
            if (!TIME_POSITIONS.has(options.position)) {
                console.warn(`swiftmap: configureLegend: unknown position '${options.position}'. Ignored.`);
            } else {
                cfg.position = options.position;
            }
        }
        if (options.auto != null) cfg.auto = !!options.auto;
        if (options.scope != null) {
            if (options.scope !== "all" && options.scope !== "visible") {
                console.warn(`swiftmap: configureLegend: scope must be 'all' or 'visible'. Ignored.`);
            } else {
                cfg.scope = options.scope;
            }
        }
        const dimHidden = opt(options, "dimHidden", "dim_hidden");
        if (dimHidden != null) cfg.dim_hidden = !!dimHidden;
        if (options.collapsed != null) cfg.collapsed = !!options.collapsed;
        state.legend_config = cfg;
        if (options.show != null) state.show_legend = !!options.show;
        else if (Object.keys(options).length && !state.show_legend) {
            console.warn("swiftmap: configureLegend: options set while show_legend is "
                + "false; pass show: true to display the legend.");
        }
        return model;
    }

    function configureScale(options = {}) {
        const cfg = { ...state.scale_config };
        if (options.units != null) {
            if (!SCALE_UNITS.has(options.units)) {
                console.warn(`swiftmap: configureScale: units must be one of `
                    + `${[...SCALE_UNITS].sort().join(", ")}. Ignored.`);
            } else {
                cfg.units = options.units;
            }
        }
        if (options.position != null) {
            if (!CORNERS.has(options.position)) {
                console.warn(`swiftmap: configureScale: position must be a corner. Ignored.`);
            } else {
                cfg.position = options.position;
            }
        }
        const maxWidth = opt(options, "maxWidth", "max_width");
        if (maxWidth != null) cfg.max_width = Math.trunc(Number(maxWidth));
        state.scale_config = cfg;
        if (options.show != null) state.show_scale = !!options.show;
        else if (Object.keys(options).length && !state.show_scale) {
            console.warn("swiftmap: configureScale: options set while show_scale is "
                + "false; pass show: true to display the scale bar.");
        }
        return model;
    }

    function configureDraw(options = {}) {
        const cfg = { ...state.draw_config };
        if (options.tools != null) {
            const bad = options.tools.filter(t => !DRAW_TOOLS.has(t));
            if (bad.length) {
                console.warn(`swiftmap: configureDraw: unknown tools ${bad.join(", ")}; expected `
                    + `a subset of ${[...DRAW_TOOLS].sort().join(", ")}. Ignored.`);
            } else {
                cfg.tools = [...options.tools];
            }
        }
        if (options.position != null) {
            if (!CORNERS.has(options.position)) {
                console.warn(`swiftmap: configureDraw: position must be a corner. Ignored.`);
            } else {
                cfg.position = options.position;
            }
        }
        state.draw_config = cfg;
        if (options.show != null) state.show_draw = !!options.show;
        else if (Object.keys(options).length && !state.show_draw) {
            console.warn("swiftmap: configureDraw: options set while show_draw is "
                + "false; pass show: true to display the toolbar.");
        }
        return model;
    }

    function clearDrawings() {
        state.drawings = [];
        return model;
    }

    // Slots take a URL or data URI (or {url, alt}); the browser cannot embed
    // local files the way Python does -- export from Python for that. null
    // leaves a slot, false or "" clears it.
    function resolveLogoImage(value) {
        if (value === false || value === "") return null;
        if (typeof value === "string") return { url: value, alt: "" };
        if (value && typeof value === "object" && value.url) {
            return { url: value.url, alt: value.alt || "" };
        }
        console.warn("swiftmap: configureLogo: a slot takes a URL, a data URI or "
            + "{url, alt}; local file paths need the Python side. Ignored.");
        return undefined;
    }

    function configureLogo(company = null, options = {}) {
        const cfg = { ...state.logo_config };
        const parentCompany = opt(options, "parentCompany", "parent_company") ?? null;
        for (const [slot, value] of [["company", company],
                                     ["parent_company", parentCompany]]) {
            if (value == null) continue;
            const resolved = resolveLogoImage(value);
            if (resolved === null) delete cfg[slot];
            else if (resolved !== undefined) cfg[slot] = resolved;
        }
        if (options.position != null) {
            if (!CORNERS.has(options.position)) {
                console.warn(`swiftmap: configureLogo: position must be a corner. Ignored.`);
            } else {
                cfg.position = options.position;
            }
        }
        if (options.height != null) cfg.height = Math.max(1, Math.trunc(Number(options.height)));
        state.logo_config = cfg;
        if (options.show != null) state.show_logo = !!options.show;
        return model;
    }

    function configureGroup(groupName, options = {}) {
        const next = { ...state.group_configs };
        const conf = { ...(next[groupName] || {}) };
        for (const [k, v] of Object.entries(options)) {
            if (k === "multi_select" || k === "multiSelect"
                    || k === "group_multi_select" || k === "groupMultiSelect") {
                conf.multi_select = v;
            } else {
                conf[k] = v;
            }
        }
        next[groupName] = conf;
        state.group_configs = next;
        return model;
    }

    // A command, not declared state: fitting the same bounds twice moves the
    // map twice, and an explicit fit disarms the data's steering of the view.
    function fitBounds(bounds, options = {}) {
        if (!bounds) return model;
        autoFitArmed = false;
        fitSeq += 1;
        state.fit_bounds_request = {
            bounds,
            zoom_offset: opt(options, "zoomOffset", "zoom_offset", 0),
            max_zoom: opt(options, "maxZoom", "max_zoom", null),
            padding: options.padding !== undefined ? options.padding : null,
            seq: fitSeq,
        };
        return model;
    }

    // The name-callable basemap surface, resolved through the GENERATED
    // catalogue (src/basemap-catalog.js): presets first, then the WMS registry
    // (case-insensitive, aliases included, displaying the canonical name), then
    // raw URL templates (a WMS endpoint when wmsLayers says so), then the xyz
    // catalogue with Python's aliases and query_name tolerance.
    function addBasemap(name, options = {}) {
        const layerGroup = opt(options, "layerGroup", "layer_group", "Basemaps");
        const multiSelect = opt(options, "multiSelect", "multi_select",
            opt(options, "groupMultiSelect", "group_multi_select"));
        const visible = options.visible !== undefined ? options.visible : false;
        const wmsLayers = opt(options, "wmsLayers", "wms_layers");
        let url, attribution, maxZoom, maxNativeZoom;
        let subdomains = null, wms = null, displayName = name;
        const preset = PRESETS[name];
        const wmsEntry = preset ? null : WMS[String(name).toLowerCase()];
        if (preset) {
            ({ url, attribution, max_zoom: maxZoom, max_native_zoom: maxNativeZoom } = preset);
        } else if (wmsEntry) {
            url = wmsEntry.url;
            displayName = wmsEntry.name;
            attribution = wmsEntry.attribution;
            maxZoom = wmsEntry.max_zoom;
            maxNativeZoom = wmsEntry.max_native_zoom !== undefined
                ? wmsEntry.max_native_zoom : maxZoom;
            wms = { layers: wmsEntry.layers, format: wmsEntry.format,
                    version: wmsEntry.version, transparent: wmsEntry.transparent };
            if (wmsEntry.styles) wms.styles = wmsEntry.styles;
        } else if (String(name).startsWith("http://") || String(name).startsWith("https://")
                   || String(name).includes("{")) {
            url = name;
            attribution = opt(options, "attribution", "attribution", "");
            maxZoom = opt(options, "maxZoom", "max_zoom", 22);
            maxNativeZoom = opt(options, "maxNativeZoom", "max_native_zoom",
                                wmsLayers ? maxZoom : 19);
            if (wmsLayers) {
                wms = { layers: wmsLayers,
                        format: opt(options, "wmsFormat", "wms_format", "image/png"),
                        version: opt(options, "wmsVersion", "wms_version", "1.1.1"),
                        transparent: opt(options, "wmsTransparent", "wms_transparent", false) };
            }
        } else {
            const entry = XYZ[queryKey(BASEMAP_ALIASES[name] ?? name)];
            if (!entry) {
                console.warn(`swiftmap: addBasemap: no basemap named '${name}' -- not a `
                    + `preset, not a WMS entry, not a tile URL, not in the generated `
                    + `catalogue (curated; scripts/generate_basemap_catalog.py adds `
                    + `providers). No basemap was added.`);
                return model;
            }
            ({ url, attribution, max_zoom: maxZoom, max_native_zoom: maxNativeZoom } = entry);
            subdomains = entry.subdomains || null;
        }
        const layer = {
            id: nextId(), type: "basemap", name: displayName, layer_group: layerGroup,
            visible, url, attribution, max_zoom: maxZoom, max_native_zoom: maxNativeZoom,
            ...(subdomains ? { subdomains } : {}),
            ...(wms ? { wms } : {}),
        };
        ensureGroupConfig(layerGroup, multiSelect, layerGroup === "Basemaps" ? false : true);
        // visible: true is a choice, so in a one-at-a-time folder it displaces what is
        // showing -- as clicking its radio button would -- instead of losing to it.
        if (visible && (state.group_configs[layerGroup] || {}).multi_select === false) {
            const showing = state.layers.filter(l =>
                l.layer_group === layerGroup && l.visible !== false);
            if (showing.length) setLayerFields(showing, { visible: false });
        }
        radioAdjust(layer);
        state.layers = [...state.layers, layer];
        emit({ op: "add", layer });
        return model;
    }

    function listBasemaps(search = null) {
        const names = new Set([
            ...Object.keys(PRESETS),
            ...Object.keys(BASEMAP_ALIASES),
            ...Object.values(XYZ).map(e => e.name),
            ...Object.values(WMS).map(e => e.name),
        ]);
        let out = [...names];
        if (search) {
            const needle = search.toLowerCase();
            out = out.filter(n => n.toLowerCase().includes(needle));
        }
        return out.sort();
    }

    // --- time layers --------------------------------------------------------------------

    // Animates the matching layers along the times their features already
    // carry: ::times packed from properties, the meta set as a field, the
    // period onto the one shared slider (Python's make_time_layer).
    function makeTimeLayer(target = null, options = {}) {
        const opts = { ...options };
        const timeField = opt(opts, "timeField", "time_field") ?? null;
        const timeEndField = opt(opts, "timeEndField", "time_end_field") ?? null;
        const period = opts.period ?? null;
        let duration = opts.duration !== undefined ? opts.duration : "period";
        const fade = opts.fade || false;
        const keepField = opt(opts, "keepField", "keep_field") || false;
        const referenceTime = opt(opts, "referenceTime", "reference_time") ?? null;
        for (const key of ["timeField", "time_field", "timeEndField", "time_end_field",
                           "period", "duration", "fade", "keepField", "keep_field",
                           "referenceTime", "reference_time"])
            delete opts[key];
        const matched = findLayers(target, opts);
        if (!matched.length) {
            console.warn("swiftmap: makeTimeLayer matched no layers. Nothing was animated.");
            return model;
        }
        let animated = false;
        if (duration !== null && duration !== "period" && !isValidPeriod(duration)) {
            console.warn(`swiftmap: makeTimeLayer: duration '${duration}' is not an ISO8601 `
                + `duration (like 'PT1H'). Falling back to 'period'.`);
            duration = "period";
        }
        for (const layer of matched) {
            // Python's refusal, mirrored: a clustered layer would carry a
            // times buffer and join the slider's extent while the renderer
            // keeps clustering and never windows it -- the silent skip the
            // warning exists to prevent.
            if (layer.cluster) {
                console.warn(`swiftmap: makeTimeLayer: '${layer.name}' is clustered; `
                    + `clustering and time animation are not composable yet. The `
                    + `layer keeps clustering and stays visible at every tick.`);
                continue;
            }
            const props = layer.properties || {};
            if (timeField && !(timeField in props)) {
                console.warn(`swiftmap: makeTimeLayer: '${timeField}' is not a property of `
                    + `layer '${layer.name}'. Its features stay visible at every tick.`);
                continue;
            }
            if (timeEndField && !(timeEndField in props)) {
                console.warn(`swiftmap: makeTimeLayer: end field '${timeEndField}' is not a `
                    + `property of layer '${layer.name}'; using start times only.`);
            }
            const { interleaved, field, timeless } = isPackedLayer(layer)
                ? packedTimes(props, timeField, timeEndField, vertexCountsOf(layer))
                : normalizeLayerTimes(props, timeField, timeEndField);
            if (interleaved == null) {
                console.warn(`swiftmap: makeTimeLayer: layer '${layer.name}' has no time `
                    + `property. Pass timeField naming one; its features stay visible at `
                    + `every tick until then.`);
                continue;
            }
            if (timeless) {
                console.warn(`swiftmap: makeTimeLayer: ${timeless} of ${interleaved.length / 2} `
                    + `feature(s) in '${layer.name}' carry no parseable time and will stay `
                    + `visible at every tick.`);
            }
            const payload = new DataView(interleaved.buffer);
            const key = `${layer.id}::times`;
            if (!buffers[key] || !bytesEqual(buffers[key], payload)) buffersSet(key, payload);
            const timeMeta = { field, duration };
            if (fade) timeMeta.fade = true;
            const updates = { time: timeMeta };
            // The strip, Python's rule exactly: point layers drop the JSON
            // copy of what the binary buffer now carries; popups reconstruct
            // from the buffer, clearTimeLayer restores the column.
            if (!keepField && (layer.type === "circle_markers"
                    || layer.type === "markers")) {
                const names = field.split("/", 2).filter(n => n in props);
                if (names.length) {
                    timeMeta.stripped = names;
                    updates.properties = Object.fromEntries(
                        Object.entries(props).filter(([k]) => !names.includes(k)));
                }
            }
            setLayerFields([layer], updates);
            animated = true;
        }
        // Python's gate exactly: the shared period belongs to layers that
        // actually animate -- a fully declined call must leave no residue.
        if (animated) {
            const slider = {};
            if (period != null) slider.period = period;
            if (referenceTime != null) slider.reference_time = referenceTime;
            if (Object.keys(slider).length) configureTime(slider);
        }
        return model;
    }

    function clearTimeLayer(target = null, criteria = {}) {
        const pool = target == null && !Object.keys(criteria).length
            ? findLayers() : findLayers(target, criteria);
        const matched = pool.filter(l => l.time);
        if (!matched.length) return model;
        // Stripped columns come back from the buffer before it goes: epoch-ms
        // numbers under their original names, exactly as Python restores them.
        for (const l of matched) {
            const stripped = (l.time && l.time.stripped) || [];
            const view = buffers[`${l.id}::times`];
            if (!stripped.length || !view) continue;
            const arr = new Float64Array(view.buffer, view.byteOffset,
                                         view.byteLength / 8);
            const column = (offset) => {
                const out = [];
                for (let i = offset; i < arr.length; i += 2) {
                    out.push(Number.isNaN(arr[i]) ? null : arr[i]);
                }
                return out;
            };
            const props = { ...(l.properties || {}) };
            props[stripped[0]] = column(0);
            if (stripped.length > 1) props[stripped[1]] = column(1);
            setLayerFields([l], { properties: props });
        }
        setLayerFields(matched, { time: null });
        buffersRemove(matched.filter(l => buffers[`${l.id}::times`])
                             .map(l => `${l.id}::times`));
        return model;
    }

    function configureTime(options = {}) {
        const opts = { ...options };
        if ("position" in opts && !TIME_POSITIONS.has(opts.position)) {
            console.warn(`swiftmap: configureTime: position '${opts.position}' is not one of `
                + `${[...TIME_POSITIONS].sort().join(", ")}. Keeping the previous position.`);
            delete opts.position;
        }
        if ("window" in opts) {
            const window = opts.window;
            delete opts.window;
            if (window == null) {
                if ("window" in state.time_config) {
                    const next = { ...state.time_config };
                    delete next.window;
                    state.time_config = next;
                }
            } else if (!isValidPeriod(window)) {
                console.warn(`swiftmap: configureTime: window '${window}' is not an ISO8601 `
                    + `duration (like 'PT2H30M'). Keeping the previous window.`);
            } else {
                opts.window = window;
            }
        }
        if ("period" in opts && !isValidPeriod(opts.period)) {
            console.warn(`swiftmap: configureTime: period '${opts.period}' is not an ISO8601 `
                + `duration (like 'P1D' or 'PT1H'). Keeping the previous period.`);
            delete opts.period;
        }
        // Python's reference_time, verbatim: null clears (removing the key, like
        // window), anything else parses to epoch ms or warns and keeps the old.
        if ("referenceTime" in opts || "reference_time" in opts) {
            const reference = "referenceTime" in opts ? opts.referenceTime : opts.reference_time;
            delete opts.referenceTime;
            delete opts.reference_time;
            if (reference == null) {
                if ("reference_time" in state.time_config) {
                    const next = { ...state.time_config };
                    delete next.reference_time;
                    state.time_config = next;
                }
            } else {
                const ms = parseTimestamp(reference);
                if (Number.isNaN(ms)) {
                    console.warn(`swiftmap: configureTime: reference_time `
                        + `${JSON.stringify(reference)} is not a readable time (an ISO `
                        + `string, Date, or epoch seconds/ms). Keeping the previous `
                        + `reference time.`);
                } else {
                    opts.reference_time = ms;
                }
            }
        }
        if (Object.keys(opts).length) state.time_config = { ...state.time_config, ...opts };
        return model;
    }

    // Each feature's vertex count, from the layer's ::offsets buffer.
    function vertexCountsOf(layer) {
        const raw = buffers[`${layer.id}::offsets`];
        const n = layer.feature_count;
        if (raw && raw.byteLength === 4 * (n + 1)) {
            const out = [];
            for (let i = 0; i < n; i++) {
                out.push(raw.getUint32((i + 1) * 4, true) - raw.getUint32(i * 4, true));
            }
            return out;
        }
        const coords = buffers[layer.id];
        return [coords ? coords.byteLength / 16 : 0];
    }

    // A packed layer's times, Python's packed_times exactly: one [start, end] per
    // feature, or -- when any feature carries a per-vertex run (a track ordered by
    // time) -- one per VERTEX across the layer, a single-time feature repeating
    // its pair over its own vertices.
    function packedTimes(props, timeField, timeEndField, counts) {
        let startField = timeField, endField = timeEndField;
        if (!startField) {
            const [detected, detectedEnd] = detectTimeFields(props);
            startField = detected;
            endField = timeEndField || detectedEnd;
        }
        const column = startField ? props[startField] : undefined;
        const isRun = (v) => Array.isArray(v)
            && !(startField === "times" && v.length === 2 && !Array.isArray(v[0]));
        if (!(Array.isArray(column) && column.some(isRun))) {
            return normalizeLayerTimes(props, timeField, timeEndField);
        }
        const total = counts.reduce((a, b) => a + b, 0);
        const out = new Float64Array(total * 2);
        let at = 0, timeless = 0, described = null;
        counts.forEach((need, i) => {
            const sub = { [startField]: i < column.length ? column[i] : null };
            if (endField && Array.isArray(props[endField])) sub[endField] = props[endField][i];
            const r = normalizeLayerTimes(sub, startField, endField in sub ? endField : null);
            described = described || r.field;
            const arr = r.interleaved;
            if (arr && arr.length === 2 * need) {
                out.set(arr, at);
                timeless += r.timeless;
            } else if (arr && arr.length === 2) {
                for (let v = 0; v < need; v++) out.set(arr, at + v * 2);
                if (Number.isNaN(arr[0])) timeless += need;
            } else {
                out.fill(NaN, at, at + 2 * need);
                timeless += need;
            }
            at += 2 * need;
        });
        return { interleaved: out, field: described || startField, timeless };
    }

    // Re-normalises a time layer's ::times from new properties with the same
    // field(s), or drops the animation with a warning when the property is gone.
    function retime(layer, props) {
        const desc = String((layer.time && layer.time.field) || "");
        const [startField, endField] = desc ? desc.split("/", 2) : [null, null];
        const { interleaved } = normalizeLayerTimes(props, startField || null, endField || null);
        if (interleaved == null) {
            console.warn(`swiftmap: updateLayer: the new data for '${layer.name}' has no `
                + `'${desc}' time property; the layer stops animating.`);
            return { payload: null, dropTime: true, props };
        }
        // A stripped layer stays stripped across refreshes (Python's _retime).
        const stripped = (layer.time && layer.time.stripped) || [];
        if (stripped.length) {
            props = Object.fromEntries(
                Object.entries(props).filter(([k]) => !stripped.includes(k)));
        }
        return { payload: new Uint8Array(interleaved.buffer), dropTime: false, props };
    }

    // --- query -----------------------------------------------------------------------

    // One targeting vocabulary, shared by everything that operates on existing
    // layers (Python's find_layers): target matches id or name; ids/name/types/
    // excludeTypes/group narrow; groups are containers, found by their parts
    // unless includeGroups. Collection parts inherit their wrapper's folder.
    function findLayers(target = null, criteria = {}) {
        const asSet = (v) => (v == null ? null
            : new Set(typeof v === "string" ? [v] : v));
        const identifiers = (v) => {
            if (v == null) return new Set();
            const items = Array.isArray(v) || v instanceof Set ? [...v] : [v];
            const out = new Set();
            for (const item of items) {
                if (item && typeof item === "object") {
                    if (item.id != null) out.add(item.id);
                    if (item.name != null) out.add(item.name);
                } else if (item != null) {
                    out.add(item);
                }
            }
            return out;
        };
        const wantedIds = new Set([...identifiers(target),
                                   ...identifiers(criteria.ids)]);
        const name = criteria.name ?? null;
        const wantTypes = asSet(criteria.types);
        const skipTypes = asSet(opt(criteria, "excludeTypes", "exclude_types")) || new Set();
        const group = criteria.group ?? null;
        const includeGroups = opt(criteria, "includeGroups", "include_groups", false);

        const found = [];
        const walk = (seq, inherited) => {
            for (const layer of seq) {
                const path = layer.layer_group || inherited;
                if (layer.type === "group") {
                    if (matches(layer, path)) found.push(layer);
                    walk(layer.layers || [], path);
                } else if (matches(layer, path, true)) {
                    found.push(layer);
                }
            }
        };
        const matches = (layer, path, leaf = false) => {
            if (!leaf && !includeGroups) return false;
            if (wantedIds.size && !(wantedIds.has(layer.id) || wantedIds.has(layer.name))) return false;
            if (name != null && layer.name !== name) return false;
            if (wantTypes != null && !wantTypes.has(layer.type)) return false;
            if (skipTypes.has(layer.type)) return false;
            if (group != null && path !== group && !String(path).startsWith(group + "/")) return false;
            return true;
        };
        walk(state.layers, "");
        return found;
    }

    function getLayer(identifier, name = null) {
        for (const l of state.layers) {
            if (name != null) {
                if (l.layer_group === identifier && l.name === name) return l;
            } else if (l.id === identifier || l.name === identifier) {
                return l;
            }
        }
        return null;
    }

    // --- visibility and fields ---------------------------------------------------------

    // Python's apply_to_layers: changes by id, nested layers included; a group
    // addressed by its OWN id takes the fields itself, members still visited.
    function applyChanges(layers, changes) {
        const differs = (layer, fields) =>
            fields && Object.entries(fields).some(([k, v]) => !sameValue(layer[k], v));
        const rebuild = (layer) => {
            if (layer.type === "group") {
                const subs = (layer.layers || []).map(rebuild);
                const changed = subs.some((s, i) => s !== (layer.layers || [])[i]);
                const own = changes.get(layer.id);
                const ownReal = differs(layer, own);
                if (!changed && !ownReal) return layer;
                return { ...layer, ...(ownReal ? own : {}), layers: subs };
            }
            const wanted = changes.get(layer.id);
            if (!differs(layer, wanted)) return layer;
            return { ...layer, ...wanted };
        };
        return layers.map(rebuild);
    }

    // Python's `!=` compares dicts by value; a repeated set of the same time
    // meta (or any object field) must stay a no-op here too. And a missing key
    // reads as None there, so absent and null are the same value: clearing a
    // feature_filter a layer never had must emit nothing.
    const sameValue = (a, b) => a === b || (a == null && b == null)
        || (a != null && b != null && typeof a === "object" && typeof b === "object"
            && JSON.stringify(a) === JSON.stringify(b));

    function setLayerFields(targets, fields) {
        const real = targets.filter(l => l.id != null
            && Object.entries(fields).some(([k, v]) => !sameValue(l[k], v)));
        if (!real.length) return model;
        state.layers = applyChanges(state.layers,
            new Map(real.map(l => [l.id, fields])));
        for (const l of real) emit({ op: "set", id: l.id, fields: { ...fields } });
        return model;
    }

    // Python's FEATURE_TYPES: the layers `where=` selects features within.
    const FEATURE_TYPES = new Set(["circle_markers", "markers", "polygon", "polyline"]);

    // `where` as {column: [values]} -- Python's _normalize_where -- or null after a
    // warning when it is not a non-empty object.
    function normalizeWhere(where, verb) {
        if (!where || typeof where !== "object" || Array.isArray(where)
                || !Object.keys(where).length) {
            console.warn(`swiftmap: ${verb}: where takes an object of column -> value or `
                + `values, like { h3_cell: chosen } -- got ${JSON.stringify(where)}. Ignored.`);
            return null;
        }
        const out = {};
        for (const [column, values] of Object.entries(where)) {
            if (values instanceof Set) {
                out[column] = [...values].sort((a, b) =>
                    JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
            } else {
                out[column] = Array.isArray(values) ? [...values] : [values];
            }
        }
        return out;
    }

    const emptyWhere = (where) => Object.values(where).every(v => v.length === 0);

    function warnMissingColumns(layers, where, verb) {
        for (const layer of layers) {
            const props = layer.properties || {};
            const missing = Object.keys(where).filter(c => !(c in props));
            if (missing.length) {
                console.warn(`swiftmap: ${verb}: layer '${layer.name}' has no property `
                    + `'${missing[0]}'; none of its features match.`);
            }
        }
    }

    function featureCountOf(layer) {
        if (isPackedLayer(layer)) return layer.feature_count;
        if (layer.type === "circle_markers" || layer.type === "markers") {
            const raw = buffers[layer.id];
            if (raw) return raw.byteLength / 16;
            return layer.location != null ? 1 : 0;
        }
        return 1;
    }

    // The box around the features `mask` keeps, or null -- Python's matching_bounds.
    function matchingBounds(layer, mask) {
        if (!mask.some(v => v)) return null;
        const raw = buffers[layer.id];
        let ranges;
        if (layer.type === "circle_markers" || layer.type === "markers") {
            if (!raw) return mask[0] ? (layer.bounds || null) : null;
            ranges = [];
            mask.forEach((v, i) => { if (v) ranges.push([i, i + 1]); });
        } else if (isPackedLayer(layer)) {
            const counts = vertexCountsOf(layer);
            ranges = [];
            let at = 0;
            counts.forEach((c, i) => {
                if (mask[i]) ranges.push([at, at + c]);
                at += c;
            });
        } else {
            return layer.bounds || null;
        }
        if (layer.type === "polyline" || (isPackedLayer(layer) && layer.wrap_lon != null)) {
            const kept = mask.map((v, i) => i).filter(i => mask[i]);
            const run = (from, n) => Array.from({ length: n }, (_, i) => {
                const at = 16 * (from + i);
                return [raw.getFloat64(at, true), raw.getFloat64(at + 8, true)];
            });
            if (layer.type === "polygon") {
                return outerBounds(ranges.flatMap(([a, b], k) => outerRings(
                    run(a, b - a), layer.rings && layer.rings[kept[k]])), layer.wrap_lon);
            }
            return lineBounds(layer, ranges.flatMap(([a, b], k) => {
                const lengths = (layer.parts && layer.parts[kept[k]]) || [b - a];
                let v = a;
                return lengths.map(n => run((v += n) - n, n));
            }));
        }
        let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
        for (const [a, b] of ranges) {
            for (let v = a; v < b; v++) {
                const lat = raw.getFloat64(v * 16, true);
                const lon = raw.getFloat64(v * 16 + 8, true);
                if (lat < minLat) minLat = lat;
                if (lat > maxLat) maxLat = lat;
                if (lon < minLon) minLon = lon;
                if (lon > maxLon) maxLon = lon;
            }
        }
        return minLat === Infinity ? null : [[minLat, minLon], [maxLat, maxLon]];
    }

    function hide(target = null, criteria = {}) {
        const { where = undefined, ...rest } = criteria;
        const matched = findLayers(target, rest);
        if (!matched.length) {
            console.warn("swiftmap: hide matched no layers. Nothing was hidden.");
            return model;
        }
        if (where === undefined || where === null) return setLayerFields(matched, { visible: false });
        const w = normalizeWhere(where, "hide");
        if (!w) return model;
        const features = matched.filter(l => FEATURE_TYPES.has(l.type));
        if (emptyWhere(w)) return setLayerFields(features, { feature_filter: null });
        warnMissingColumns(features, w, "hide");
        return setLayerFields(features, { feature_filter: { where: w, keep: false } });
    }

    function show(target = null, criteria = {}) {
        const { where = undefined, ...rest } = criteria;
        const matched = findLayers(target, rest);
        if (!matched.length) {
            console.warn("swiftmap: show matched no layers. Nothing was shown.");
            return model;
        }
        setLayerFields(matched, { visible: true });
        const features = matched.filter(l => FEATURE_TYPES.has(l.type));
        const w = where === undefined || where === null ? null : normalizeWhere(where, "show");
        if (!w || emptyWhere(w)) {
            setLayerFields(features, { feature_filter: null });
        } else {
            warnMissingColumns(features, w, "show");
            setLayerFields(features, { feature_filter: { where: w, keep: true } });
        }
        return model;
    }

    // The clicked feature's own row -- what a host's onFeatureClick({ layerId,
    // index }) reports, read out of the layer's columns (Python's clicked_feature).
    // A time column the layer moved into ::times comes back as epoch ms.
    function featureAt(layerId, index) {
        if (!layerId || index == null || index < 0) return null;
        const layer = findLayers(null, { ids: layerId })[0];
        if (!layer) return null;
        const properties = {};
        for (const [k, v] of Object.entries(layer.properties || {})) {
            properties[k] = Array.isArray(v) ? (index < v.length ? v[index] : null) : v;
        }
        const stripped = (layer.time && layer.time.stripped) || [];
        const times = buffers[`${layerId}::times`];
        if (stripped.length && times && (2 * index + 1) * 8 < times.byteLength) {
            const pair = [times.getFloat64(index * 16, true), times.getFloat64(index * 16 + 8, true)];
            stripped.forEach((name, k) => {
                if (k < 2) properties[name] = Number.isNaN(pair[k]) ? null : pair[k];
            });
        }
        return { layer: layerId, name: layer.name, index, properties };
    }

    function setLayersVisibility(visibilityMap) {
        for (const [key, visible] of Object.entries(visibilityMap)) {
            setLayerFields(findLayers(key), { visible: !!visible });
        }
        return model;
    }

    // Declarative and total within its scope: each call states the complete
    // selection, select(null, {scope}) restores the scope whole (Python's select).
    function select(target = null, options = {}) {
        const { scope = null, zoom = false, where = undefined, ...rest } = options;
        const zoomOffset = opt(rest, "zoomOffset", "zoom_offset", 0);
        const maxZoom = opt(rest, "maxZoom", "max_zoom") ?? null;
        const padding = rest.padding !== undefined ? rest.padding : null;
        for (const key of ["zoomOffset", "zoom_offset", "maxZoom", "max_zoom", "padding"]) {
            delete rest[key];
        }
        const criteria = rest;
        let w = where === undefined || where === null ? null : normalizeWhere(where, "select");
        // Every value list empty: no rows selected, the clean slate.
        const noRows = w != null && emptyWhere(w);
        if (noRows) w = null;
        const noCriteria = !Object.keys(criteria).length;
        const clearing = target == null && noCriteria && w == null;
        let chosen;
        if (w != null && target == null && noCriteria) {
            // where alone: the feature layers in scope carrying every column.
            const candidates = scope != null ? findLayers(null, { group: scope }) : findLayers();
            chosen = candidates.filter(l => FEATURE_TYPES.has(l.type)
                && Object.keys(w).every(c => c in (l.properties || {})));
        } else {
            chosen = clearing ? [] : findLayers(target, criteria);
        }
        if (w != null) warnMissingColumns(chosen.filter(l => FEATURE_TYPES.has(l.type)), w, "select");
        if (!clearing && !chosen.length && !noRows
                && !(Array.isArray(target) && target.length === 0)) {
            console.warn("swiftmap: select matched nothing; restoring the scope to visible.");
        }
        const chosenIds = new Set(chosen.map(l => l.id));
        let pool;
        if (scope != null) {
            pool = findLayers(null, { group: scope });
        } else if (chosen.length) {
            const groups = new Set(chosen.map(l => l.layer_group));
            pool = findLayers().filter(l => groups.has(l.layer_group));
        } else {
            pool = findLayers().filter(l => l.type !== "basemap");
        }
        if (chosenIds.size && !noRows) {
            setLayerFields(pool.filter(l => chosenIds.has(l.id)), { visible: true });
            setLayerFields(pool.filter(l => !chosenIds.has(l.id)), { visible: false });
        } else {
            setLayerFields(pool, { visible: true });
        }
        // Feature filters, apart from visibility so a call with no filter anywhere
        // emits exactly what it always did (Python's order, op for op).
        const filtered = w != null
            ? pool.filter(l => chosenIds.has(l.id) && FEATURE_TYPES.has(l.type)) : [];
        if (filtered.length) setLayerFields(filtered, { feature_filter: { where: w, keep: true } });
        const filteredIds = new Set(filtered.map(l => l.id));
        setLayerFields(pool.filter(l => !filteredIds.has(l.id)), { feature_filter: null });
        // The bounds come from the matched LEAVES -- or, with where, from their
        // matching features: groups carry no bounds of their own.
        if (zoom && chosen.length && !noRows) {
            let union;
            if (w != null) {
                const boxes = [];
                for (const l of chosen) {
                    const current = findLayers(null, { ids: l.id })[0] || l;
                    const box = FEATURE_TYPES.has(l.type)
                        ? matchingBounds(current, featureMask(current, featureCountOf(current)))
                        : l.bounds;
                    if (box) boxes.push(box);
                }
                union = boxes.length ? layersBoundsUnion(boxes.map(bounds => ({ bounds }))) : null;
                if (!union) console.warn("swiftmap: select: where matched no features; "
                    + "the view stays where it is.");
            } else {
                union = layersBoundsUnion(chosen);
            }
            if (union) fitBounds(union, { zoomOffset, maxZoom, padding });
        }
        return model;
    }

    // Per-feature style overrides: transient styling in a field of its own,
    // above the layer's style and the data's -- replace-not-merge, {} clears
    // (Python's set_feature_styles, emitting the same `style` op).
    function setFeatureStyles(target = null, overrides = null, criteria = {}) {
        const matched = findLayers(target, criteria);
        if (!matched.length) {
            console.warn("swiftmap: setFeatureStyles matched no layers. Nothing was styled.");
            return model;
        }
        const wanted = {};
        for (const [k, v] of Object.entries(overrides || {})) wanted[String(k)] = v;
        const targets = matched.filter(l => l.id != null
            && JSON.stringify(l.style_overrides || {}) !== JSON.stringify(wanted));
        if (!targets.length) return model;
        state.layers = applyChanges(state.layers,
            new Map(targets.map(l => [l.id, { style_overrides: wanted }])));
        for (const l of targets) emit({ op: "style", id: l.id, overrides: wanted });
        return model;
    }

    // Whole-layer selection styling in its own field above everything else;
    // each call states the complete highlight, null clears (Python's highlight).
    function highlight(target = null, options = {}) {
        const opts = { ...options };
        const criteria = {};
        for (const key of ["ids", "name", "types", "excludeTypes", "exclude_types",
                           "group", "includeGroups", "include_groups"]) {
            if (key in opts) {
                criteria[key] = opts[key];
                delete opts[key];
            }
        }
        const perFamily = { markers: opts.markers || {}, lines: opts.lines || {},
                            polygons: opts.polygons || {} };
        delete opts.markers;
        delete opts.lines;
        delete opts.polygons;
        if (!target) {
            const lit = findLayers().filter(l => l.highlight_style
                && Object.keys(l.highlight_style).length);
            return lit.length ? setLayerFields(lit, { highlight_style: {} }) : model;
        }
        const matched = findLayers(target, criteria);
        if (!matched.length) {
            console.warn("swiftmap: highlight matched no layers. Nothing was highlighted.");
            return model;
        }
        const { explicit: shared } = popStyleOptions(opts, "highlight");
        const families = { markers: POINTS, lines: LINES, polygons: AREAS };
        for (const layer of matched) {
            const merged = { ...shared };
            for (const [family, style] of Object.entries(perFamily)) {
                if (Object.keys(style).length && families[family].has(layer.type)) {
                    Object.assign(merged, normalizeStyle(style));
                }
            }
            if (!Object.keys(merged).length) continue;
            warnOnUndrawnOptions(merged, "highlight", layer.type);
            const frontend = {};
            for (const [k, v] of Object.entries(merged)) {
                if (k in STYLE_KEYS) frontend[STYLE_KEYS[k]] = v;
            }
            setLayerFields([layer], { highlight_style: frontend });
        }
        const keep = new Set(matched.map(l => l.id));
        const stale = findLayers().filter(l => l.highlight_style
            && Object.keys(l.highlight_style).length && !keep.has(l.id));
        if (stale.length) setLayerFields(stale, { highlight_style: {} });
        return model;
    }

    // --- removal -----------------------------------------------------------------------

    function removeLayers(identifiers) {
        const ids = new Set(), names = new Set();
        for (const item of identifiers) {
            if (item && typeof item === "object") {
                ids.add(item.id);
                names.add(item.name);
            } else {
                ids.add(item);
                names.add(item);
            }
        }
        const kept = [], dropped = [];
        for (const l of state.layers) {
            (ids.has(l.id) || names.has(l.name) ? dropped : kept).push(l);
        }
        if (!dropped.length) return model;
        state.layers = kept;
        for (const l of dropped) emit({ op: "remove", id: l.id });
        const bufferIds = [];
        for (const l of dropped) {
            bufferIds.push(l.id);
            for (const sub of l.layers || []) if (sub.id) bufferIds.push(sub.id);
        }
        buffersRemove(bufferIds);
        return model;
    }

    const removeLayer = (nameOrId) => removeLayers([nameOrId]);

    // --- in-place data updates ---------------------------------------------------------

    const deepEqual = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

    function singleTopLevel(identifier, name) {
        const targetId = identifier && typeof identifier === "object" ? identifier.id : identifier;
        const targetName = identifier && typeof identifier === "object" ? identifier.name : identifier;
        for (const l of state.layers) {
            if (name != null) {
                if (l.layer_group === identifier && l.name === name) return l;
            } else if (l.id === targetId || l.name === targetName) {
                return l;
            }
        }
        if (findLayers(identifier).length) {
            console.warn(`swiftmap: updateLayer: '${identifier}' is a part inside a collection; `
                + `updating a collection's parts in place is not supported yet. Nothing changed.`);
        } else {
            console.warn(`swiftmap: updateLayer: no layer named '${identifier}'. Nothing changed.`);
        }
        return null;
    }

    // update_layer, all three shapes: attributes; data replace; append -- the
    // live-feed primitive, whose wire cost is the batch, never the layer.
    function updateLayer(identifier, options = {}) {
        const { data = null, append = false, name = null, ...restRaw } = options;
        const rest = { ...restRaw };
        const parser = {};
        for (const [camel, snake] of [["latCol", "lat_col"], ["lonCol", "lon_col"],
                                      ...END_COLUMN_OPTIONS]) {
            const v = opt(rest, camel, snake);
            if (v !== undefined) parser[snake] = v;
            delete rest[camel];
            delete rest[snake];
        }
        if (data != null) {
            const target = singleTopLevel(identifier, name);
            if (!target) return model;
            if (target.type === "group") {
                console.warn(`swiftmap: updateLayer: '${target.name}' is a collection; update its `
                    + `parts as flat layers, or remove and re-add it. Nothing changed.`);
                return model;
            }
            if (target.type === "circle_markers" || target.type === "markers") {
                return updatePoints(target, data, append, parser, rest);
            }
            if (append) {
                console.warn(`swiftmap: updateLayer: append=true on '${target.name}', a `
                    + `${target.type} layer: appending features to a polygon or line layer `
                    + `is not supported yet. Pass data without append to replace them. `
                    + `Nothing changed.`);
                return model;
            }
            if (target.type === "polyline" || target.type === "polygon") {
                return updatePacked(target, data, parser, rest);
            }
            console.warn(`swiftmap: updateLayer: data applies to point, line and polygon layers; `
                + `'${target.name}' is a ${target.type} layer. Nothing changed.`);
            return model;
        }
        // Attribute updates: one replace per match, as Python sends them.
        const targetId = identifier && typeof identifier === "object" ? identifier.id : identifier;
        const targetName = identifier && typeof identifier === "object" ? identifier.name : identifier;
        const changed = [];
        state.layers = state.layers.map(l => {
            const match = name != null
                ? (l.layer_group === identifier && l.name === name)
                : (l.id === targetId || l.name === targetName);
            if (!match) return l;
            const next = { ...l, ...rest };
            changed.push(next);
            return next;
        });
        for (const config of changed) emit({ op: "replace", id: config.id, layer: config });
        return model;
    }

    function updatePoints(layer, data, append, parser, fieldKwargs) {
        const rec = addedWith.get(layer.id) || {};
        if (rec.fanned) {
            console.warn(`swiftmap: updateLayer: '${layer.name}' was fanned out from `
                + `several features -- one of several sibling layers with no persistent `
                + `link. Update a flat layer, or remove and re-add the set. Nothing changed.`);
            return model;
        }
        let parsed;
        try {
            parsed = normalizePoints(data, { ...(rec.parser || {}), ...parser });
        } catch (err) {
            console.warn(`swiftmap: updateLayer could not read the supplied data for `
                + `'${layer.name}'. ${err.message} Nothing changed.`);
            return model;
        }
        let { pairs, properties: props } = parsed;
        pairs = pointsIntoWorld(pairs);
        if (!pairs.length) {
            console.warn(`swiftmap: updateLayer found no points for '${layer.name}'. Nothing changed.`);
            return model;
        }
        const nNew = pairs.length;
        let nOld = 0;
        if (append) {
            const old = buffers[layer.id];
            nOld = old ? old.byteLength / 16 : 0;
            const oldPairs = [];
            for (let i = 0; i < nOld; i++) {
                oldPairs.push([old.getFloat64(i * 16, true), old.getFloat64(i * 16 + 8, true)]);
            }
            pairs = [...oldPairs, ...pairs];
            let oldProps = layer.properties || {};
            // A stripped time column's old values live only in the buffer:
            // backfill exactly -- pairs included -- so the merged series keeps
            // its history byte-identical and the append still ships a tail
            // (Python's backfill, verbatim; retime strips the column again).
            const stripped = (layer.time && layer.time.stripped) || [];
            const oldTimes = buffers[`${layer.id}::times`];
            if (stripped.length && oldTimes && oldTimes.byteLength === nOld * 16) {
                oldProps = { ...oldProps };
                const starts = [], ends = [];
                for (let i = 0; i < nOld; i++) {
                    starts.push(oldTimes.getFloat64(i * 16, true));
                    ends.push(oldTimes.getFloat64(i * 16 + 8, true));
                }
                if (stripped.length > 1) {
                    oldProps[stripped[0]] = starts.map(s => Number.isNaN(s) ? null : s);
                    oldProps[stripped[1]] = ends.map(e => Number.isNaN(e) ? null : e);
                } else {
                    oldProps[stripped[0]] = starts.map((s, i) => Number.isNaN(s)
                        ? null : (s === ends[i] ? s : [s, ends[i]]));
                }
            }
            const merged = {};
            for (const k of new Set([...Object.keys(oldProps), ...Object.keys(props)])) {
                const a = Array.isArray(oldProps[k]) ? [...oldProps[k]]
                    : new Array(nOld).fill(oldProps[k] === undefined ? null : oldProps[k]);
                const b = Array.isArray(props[k]) ? props[k] : new Array(nNew).fill(null);
                merged[k] = [...a, ...b];
            }
            props = merged;
        }
        const n = pairs.length;
        const dataOpts = rec.data_opts || dataOptsOf({});
        const { featureStyles } = resolveStyles(rec.style || {}, rec.static_style || {},
                                                props, n, STYLE_DEFAULTS[layer.type]);
        const colors = dataDrivenColors(props, dataOpts, layer.color, "updateLayer");
        const radii = dataDrivenRadii(props, dataOpts, "updateLayer");
        const legend = dataDrivenLegend(props, dataOpts, layer.color);
        const sizeLegend = dataDrivenSizeLegend(props, dataOpts);
        const labels = rec.label != null
            ? resolveFeatureLabels(rec.label, props, n) : null;
        let timesPayload = null, dropTime = false;
        if (layer.time) ({ payload: timesPayload, dropTime, props } = retime(layer, props));
        const bounds = boundsOfPairs(pairs);
        const coords = packPairs(pairs);

        const config = { ...layer, properties: props, bounds };
        if (colors && layer.type === "circle_markers" && !("color" in (rec.style || {}))) config.color_col_stroke = true;
        else delete config.color_col_stroke;
        if (dropTime) config.time = null;
        for (const [key, value] of [["legend", legend], ["legend_size", sizeLegend],
                                    ["labels", labels], ["feature_styles", featureStyles]]) {
            if (value) config[key] = value;
            else delete config[key];
        }
        // Feature indices do not survive a data replace, so per-feature
        // overrides are cleared with a warning (Python's _clear_overrides).
        const hadOverrides = layer.style_overrides
            && Object.keys(layer.style_overrides).length;
        if (hadOverrides && !append) {
            console.warn(`swiftmap: updateLayer: '${layer.name}' had per-feature style `
                + `overrides (setFeatureStyles). Feature indices do not survive a data `
                + `replace, so they were cleared.`);
            config.style_overrides = {};
        }
        Object.assign(config, fieldKwargs);

        // A per-feature style column resolves over the whole set, so that shape
        // takes the full path, exactly as a lost time property does.
        if (append && nOld > 0 && !dropTime && featureStyles == null
                && !layer.feature_styles) {
            buffersAppend(layer.id, new DataView(coords.buffer.slice(nOld * 16)));
            growOrReset(`${layer.id}::colors`, colors, 4, nOld);
            growOrReset(`${layer.id}::radii`, radii, 4, nOld);
            if (layer.time && timesPayload != null) {
                growOrReset(`${layer.id}::times`, timesPayload, 16, nOld);
            }
            const fields = { bounds, ...fieldKwargs };
            for (const [key, value] of [["legend", legend], ["legend_size", sizeLegend]]) {
                if (!deepEqual(value || null, layer[key] || null)) fields[key] = value;
            }
            const tails = {};
            for (const [k, v] of Object.entries(props)) tails[k] = v.slice(nOld);
            const appendOp = { op: "append", id: layer.id, base: nOld, count: nNew,
                               properties: tails };
            if (labels) appendOp.lists = { labels: labels.slice(nOld) };
            replaceInState(layer, config, [
                appendOp,
                { op: "set", id: layer.id, fields },
            ]);
        } else {
            buffersSet(layer.id, coords);
            setOrRemoveBuffer(`${layer.id}::colors`, colors);
            setOrRemoveBuffer(`${layer.id}::radii`, radii);
            if (layer.time) setOrRemoveBuffer(`${layer.id}::times`, timesPayload);
            replaceInState(layer, config);
        }
        autoFitExtend(bounds);
        return model;
    }

    // A packed polygon or line layer's features replaced in place -- Python's
    // _update_packed: same id, name, folder, visibility, time and highlight; new
    // buffers, columns and per-feature tables, any number of features.
    function updatePacked(layer, data, parser, fieldKwargs) {
        const rec = addedWith.get(layer.id) || {};
        if (rec.fanned) {
            console.warn(`swiftmap: updateLayer: '${layer.name}' was fanned out from a `
                + `column -- one of several sibling layers with no persistent link. `
                + `Update a flat layer, or remove and re-add the set. Nothing changed.`);
            return model;
        }
        const type = layer.type;
        const parsed = vectorInput(type, data, "updateLayer", {
            named: endColumnsOf({ ...Object.fromEntries(END_COLUMN_OPTIONS.map(([, snake], i) =>
                [snake, (rec.ends || [])[i]])), ...parser }),
            guess: Boolean(layer.curve),
        });
        if (!parsed) return model;
        const { feats, columns } = parsed;
        const n = feats.length;
        if (!n) {
            console.warn(`swiftmap: updateLayer found no ${type === "polyline" ? "line" : "polygon"} `
                + `geometry in the supplied data for '${layer.name}'. Nothing changed.`);
            return model;
        }
        const indices = feats.map((_, i) => i);
        const explicit = rec.style || {};
        const { featureStyles } = resolveStyles(explicit, rec.static_style || {}, columns, n,
                                                STYLE_DEFAULTS[type]);
        const dataOpts = rec.data_opts || dataOptsOf({});
        const fallback = layer.color || STYLE_DEFAULTS[type].color;
        const colors = dataDrivenColors(columns, dataOpts, fallback, "updateLayer");
        const legend = dataDrivenLegend(columns, dataOpts, fallback);
        const { coords, offsets, tables, bounds } = packFeatures(type, feats, indices, layer);
        const props = subsetColumns(columns, indices, rec.properties);
        const labels = rec.label != null
            ? indices.map(i => resolveFeatureLabel(rec.label, columns, i)) : null;
        const hadOverrides = layer.style_overrides
            && Object.keys(layer.style_overrides).length;
        if (hadOverrides) {
            console.warn(`swiftmap: updateLayer: '${layer.name}' had per-feature style `
                + `overrides (setFeatureStyles). Feature indices do not survive a data `
                + `replace, so they were cleared.`);
        }
        let timesPayload = null, dropTime = false;
        if (layer.time) {
            const desc = String(layer.time.field || "");
            const [startField, endField] = desc ? desc.split("/", 2) : [null, null];
            const counts = [];
            for (let i = 0; i < n; i++) counts.push(offsets[i + 1] - offsets[i]);
            const { interleaved } = packedTimes(props, startField || null, endField || null,
                                                counts);
            if (interleaved == null) {
                console.warn(`swiftmap: updateLayer: the new data for '${layer.name}' has no `
                    + `'${desc}' time property; the layer stops animating.`);
                dropTime = true;
            } else {
                timesPayload = new Uint8Array(interleaved.buffer);
            }
        }

        // Coordinates only when they moved: new values on the same cells reach
        // the renderer as a colours-only change, recoloured in place (Python's
        // _update_packed, op for op).
        setOrRemoveBuffer(layer.id, coords);
        setOrRemoveBuffer(`${layer.id}::offsets`, offsets);
        setOrRemoveBuffer(`${layer.id}::colors`, colors);
        if (layer.time) setOrRemoveBuffer(`${layer.id}::times`, timesPayload);

        const config = { ...layer, feature_count: n, properties: props, bounds };
        const put = (key, value) => {
            if (value) config[key] = value;
            else delete config[key];
        };
        put(type === "polyline" ? "parts" : "rings", tables);
        put("legend", legend);
        put("labels", labels);
        put("feature_styles", featureStyles);
        if (type === "polygon") put("color_col_stroke", Boolean(colors) && !("color" in explicit));
        if (dropTime) config.time = null;
        if (hadOverrides) config.style_overrides = {};
        Object.assign(config, fieldKwargs);
        replaceInState(layer, config);
        autoFitExtend(bounds);
        return model;
    }

    // --- output ---------------------------------------------------------------------

    // The host-state shape: exactly what a trait snapshot carries, so it can feed
    // createHostStub directly -- and what the conformance suite compares.
    function wireState() {
        return { ...state, coordinate_buffers: { ...buffers } };
    }

    // <SwiftMap>'s props. Mutators rebuild what they touch, so these identities
    // change exactly when something did.
    function props() {
        return {
            layers: state.layers,
            buffers,
            groupConfigs: state.group_configs,
            center: state.center, zoom: state.zoom, crs: state.crs,
            noWrap: state.no_wrap, wrapLon: state.wrap_lon,
            height: state.height || undefined,
            showLegend: state.show_legend, legendConfig: state.legend_config,
            layersControlConfig: state.layers_control_config,
            showScale: state.show_scale, scaleConfig: state.scale_config,
            showDraw: state.show_draw, drawConfig: state.draw_config,
            drawings: state.drawings,
            timeConfig: state.time_config, timeCurrent: state.time_current,
            showClickCoordinates: state.show_click_coordinates,
            fitBoundsRequest: state.fit_bounds_request,
        };
    }

    const model = {
        addCircleMarkers, addMarkers, addLine, addPolygon, addCircle, addCollection,
        addHeatmap,
        addArc,
        addBasemap, listBasemaps, subscribe,
        configureLegend, configureScale, configureDraw, configureLogo,
        configureLayersControl,
        configureGroup, clearDrawings, fitBounds,
        makeTimeLayer, clearTimeLayer, configureTime,
        findLayers, getLayer,
        hide, show, select, setLayersVisibility, setLayerFields, featureAt,
        setFeatureStyles, highlight,
        removeLayer, removeLayers, updateLayer,
        wireState, props, clearOpLog,
        get layers() { return state.layers; },
        get buffers() { return buffers; },
        get opLog() { return opLog; },
    };

    // Every map starts from the registry's per-CRS defaults, resolved through
    // addBasemap exactly as Python's Map() resolves them.
    if (!options.from && opt(options, "basemaps", "basemaps") !== false) {
        const rows = DEFAULT_BASEMAPS[state.crs] || DEFAULT_BASEMAPS["EPSG:3857"];
        // The first default marked visible opens the map, however many are marked.
        const first = rows.findIndex(([, vis]) => vis);
        rows.forEach(([bname], i) => addBasemap(bname, { visible: i === first }));
    }

    return model;
}
