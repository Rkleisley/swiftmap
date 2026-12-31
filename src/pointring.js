// Points with an interior and an outline: fill_color, fill_opacity and weight on a
// circle marker, hollow points included.
//
// A plain point is glify's own disc and stays so -- a bucket pays for this only when
// one of its points asks. The interior rides glify's `color` attribute; the outline's
// colour and width are two more, wired after setup as gputime.js does it. The vertex
// shader is a superset of the time shader, so an animated layer composes with it.
import { LAYER_SLOTS } from "./gputime.js";
import { bindArray, setAlwaysVisible } from "./linedeco.js";

export const DEFAULT_RING_PX = 2;

export function ringVertexShader() {
    return `uniform mat4 matrix;
attribute vec4 vertex;
attribute vec4 color;
attribute float pointSize;
attribute vec2 aTimeSpan;
attribute float aDuration;
attribute float aLayer;
attribute vec4 aRing;
attribute float aRingPx;
uniform float uTick;
uniform float uOverride;
uniform float uLayerVis[${LAYER_SLOTS}];
varying vec4 _color;
varying vec4 vRing;
varying float vRingPx;
varying float vSize;

void main() {
  bool fades = aDuration < 0.0;
  float dur = uOverride >= 0.0 ? uOverride : abs(aDuration);
  bool visible = aTimeSpan.y > (uTick - dur) && aTimeSpan.x <= uTick
      && uLayerVis[int(aLayer)] > 0.5;
  gl_PointSize = visible ? pointSize : 0.0;
  gl_Position = visible ? matrix * vertex : vec4(2.0, 2.0, 2.0, 1.0);
  float alpha = fades ? clamp(1.0 - (uTick - aTimeSpan.y) / dur, 0.0, 1.0) : 1.0;
  _color = vec4(color.rgb, color.a * alpha);
  vRing = vec4(aRing.rgb, aRing.a * alpha);
  vRingPx = aRingPx;
  vSize = pointSize;
}
`;
}

// A negative ring width marks a plain point sharing the bucket, drawn with glify's own
// point arithmetic, so it does not change looks when an outlined neighbour arrives.
export const RING_FRAGMENT = `precision mediump float;
varying vec4 _color;
varying vec4 vRing;
varying float vRingPx;
varying float vSize;

void main() {
  float r = length(gl_PointCoord - vec2(0.5));
  if (vRingPx < 0.0) {
    float t = clamp((0.5 - r) / 0.1, 0.0, 1.0);
    float rim = 1.0 + smoothstep(0.5, 0.55, r) - smoothstep(-0.3, 0.5, r);
    gl_FragColor = mix(mix(vec4(0.0, 0.0, 0.0, 0.4), vec4(0.0), rim), _color, t);
    return;
  }
  float px = r * vSize;
  float edge = 0.5 * vSize;
  float outer = clamp(edge - px, 0.0, 1.0);
  if (outer <= 0.0) discard;
  float inner = vRingPx > 0.0 ? clamp(edge - vRingPx - px + 0.5, 0.0, 1.0) : 1.0;
  // Mixed premultiplied, or a transparent interior would tint the ring's inner edge.
  float a = mix(vRing.a, _color.a, inner);
  if (a <= 0.0) discard;
  vec3 rgb = mix(vRing.rgb * vRing.a, _color.rgb * _color.a, inner) / a;
  gl_FragColor = vec4(rgb, a * outer);
}
`;

// `styleAt(i)` is a pointStyler result: { ring, ringPx }, ring null on a plain point.
// Throws if the instance is not where glify keeps it; the caller warns.
export function wireRings(instance, count, styleAt) {
    const { gl, program, layer } = instance;
    if (!gl || !program || !layer) throw new Error("instance lacks gl/program/layer");
    const colors = new Float32Array(count * 4);
    const widths = new Float32Array(count);
    for (let i = 0; i < count; i++) {
        const { ring, ringPx } = styleAt(i);
        widths[i] = ring ? ringPx : -1;
        if (ring) colors.set([ring.r, ring.g, ring.b, ring.a], i * 4);
    }
    gl.useProgram(program);
    bindArray(gl, program, "aRing", colors, 4);
    bindArray(gl, program, "aRingPx", widths, 1);
    setAlwaysVisible(gl, program);
    layer.redraw();
}
