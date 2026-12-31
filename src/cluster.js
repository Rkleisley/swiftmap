// Marker clustering: the folium question, answered at swiftmap scale.
//
// Leaflet.markercluster is DOM markers all the way down and dies exactly
// where swiftmap lives, so this is the GL-era shape of the same idea: grid
// clustering over the binary coordinate buffer, DOM badges only for the
// CLUSTERS (there are never many on screen), and one glify points instance
// for the unclustered singles -- whose population is bounded by the viewport,
// because clustering runs over the points in view. Zoomed out, a million
// points collapse into a handful of badges; zoomed in, the viewport holds
// few points and most stand alone. Reclustering happens on zoomend/moveend,
// never per frame: panning moves badges through Leaflet's own pane transform.
import { L } from "./libs.js";
import { mercatorX, mercatorY } from "./heat.js";
import { getIndexedProperties, pointStyler, attachRings, setupGlifyProjection, followFlights } from "./layers.js";
import { pinShader } from "./shaders.js";
import { RING_FRAGMENT, ringVertexShader } from "./pointring.js";
import { bindPopup } from "./utils.js";
import { featureMask } from "./packed.js";

// Points as mercator zoom-0 coordinates, built once per layer from the same
// float64 buffer everything else reads.
// `keep` is the layer's where= filter (featureMask): the points it drops neither
// cluster nor stand alone.
export function projectClusterPoints(latlonView, keep = null) {
    const f64 = new Float64Array(
        latlonView.buffer, latlonView.byteOffset, latlonView.byteLength / 8);
    const n = f64.length / 2;
    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        xs[i] = mercatorX(f64[i * 2 + 1]);
        ys[i] = mercatorY(f64[i * 2]);
    }
    return { xs, ys, count: n, keep };
}

// One clustering pass: the in-view points binned on a grid whose cell is the
// cluster radius at the CURRENT zoom. Returns clusters (count > 1, centred on
// their members' mean) and the surviving singles' original indices. Pure and
// O(points in view), so a million-point layer pays for what the viewport
// holds, not for what the layer holds -- except zoomed far out, where the
// full pass is one Map insert per point and the output is a handful of cells.
export function clusterPass(points, zoom, radiusPx, view) {
    // The zoom-0 world is 256 units across and 256 * 2^z pixels across, so one
    // world unit is 2^z pixels: the radius in pixels over 2^z is the cell.
    const cell = radiusPx / Math.pow(2, zoom);
    const cells = new Map();
    const singles = [];
    const { xs, ys, count, keep } = points;
    for (let i = 0; i < count; i++) {
        if (keep && !keep[i]) continue;
        const x = xs[i], y = ys[i];
        if (view && (x < view.minX || x > view.maxX
                || y < view.minY || y > view.maxY)) continue;
        const key = `${Math.floor(x / cell)}:${Math.floor(y / cell)}`;
        const bucket = cells.get(key);
        if (bucket) {
            bucket.count++;
            bucket.sumX += x;
            bucket.sumY += y;
            if (x < bucket.minX) bucket.minX = x;
            if (x > bucket.maxX) bucket.maxX = x;
            if (y < bucket.minY) bucket.minY = y;
            if (y > bucket.maxY) bucket.maxY = y;
            bucket.first = bucket.first;   // the single's index no longer matters
        } else {
            cells.set(key, { count: 1, sumX: x, sumY: y,
                             minX: x, maxX: x, minY: y, maxY: y, first: i });
        }
    }
    const clusters = [];
    for (const b of cells.values()) {
        if (b.count === 1) {
            singles.push(b.first);
        } else {
            clusters.push({ count: b.count,
                            x: b.sumX / b.count, y: b.sumY / b.count,
                            minX: b.minX, maxX: b.maxX,
                            minY: b.minY, maxY: b.maxY });
        }
    }
    return { clusters, singles };
}

// The in-view points' indices with no clustering at all -- the dissolved
// state, past cluster_max_zoom or at the map's own max zoom.
export function pointsInView(points, view) {
    const { xs, ys, count, keep } = points;
    const out = [];
    for (let i = 0; i < count; i++) {
        if (keep && !keep[i]) continue;
        const x = xs[i], y = ys[i];
        if (view && (x < view.minX || x > view.maxX
                || y < view.minY || y > view.maxY)) continue;
        out.push(i);
    }
    return out;
}

// The deepest zoom a badge click may reach, and where clustering dissolves:
// the map's own max zoom, or 18 when nothing on the map bounds it.
export function clusterZoomCap(map) {
    const max = map.getMaxZoom();
    return Number.isFinite(max) ? max : 18;
}

// Inverse of the zoom-0 mercator projection, for placing badges.
export function unproject(x, y) {
    const lon = (x / 256 - 0.5) * 360;
    const n = Math.PI - 2 * Math.PI * (y / 256);
    const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return [lat, lon];
}

// glify arms a redraw frame that outlives remove(): a retired singles
// instance must have it cancelled, or the late frame draws into a torn-down
// canvas overlay (retireGl's lesson, applied here).
function retireSingles(glInstance) {
    if (!glInstance) return;
    const overlay = glInstance.layer;
    if (overlay && overlay._frame != null) {
        L.Util.cancelAnimFrame(overlay._frame);
        overlay._frame = null;
    }
    glInstance.remove();
}

// Badge size class by count, markercluster's familiar ladder.
export function badgeClass(count) {
    return count >= 1000 ? "swiftmap-cluster-large"
        : count >= 100 ? "swiftmap-cluster-medium" : "swiftmap-cluster-small";
}

function formatCount(count) {
    return count >= 10000 ? `${Math.round(count / 1000)}k` : String(count);
}

// The Leaflet layer for one clustered point layer: badges in a layerGroup,
// singles on their own glify points instance, both rebuilt on zoom/pan end.
export function createClusterLayer(layer, latlonView, coordinateBuffers, onFeatureClick) {
    const radiusPx = layer.cluster_radius || 60;
    const maxZoom = layer.cluster_max_zoom ?? null;
    const points = projectClusterPoints(latlonView,
        featureMask(layer, latlonView.byteLength / 16));
    const f64 = new Float64Array(
        latlonView.buffer, latlonView.byteOffset, latlonView.byteLength / 8);
    // The SAME per-point styling the unclustered renderer uses -- colour,
    // radius, color_col/radius_col buffers, highlight and selection -- so a
    // dissolved cluster looks exactly like the layer it came from.
    const styleOf = pointStyler(layer, coordinateBuffers, layer.type);

    const ClusterLayer = L.Layer.extend({
        onAdd(map) {
            this._map = map;
            this._badges = L.layerGroup().addTo(map);
            map.on("zoomend moveend", this._recluster, this);
            // The singles follow a flight like every glify layer (layers.js).
            this._flightOff = followFlights(map, () => [this.glSingles]);
            this._recluster();
            return this;
        },
        onRemove(map) {
            map.off("zoomend moveend", this._recluster, this);
            if (this._flightOff) this._flightOff();
            if (this._badges) this._badges.remove();
            this._badges = null;
            if (this.glSingles) {
                retireSingles(this.glSingles);
                this.glSingles = null;
            }
            return this;
        },

        _view() {
            const b = this._map.getBounds().pad(0.2);
            return {
                minX: mercatorX(b.getWest()), maxX: mercatorX(b.getEast()),
                minY: mercatorY(b.getNorth()), maxY: mercatorY(b.getSouth()),
            };
        },

        _recluster() {
            const map = this._map;
            if (!map) return;
            const zoom = map.getZoom();
            const cap = clusterZoomCap(map);
            // Past cluster_max_zoom, or at the deepest zoom the map allows,
            // every point stands alone. The second matters for COINCIDENT
            // points -- repeated pings at one position share a grid cell at
            // every zoom, so without it they badged forever, and a badge
            // click could never reveal them.
            const dissolved = (maxZoom != null && zoom > maxZoom) || zoom >= cap;
            const view = this._view();
            const { clusters, singles } = dissolved
                ? { clusters: [], singles: pointsInView(points, view) }
                : clusterPass(points, zoom, radiusPx, view);

            this._badges.clearLayers();
            for (const c of clusters) {
                const [lat, lon] = unproject(c.x, c.y);
                const marker = L.marker([lat, lon], {
                    icon: L.divIcon({
                        className: `swiftmap-cluster ${badgeClass(c.count)}`,
                        html: `<span>${formatCount(c.count)}</span>`,
                        iconSize: null,
                    }),
                    keyboard: false,
                });
                // A badge click frames its members: the classic gesture. The
                // cap is the map's own max zoom, where clustering dissolves --
                // so even a knot of coincident points resolves in one click.
                marker.on("click", () => {
                    const [south, west] = unproject(c.minX, c.maxY);
                    const [north, east] = unproject(c.maxX, c.minY);
                    map.fitBounds([[south, west], [north, east]],
                                  { padding: [40, 40], maxZoom: cap });
                });
                this._badges.addLayer(marker);
            }

            if (this.glSingles) {
                retireSingles(this.glSingles);
                this.glSingles = null;
            }
            if (singles.length) {
                const data = singles.map(i => [f64[i * 2], f64[i * 2 + 1]]);
                // Identity map, not indexOf: the hover fix's lesson, applied
                // before this instance can relearn it.
                const dataIndex = new Map(data.map((p, k) => [p, k]));
                const styles = singles.map(i => styleOf(i));
                const anyRing = styles.some(s => s.ring);
                this.glSingles = L.glify.points({
                    map,
                    data,
                    // The unclustered points' pane, not glify's default overlay
                    // pane -- which sits UNDER the polygon and line canvases.
                    pane: "pointsPane",
                    size: (k) => styles[k].size,
                    color: (k) => styles[k].colorRGB,
                    ...(layer.type === "markers"
                        ? { fragmentShaderSource: () => pinShader } : {}),
                    ...(anyRing ? { vertexShaderSource: () => ringVertexShader(),
                                    fragmentShaderSource: () => RING_FRAGMENT } : {}),
                    click: (e, point) => {
                        const k = dataIndex.get(point) ?? -1;
                        if (k < 0) return;
                        const original = singles[k];
                        const props = getIndexedProperties(layer.properties, original);
                        bindPopup(map, point, props, layer);
                        if (onFeatureClick) {
                            onFeatureClick({ layer, index: original,
                                             latlng: [point[0], point[1]] });
                        }
                    },
                });
                // The map's CRS, not glify's built-in web-mercator math -- on
                // an EPSG:4326 map the singles were drawn somewhere else.
                setupGlifyProjection(this.glSingles);
                if (anyRing) attachRings(this.glSingles, styles.length, (k) => styles[k]);
            }
        },
    });
    return new ClusterLayer();
}

// Everything a cluster instance bakes besides the buffers: recreate on change,
// the image/heat pattern. The singles take the full point styling, so
// highlight and selection belong here too -- or select() on a clustered layer
// would land in state and never repaint (the meta-key lesson, again).
export function clusterMetaKey(layer) {
    return JSON.stringify([layer.cluster_radius || 60, layer.cluster_max_zoom ?? null,
        layer.radius ?? null, layer.color || null, layer.fillColor ?? null,
        layer.fillOpacity ?? null, layer.weight ?? null, layer.opacity ?? null,
        layer.color_col_stroke ?? null,
        layer.highlight_style ?? null, layer.style_overrides ?? null,
        layer.feature_styles ?? null, layer.feature_filter ?? null]);
}
