import { bindPopup, bindTooltip, parseColor, colorAlpha } from "./utils.js";
import { L } from "./libs.js";
import { pinShader } from "./shaders.js";
import { windowFor, featureInWindow, timesFor, layerInWindow, effectiveDuration,
         periodToMs } from "./timecontrol.js";
import { strippedTimeProps } from "./times.js";
import { buildTimeAttributes, attachTimeToInstance, timeVertexShader,
         gpuTimeAvailable, buildVectorTimeMeta, attachTimeToVectorInstance } from "./gputime.js";
import { createHeatLayer } from "./heat.js";
import { durationSeconds } from "./gputime.js";
import { lineDecoVertexShader, lineDecoFragmentShader, arrowVertexShader,
         ARROW_FRAGMENT, buildLineDistances, buildArrowPoints, arrowTimeAttrs,
         wireLineDeco, wireArrowDeco, combineTimeHandles } from "./linedeco.js";
import { createClusterLayer, clusterMetaKey } from "./cluster.js";
import { drawUnits, clickTarget, featureMask } from "./packed.js";
import { vectorCoords, lineRuns } from "./linepath.js";
import { placeParts } from "./world.js";
import { DEFAULT_RING_PX, RING_FRAGMENT, ringVertexShader, wireRings } from "./pointring.js";

// How ONE point of a point layer looks: colour and size, per the precedence the
// whole renderer agrees on -- selection overrides, then whole-layer highlight,
// then per-feature styles, then the data-driven ::colors/::radii buffers, then
// the layer's own colour and radius. Shared by every renderer that draws a
// point (the merged buckets and the clustered singles): the singles once
// carried their own copy, which drifted until they drew black, in the wrong
// pane, at the wrong size -- invisible on a dark basemap.
export function pointFallbackColor(type) {
    return type === "markers" ? "#e61a26" : "#3388ff";
}

// glify's fallback when a layer declares no radius. Pins need far more room than a
// circle because the glyph is drawn inside the point's own quad by the shader.
export function pointDefaultSize(type) {
    return type === "markers" ? 64 : 5;
}

export function pointStyler(layer, coordinateBuffers, type) {
    const fallbackColor = pointFallbackColor(type);
    const layerSize = layer.radius != null ? Number(layer.radius) : pointDefaultSize(type);
    const perFeature = Array.isArray(layer.feature_styles) ? layer.feature_styles : null;
    const highlight = layer.highlight_style || null;
    const overrides = layer.style_overrides || null;
    // Data-driven styling arrives as binary buffers beside the coordinates --
    // u8 RGBA under "<id>::colors", f32 pixels under "<id>::radii" -- computed
    // in Python from color_col/radius_col. Buffers, never per-feature style
    // dicts: at millions of points, style dicts in the layers JSON are the
    // payload that used to kill sessions. Explicit styles still outrank them.
    const colorsRaw = coordinateBuffers[`${layer.id}::colors`];
    const bufColors = colorsRaw
        ? new Uint8Array(colorsRaw.buffer || colorsRaw, colorsRaw.byteOffset || 0,
                         colorsRaw.byteLength)
        : null;
    const radiiRaw = coordinateBuffers[`${layer.id}::radii`];
    const bufRadii = radiiRaw
        ? new Float32Array(radiiRaw.buffer || radiiRaw, radiiRaw.byteOffset || 0,
                           radiiRaw.byteLength / 4)
        : null;
    const bufferColor = (i) => ({ r: bufColors[i * 4] / 255, g: bufColors[i * 4 + 1] / 255,
                                  b: bufColors[i * 4 + 2] / 255, a: bufColors[i * 4 + 3] / 255 });
    // A colour with the alpha it states, scaled by an opacity option. One that states
    // none, on a plain disc given no opacity, leaves `a` unset: glify's own default,
    // slightly see-through, which is how points have always drawn.
    const withAlpha = (rgb, stated, opacity) => {
        const base = rgb.a ?? stated;
        const out = { r: rgb.r, g: rgb.g, b: rgb.b };
        if (base != null || opacity != null) out.a = (base ?? 1) * Number(opacity ?? 1);
        return out;
    };
    const fromString = (value) => withAlpha(parseColor(value, fallbackColor), colorAlpha(value));
    const layerColor = fromString(layer.color);
    const outlines = type === "circle_markers";
    // Nothing but the data varies between most layers' points, and there are millions
    // of those: they skip the precedence walk below.
    const plain = !highlight && !perFeature && !(outlines
        && (layer.fillColor ?? layer.fillOpacity ?? layer.weight) != null);
    const faded = (rgb) => (layer.opacity == null ? rgb : withAlpha(rgb, null, layer.opacity));
    const plainColor = faded(layerColor);

    const styleOf = (i) => {
        const fromData = perFeature ? perFeature[i] : null;
        const selected = overrides ? overrides[i] : null;
        if (plain && !selected) {
            return { colorRGB: bufColors ? faded(bufferColor(i)) : plainColor,
                     size: bufRadii ? bufRadii[i] : layerSize, ring: null, ringPx: 0 };
        }
        // What outranks the data for one option: the selection, then the highlight,
        // then the feature's own style.
        const own = (key) => (selected && selected[key] != null ? selected[key]
            : highlight && highlight[key] != null ? highlight[key]
            : fromData && fromData[key] != null ? fromData[key] : null);
        const either = (key) => own(key) ?? layer[key] ?? null;
        const color = own("color");
        const radius = own("radius");
        const size = radius != null ? Number(radius) : bufRadii ? bufRadii[i] : layerSize;
        const main = color ? fromString(color) : bufColors ? bufferColor(i) : layerColor;
        const opacity = either("opacity");

        const fillOpacity = outlines ? either("fillOpacity") : null;
        const weight = outlines ? either("weight") : null;
        // A selection or highlight that names only a colour recolours the whole point,
        // interior included: a two-pixel ring is no highlight.
        const lit = [selected, highlight].find(s => s && (s.fillColor || s.color));
        const ownFill = (lit && (lit.fillColor || lit.color))
            || (fromData && fromData.fillColor) || null;
        const layerFill = layer.fillColor ?? null;
        const fill = outlines ? ownFill ?? layerFill : null;
        if (!outlines || (own("fillColor") ?? layerFill ?? fillOpacity ?? weight) == null) {
            return { colorRGB: opacity == null ? main : withAlpha(main, null, opacity),
                     size, ring: null, ringPx: 0 };
        }
        // An outlined point. color_col colours the interior and, unless color= was
        // given, the outline (the polygon rule, color_col_stroke); an explicit
        // fill_color keeps the interior and leaves color_col the outline.
        const stroke = color || !bufColors || layer.color_col_stroke ? main : layerColor;
        const dataFills = bufColors && !layer.color_col_stroke && ownFill == null;
        const inside = fill != null && !dataFills ? fromString(fill) : main;
        return {
            colorRGB: withAlpha(inside, null, fillOpacity ?? 1),
            size,
            ring: withAlpha(stroke, null, opacity ?? 1),
            ringPx: Math.max(0, Number(weight ?? DEFAULT_RING_PX)),
        };
    };
    return styleOf;
}

// A wiring failure costs the outlines, never the map.
export function attachRings(glPoints, count, styleAt) {
    try {
        wireRings(glPoints, count, styleAt);
    } catch (err) {
        console.warn(`[SwiftMap] point outlines disabled: ${err.message}`);
    }
}

// Where a latitude falls on the map's flat plane, WITHOUT the +/-85.05 degree
// stop Leaflet's own web mercator projection applies. glify places a whole canvas
// by the view's top-left corner, and on a map zoomed out until it is taller than
// the world that corner is past the stop: the clamped answer drew every point and
// line too high, away from the basemap and the labels. Measured from the pole, since
// glify's log((1 + sin) / (1 - sin)) runs out of digits a screen or so past it.
export function unclampedPoint(crs, latlng, zoom) {
    if (crs !== L.CRS.EPSG3857) return crs.latLngToPoint(latlng, zoom);
    const { R } = crs.projection;
    const rad = Math.PI / 180;
    const fromPole = Math.max((90 - Math.abs(latlng.lat)) * rad, 1e-15);
    const y = -R * Math.log(Math.tan(fromPole / 2)) * (latlng.lat < 0 ? -1 : 1);
    return crs.transformation.transform(L.point(R * latlng.lng * rad, y), crs.scale(zoom));
}

export function setupGlifyProjection(glInstance) {
    if (glInstance && glInstance.layer) {
        glInstance.layer._unclampedProject = function(latlng, zoom) {
            return unclampedPoint(this._map.options.crs, latlng, zoom);
        };
        glInstance.layer.redraw();
    }
}

// glify's canvas overlay repositions on `zoomanim` and redraws on `moveend` only.
// A flyTo / flyToBounds flight fires a `zoom` per frame and no `zoomanim`, so every
// glify-drawn layer stayed frozen in the starting view for the whole flight and
// snapped into place at its end while the basemap flew (issue #1). Pinch zoom took
// the same road. While the zoom moves OUTSIDE Leaflet's own zoom animation --
// which glify follows by CSS transform, and a redraw mid-transform would fight --
// each instance is re-placed and redrawn once per animation frame: glify's _reset
// moves the canvas to the map's current origin and redraws, which rebuilds the
// view matrix, never the vertex buffers. A plain pan needs none of it: the canvas
// rides the map pane. Returns the unsubscribe for onRemove.
export function followFlights(map, getInstances) {
    let frame = null;
    const step = () => {
        frame = null;
        for (const instance of getInstances()) {
            const overlay = instance && instance.layer;
            if (overlay && overlay._map && overlay.canvas) overlay._reset();
        }
    };
    const onZoom = () => {
        if (map._animatingZoom || frame !== null) return;
        frame = L.Util.requestAnimFrame(step);
    };
    map.on("zoom", onZoom);
    return () => {
        map.off("zoom", onZoom);
        if (frame !== null) L.Util.cancelAnimFrame(frame);
        frame = null;
    };
}

// glify draws lines with a per-feature weight one feature at a time: a brush of
// (4w+1)^2 offset passes -- 25 drawArrays at weight 1 -- for EVERY feature. 100k
// outlined cells made 2.5M draw calls a redraw, ~1.1 s on an integrated GPU, paid
// by every pan, zoom, flight frame and recolour. Consecutive features that share a
// weight sit next to each other in the vertex buffer, so each run of them is drawn
// as ONE range per pass: glify's own draw, handed the runs as if each were a
// single feature. A bucket of one weight is 25 calls whatever its size. Within a
// pass the features still draw in order, so where two cover the same pixels in a
// pass -- a shared hex edge -- the later one still wins; what changes is only the
// interleaving of passes between features whose lines merely cross.
export function batchLineDraws(lines) {
    const draw = lines.drawOnCanvas;
    let runs = null;
    lines.drawOnCanvas = function (context) {
        const settings = this.settings;
        const weight = settings.weight;
        const vertices = this.vertices;
        if (typeof weight !== "function" || !Array.isArray(vertices)) {
            return draw.call(this, context);
        }
        // Per built geometry: glify replaces `vertices` when it re-renders.
        if (!runs || runs.vertices !== vertices || runs.weight !== weight) {
            const features = (settings.data && settings.data.features) || [];
            const merged = [];
            const weights = [];
            for (let i = 0; i < vertices.length; i++) {
                const w = weight(i, features[i]);
                const last = merged.length - 1;
                if (last >= 0 && weights[last] === w) {
                    merged[last].vertexCount += vertices[i].vertexCount;
                } else {
                    merged.push({ vertexCount: vertices[i].vertexCount });
                    weights.push(w);
                }
            }
            runs = { vertices, weight, merged, weightOf: (i) => weights[i] };
        }
        this.vertices = runs.merged;
        settings.weight = runs.weightOf;
        try {
            return draw.call(this, context);
        } finally {
            this.vertices = vertices;
            settings.weight = weight;
        }
    };
}

// A vector unit's colours, as the build and the recolour both compute them: the
// style's colour, its opacity scaled by the ::colors alpha byte when the colour
// came from there (src/packed.js).
function strokeOf(unit) {
    const style = styleFor(unit, 0);
    // The feature's own ::colors colour arrives as floats (src/packed.js); an
    // override or highlight that changed the colour takes the parsing road.
    const own = unit.__rgb && unit.__strokeAlpha !== undefined && style.color === unit.color;
    const rgb = own ? unit.__rgb : parseColor(style.color, "#3388ff");
    return { r: rgb.r, g: rgb.g, b: rgb.b,
             a: (style.opacity || 1.0) * (unit.__strokeAlpha ?? 1) };
}

function fillOf(unit) {
    const style = styleFor(unit, 0);
    // Leaflet's own semantics: the fill is fillColor, defaulting to the stroke
    // color when unset. It used to always fill with `color`, which made "red
    // outline, pale blue fill" -- the most basic polygon styling ask -- impossible;
    // the outline itself is drawn by the outline bucket.
    const color = style.fillColor || style.fill_color || style.color;
    const rgb = unit.__rgb && color === unit.fillColor ? unit.__rgb : parseColor(color, "#3388ff");
    return { r: rgb.r, g: rgb.g, b: rgb.b,
             a: (style.fillOpacity || 0.2) * (unit.__fillAlpha ?? 1) };
}

// Recolour a built line or fill bucket IN PLACE (issue #1, part 2). A new ::colors
// buffer used to rebuild the whole bucket -- every polygon re-triangulated and
// re-uploaded though no vertex moved: ~1.5 s per recolour at 100k hexes. When the
// units and their vertex counts are the same as at build, each GL vertex's colour
// (floats 2..5 of 6) is rewritten and the one vertex buffer re-uploaded: no
// earcut, no hit-test index, the time and decoration attributes untouched. The
// features keep their units and colours current too -- a click's popup reads the
// unit, and glify re-renders from them should it ever re-render. A bucket whose
// colours come out the same -- a polygon's uniform border while its fills change
// -- only takes the new units: no upload, no redraw. Returns false when the
// layout differs, and the caller rebuilds.
function recolorBucket(glInstance, vertsKey, units, nextUnits, vertexCounts, unitFeatures,
                       features, colorOf) {
    let verts = glInstance && glInstance[vertsKey];
    if (!verts || nextUnits.length !== units.length) return false;
    let total = 0;
    for (const n of vertexCounts) total += n;
    if (total * 6 !== verts.length) return false;
    const colors = nextUnits.map(colorOf);
    let changed = false;
    for (let k = 0; k < colors.length && !changed; k++) {
        const [from, to] = unitFeatures[k];
        if (from === to) continue;
        const was = features[from].properties.colorRGB;
        const c = colors[k];
        changed = was.r !== c.r || was.g !== c.g || was.b !== c.b || was.a !== c.a;
    }
    unitFeatures.forEach(([from, to], k) => {
        for (let f = from; f < to; f++) {
            features[f].properties.layer = nextUnits[k];
            features[f].properties.colorRGB = colors[k];
        }
    });
    if (!changed) return true;
    // glify keeps a fill's vertices as a plain array; the first recolour swaps in
    // a Float32Array (glify reads only its length and contents), so later ones
    // write straight into what is uploaded.
    if (!(verts instanceof Float32Array)) {
        verts = new Float32Array(verts);
        glInstance[vertsKey] = verts;
    }
    let at = 0;
    vertexCounts.forEach((n, k) => {
        const c = colors[k];
        for (let v = at; v < at + n; v++) {
            verts[v * 6 + 2] = c.r;
            verts[v * 6 + 3] = c.g;
            verts[v * 6 + 4] = c.b;
            verts[v * 6 + 5] = c.a;
        }
        at += n;
    });
    const gl = glInstance.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, glInstance.getBuffer("vertex"));
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    glInstance.layer.redraw();
    return true;
}

// One event's matches, settled on the next tick: the lowest priority wins.
// The round is cleared BEFORE the winner runs. Cleared after, one action that
// threw left the timer set for good -- every later match queued behind a
// timeout that never came, and the map stopped answering clicks (or hovers)
// until reload. Now the error still surfaces and only that one event is lost.
function settleNextTick(map, key, priority, action, standDown = () => false) {
    const matchesKey = `_${key}Matches`, timeoutKey = `_${key}Timeout`;
    if (!map[matchesKey]) map[matchesKey] = [];
    map[matchesKey].push({ priority, action });
    if (!map[timeoutKey]) {
        map[timeoutKey] = setTimeout(() => {
            const matches = map[matchesKey];
            map[matchesKey] = [];
            map[timeoutKey] = null;
            matches.sort((a, b) => a.priority - b.priority);
            if (matches.length > 0 && !standDown()) matches[0].action();
        }, 0);
    }
}

export function registerClickMatch(map, priority, action) {
    // While a Geoman mode is armed (the widget's click handler stamps this
    // per click, before any feature handler runs), EVERY match stands down:
    // a click in removal mode is a deletion attempt, and answering it with
    // a feature popup or a coords readout reads as "remove is broken".
    settleNextTick(map, "click", priority, action, () => map._pmModeActive);
}

export function registerHoverMatch(map, priority, action) {
    settleNextTick(map, "hover", priority, action);
}

// Style for one feature: its own entry from `feature_styles` when the layer carries
// varied styling, otherwise the layer's single style. Python only emits feature_styles
// when features actually differ, so a uniform layer costs nothing extra here.
// Four sources, least specific first. Each transient one lives in its own field rather
// than editing the layer's style, so clearing it restores what was underneath with
// nothing to remember and nothing to put back.
//
//   the layer's own style   what it was drawn with
//   feature_styles[i]       per feature, from the data
//   highlight_style         the whole layer is selected
//   style_overrides[i]      this feature is selected -- most specific, so it wins
export function styleFor(layer, index) {
    const fromData = Array.isArray(layer.feature_styles) ? layer.feature_styles[index] : null;
    const highlight = layer.highlight_style;
    const selected = layer.style_overrides && layer.style_overrides[index];
    if (!fromData && !highlight && !selected) return layer;
    return { ...layer, ...(fromData || {}), ...(highlight || {}), ...(selected || {}) };
}

export function getIndexedProperties(properties, index) {
    if (!properties) return {};
    const props = {};
    Object.keys(properties).forEach(k => {
        const val = properties[k];
        props[k] = Array.isArray(val) ? val[index] : val;
    });
    return props;
}



// An imagery overlay's identity: everything the rendered element derives from its
// config. The sync loop recreates the overlay when this changes (or when the
// binary buffer object under the layer id is replaced), since a DOM image is a
// single cheap node -- no incremental update machinery needed.
export function imageMetaKey(layer) {
    return JSON.stringify([layer.url || null, layer.bounds,
                           layer.opacity ?? 1, layer.image_format || null]);
}

// Georeferenced pixels pinned to a lat/lon box. The config is pure data --
// {type: "image", bounds, opacity, url | bytes under the layer id} -- so a
// plain-JS consumer passes a URL and the widget path ships bytes over the
// binary buffer transport. Python has already warped the raster into the MAP's
// own CRS grid (rasterio side), which is what makes Leaflet's linear corner
// stretch exactly correct; this stays a dumb renderer.
function renderImageLayer(map, layer, coordBuffer) {
    if (!layer.bounds) return null;
    let url = layer.url;
    let objectUrl = null;
    if (!url && coordBuffer) {
        const blob = new Blob([coordBuffer],
            { type: layer.image_format || "image/png" });
        objectUrl = url = URL.createObjectURL(blob);
    }
    if (!url) return null;
    const overlay = L.imageOverlay(url, layer.bounds, {
        opacity: layer.opacity ?? 1,
        // Context, not a click target: clicks fall through to features and the
        // empty-map coordinate fallback. The default overlayPane (z 400)
        // already sits above tiles (200) and below the GL panes (410+).
        interactive: false,
    });
    if (objectUrl) {
        overlay.on("remove", () => URL.revokeObjectURL(objectUrl));
    }
    overlay.addTo(map);
    overlay.layerType = layer.type;
    overlay.imageMeta = imageMetaKey(layer);
    overlay.imageSource = coordBuffer || null;
    return overlay;
}

// Everything the heat draw depends on besides the buffers themselves: a change
// here must recreate the instance, exactly like imageMetaKey above.
export function heatMetaKey(layer) {
    return JSON.stringify([layer.radius, layer.opacity, layer.max_intensity,
        layer.ramp, layer.source || null,
        layer.cells || null, layer.vmin ?? null, layer.vmax ?? null,
        layer.cell_counts || null, layer.auto_normalize ?? true]);
}

// A layer by id, descending into groups -- a heat source may be a merged
// collection's member.
export function findLayerById(layers, id) {
    for (const layer of layers || []) {
        if (layer.id === id) return layer;
        if (layer.type === "group" && Array.isArray(layer.layers)) {
            const hit = findLayerById(layer.layers, id);
            if (hit) return hit;
        }
    }
    return null;
}

// The time inputs a heat instance bakes at build: its own time config -- or
// its SOURCE layer's, so heat over an animated layer animates with it --
// plus the shared period the "period" duration resolves against. A change in
// any of these recreates the instance, like the GL buckets' meta key.
export function heatTimeKey(layer, sourceLayer, timeState) {
    return JSON.stringify([
        layer.time ?? (sourceLayer ? sourceLayer.time : null) ?? null,
        timeState && timeState.period ? timeState.period : null,
    ]);
}

function renderHeatLayer(map, layer, coordinateBuffers, allLayers, timeState) {
    const coordView = coordinateBuffers[layer.source || layer.id] || null;
    if (!coordView) {
        if (layer.source) {
            console.warn(`[SwiftMap] heatmap ${layer.name || layer.id}: source `
                + `layer ${layer.source} has no coordinate buffer; nothing to draw.`);
        }
        return null;
    }
    const weightsView = coordinateBuffers[`${layer.id}::weights`] || null;
    const sourceLayer = layer.source ? findLayerById(allLayers, layer.source) : null;
    const timeCfg = layer.time ?? (sourceLayer ? sourceLayer.time : null) ?? null;
    const timesView = coordinateBuffers[`${layer.source || layer.id}::times`] || null;
    let timeOpts = null;
    if (timeCfg && timesView) {
        const periodMs = timeState && timeState.period
            ? periodToMs(timeState.period) : null;
        const durationSec = (timeCfg.fade ? -1 : 1)
            * durationSeconds(timeCfg.duration, periodMs);
        timeOpts = { timesView, durationSec };
    }
    const valuesView = coordinateBuffers[`${layer.id}::values`] || null;
    const instance = createHeatLayer(L, layer, coordView, weightsView, timeOpts,
        valuesView);
    instance.addTo(map);
    instance.layerType = layer.type;
    instance.heatMeta = heatMetaKey(layer);
    instance.heatCoordSource = coordView;
    instance.heatWeightSource = weightsView;
    instance.heatValuesSource = valuesView;
    instance.heatTimesSource = timesView;
    instance.heatTimeKey = heatTimeKey(layer, sourceLayer, timeState);
    return instance;
}

// A non-GL layer (image overlay, or a group of them) as a Leaflet layer. Takes the
// LIVE buffer map the core keeps -- patches land there, never in a host trait.
export async function renderLayer(map, layer, coordBuffer, coordinateBuffers = {},
                                  allLayers = [], timeState = null, events = null) {
    if (layer.type === "heatmap") {
        return renderHeatLayer(map, layer, coordinateBuffers, allLayers, timeState);
    }
    if (layer.cluster && (layer.type === "circle_markers" || layer.type === "markers")) {
        if (!coordBuffer) return null;
        const instance = createClusterLayer(layer, coordBuffer, coordinateBuffers,
            events && events.onFeatureClick);
        instance.addTo(map);
        instance.layerType = layer.type;
        instance.clusterMeta = clusterMetaKey(layer);
        instance.clusterCoordSource = coordBuffer;
        instance.clusterColorsSource = coordinateBuffers[`${layer.id}::colors`] || null;
        instance.clusterRadiiSource = coordinateBuffers[`${layer.id}::radii`] || null;
        return instance;
    }
    if (layer.type === "image") {
        return renderImageLayer(map, layer, coordBuffer);
    }
    if (layer.type === "group") {
        const group = L.layerGroup();
        for (const sub of layer.layers) {
            // Merged-bucket kinds render there -- EXCEPT clustered members,
            // which own their instance like any clustered layer.
            if (!sub.cluster && (sub.type === "circle_markers" || sub.type === "markers"
                    || sub.type === "polyline" || sub.type === "polygon"
                    || sub.type === "circle")) {
                continue;
            }
            const instance = await renderLayer(map, sub, coordinateBuffers[sub.id],
                coordinateBuffers, allLayers, timeState, events);
            if (instance) {
                group.addLayer(instance);
            }
        }
        group.addTo(map);
        group.layerType = layer.type;
        return group;
    }
    return null;
}

function closeRing(ring) {
    if (ring.length > 0) {
        const first = ring[0];
        const last = ring[ring.length - 1];
        if (first[0] !== last[0] || first[1] !== last[1]) {
            ring.push([first[0], first[1]]);
        }
    }
    return ring;
}

// glify's line hit tolerance is `sensitivity + weight/scale`, and sensitivity is a
// CONSTANT in latlng degrees -- 0.1 for clicks (~11 km) and 0.03 for hovers,
// zoom-blind, so a click within sight of a line matched it and starved the
// empty-map fallback. The weight/scale term already covers the drawn width;
// replace the constant with a few pixels' worth at the current zoom. The instance
// getters read `settings` live per event, so updating on zoom is enough -- no
// glify patching. Returns the unsubscribe for onRemove.
const LINE_HIT_SLACK_PX = 8;
function trackLineSensitivity(map, instance) {
    const apply = () => {
        const slack = LINE_HIT_SLACK_PX / Math.pow(2, map.getZoom());
        instance.settings.sensitivity = slack;
        instance.settings.sensitivityHover = slack;
    };
    apply();
    map.on("zoomend", apply);
    return () => map.off("zoomend", apply);
}

// An area layer's geometry as parts -> closed [lon, lat] rings: a polygon's flat
// coordinate run sliced by its `rings` table (one hole-free ring without it), or a
// circle's generated ring. Feeds both the fill (earcut, in the polygon bucket) and
// the outline (LineStrings in the outline bucket).
function areaParts(layer, coordinateBuffers) {
    const parts = statedAreaParts(layer, coordinateBuffers);
    return layer.wrap_lon == null ? parts : placeParts(parts, layer.wrap_lon);
}

function statedAreaParts(layer, coordinateBuffers) {
    if (layer.type === "circle") {
        const lat = layer.location[0];
        const lon = layer.location[1];
        const radiusMeters = layer.radius || 10;
        const earthRadius = 6378137;
        const ring = [];
        for (let i = 0; i <= 32; i++) {
            const angle = (i * 360) / 32;
            const angleRad = (angle * Math.PI) / 180;
            const dLat = (radiusMeters * Math.cos(angleRad)) / earthRadius;
            const dLon = (radiusMeters * Math.sin(angleRad)) / (earthRadius * Math.cos((lat * Math.PI) / 180));
            ring.push([lon + (dLon * 180) / Math.PI, lat + (dLat * 180) / Math.PI]);
        }
        return [[ring]];
    }
    const locs = vectorCoords(layer, coordinateBuffers) || [];
    const lonlat = locs.map(c => [c[1], c[0]]);
    const ringTable = layer.rings || (lonlat.length > 0 ? [[lonlat.length]] : []);
    const parts = [];
    let at = 0;
    for (const partLens of ringTable) {
        const rings = [];
        for (const len of partLens) {
            const ring = closeRing(lonlat.slice(at, at + len));
            at += len;
            if (ring.length >= 4) rings.push(ring);
        }
        if (rings.length > 0) parts.push(rings);
    }
    return parts;
}

// `events.onFeatureClick({ layer, index, latlng })` is how a click reaches whatever
// hosts the map; this module never writes state itself.
export async function renderMergedGlLayer(map, type, layersList, coordinateBuffers, events,
                                           timeState = null, vectorGpu = false,
                                           isFeatureVisible = null) {
    const onFeatureClick = (events && events.onFeatureClick) || (() => {});
    // Hit-test guard: GPU-path buckets hold hidden layers (and out-of-window
    // features), masked only by shader uniforms glify's hit-tests cannot see. The
    // widget passes a live lookup; the fallback covers plain-JS consumers with the
    // config's own flag.
    const visibleNow = isFeatureVisible || ((l) => l.visible !== false);
    // A map that draws one world hides whatever hangs over its edge; glify's hit-tests
    // do not know.
    const inWorld = (events && events.inWorld) || (() => true);
    // A drawn unit asks about the layer it belongs to -- for a packed feature, its
    // layer, and its own [start, end] pair when times are per feature.
    const unitVisible = (unit) => {
        const target = clickTarget(unit);
        return visibleNow(target.layer, target.timeIndex);
    };
    // Lines, polygons and circles are one geometry per layer. On the GPU path (map.js
    // passes vectorGpu when the bucket qualifies) every feature stays in the buffers and
    // the shader decides visibility per tick and per layer toggle -- a line-shaped track
    // has as many vertices as a point track has points, so its rebuilds cost the same
    // and crashed the same way. Off the GPU path, the whole-feature CPU filter remains.
    const vectorMeta = vectorGpu && type !== "circle_markers" && type !== "markers"
        ? buildVectorTimeMeta(layersList, coordinateBuffers,
            timeState && timeState.period ? periodToMs(timeState.period) : null)
        : { hasTime: false };
    const vectorTime = Boolean(vectorMeta.hasTime);
    // Lines and polygons draw FEATURES: a packed layer contributes each of its
    // features as a view shaped like a one-feature layer (src/packed.js), in the
    // same order buildVectorTimeMeta walks, so vertex counts and time records align.
    const vectorType = type !== "circle_markers" && type !== "markers";
    let units = vectorType ? drawUnits(layersList, coordinateBuffers).units : layersList;
    if (timeState && !vectorTime && vectorType) {
        units = units.filter(l => layerInWindow(l, coordinateBuffers, timeState));
        if (units.length === 0) return null;
    }
    // "outline" is the area outlines' own bucket: the same LineString machinery,
    // drawn on the outlines pane inside the polygons pane, and never hit-tested.
    if (type === "polyline" || type === "outline") {
        const outlines = type === "outline";
        const features = [];
        const vertexCounts = [];
        const unitFeatures = [];    // per unit, its [first, end) features
        for (const layer of units) {
            const style = styleFor(layer, 0);
            const stroke = strokeOf(layer);
            const first = features.length;

            // Area outlines: a polygon or circle in the outline bucket contributes each
            // of its rings as one LineString, drawn with the area's stroke options --
            // color, weight, opacity, Leaflet's own semantics. The fill machinery
            // cannot draw them (glify's border is 1px and fill-coloured), the lines
            // machinery already does.
            if (layer.type === "polygon" || layer.type === "circle") {
                let count = 0;
                if ((style.weight ?? 3) > 0 && (style.opacity ?? 1.0) > 0) {
                    for (const rings of areaParts(layer, coordinateBuffers)) {
                        for (const ring of rings) {
                            count += Math.max(0, 2 * (ring.length - 1));
                            features.push({
                                type: "Feature",
                                geometry: { type: "LineString", coordinates: ring },
                                properties: {
                                    layer: layer,
                                    // Outline pixels only -- the area's shapes instance
                                    // owns interaction with exact containment. Left
                                    // clickable, these rings answered through glify's
                                    // line tolerance (0.1 DEGREES for clicks vs 0.03
                                    // for hovers): popups well outside the shape and
                                    // inside holes, hover disagreeing with click.
                                    isBorder: true,
                                    colorRGB: stroke,
                                    weight: style.weight || 3
                                }
                            });
                        }
                    }
                }
                vertexCounts.push(count);   // 0 keeps the slot aligned when strokeless
                unitFeatures.push([first, features.length]);
                continue;
            }

            // One LineString feature PER PART, every part carrying the layer -- never
            // a MultiLineString: glify's MultiLineString path hit-tests the connector
            // between parts, which is the phantom segment by another route. The GL
            // vertex stream stays consecutive, so the per-layer count still aligns
            // the time attributes; a strokeless or degenerate layer keeps its slot.
            let count = 0;
            for (const run of lineRuns(layer, coordinateBuffers)) {
                const geojsonCoords = run.coords.map(c => [c[1], c[0]]);
                count += Math.max(0, 2 * (geojsonCoords.length - 1));
                features.push({
                    type: "Feature",
                    geometry: {
                        type: "LineString",
                        coordinates: geojsonCoords
                    },
                    properties: {
                        layer: layer,
                        colorRGB: stroke,
                        weight: style.weight || 3,
                        legs: run.legs
                    }
                });
            }
            vertexCounts.push(count);
            unitFeatures.push([first, features.length]);
        }

        if (features.length === 0) return null;

        const geojson = {
            type: "FeatureCollection",
            features: features
        };

        const glLayer = L.Layer.extend({
            onAdd: function(m) {
                this._map = m;
                this._isHovering = false;
                
                this._mapMouseMoveHandler = (e) => {
                    setTimeout(() => {
                        if (!this._isHovering) {
                            map.getContainer().style.cursor = '';
                            if (this._sharedTooltip) {
                                this._sharedTooltip.remove();
                                this._sharedTooltip = null;
                            }
                        }
                        this._isHovering = false;
                    }, 0);
                };
                m.on("mousemove", this._mapMouseMoveHandler);

                // Any dash in the bucket switches to the decoration shader
                // pair -- a superset of the time shader (same attribute
                // contract), so the two compose instead of competing.
                const anyDash = units.some(
                    l => Array.isArray(l.dash) && l.dash.length >= 2);
                const anyArrows = units.some(l => l.arrows);
                const lineOptions = anyDash
                    ? { vertexShaderSource: () => lineDecoVertexShader(),
                        fragmentShaderSource: () => lineDecoFragmentShader() }
                    : vectorTime
                        ? { vertexShaderSource: () => timeVertexShader() } : {};
                this.glLines = L.glify.lines({
                    ...lineOptions,
                    map: m,
                    data: geojson,
                    pane: outlines ? "polygonOutlinesPane" : "polylinesPane",
                    // The data above is GeoJSON, whose coordinates are [lon, lat]; glify
                    // defaults to latitude-first and its LINE vertex builder reads
                    // coordinates through these keys -- unset, it took longitude as
                    // latitude and projected every line off-viewport. Silently: no GL
                    // error, a healthy canvas, zero fragments. Set per instance rather
                    // than on the L.glify global, which another library could also
                    // mutate. The polygon path is deliberately NOT given these keys:
                    // it triangulates via earcut on the GeoJSON directly, native
                    // [lon, lat], and keys there would transpose it the same way.
                    // Found by the Valhalla-VRE bug report, driving the plain-JS
                    // bundle where no points masked the blank lines.
                    latitudeKey: 1,
                    longitudeKey: 0,
                    color: (index, feature) => {
                        return feature.properties.colorRGB;
                    },
                    weight: (index, feature) => {
                        return feature.properties.weight;
                    },
                    click: (e, feature) => {
                        if (!feature || !feature.properties || feature.properties.isBorder
                                || !feature.properties.layer
                                || !unitVisible(feature.properties.layer)
                                || !inWorld(e.latlng)) return;
                        registerClickMatch(map, 2, () => {
                            if (feature && feature.properties && feature.properties.layer) {
                                const layer = feature.properties.layer;
                                bindPopup(map, e.latlng, layer.properties, layer);
                                // Where the click landed: the host records "where"
                                // and "on what" -- see onFeatureClick in core.js. A
                                // packed feature reports its layer and its index.
                                const target = clickTarget(layer);
                                onFeatureClick({
                                    layer: target.layer, index: target.index,
                                    latlng: [Math.round(e.latlng.wrap().lat * 1e5) / 1e5,
                                             Math.round(e.latlng.wrap().lng * 1e5) / 1e5],
                                });
                            }
                        });
                    },
                    hover: (e, feature) => {
                        this._isHovering = true;
                        if (feature && feature.properties && !feature.properties.isBorder
                                && feature.properties.layer
                                && unitVisible(feature.properties.layer)
                                && inWorld(e.latlng)) {
                            registerHoverMatch(map, 2, () => {
                                const layer = feature.properties.layer;
                                map.getContainer().style.cursor = 'pointer';
                                bindTooltip(map, e.latlng, layer.properties, layer, this);
                            });
                        }
                    }
                });
                batchLineDraws(this.glLines);
                setupGlifyProjection(this.glLines);
                if (outlines) {
                    // Outline pixels only: the area's shapes instance owns its
                    // clicks with exact containment. Inactive, glify skips this
                    // instance's lookups outright -- a hex grid's every ring was
                    // scanned on every mousemove only to be ignored -- and a
                    // border can never shadow a line's click.
                    this.glLines.active = false;
                } else {
                    this._sensitivityOff = trackLineSensitivity(m, this.glLines);
                }
                this._flightOff = followFlights(m, () => [this.glLines, this.glArrows]);

                // Decoration wiring runs BEFORE the time attach: its
                // always-visible defaults are exactly what the time wiring
                // overwrites when a slider is aboard. A wiring failure warns
                // and costs the decoration, never the line.
                let lineDeco = null;
                if (anyDash) {
                    try {
                        const { dists, dash } = buildLineDistances(features);
                        lineDeco = wireLineDeco(this.glLines, dists, dash);
                    } catch (err) {
                        console.warn(`[SwiftMap] line dashes disabled: ${err.message}`);
                    }
                }
                let arrowHandle = null;
                if (anyArrows) {
                    try {
                        const arrows = buildArrowPoints(features);
                        if (arrows.latlngs.length) {
                            this.glArrows = L.glify.points({
                                map: m,
                                data: arrows.latlngs,
                                pane: "polylinesPane",
                                size: (i) => arrows.sizes[i],
                                color: (i) => arrows.colors[i],
                                vertexShaderSource: () => arrowVertexShader(),
                                fragmentShaderSource: () => ARROW_FRAGMENT,
                            });
                            // Decoration, not a click target: arrows must never
                            // win a click from the line under them. glify has no
                            // `picking` option -- the `picking: false` this used to
                            // pass was silently ignored -- and its points dispatch
                            // runs before lines and counts a click within a point's
                            // size as HANDLED even when the handler returns nothing,
                            // so every click or hover near an arrow was swallowed
                            // and the line never heard it. `active` gates only
                            // glify's click/hover lookups, never drawing.
                            this.glArrows.active = false;
                            setupGlifyProjection(this.glArrows);
                            this._arrowDeco = wireArrowDeco(this.glArrows, arrows);
                            if (vectorTime) {
                                const layerPos = new Map(
                                    units.map((l, i) => [l, i]));
                                arrowHandle = attachTimeToInstance(this.glArrows,
                                    arrowTimeAttrs(arrows, layerPos, vectorMeta));
                            }
                        }
                    } catch (err) {
                        console.warn(`[SwiftMap] line arrows disabled: ${err.message}`);
                    }
                }
                if (lineDeco || this._arrowDeco) {
                    const applyPx = () => {
                        const px = Math.pow(2, m.getZoom());
                        if (lineDeco) lineDeco.setPxPerWorld(px);
                        if (this._arrowDeco) this._arrowDeco.setPxPerWorld(px);
                    };
                    applyPx();
                    m.on("zoomend", applyPx);
                    this._decoOff = () => m.off("zoomend", applyPx);
                }
                if (vectorTime) {
                    const lineHandle = attachTimeToVectorInstance(this.glLines, vectorMeta, vertexCounts);
                    this._swiftmapTime = combineTimeHandles(lineHandle, arrowHandle);
                }
            },
            onRemove: function(m) {
                if (this._mapMouseMoveHandler) {
                    m.off("mousemove", this._mapMouseMoveHandler);
                }
                if (this._flightOff) this._flightOff();
                if (this._sensitivityOff) this._sensitivityOff();
                if (this._decoOff) this._decoOff();
                if (this.glArrows) this.glArrows.remove();
                if (this.glLines) this.glLines.remove();
                if (this._sharedTooltip) {
                    this._sharedTooltip.remove();
                    this._sharedTooltip = null;
                }
                map.getContainer().style.cursor = '';
            }
        });
        const instance = new glLayer();
        instance.addTo(map);
        instance.layerType = type;
        // Colours-only changes recolour in place (recolorBucket). Arrow glyphs
        // take their colour from the line, so a bucket with arrows rebuilds.
        const builtWithArrows = units.some(l => l.arrows);
        instance.recolor = (nextLayers, nextBuffers) => {
            if (builtWithArrows || !instance.glLines) return false;
            let next = drawUnits(nextLayers, nextBuffers).units;
            if (timeState && !vectorTime) {
                next = next.filter(l => layerInWindow(l, nextBuffers, timeState));
            }
            return recolorBucket(instance.glLines, "allVerticesTyped", units,
                                 next, vertexCounts, unitFeatures, features, strokeOf);
        };
        return instance;
    }

    if (type === "polygon") {
        const features = [];
        const vertexCounts = [];
        const unitFeatures = [];    // per unit, its [first, end) features
        for (const layer of units) {
            const parts = areaParts(layer, coordinateBuffers);
            if (parts.length === 0) {
                vertexCounts.push(0);   // no feature, but the slot must stay aligned
                unitFeatures.push([features.length, features.length]);
                continue;
            }
            // Any triangulation of a polygon with D distinct vertices and h holes has
            // exactly D + 2h - 2 triangles -- a property of geometry, not of glify's
            // earcut; h = 0 gives the familiar D - 2. Rings are closed by now, so each
            // contributes length - 1 distinct vertices. Parts triangulate separately
            // and sum.
            let triangles = 0;
            for (const rings of parts) {
                const distinct = rings.reduce((sum, r) => sum + r.length - 1, 0);
                triangles += Math.max(0, distinct + 2 * (rings.length - 1) - 2);
            }
            vertexCounts.push(3 * triangles);

            const fill = fillOf(layer);
            const first = features.length;
            // One Feature PER PART, never a MultiPolygon: glify's shapes only
            // explodes MultiPolygon when handed a bare Feature or geometry -- in a
            // FeatureCollection the coordinates reach earcut.flatten unexploded,
            // earcut returns no indices, and the feature silently draws ZERO fill
            // triangles (verified against glify 3.3.0; its "unhandled polygon"
            // throw sits inside the empty loop and never fires). Parts stay
            // consecutive, so per-layer vertexCounts still align for GPU time.
            for (const rings of parts) {
                features.push({
                    type: "Feature",
                    geometry: { type: "Polygon", coordinates: rings },
                    properties: {
                        layer: layer,
                        colorRGB: fill
                    }
                });
            }
            unitFeatures.push([first, features.length]);
        }

        if (features.length === 0) return null;

        const geojson = {
            type: "FeatureCollection",
            features: features
        };

        const glLayer = L.Layer.extend({
            onAdd: function(m) {
                this._map = m;
                this._isHovering = false;
                
                this._mapMouseMoveHandler = (e) => {
                    setTimeout(() => {
                        if (!this._isHovering) {
                            map.getContainer().style.cursor = '';
                            if (this._sharedTooltip) {
                                this._sharedTooltip.remove();
                                this._sharedTooltip = null;
                            }
                        }
                        this._isHovering = false;
                    }, 0);
                };
                m.on("mousemove", this._mapMouseMoveHandler);

                const shapeOptions = vectorTime
                    ? { vertexShaderSource: () => timeVertexShader() } : {};
                this.glShapes = L.glify.shapes({
                    ...shapeOptions,
                    map: m,
                    data: geojson,
                    pane: "polygonsPane",
                    color: (index, feature) => {
                        return feature.properties.colorRGB;
                    },
                    click: (e, feature) => {
                        if (!feature || !feature.properties || !feature.properties.layer
                                || !unitVisible(feature.properties.layer)
                                || !inWorld(e.latlng)) return;
                        registerClickMatch(map, 3, () => {
                            if (feature && feature.properties && feature.properties.layer) {
                                const layer = feature.properties.layer;
                                bindPopup(map, e.latlng, layer.properties, layer);
                                // Where the click landed: the host records "where"
                                // and "on what" -- see onFeatureClick in core.js. A
                                // packed feature reports its layer and its index.
                                const target = clickTarget(layer);
                                onFeatureClick({
                                    layer: target.layer, index: target.index,
                                    latlng: [Math.round(e.latlng.wrap().lat * 1e5) / 1e5,
                                             Math.round(e.latlng.wrap().lng * 1e5) / 1e5],
                                });
                            }
                        });
                    },
                    hover: (e, feature) => {
                        this._isHovering = true;
                        if (feature && feature.properties && feature.properties.layer
                                && unitVisible(feature.properties.layer)
                                && inWorld(e.latlng)) {
                            registerHoverMatch(map, 3, () => {
                                const layer = feature.properties.layer;
                                map.getContainer().style.cursor = 'pointer';
                                bindTooltip(map, e.latlng, layer.properties, layer, this);
                            });
                        }
                    }
                });
                setupGlifyProjection(this.glShapes);
                this._flightOff = followFlights(m, () => [this.glShapes]);
                if (vectorTime) {
                    this._swiftmapTime = attachTimeToVectorInstance(this.glShapes, vectorMeta, vertexCounts);
                }
            },
            onRemove: function(m) {
                if (this._mapMouseMoveHandler) {
                    m.off("mousemove", this._mapMouseMoveHandler);
                }
                if (this._flightOff) this._flightOff();
                if (this.glShapes) this.glShapes.remove();
                if (this._sharedTooltip) {
                    this._sharedTooltip.remove();
                    this._sharedTooltip = null;
                }
                map.getContainer().style.cursor = '';
            }
        });
        const instance = new glLayer();
        instance.addTo(map);
        instance.layerType = type;
        instance.recolor = (nextLayers, nextBuffers) => {
            if (!instance.glShapes) return false;
            let next = drawUnits(nextLayers, nextBuffers).units;
            if (timeState && !vectorTime) {
                next = next.filter(l => layerInWindow(l, nextBuffers, timeState));
            }
            return recolorBucket(instance.glShapes, "vertices", units, next,
                                 vertexCounts, unitFeatures, features, fillOf);
        };
        return instance;
    }

    const pointsList = [];
    const indexMapping = [];

    const defaultSize = pointDefaultSize(type);

    // GPU time path: when this bucket holds time layers, every point is fed to glify and
    // per-point time rides along as vertex attributes -- the window test happens in the
    // vertex shader, so a tick costs two uniforms instead of rebuilding 5M points in JS.
    // The CPU filter below stays as the fallback when the GL wiring is unavailable.
    const gpuAttrs = gpuTimeAvailable()
        ? buildTimeAttributes(layersList, coordinateBuffers,
            timeState && timeState.period ? periodToMs(timeState.period) : null)
        : { hasTime: false };
    const gpuTime = Boolean(gpuAttrs.hasTime);

    for (const layer of layersList) {
        const styleOf = pointStyler(layer, coordinateBuffers, type);

        const coordBuffer = coordinateBuffers[layer.id];
        if (!coordBuffer) {
            const only = featureMask(layer, 1);
            if (layer.location && (!only || only[0])
                    && layerInWindow(layer, coordinateBuffers, timeState)) {
                pointsList.push([layer.location[0], layer.location[1]]);
                indexMapping.push({
                    layer: layer,
                    originalIndex: 0,
                    ...styleOf(0)
                });
            }
            continue;
        }

        const coords = new Float64Array(
            coordBuffer.buffer,
            coordBuffer.byteOffset,
            coordBuffer.byteLength / 8
        );
        const count = coords.length / 2;

        // The current time window, when this layer is animated. Features outside it are
        // simply not pushed; indexMapping carries originalIndex, so popups and properties
        // on the survivors keep pointing at the right rows.
        const win = !gpuTime && timeState && layer.time
            ? windowFor(timeState.tick, effectiveDuration(layer, timeState), timeState.period)
            : null;
        const times = win ? timesFor(layer, coordinateBuffers) : null;
        // A where= selection's filter: the points it drops are not pushed, exactly
        // as buildTimeAttributes skips them, so the GPU attributes stay aligned.
        const mask = featureMask(layer, count);

        for (let i = 0; i < count; i++) {
            if (mask && !mask[i]) continue;
            if (times && !featureInWindow(times[i * 2], times[i * 2 + 1], win)) continue;
            const style = styleOf(i);
            pointsList.push([coords[i * 2], coords[i * 2 + 1]]);
            indexMapping.push({
                layer: layer,
                originalIndex: i,
                colorRGB: style.colorRGB,
                size: style.size,
                ring: style.ring,
                ringPx: style.ringPx
            });
        }
    }

    if (pointsList.length === 0) return null;

    // glify hands the hit point back as the SAME array reference it was fed,
    // so identity is the key -- and indexOf was a linear reference-scan over
    // the whole merged bucket per mousemove: an O(1M) walk to show a tooltip
    // on the landing page's hero. Built once, looked up in O(1).
    const pointIndex = new Map(pointsList.map((p, i) => [p, i]));

    const glLayer = L.Layer.extend({
        onAdd: function(m) {
            this._map = m;
            this._isHovering = false;
            
            const getInteractiveEl = () => {
                return map.getPane("pointsPane").querySelector("canvas") || map.getContainer();
            };
            
            this._mapMouseMoveHandler = (e) => {
                setTimeout(() => {
                    if (!this._isHovering) {
                        map.getContainer().style.cursor = '';
                        const el = getInteractiveEl();
                        if (el) el.style.cursor = '';
                        if (this._sharedTooltip) {
                            this._sharedTooltip.remove();
                            this._sharedTooltip = null;
                        }
                    }
                    this._isHovering = false;
                }, 0);
            };
            m.on("mousemove", this._mapMouseMoveHandler);

            const glifyOptions = {
                map: m,
                data: pointsList,
                pane: "pointsPane",
                // Resolved per point, like colour: several layers share one glify instance,
                // so a single constant here silently discarded every layer's own radius.
                size: (index) => {
                    const info = indexMapping[index];
                    return info && info.size != null ? info.size : defaultSize;
                },
                color: (index, point) => {
                    const info = indexMapping[index];
                    return info ? info.colorRGB : { r: 0.2, g: 0.5, b: 1.0 };
                },
                picking: true,
                sensitivity: type === "markers" ? 20 : 8,
                click: (e, point) => {
                    if (!point) return;

                    // Enforce a strict pixel-distance threshold to prevent popups on far away clicks
                    const clickPoint = map.latLngToContainerPoint(e.latlng);
                    const markerPoint = map.latLngToContainerPoint(L.latLng(point[0], point[1]));
                    const pixelDist = clickPoint.distanceTo(markerPoint);
                    const maxDist = type === "markers" ? 25 : 12;
                    if (pixelDist > maxDist) return;

                    // Resolved BEFORE competing for the click: a hidden or
                    // out-of-window point must not enter the arbitration at all, so
                    // whatever sits beneath it -- a visible feature, or the
                    // empty-map fallback -- wins instead.
                    const idx = pointIndex.get(point) ?? -1;
                    const preInfo = indexMapping[idx];
                    if (!preInfo || !visibleNow(preInfo.layer, preInfo.originalIndex)) {
                        return;
                    }
                    registerClickMatch(map, 1, () => {
                        const info = preInfo;
                        if (info) {
                            const layer = info.layer;
                            const originalIndex = info.originalIndex;
                            const props = {
                                ...getIndexedProperties(layer.properties, originalIndex),
                                ...(strippedTimeProps(layer,
                                    coordinateBuffers[`${layer.id}::times`],
                                    originalIndex) || {}),
                            };
                            bindPopup(map, point, props, layer);
                            // The clicked point's own coordinates -- more truthful
                            // than the mouse position for a point.
                            onFeatureClick({ layer, index: originalIndex,
                                             latlng: [point[0], point[1]] });
                        }
                    });
                },
                hover: (e, point) => {
                    this._isHovering = true;
                    if (point) {
                        // Enforce a strict pixel-distance threshold to prevent tooltips on far away hovers
                        const hoverPoint = map.latLngToContainerPoint(e.latlng);
                        const markerPoint = map.latLngToContainerPoint(L.latLng(point[0], point[1]));
                        const pixelDist = hoverPoint.distanceTo(markerPoint);
                        const maxDist = type === "markers" ? 25 : 12;
                        if (pixelDist > maxDist) return;

                        const idx = pointIndex.get(point) ?? -1;
                        const info = indexMapping[idx];
                        if (!info || !visibleNow(info.layer, info.originalIndex)) {
                            return;
                        }
                        registerHoverMatch(map, 1, () => {
                            map.getContainer().style.cursor = 'pointer';
                            const el = getInteractiveEl();
                            if (el) el.style.cursor = 'pointer';
                            if (info) {
                                const layer = info.layer;
                                const originalIndex = info.originalIndex;
                                const props = {
                                ...getIndexedProperties(layer.properties, originalIndex),
                                ...(strippedTimeProps(layer,
                                    coordinateBuffers[`${layer.id}::times`],
                                    originalIndex) || {}),
                            };
                                bindTooltip(map, point, props, layer, this);
                            }
                        });
                    }
                }
            };

            if (type === "markers") {
                glifyOptions.fragmentShaderSource = () => pinShader;
            }

            const anyRing = indexMapping.some(info => info.ring);
            if (anyRing) {
                glifyOptions.vertexShaderSource = () => ringVertexShader();
                glifyOptions.fragmentShaderSource = () => RING_FRAGMENT;
            } else if (gpuTime) {
                glifyOptions.vertexShaderSource = () => timeVertexShader();
            }
            this.glPoints = L.glify.points(glifyOptions);
            // Before the time attach, which overwrites its always-visible defaults.
            if (anyRing) attachRings(this.glPoints, indexMapping.length, (i) => indexMapping[i]);
            setupGlifyProjection(this.glPoints);
            this._flightOff = followFlights(m, () => [this.glPoints]);
            if (gpuTime) {
                // Null on failure, which also flips the global flag: the next sync's
                // rebuild key changes with it and the CPU path takes over.
                this._swiftmapTime = attachTimeToInstance(this.glPoints, gpuAttrs);
            }
        },
        onRemove: function(m) {
            if (this._mapMouseMoveHandler) {
                m.off("mousemove", this._mapMouseMoveHandler);
            }
            if (this._flightOff) this._flightOff();
            if (this.glPoints) this.glPoints.remove();
            if (this._sharedTooltip) {
                this._sharedTooltip.remove();
                this._sharedTooltip = null;
            }
            map.getContainer().style.cursor = '';
            const canvas = map.getPane("pointsPane").querySelector("canvas");
            if (canvas) canvas.style.cursor = '';
        }
    });

    const instance = new glLayer();
    instance.addTo(map);
    instance.layerType = type;
    return instance;
}
