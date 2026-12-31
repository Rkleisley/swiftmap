import { L } from "./libs.js";

// The union of every layer's recorded bounds, groups included -- the same box
// Python's auto-fit grows per add. Layers without bounds (basemaps) contribute
// nothing; null when nothing carries any.
export function layersBoundsUnion(layers, acc = null) {
    for (const layer of layers || []) {
        const b = layer && layer.bounds;
        if (Array.isArray(b) && b.length === 2) {
            acc = acc
                ? [[Math.min(acc[0][0], b[0][0]), Math.min(acc[0][1], b[0][1])],
                   [Math.max(acc[1][0], b[1][0]), Math.max(acc[1][1], b[1][1])]]
                : [[b[0][0], b[0][1]], [b[1][0], b[1][1]]];
        }
        if (layer && Array.isArray(layer.layers)) acc = layersBoundsUnion(layer.layers, acc);
    }
    return acc;
}
export function loadCSS(id, url) {
    if (!document.getElementById(id)) {
        const link = document.createElement("link");
        link.id = id;
        link.rel = "stylesheet";
        link.href = url;
        document.head.appendChild(link);
    }
}

const activeLoaders = {};

export function loadJS(id, url) {
    if (activeLoaders[id]) {
        return activeLoaders[id];
    }
    const promise = new Promise((resolve, reject) => {
        if (document.getElementById(id)) {
            resolve();
            return;
        }
        const script = document.createElement("script");
        script.id = id;
        script.src = url;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error(`Failed to load script: ${url}`));
        document.head.appendChild(script);
    });
    activeLoaders[id] = promise;
    return promise;
}

function hexToUnitRgb(hex) {
    if (!hex) return null;
    hex = hex.replace(/^#/, '');
    if (hex.length === 3) {
        hex = hex.split('').map(char => char + char).join('');
    }
    if (hex.length !== 6) return null;
    const num = parseInt(hex, 16);
    return {
        r: ((num >> 16) & 255) / 255,
        g: ((num >> 8) & 255) / 255,
        b: (num & 255) / 255
    };
}

let colorProbe = null;

// Browsers ship a complete CSS color parser -- every named color, rgb(), hsl(), hwb().
// Borrow it instead of maintaining a lookup table. Returns null outside a DOM (Node tests),
// where the hex fallback in parseColor still applies.
function cssColorToRgb(value) {
    if (typeof document === "undefined") return null;
    if (!colorProbe) colorProbe = document.createElement("canvas").getContext("2d");

    // Assigning an invalid color leaves fillStyle untouched, so probe against two different
    // sentinels: only a value the browser actually parsed produces the same result twice.
    colorProbe.fillStyle = "#000000";
    colorProbe.fillStyle = value;
    const first = colorProbe.fillStyle;
    colorProbe.fillStyle = "#ffffff";
    colorProbe.fillStyle = value;
    if (first !== colorProbe.fillStyle) return null;

    if (first.startsWith("#")) return hexToUnitRgb(first);
    const match = first.match(/rgba?\(([^)]+)\)/);
    if (!match) return null;
    const parts = match[1].split(",").map(p => parseFloat(p.trim()));
    if (parts.length < 3 || parts.some(Number.isNaN)) return null;
    return { r: parts[0] / 255, g: parts[1] / 255, b: parts[2] / 255 };
}

function parseColorUncached(colorStr, fallbackHex) {
    if (!colorStr) colorStr = fallbackHex;
    return cssColorToRgb(colorStr)
        || hexToUnitRgb(colorStr)
        || cssColorToRgb(fallbackHex)
        || hexToUnitRgb(fallbackHex)
        || { r: 0.2, g: 0.5, b: 1.0 };
}

// A colour the browser (or, without a DOM, the hex reader) accepts, or null:
// for an option whose bad value should fall back to something other than a
// fixed default -- arrow_color falls back to the line's own colour.
export function tryParseColor(colorStr) {
    if (typeof colorStr !== "string" || !colorStr.trim()) return null;
    return cssColorToRgb(colorStr)
        || (/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(colorStr.trim())
            ? hexToUnitRgb(colorStr.trim()) : null);
}

// Parsed colours by string. The canvas probe costs microseconds a call, and a
// vector bucket asks once per feature -- 100k features sharing one border colour
// made 100k probes, ~35 ms of every build and recolour. A copy goes out, so a
// caller that writes to its colour cannot change anyone else's.
const parsedColors = new Map();

export function parseColor(colorStr, fallbackHex = "#3388ff") {
    if (typeof colorStr !== "string" && colorStr != null) {
        return parseColorUncached(colorStr, fallbackHex);
    }
    const key = `${colorStr}|${fallbackHex}`;
    let rgb = parsedColors.get(key);
    if (!rgb) {
        rgb = parseColorUncached(colorStr, fallbackHex);
        if (parsedColors.size >= 1024) parsedColors.clear();
        parsedColors.set(key, rgb);
    }
    return { r: rgb.r, g: rgb.g, b: rgb.b };
}

// The alpha a colour string states -- '#rrggbbaa', '#rgba', 'rgba(r, g, b, a)' -- or
// null when it states none. parseColor drops it: lines and areas carry theirs in
// opacity and fill_opacity.
export function colorAlpha(colorStr) {
    if (typeof colorStr !== "string") return null;
    const s = colorStr.trim();
    const hex = /^#(?:[0-9a-f]{3}([0-9a-f])|[0-9a-f]{6}([0-9a-f]{2}))$/i.exec(s);
    if (hex) return hex[1] ? parseInt(hex[1], 16) / 15 : parseInt(hex[2], 16) / 255;
    if (/^transparent$/i.test(s)) return 0;
    const fn = /^(?:rgb|hsl)a?\([^,/]+[,\s][^,/]+[,\s][^,/]+[,/]\s*([\d.]+)(%?)\s*\)$/i.exec(s);
    if (!fn) return null;
    const a = parseFloat(fn[1]) / (fn[2] ? 100 : 1);
    return Number.isFinite(a) ? Math.min(1, a) : null;
}

const URL_ATTR_BEFORE = /(?:href|src)\s*=\s*['"]?$/i;
const SAFE_URL = /^(?:https?:\/\/|mailto:|tel:|data:image\/|[./#?]|[\w.-]+(?:[/?#]|$))/i;

// Property values come from user data and end up in innerHTML, so they are escaped.
// Markup the app author wrote (templates, style strings) is left intact.
export function escapeHtml(value) {
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

// Escaping stops attribute breakout but not "javascript:" in an href, so values landing
// in a URL attribute get a scheme check. Control characters are stripped first because
// "java\tscript:" survives a naive comparison.
export function safeUrl(value) {
    const collapsed = String(value).split("").filter(c => c.charCodeAt(0) > 32).join("");
    return SAFE_URL.test(collapsed) ? String(value) : "";
}

export function formatPropertiesHTML(props, fields, names) {
    const targetFields = (Array.isArray(fields) && fields.length) ? fields : Object.keys(props);
    const labels = (Array.isArray(names) && names.length === targetFields.length) ? names : targetFields;
    const lines = [];
    for (let i = 0; i < targetFields.length; i++) {
        const f = targetFields[i];
        if (props[f] === undefined || props[f] === null) continue;
        lines.push(`<b>${escapeHtml(labels[i])}</b>: ${escapeHtml(props[f])}`);
    }
    return lines.join("<br>");
}

// "{column}" inserts one escaped value; "{*}" inserts the default field list.
function renderTemplate(template, props, fields, names) {
    return template.replace(/\{(\*|\w+)\}/g, (match, key, offset) => {
        if (key === "*") {
            return formatPropertiesHTML(props, fields, names);
        }
        const val = props[key];
        if (val === undefined || val === null) return "";
        const preceding = template.slice(Math.max(0, offset - 16), offset);
        return escapeHtml(URL_ATTR_BEFORE.test(preceding) ? safeUrl(val) : val);
    });
}

export function renderContent(props, layer, kind) {
    // A hand-built config may leave `properties` out (both authoring APIs
    // always set {}); that is an empty popup, not a TypeError on every click.
    props = props || {};
    const template = layer[kind + "_template"];
    const fields = layer[kind + "_fields"];
    const names = layer[kind + "_names"];
    if (typeof template === "string" && template) {
        return renderTemplate(template, props, fields, names);
    }
    return formatPropertiesHTML(props, fields, names);
}

function wrapStyled(html, style) {
    if (!style) return html;
    return `<div style="${escapeHtml(style)}">${html}</div>`;
}

export function bindPopup(map, latlng, props, layer) {
    const html = renderContent(props, layer, "popup");
    if (html && (layer.autobind_popup || layer.popup_fields || layer.popup_template)) {
        const options = {};
        if (layer.popup_max_width) options.maxWidth = layer.popup_max_width;
        L.popup(options)
            .setLatLng(latlng)
            .setContent(wrapStyled(html, layer.popup_style))
            .openOn(map);
    }
}

export function bindTooltip(map, latlng, props, layer, layerInstance) {
    const html = renderContent(props, layer, "tooltip");
    if (html && (layer.autobind_tooltip || layer.tooltip_fields || layer.tooltip_template)) {
        if (!layerInstance._sharedTooltip) {
            layerInstance._sharedTooltip = L.tooltip({ direction: 'top', offset: [0, -5] });
        }
        layerInstance._sharedTooltip
            .setLatLng(latlng)
            .setContent(wrapStyled(html, layer.tooltip_style))
            .addTo(map);
    }
}
