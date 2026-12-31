// Permanent feature labels: text pinned to the map, from a layer's `label` (one
// vector feature) or `labels` (one per point, aligned with the coordinate buffer).
// DOM elements by design -- Leaflet permanent tooltips -- which is why they are for
// site-scale layers; Python warns past a thousand. Model-free like the legend: pure
// data in, Leaflet layers out, re-derived each sync so labels follow visibility
// without touching the GL buckets or their meta keys.

import { isLayerEffectiveVisible } from "./patch.js";
import { vectorCoords, lineParts } from "./linepath.js";
import { intoWorld, outerBounds, outerRings, worldWest } from "./world.js";
import { windowFor, featureInWindow, effectiveDuration, timesFor } from "./timecontrol.js";
import { isPacked, expandPacked, featureMask } from "./packed.js";

// Whether a whole labelled feature is inside the current time window. NaN times
// keep the label, matching the map: an unreadable time never hides data, so it
// must never hide the data's label either. A multi-span line counts as visible
// while ANY of its segments is -- the label follows the layer, not one leg.
function timeVisible(layer, buffers, timeState) {
    if (!timeState || !layer.time) return true;
    const times = timesFor(layer, buffers);
    if (!times || times.length < 2) return true;
    const win = windowFor(timeState.tick, effectiveDuration(layer, timeState),
                          timeState.period);
    for (let i = 0; i < times.length; i += 2) {
        if (Number.isNaN(times[i])) return true;
        if (featureInWindow(times[i], times[i + 1], win)) return true;
    }
    return false;
}

// One anchor per labelled feature. Points label at the point; a line labels at its
// middle vertex (on the line, not floating in its bounding box); a polygon or
// circle labels at its bounds centre. With a timeState, labels follow the window:
// points drop per point, vectors as a whole.
// Degree-space length of a [lat, lng] run -- only ever compared against another
// part of the same line, so no projection is needed to pick the longer one.
function planarLength(part) {
    let total = 0;
    for (let i = 1; i < part.length; i++) {
        const dLat = part[i][0] - part[i - 1][0];
        const dLng = part[i][1] - part[i - 1][1];
        total += Math.sqrt(dLat * dLat + dLng * dLng);
    }
    return total;
}

export function collectLabels(layers, buffers, groupConfigs, timeState = null) {
    const out = [];
    for (const layer of layers || []) {
        if (!isLayerEffectiveVisible(layer, groupConfigs || {})) continue;
        if (layer.type === "group") {
            out.push(...collectLabels(layer.layers || [], buffers, groupConfigs, timeState));
            continue;
        }
        if (isPacked(layer)) {
            // One label per feature, anchored exactly as a one-feature layer's would
            // be: the views carry their own `label`, coordinates, parts and times,
            // and no layer-wide bounds to pull every label to the middle. Checked
            // BEFORE `labels`, which on a point layer means one per coordinate.
            if (!Array.isArray(layer.labels)) continue;
            const labelled = expandPacked(layer, buffers || {})
                .filter(v => v.label != null && !v.__hidden);
            out.push(...collectLabels(labelled, buffers, groupConfigs, timeState));
        } else if (Array.isArray(layer.labels)) {
            const raw = buffers && buffers[layer.id];
            if (!raw) continue;
            const coords = new Float64Array(raw.buffer || raw, raw.byteOffset || 0,
                (raw.byteLength || raw.length) / 8);
            const win = timeState && layer.time
                ? windowFor(timeState.tick, effectiveDuration(layer, timeState),
                            timeState.period)
                : null;
            const times = win ? timesFor(layer, buffers) : null;
            const count = Math.min(layer.labels.length, coords.length / 2);
            const mask = featureMask(layer, coords.length / 2);
            for (let i = 0; i < count; i++) {
                if (!layer.labels[i]) continue;
                if (mask && !mask[i]) continue;
                if (times && !Number.isNaN(times[i * 2])
                        && !featureInWindow(times[i * 2], times[i * 2 + 1], win)) {
                    continue;
                }
                out.push({ lat: coords[i * 2], lng: coords[i * 2 + 1],
                           text: String(layer.labels[i]), center: false });
            }
        } else if (layer.label) {
            if (!timeVisible(layer, buffers, timeState)) continue;
            const only = featureMask(layer, 1);
            if (only && !only[0]) continue;
            if (layer.type === "polyline") {
                // Anchor ON a part -- the middle vertex of the longest part. The
                // middle of a multi-part line's whole vertex run can sit in the gap
                // between parts, where there is nothing to label.
                const parts = lineParts(layer, buffers || {});
                if (parts.length === 0) continue;
                const longest = parts.reduce((best, part) =>
                    planarLength(part) > planarLength(best) ? part : best, parts[0]);
                const mid = longest[Math.floor((longest.length - 1) / 2)];
                out.push({ lat: mid[0], lng: mid[1],
                           text: String(layer.label), center: false });
            } else if (layer.wrap_lon != null && layer.type === "polygon") {
                // The middle of the shape as this map places it, which for one lying
                // over the edge may itself be across it.
                const box = outerBounds(outerRings(vectorCoords(layer, buffers || {}) || [],
                                                   layer.rings), layer.wrap_lon);
                if (!box) continue;
                out.push({ lat: (box[0][0] + box[1][0]) / 2,
                           lng: intoWorld((box[0][1] + box[1][1]) / 2, worldWest(layer.wrap_lon)),
                           text: String(layer.label), center: true });
            } else if (layer.bounds && layer.wrap_lon == null) {
                const [[aLat, aLon], [bLat, bLon]] = layer.bounds;
                out.push({ lat: (aLat + bLat) / 2, lng: (aLon + bLon) / 2,
                           text: String(layer.label), center: true });
            } else if (layer.location) {
                out.push({ lat: layer.location[0], lng: layer.location[1],
                           text: String(layer.label), center: true });
            } else {
                // No bounds on the config -- the collection merge dropped them for
                // its whole history, and hand-built configs may never carry them.
                // The coordinates are still in the buffer under the layer's own id,
                // exactly as the polyline branch reads them; a missing box must
                // degrade to computing one, never to silently dropping the label.
                const locs = vectorCoords(layer, buffers || {}) || [];
                if (locs.length === 0) continue;
                let minLat = Infinity, maxLat = -Infinity;
                let minLng = Infinity, maxLng = -Infinity;
                for (const [lat, lng] of locs) {
                    if (lat < minLat) minLat = lat;
                    if (lat > maxLat) maxLat = lat;
                    if (lng < minLng) minLng = lng;
                    if (lng > maxLng) maxLng = lng;
                }
                out.push({ lat: (minLat + maxLat) / 2, lng: (minLng + maxLng) / 2,
                           text: String(layer.label), center: true });
            }
        }
    }
    return out;
}

// Rebuilds `group` (an L.layerGroup) to hold exactly the current labels, skipping
// the work when nothing changed -- syncs run on every toggle and tick.
export function renderLabels(L, group, layers, buffers, groupConfigs, timeState = null) {
    const labels = collectLabels(layers, buffers, groupConfigs, timeState);
    const key = JSON.stringify(labels);
    if (group._swiftmapLabelKey === key) return;
    group._swiftmapLabelKey = key;
    group.clearLayers();
    for (const item of labels) {
        // Content as an element with textContent: tooltip string content is HTML,
        // and labels come from user data, which must never parse as markup.
        const span = document.createElement("span");
        span.textContent = item.text;
        const tooltip = L.tooltip({
            permanent: true,
            direction: item.center ? "center" : "top",
            className: "swiftmap-feature-label",
            offset: item.center ? [0, 0] : [0, -6],
        }).setLatLng([item.lat, item.lng]).setContent(span);
        group.addLayer(tooltip);
    }
}
