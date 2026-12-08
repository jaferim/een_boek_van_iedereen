import * as THREE from "three";
import {
  COVER_OUTLINE_BASE,
  DEFAULT_PENCIL_COLOR,
  DEFAULT_WORLD_SCALE,
  FLOOR_PENCIL_CENTER_XZ,
  OUTLINE_COLOR,
} from "../utils/sceneConstants";

export const FLOOR_SHADER_Y = 0.0075;
const PATTERN_WORLD_HEIGHT = 2.6;
const PENCIL_MAP_MIN = new THREE.Vector2(-4.05, -2.88);
const PENCIL_MAP_SIZE = new THREE.Vector2(8.1, 5.76);
const PENCIL_DIST_ENCODE_SCALE = 0.25;
const DEFAULT_GABOR_DOMAIN_MIN = new THREE.Vector2(-0.65, -0.65);
const DEFAULT_GABOR_DOMAIN_SIZE = new THREE.Vector2(1.3, 1.3);

export const createFloorPencilUniforms = () => ({
  uPencilCenterXZ: { value: FLOOR_PENCIL_CENTER_XZ },
  uRibbonColor: { value: new THREE.Color(DEFAULT_PENCIL_COLOR) },
  uPatternWorldHeight: { value: PATTERN_WORLD_HEIGHT },
  uClearRadius: { value: 1.98 },
  uRibbonScale: { value: 1.0 },
  uRibbonWidth: { value: 0.0011 },
  uRibbonOpacity: { value: 1 },
  uDrawProgress: { value: 0 },
  uPencilDistMap: { value: null },
  uHasPencilDistMap: { value: 0 },
  uPencilMapMin: { value: PENCIL_MAP_MIN },
  uPencilMapSize: { value: PENCIL_MAP_SIZE },
});

export const setFloorPencilDistMap = (pencilUniforms, texture) => {
  if (!pencilUniforms) return;
  pencilUniforms.uPencilDistMap.value = texture;
  pencilUniforms.uHasPencilDistMap.value = texture ? 1 : 0;
};

export const updateFloorPencilUniforms = (
  pencilUniforms,
  { clearRadius, ribbonScale, ribbonWidth, ribbonOpacity, ribbonColor },
) => {
  if (!pencilUniforms) return;
  pencilUniforms.uClearRadius.value = clearRadius;
  pencilUniforms.uRibbonScale.value = ribbonScale;
  pencilUniforms.uRibbonWidth.value = ribbonWidth;
  pencilUniforms.uRibbonOpacity.value = ribbonOpacity;
  pencilUniforms.uRibbonColor.value.set(ribbonColor);
};

const FLOOR_PENCIL_CURVES_GLSL = /* glsl */ `
float dot2Pencil(vec2 v) {
  return dot(v, v);
}

float sdBezier(vec2 pos, vec2 A, vec2 B, vec2 C) {
  vec2 mn = min(A, min(B, C)) - 0.045;
  vec2 mx = max(A, max(B, C)) + 0.045;
  if (pos.x < mn.x || pos.x > mx.x || pos.y < mn.y || pos.y > mx.y) {
    return 1e5;
  }
  vec2 a = B - A;
  vec2 b = A - 2.0 * B + C;
  vec2 c = a * 2.0;
  vec2 d = A - pos;
  float bb = dot(b, b);
  if (bb < 1e-7) {
    vec2 ca = C - A;
    float h = clamp(dot(pos - A, ca) / max(dot(ca, ca), 1e-7), 0.0, 1.0);
    return length(pos - A - ca * h);
  }
  float kk = 1.0 / bb;
  float kx = kk * dot(a, b);
  float ky = kk * (2.0 * dot(a, a) + dot(d, b)) / 3.0;
  float kz = kk * dot(d, a);
  float res = 0.0;
  float p = ky - kx * kx;
  float p3 = p * p * p;
  float q = kx * (2.0 * kx * kx - 3.0 * ky) + kz;
  float h = q * q + 4.0 * p3;
  if (h >= 0.0) {
    h = sqrt(h);
    vec2 x = (vec2(h, -h) - q) / 2.0;
    vec2 uv = sign(x) * pow(abs(x), vec2(1.0 / 3.0));
    float t = clamp(uv.x + uv.y - kx, 0.0, 1.0);
    res = dot2Pencil(d + (c + b * t) * t);
  } else {
    float z = sqrt(-p);
    float v = acos(clamp(q / (p * z * 2.0), -1.0, 1.0)) / 3.0;
    float m = cos(v);
    float n = sin(v) * 1.732050808;
    vec3 t = clamp(vec3(m + m, -n - m, n - m) * z - kx, 0.0, 1.0);
    res = min(
      dot2Pencil(d + (c + b * t.x) * t.x),
      dot2Pencil(d + (c + b * t.y) * t.y)
    );
  }
  return sqrt(res);
}

float sdBezierTrim(
  vec2 pos,
  vec2 A,
  vec2 B,
  vec2 C,
  float segIdx,
  float segCount,
  float progress,
  bool reverseDir
) {
  float segStart = segIdx / segCount;
  if (progress <= segStart) return 1e5;
  vec2 pA = reverseDir ? C : A;
  vec2 pB = B;
  vec2 pC = reverseDir ? A : C;
  float segEnd = (segIdx + 1.0) / segCount;
  if (progress < segEnd) {
    float u = clamp((progress - segStart) / (segEnd - segStart), 0.0, 1.0);
    vec2 ab = mix(pA, pB, u);
    vec2 bc = mix(pB, pC, u);
    pB = ab;
    pC = mix(ab, bc, u);
  }
  return sdBezier(pos, pA, pB, pC);
}
`;

const FLOOR_PENCIL_NOISE_AND_MASK_GLSL = /* glsl */ `
uniform vec2 uPencilCenterXZ;
uniform vec3 uRibbonColor;
uniform float uPatternWorldHeight;
uniform float uClearRadius;
uniform float uRibbonScale;
uniform float uRibbonWidth;
uniform float uRibbonOpacity;
uniform float uDrawProgress;
uniform sampler2D uPencilDistMap;
uniform float uHasPencilDistMap;
uniform vec2 uPencilMapMin;
uniform vec2 uPencilMapSize;
varying vec3 vPencilWorldPos;

vec3 permutePencil(vec3 x) {
  return mod(((x * 34.0) + 1.0) * x, 289.0);
}

// 2D Simplex noise returning scalar value
float snoise2D(vec2 v) {
  const vec4 C = vec4(
    0.211324865405187,
    0.366025403784439,
   -0.577350269189626,
    0.024390243902439
  );

  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);

  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;

  i = mod(i, 289.0);
  vec3 p = permutePencil(
    permutePencil(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0)
  );

  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  vec3 m2 = m * m;
  vec3 m4 = m2 * m2;

  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;

  vec3 norm = 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g0 = vec3(
    a0.x * x0.x + h.x * x0.y,
    a0.y * x12.x + h.y * x12.y,
    a0.z * x12.z + h.z * x12.w
  );
  return 130.0 * dot(m4 * norm * g0, vec3(1.0));
}

float evalPencilOuterMask(vec2 xz, float r) {
  float edgeWave = 0.14 * snoise2D(xz * 1.15 + vec2(4.2, 1.9));
  float waveWeight = smoothstep(uClearRadius * 0.8, uClearRadius + 0.35, r);
  return smoothstep(
    uClearRadius,
    uClearRadius + 0.35,
    r + edgeWave * waveWeight
  );
}

${FLOOR_PENCIL_CURVES_GLSL}
`;

const FLOOR_PENCIL_SHAPE_DEFS_GLSL = /* glsl */ `
float sdCurve1(vec2 p) {
  if (p.x < -0.750 || p.x > 0.175 || p.y < -0.400 || p.y > 0.545) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-0.371, 0.515), vec2(-0.287, 0.432), vec2(-0.215, 0.431)));
  d = min(d, sdBezier(p, vec2(-0.215, 0.431), vec2(-0.144, 0.430), vec2(0.001, 0.374)));
  d = min(d, sdBezier(p, vec2(0.001, 0.374), vec2(0.145, 0.318), vec2(0.117, 0.270)));
  d = min(d, sdBezier(p, vec2(0.117, 0.270), vec2(0.089, 0.221), vec2(0.030, 0.225)));
  d = min(d, sdBezier(p, vec2(0.030, 0.225), vec2(-0.028, 0.228), vec2(-0.088, 0.188)));
  d = min(d, sdBezier(p, vec2(-0.088, 0.188), vec2(-0.149, 0.147), vec2(-0.108, 0.080)));
  d = min(d, sdBezier(p, vec2(-0.108, 0.080), vec2(-0.068, 0.012), vec2(-0.034, -0.015)));
  d = min(d, sdBezier(p, vec2(-0.034, -0.015), vec2(0.001, -0.043), vec2(-0.001, -0.084)));
  d = min(d, sdBezier(p, vec2(-0.001, -0.084), vec2(-0.002, -0.126), vec2(-0.085, -0.139)));
  d = min(d, sdBezier(p, vec2(-0.085, -0.139), vec2(-0.167, -0.151), vec2(-0.277, -0.142)));
  d = min(d, sdBezier(p, vec2(-0.277, -0.142), vec2(-0.387, -0.132), vec2(-0.462, -0.201)));
  d = min(d, sdBezier(p, vec2(-0.462, -0.201), vec2(-0.536, -0.269), vec2(-0.590, -0.320)));
  d = min(d, sdBezier(p, vec2(-0.590, -0.320), vec2(-0.644, -0.370), vec2(-0.720, -0.292)));
  return d;
}

float sdCurve2(vec2 p) {
  if (p.x < 0.408 || p.x > 0.750 || p.y < -0.545 || p.y > -0.012) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(0.720, -0.042), vec2(0.690, -0.075), vec2(0.642, -0.090)));
  d = min(d, sdBezier(p, vec2(0.642, -0.090), vec2(0.594, -0.106), vec2(0.522, -0.122)));
  d = min(d, sdBezier(p, vec2(0.522, -0.122), vec2(0.450, -0.139), vec2(0.444, -0.208)));
  d = min(d, sdBezier(p, vec2(0.444, -0.208), vec2(0.438, -0.276), vec2(0.454, -0.374)));
  d = min(d, sdBezier(p, vec2(0.454, -0.374), vec2(0.470, -0.472), vec2(0.456, -0.515)));
  return d;
}

float sdCurve3(vec2 p) {
  if (p.x < 0.142 || p.x > 0.750 || p.y < -0.545 || p.y > 0.535) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(0.720, 0.505), vec2(0.589, 0.429), vec2(0.583, 0.362)));
  d = min(d, sdBezier(p, vec2(0.583, 0.362), vec2(0.578, 0.295), vec2(0.581, 0.209)));
  d = min(d, sdBezier(p, vec2(0.581, 0.209), vec2(0.585, 0.124), vec2(0.511, 0.087)));
  d = min(d, sdBezier(p, vec2(0.511, 0.087), vec2(0.438, 0.050), vec2(0.322, 0.028)));
  d = min(d, sdBezier(p, vec2(0.322, 0.028), vec2(0.206, 0.006), vec2(0.190, -0.106)));
  d = min(d, sdBezier(p, vec2(0.190, -0.106), vec2(0.173, -0.218), vec2(0.194, -0.320)));
  d = min(d, sdBezier(p, vec2(0.194, -0.320), vec2(0.215, -0.422), vec2(0.172, -0.515)));
  return d;
}

float sdCurve4(vec2 p) {
  if (p.x < -0.750 || p.x > 0.098 || p.y < -0.120 || p.y > 0.545) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(0.068, 0.515), vec2(0.045, 0.485), vec2(-0.069, 0.343)));
  d = min(d, sdBezier(p, vec2(-0.069, 0.343), vec2(-0.182, 0.201), vec2(-0.366, 0.078)));
  d = min(d, sdBezier(p, vec2(-0.366, 0.078), vec2(-0.550, -0.045), vec2(-0.605, -0.068)));
  d = min(d, sdBezier(p, vec2(-0.605, -0.068), vec2(-0.659, -0.090), vec2(-0.720, -0.087)));
  return d;
}

float sdCurve5(vec2 p) {
  if (p.x < -0.740 || p.x > -0.293 || p.y < -0.545 || p.y > 0.545) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-0.706, 0.515), vec2(-0.710, 0.430), vec2(-0.603, 0.260)));
  d = min(d, sdBezier(p, vec2(-0.603, 0.260), vec2(-0.495, 0.090), vec2(-0.409, -0.002)));
  d = min(d, sdBezier(p, vec2(-0.409, -0.002), vec2(-0.323, -0.094), vec2(-0.397, -0.209)));
  d = min(d, sdBezier(p, vec2(-0.397, -0.209), vec2(-0.472, -0.323), vec2(-0.505, -0.351)));
  d = min(d, sdBezier(p, vec2(-0.505, -0.351), vec2(-0.538, -0.378), vec2(-0.538, -0.419)));
  d = min(d, sdBezier(p, vec2(-0.538, -0.419), vec2(-0.539, -0.460), vec2(-0.496, -0.515)));
  return d;
}

float sdCurve6(vec2 p) {
  if (p.x < 0.365 || p.x > 0.682 || p.y < -0.545 || p.y > 0.545) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(0.462, 0.515), vec2(0.416, 0.450), vec2(0.424, 0.387)));
  d = min(d, sdBezier(p, vec2(0.424, 0.387), vec2(0.432, 0.323), vec2(0.454, 0.257)));
  d = min(d, sdBezier(p, vec2(0.454, 0.257), vec2(0.476, 0.191), vec2(0.435, 0.136)));
  d = min(d, sdBezier(p, vec2(0.435, 0.136), vec2(0.395, 0.081), vec2(0.457, -0.084)));
  d = min(d, sdBezier(p, vec2(0.457, -0.084), vec2(0.518, -0.250), vec2(0.585, -0.288)));
  d = min(d, sdBezier(p, vec2(0.585, -0.288), vec2(0.652, -0.326), vec2(0.645, -0.399)));
  d = min(d, sdBezier(p, vec2(0.645, -0.399), vec2(0.638, -0.473), vec2(0.581, -0.515)));
  return d;
}

float sdCurve7(vec2 p) {
  if (p.x < -0.381 || p.x > 0.026 || p.y < -0.545 || p.y > -0.268) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-0.351, -0.515), vec2(-0.350, -0.469), vec2(-0.318, -0.417)));
  d = min(d, sdBezier(p, vec2(-0.318, -0.417), vec2(-0.285, -0.365), vec2(-0.234, -0.332)));
  d = min(d, sdBezier(p, vec2(-0.234, -0.332), vec2(-0.183, -0.298), vec2(-0.132, -0.332)));
  d = min(d, sdBezier(p, vec2(-0.132, -0.332), vec2(-0.080, -0.365), vec2(-0.044, -0.417)));
  d = min(d, sdBezier(p, vec2(-0.044, -0.417), vec2(-0.009, -0.469), vec2(-0.004, -0.515)));
  return d;
}

float sdCurve1ExtA(vec2 p, float prog) {
  if (p.x < -3.995 || p.x > -0.326 || p.y < 0.470 || p.y > 2.595) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(-0.371, 0.515), vec2(-0.580, 0.722), vec2(-0.715, 0.936), 5.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-0.715, 0.936), vec2(-0.850, 1.150), vec2(-1.150, 1.100), 4.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-1.150, 1.100), vec2(-1.450, 1.050), vec2(-1.700, 1.350), 3.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-1.700, 1.350), vec2(-1.950, 1.650), vec2(-2.300, 1.600), 2.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-2.300, 1.600), vec2(-2.650, 1.550), vec2(-2.950, 1.900), 1.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-2.950, 1.900), vec2(-3.250, 2.250), vec2(-3.950, 2.550), 0.0, 6.0, prog, true));
  return d;
}

float sdCurve1ExtB(vec2 p, float prog) {
  if (p.x < -3.995 || p.x > -0.675 || p.y < -1.295 || p.y > 0.020) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(-0.720, -0.292), vec2(-0.980, -0.025), vec2(-1.165, -0.102), 5.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-1.165, -0.102), vec2(-1.350, -0.180), vec2(-1.550, -0.415), 4.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-1.550, -0.415), vec2(-1.750, -0.650), vec2(-2.050, -0.550), 3.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-2.050, -0.550), vec2(-2.350, -0.450), vec2(-2.650, -0.700), 2.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-2.650, -0.700), vec2(-2.950, -0.950), vec2(-3.300, -0.850), 1.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-3.300, -0.850), vec2(-3.650, -0.750), vec2(-3.950, -1.250), 0.0, 6.0, prog, true));
  return d;
}

float sdCurve2ExtA(vec2 p, float prog) {
  if (p.x < 0.675 || p.x > 3.995 || p.y < -0.895 || p.y > 0.267) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(0.720, -0.042), vec2(0.960, 0.222), vec2(1.170, 0.186), 5.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(1.170, 0.186), vec2(1.380, 0.150), vec2(1.615, -0.085), 4.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(1.615, -0.085), vec2(1.850, -0.320), vec2(2.150, -0.185), 3.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(2.150, -0.185), vec2(2.450, -0.050), vec2(2.750, -0.300), 2.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(2.750, -0.300), vec2(3.050, -0.550), vec2(3.350, -0.450), 1.0, 6.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(3.350, -0.450), vec2(3.650, -0.350), vec2(3.950, -0.850), 0.0, 6.0, prog, true));
  return d;
}

float sdCurve2ExtB(vec2 p, float prog) {
  if (p.x < 0.325 || p.x > 1.495 || p.y < -2.845 || p.y > -0.470) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(0.456, -0.515), vec2(0.370, -0.779), vec2(0.495, -1.000), 4.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.495, -1.000), vec2(0.620, -1.220), vec2(0.785, -1.385), 3.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.785, -1.385), vec2(0.950, -1.550), vec2(0.815, -1.825), 2.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.815, -1.825), vec2(0.680, -2.100), vec2(0.915, -2.325), 1.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.915, -2.325), vec2(1.150, -2.550), vec2(1.450, -2.800), 0.0, 5.0, prog, true));
  return d;
}

float sdCurve3ExtA(vec2 p, float prog) {
  if (p.x < 0.675 || p.x > 3.995 || p.y < 0.460 || p.y > 1.895) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(0.720, 0.505), vec2(1.080, 0.714), vec2(1.315, 0.667), 4.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(1.315, 0.667), vec2(1.550, 0.620), vec2(1.765, 0.870), 3.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(1.765, 0.870), vec2(1.980, 1.120), vec2(2.280, 1.070), 2.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(2.280, 1.070), vec2(2.580, 1.020), vec2(2.865, 1.335), 1.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(2.865, 1.335), vec2(3.150, 1.650), vec2(3.950, 1.850), 0.0, 5.0, prog, true));
  return d;
}

float sdCurve3ExtB(vec2 p, float prog) {
  if (p.x < -0.395 || p.x > 0.325 || p.y < -2.795 || p.y > -0.470) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(0.172, -0.515), vec2(0.040, -0.800), vec2(-0.155, -0.990), 3.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-0.155, -0.990), vec2(-0.350, -1.180), vec2(-0.265, -1.465), 2.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-0.265, -1.465), vec2(-0.180, -1.750), vec2(0.050, -1.950), 1.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.050, -1.950), vec2(0.280, -2.150), vec2(0.050, -2.750), 0.0, 4.0, prog, true));
  return d;
}

float sdCurve4ExtA(vec2 p, float prog) {
  if (p.x < -0.395 || p.x > 0.595 || p.y < 0.470 || p.y > 2.845) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(0.068, 0.515), vec2(0.260, 0.765), vec2(0.405, 0.972), 4.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.405, 0.972), vec2(0.550, 1.180), vec2(0.350, 1.430), 3.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.350, 1.430), vec2(0.150, 1.680), vec2(-0.100, 1.865), 2.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-0.100, 1.865), vec2(-0.350, 2.050), vec2(-0.085, 2.300), 1.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-0.085, 2.300), vec2(0.180, 2.550), vec2(0.450, 2.800), 0.0, 5.0, prog, true));
  return d;
}

float sdCurve4ExtB(vec2 p, float prog) {
  if (p.x < -3.995 || p.x > -0.675 || p.y < -0.132 || p.y > 0.895) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(-0.720, -0.087), vec2(-1.120, -0.067), vec2(-1.335, 0.141), 4.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-1.335, 0.141), vec2(-1.550, 0.350), vec2(-1.850, 0.265), 3.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-1.850, 0.265), vec2(-2.150, 0.180), vec2(-2.450, 0.415), 2.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-2.450, 0.415), vec2(-2.750, 0.650), vec2(-3.100, 0.550), 1.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-3.100, 0.550), vec2(-3.450, 0.450), vec2(-3.950, 0.850), 0.0, 5.0, prog, true));
  return d;
}

float sdCurve5ExtA(vec2 p, float prog) {
  if (p.x < -1.425 || p.x > -0.647 || p.y < 0.470 || p.y > 2.845) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(-0.706, 0.515), vec2(-0.692, 0.812), vec2(-0.906, 1.046), 3.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-0.906, 1.046), vec2(-1.120, 1.280), vec2(-1.000, 1.550), 2.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-1.000, 1.550), vec2(-0.880, 1.820), vec2(-1.130, 2.050), 1.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-1.130, 2.050), vec2(-1.380, 2.280), vec2(-1.150, 2.800), 0.0, 4.0, prog, true));
  return d;
}

float sdCurve5ExtB(vec2 p, float prog) {
  if (p.x < -1.995 || p.x > -0.265 || p.y < -2.845 || p.y > -0.470) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(-0.496, -0.515), vec2(-0.310, -0.753), vec2(-0.495, -0.966), 4.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-0.495, -0.966), vec2(-0.680, -1.180), vec2(-0.950, -1.330), 3.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-0.950, -1.330), vec2(-1.220, -1.480), vec2(-1.135, -1.790), 2.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-1.135, -1.790), vec2(-1.050, -2.100), vec2(-1.350, -2.325), 1.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-1.350, -2.325), vec2(-1.650, -2.550), vec2(-1.950, -2.800), 0.0, 5.0, prog, true));
  return d;
}

float sdCurve6ExtA(vec2 p, float prog) {
  if (p.x < 0.417 || p.x > 1.465 || p.y < 0.470 || p.y > 2.845) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(0.462, 0.515), vec2(0.680, 0.823), vec2(0.865, 1.036), 3.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.865, 1.036), vec2(1.050, 1.250), vec2(0.950, 1.550), 2.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.950, 1.550), vec2(0.850, 1.850), vec2(1.135, 2.050), 1.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(1.135, 2.050), vec2(1.420, 2.250), vec2(1.250, 2.800), 0.0, 4.0, prog, true));
  return d;
}

float sdCurve6ExtB(vec2 p, float prog) {
  if (p.x < 0.315 || p.x > 3.195 || p.y < -2.795 || p.y > -0.470) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(0.581, -0.515), vec2(0.360, -0.678), vec2(0.620, -0.864), 4.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.620, -0.864), vec2(0.880, -1.050), vec2(1.180, -1.150), 3.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(1.180, -1.150), vec2(1.480, -1.250), vec2(1.700, -1.550), 2.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(1.700, -1.550), vec2(1.920, -1.850), vec2(2.235, -1.950), 1.0, 5.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(2.235, -1.950), vec2(2.550, -2.050), vec2(3.150, -2.750), 0.0, 5.0, prog, true));
  return d;
}

float sdCurve7ExtA(vec2 p, float prog) {
  if (p.x < -0.895 || p.x > -0.306 || p.y < -2.845 || p.y > -0.470) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(-0.351, -0.515), vec2(-0.360, -0.785), vec2(-0.555, -0.968), 3.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-0.555, -0.968), vec2(-0.750, -1.150), vec2(-0.635, -1.415), 2.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-0.635, -1.415), vec2(-0.520, -1.680), vec2(-0.685, -1.965), 1.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(-0.685, -1.965), vec2(-0.850, -2.250), vec2(-0.620, -2.800), 0.0, 4.0, prog, true));
  return d;
}

float sdCurve7ExtB(vec2 p, float prog) {
  if (p.x < -0.049 || p.x > 0.525 || p.y < -2.845 || p.y > -0.470) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(-0.004, -0.515), vec2(0.025, -0.785), vec2(0.188, -0.968), 3.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.188, -0.968), vec2(0.350, -1.150), vec2(0.235, -1.400), 2.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.235, -1.400), vec2(0.120, -1.650), vec2(0.300, -1.925), 1.0, 4.0, prog, true));
  d = min(d, sdBezierTrim(p, vec2(0.300, -1.925), vec2(0.480, -2.200), vec2(0.250, -2.800), 0.0, 4.0, prog, true));
  return d;
}

float sdCurve8(vec2 p, float prog) {
  if (p.x < -3.995 || p.x > -1.505 || p.y < 1.205 || p.y > 2.845) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(-3.950, 1.550), vec2(-3.250, 1.350), vec2(-2.950, 1.650), 0.0, 4.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-2.950, 1.650), vec2(-2.650, 1.950), vec2(-2.350, 1.600), 1.0, 4.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-2.350, 1.600), vec2(-2.050, 1.250), vec2(-1.800, 1.650), 2.0, 4.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-1.800, 1.650), vec2(-1.550, 2.050), vec2(-1.850, 2.800), 3.0, 4.0, prog, false));
  return d;
}

float sdCurve9(vec2 p, float prog) {
  if (p.x < 1.805 || p.x > 3.995 || p.y < 0.605 || p.y > 2.845) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(2.150, 2.800), vec2(2.450, 2.050), vec2(2.150, 1.750), 0.0, 4.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(2.150, 1.750), vec2(1.850, 1.450), vec2(2.250, 1.150), 1.0, 4.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(2.250, 1.150), vec2(2.650, 0.850), vec2(3.000, 1.050), 2.0, 4.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(3.000, 1.050), vec2(3.350, 1.250), vec2(3.950, 0.650), 3.0, 4.0, prog, false));
  return d;
}

float sdCurve10(vec2 p, float prog) {
  if (p.x < 1.405 || p.x > 3.995 || p.y < -1.895 || p.y > 0.795) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(3.950, -1.650), vec2(3.250, -1.350), vec2(2.900, -1.600), 0.0, 9.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(2.900, -1.600), vec2(2.550, -1.850), vec2(2.250, -1.500), 1.0, 9.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(2.250, -1.500), vec2(1.950, -1.150), vec2(2.150, -0.850), 2.0, 9.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(2.150, -0.850), vec2(2.350, -0.550), vec2(2.000, -0.400), 3.0, 9.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(2.000, -0.400), vec2(1.650, -0.250), vec2(1.550, 0.100), 4.0, 9.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(1.550, 0.100), vec2(1.450, 0.450), vec2(1.800, 0.600), 5.0, 9.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(1.800, 0.600), vec2(2.150, 0.750), vec2(2.450, 0.500), 6.0, 9.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(2.450, 0.500), vec2(2.750, 0.250), vec2(3.100, 0.300), 7.0, 9.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(3.100, 0.300), vec2(3.450, 0.350), vec2(3.950, -0.150), 8.0, 9.0, prog, false));
  return d;
}

float sdCurve11(vec2 p, float prog) {
  if (p.x < -3.995 || p.x > -1.205 || p.y < -2.845 || p.y > -0.605) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(-3.950, -2.050), vec2(-3.150, -1.650), vec2(-2.800, -1.950), 0.0, 7.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-2.800, -1.950), vec2(-2.450, -2.250), vec2(-2.150, -1.900), 1.0, 7.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-2.150, -1.900), vec2(-1.850, -1.550), vec2(-2.050, -1.200), 2.0, 7.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-2.050, -1.200), vec2(-2.250, -0.850), vec2(-1.900, -0.750), 3.0, 7.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-1.900, -0.750), vec2(-1.550, -0.650), vec2(-1.400, -0.900), 4.0, 7.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-1.400, -0.900), vec2(-1.250, -1.150), vec2(-1.550, -1.500), 5.0, 7.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-1.550, -1.500), vec2(-1.850, -1.850), vec2(-2.550, -2.800), 6.0, 7.0, prog, false));
  return d;
}

float sdCurve12(vec2 p, float prog) {
  if (p.x < -2.495 || p.x > 3.995 || p.y < 1.905 || p.y > 2.845) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(-2.450, 2.800), vec2(-1.750, 2.350), vec2(-1.350, 2.500), 0.0, 8.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-1.350, 2.500), vec2(-0.950, 2.650), vec2(-0.550, 2.400), 1.0, 8.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-0.550, 2.400), vec2(-0.150, 2.150), vec2(0.300, 2.350), 2.0, 8.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(0.300, 2.350), vec2(0.750, 2.550), vec2(1.150, 2.250), 3.0, 8.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(1.150, 2.250), vec2(1.550, 1.950), vec2(1.900, 2.150), 4.0, 8.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(1.900, 2.150), vec2(2.250, 2.350), vec2(2.600, 2.150), 5.0, 8.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(2.600, 2.150), vec2(2.950, 1.950), vec2(3.250, 2.200), 6.0, 8.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(3.250, 2.200), vec2(3.550, 2.450), vec2(3.950, 2.250), 7.0, 8.0, prog, false));
  return d;
}

float sdCurve13(vec2 p, float prog) {
  if (p.x < -3.995 || p.x > -1.805 || p.y < -0.395 || p.y > 1.195) return 1e5;
  float d = 1e5;
  d = min(d, sdBezierTrim(p, vec2(-3.950, -0.150), vec2(-3.250, 0.250), vec2(-3.050, -0.050), 0.0, 6.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-3.050, -0.050), vec2(-2.850, -0.350), vec2(-2.500, -0.150), 1.0, 6.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-2.500, -0.150), vec2(-2.150, 0.050), vec2(-2.000, 0.400), 2.0, 6.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-2.000, 0.400), vec2(-1.850, 0.750), vec2(-2.150, 0.900), 3.0, 6.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-2.150, 0.900), vec2(-2.450, 1.050), vec2(-2.800, 0.900), 4.0, 6.0, prog, false));
  d = min(d, sdBezierTrim(p, vec2(-2.800, 0.900), vec2(-3.150, 0.750), vec2(-3.950, 1.150), 5.0, 6.0, prog, false));
  return d;
}
`;

const FLOOR_PENCIL_FRAGMENT_PARS = /* glsl */ `
${FLOOR_PENCIL_NOISE_AND_MASK_GLSL}
${FLOOR_PENCIL_SHAPE_DEFS_GLSL}

float evalPencilStroke(
  float d,
  vec2 qp,
  vec2 seed,
  float pxSize,
  float strokeWidth
) {
  if (d > strokeWidth * 1.65 + pxSize * 1.25) return 0.0;
  float pressure = 0.48 + 0.85 * (0.5 + 0.5 * snoise2D(qp * 4.4 + seed));
  float tooth = snoise2D(qp * 95.0 + seed * 3.1);
  float halfW = strokeWidth * pressure;
  float roughDist = d + tooth * strokeWidth * 0.26;
  float stroke = 1.0 - smoothstep(halfW - pxSize, halfW + pxSize, roughDist);
  if (stroke <= 0.002) return 0.0;
  float graphite = clamp(0.84 + 0.16 * snoise2D(qp * 140.0 + seed * 5.2), 0.70, 1.0);
  return stroke * graphite;
}

float evalCurveProgress(float delay, float span, float startOffset) {
  float localT = clamp((uDrawProgress - delay) / span, 0.0, 1.0);
  if (localT <= 0.0) return 0.0;
  return mix(startOffset, 1.0, localT);
}

float evalFloorPencilMask(vec2 xz) {
  float scaleDiv = max(uRibbonScale, 0.2);
  vec2 rel = xz - uPencilCenterXZ;
  vec2 p = vec2(rel.x, -rel.y) / (max(uPatternWorldHeight, 0.5) * scaleDiv);

  // Compute screen derivatives before early-out so quad derivatives stay well-defined
  vec2 dpdx = dFdx(p);
  vec2 dpdy = dFdy(p);

  if (uDrawProgress <= 0.001) return 0.0;

  float relLenSq = dot(rel, rel);
  float minVisibleR = max(0.0, uClearRadius - 0.16);
  if (relLenSq < minVisibleR * minVisibleR || relLenSq > 156.25) return 0.0;
  if (abs(p.x) > 4.05 || abs(p.y) > 2.88) return 0.0;

  float pxSize = clamp(length(vec2(length(dpdx), length(dpdy))) * 0.85, 0.0006, 0.028);
  float strokeWidth = uRibbonWidth / max(pow(scaleDiv, 0.8), 0.2);

  if (uHasPencilDistMap > 0.5) {
    vec2 pUv = (p - uPencilMapMin) / uPencilMapSize;
    float bakedMinDist = texture2D(uPencilDistMap, pUv).r * ${PENCIL_DIST_ENCODE_SCALE.toFixed(4)};
    if (bakedMinDist > strokeWidth * 1.65 + pxSize * 1.25 + 0.025) {
      return 0.0;
    }
  }

  // Subtle hand-drawn paper tremor across all strokes
  vec2 qp = p
    + 0.0032 * vec2(snoise2D(p * 8.0), snoise2D(p * 8.0 + vec2(13.7, 5.1)))
    + 0.0008 * vec2(snoise2D(p * 34.0 + vec2(4.2, 9.8)), snoise2D(p * 34.0 + vec2(19.3, 2.7)));

  float p1a = evalCurveProgress(0.00, 0.78, 0.28);
  float p1b = evalCurveProgress(0.14, 0.76, 0.28);
  float p2a = evalCurveProgress(0.06, 0.76, 0.28);
  float p2b = evalCurveProgress(0.18, 0.74, 0.24);
  float p3a = evalCurveProgress(0.04, 0.78, 0.28);
  float p3b = evalCurveProgress(0.20, 0.72, 0.24);
  float p4a = evalCurveProgress(0.10, 0.75, 0.24);
  float p4b = evalCurveProgress(0.08, 0.78, 0.28);
  float p5a = evalCurveProgress(0.16, 0.72, 0.24);
  float p5b = evalCurveProgress(0.12, 0.76, 0.26);
  float p6a = evalCurveProgress(0.22, 0.72, 0.24);
  float p6b = evalCurveProgress(0.05, 0.78, 0.28);
  float p7a = evalCurveProgress(0.24, 0.70, 0.24);
  float p7b = evalCurveProgress(0.15, 0.74, 0.24);

  float innerGate = step(0.88, uDrawProgress);
  float d1 = min(innerGate > 0.5 ? sdCurve1(qp) : 1e5, min(sdCurve1ExtA(qp, p1a), sdCurve1ExtB(qp, p1b)));
  float d2 = min(innerGate > 0.5 ? sdCurve2(qp) : 1e5, min(sdCurve2ExtA(qp, p2a), sdCurve2ExtB(qp, p2b)));
  float d3 = min(innerGate > 0.5 ? sdCurve3(qp) : 1e5, min(sdCurve3ExtA(qp, p3a), sdCurve3ExtB(qp, p3b)));
  float d4 = min(innerGate > 0.5 ? sdCurve4(qp) : 1e5, min(sdCurve4ExtA(qp, p4a), sdCurve4ExtB(qp, p4b)));
  float d5 = min(innerGate > 0.5 ? sdCurve5(qp) : 1e5, min(sdCurve5ExtA(qp, p5a), sdCurve5ExtB(qp, p5b)));
  float d6 = min(innerGate > 0.5 ? sdCurve6(qp) : 1e5, min(sdCurve6ExtA(qp, p6a), sdCurve6ExtB(qp, p6b)));
  float d7 = min(innerGate > 0.5 ? sdCurve7(qp) : 1e5, min(sdCurve7ExtA(qp, p7a), sdCurve7ExtB(qp, p7b)));

  float m = evalPencilStroke(d1, qp, vec2(1.3, 4.1), pxSize, strokeWidth);
  m = max(m, evalPencilStroke(d2, qp, vec2(7.2, 2.8), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(d3, qp, vec2(3.9, 8.6), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(d4, qp, vec2(11.4, 1.7), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(d5, qp, vec2(5.5, 12.9), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(d6, qp, vec2(9.1, 6.3), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(d7, qp, vec2(2.6, 15.4), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(sdCurve8(qp, evalCurveProgress(0.02, 0.75, 0.12)), qp, vec2(14.2, 3.7), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(sdCurve9(qp, evalCurveProgress(0.11, 0.74, 0.12)), qp, vec2(6.8, 17.1), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(sdCurve10(qp, evalCurveProgress(0.03, 0.82, 0.16)), qp, vec2(18.5, 9.4), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(sdCurve11(qp, evalCurveProgress(0.09, 0.80, 0.16)), qp, vec2(4.4, 21.3), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(sdCurve12(qp, evalCurveProgress(0.07, 0.76, 0.10)), qp, vec2(22.1, 11.8), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(sdCurve13(qp, evalCurveProgress(0.13, 0.78, 0.16)), qp, vec2(12.7, 25.6), pxSize, strokeWidth));

  if (m <= 0.002) return 0.0;
  float r = sqrt(relLenSq);
  float outerMask = evalPencilOuterMask(xz, r);
  float outerFade = smoothstep(12.5, 9.0, r);
  float drawFade = smoothstep(0.0, 0.06, uDrawProgress);
  return m * outerMask * outerFade * uRibbonOpacity * drawFade;
}
`;

const bindFloorPencilUniforms = (shader, pencilUniforms) => {
  shader.uniforms.uPencilCenterXZ = pencilUniforms.uPencilCenterXZ;
  shader.uniforms.uRibbonColor = pencilUniforms.uRibbonColor;
  shader.uniforms.uPatternWorldHeight = pencilUniforms.uPatternWorldHeight;
  shader.uniforms.uClearRadius = pencilUniforms.uClearRadius;
  shader.uniforms.uRibbonScale = pencilUniforms.uRibbonScale;
  shader.uniforms.uRibbonWidth = pencilUniforms.uRibbonWidth;
  shader.uniforms.uRibbonOpacity = pencilUniforms.uRibbonOpacity;
  shader.uniforms.uDrawProgress = pencilUniforms.uDrawProgress;
  shader.uniforms.uPencilDistMap = pencilUniforms.uPencilDistMap;
  shader.uniforms.uHasPencilDistMap = pencilUniforms.uHasPencilDistMap;
  shader.uniforms.uPencilMapMin = pencilUniforms.uPencilMapMin;
  shader.uniforms.uPencilMapSize = pencilUniforms.uPencilMapSize;
};

const PAINTERLY_RAMP_POSITIONS = [0.0, 0.045, 0.1, 0.34, 0.5, 0.66];

const makePainterlyRamp = (hexColors) =>
  PAINTERLY_RAMP_POSITIONS.map((pos, index) => ({
    pos,
    color: hexColors[index],
  }));

export const PURPLE_PAINTERLY_RAMP = makePainterlyRamp([
  "#523047",
  "#683d5a",
  "#824e71",
  "#9c6088",
  "#b0799e",
  "#c292b2",
]);

export const PAINTERLY_MATERIAL_RAMPS = {
  "Material-Purple": PURPLE_PAINTERLY_RAMP,
  "Material-Green": makePainterlyRamp([
    "#233b2f",
    "#355444",
    "#476a59",
    "#597869",
    "#698778",
    "#7a9788",
  ]),
  "Material-Blue": makePainterlyRamp([
    "#203f6a",
    "#335483",
    "#456896",
    "#5878a1",
    "#6b88ac",
    "#7e98b7",
  ]),
  "Material-Yellow": makePainterlyRamp([
    "#4c3e19",
    "#655526",
    "#7e6c37",
    "#907e4c",
    "#9e8e60",
    "#aca076",
  ]),
  "Material-Red": makePainterlyRamp([
    "#42171c",
    "#562126",
    "#6a2b31",
    "#7e3d41",
    "#905356",
    "#a16a6d",
  ]),
};

const DEFAULT_BBOX_MIN = new THREE.Vector3(-0.5, -0.5, -0.5);
const DEFAULT_BBOX_SIZE = new THREE.Vector3(1, 1, 1);

const PAINTERLY_GABOR_GLSL = /* glsl */ `
vec3 painterlyHash33(vec3 p) {
  vec3 q = vec3(
    dot(p, vec3(127.1, 311.7, 74.7)),
    dot(p, vec3(269.5, 183.3, 246.1)),
    dot(p, vec3(113.5, 271.9, 124.6))
  );
  return fract(sin(q) * 43758.5453123);
}

float evalGabor2D(vec2 coord, float scale, vec2 waveVec) {
  vec2 p = coord * scale;
  vec2 ip = floor(p);
  vec2 fp = p - ip;
  float sum = 0.0;
  const vec3 zDot = vec3(74.7, 246.1, 124.6);
  const vec3 zStep = zDot * 19.31;
  const vec3 zStart = zDot * 3.7;
  for (int dy = -1; dy <= 1; dy++) {
    float minDy = dy > 0 ? (1.0 - fp.y) : (dy < 0 ? fp.y : 0.0);
    float minDy2 = minDy * minDy;
    if (minDy2 >= 1.0) continue;
    for (int dx = -1; dx <= 1; dx++) {
      float minDx = dx > 0 ? (1.0 - fp.x) : (dx < 0 ? fp.x : 0.0);
      if (minDx * minDx + minDy2 >= 1.0) continue;
      vec2 neighbor = vec2(float(dx), float(dy));
      vec2 cell = ip + neighbor;
      vec2 cellFp = neighbor - fp;
      vec3 q = vec3(
        dot(cell, vec2(127.1, 311.7)),
        dot(cell, vec2(269.5, 183.3)),
        dot(cell, vec2(113.5, 271.9))
      ) + zStart;
      for (int k = 0; k < 8; k++) {
        vec3 rnd = fract(sin(q) * 43758.5453123);
        q += zStep;
        vec2 d = cellFp + rnd.xy;
        float r2 = dot(d, d);
        if (r2 < 1.0) {
          float gauss = exp2(-4.532360143 * r2);
          float wave = cos(dot(d, waveVec) + rnd.z * 6.2831853);
          sum += gauss * wave;
        }
      }
    }
  }
  return 0.5 + sum * 0.117851;
}
`;

/**
 * Recreates the Blender Painterly shader pipeline in Three.js/WebGL:
 * Texture Coordinate (Generated + Object) -> 2D Gabor (baked LUT when supported)
 * -> Vector Subtract/Scale/Add -> 3D Voronoi F1 Position -> Principled BSDF Normal
 * -> Shader to RGB -> 6-stop Color Ramp -> Painterly Fresnel Rim.
 */
export const createPainterlySceneMaterial = ({
  side = THREE.DoubleSide,
  bboxMin = DEFAULT_BBOX_MIN,
  bboxSize = DEFAULT_BBOX_SIZE,
  rampStops = PURPLE_PAINTERLY_RAMP,
  normalBlend = 0.78,
  rimStrength = 0.05,
  gaborScale = 2.6,
  gaborFrequency = 4.0,
  gaborOffsetScale = 0.9,
  waveWarp = 0,
  wavePhaseUniform = { value: 0 },
} = {}) => {
  const material = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    roughness: 0.85,
    metalness: 0,
    envMapIntensity: 0,
    side,
    fog: false,
  });

  const rampColors = Array.from({ length: 6 }, (_, i) =>
    new THREE.Color((rampStops[i] ?? rampStops[rampStops.length - 1]).color),
  );
  const rampPositions = Array.from(
    { length: 6 },
    (_, i) => (rampStops[i] ?? rampStops[rampStops.length - 1]).pos,
  );

  const gaborRad = (128.0 * Math.PI) / 180.0;
  const gaborWaveVec = new THREE.Vector2(
    Math.cos(gaborRad),
    Math.sin(gaborRad),
  ).multiplyScalar(Math.PI * 2 * gaborFrequency);

  const gaborUniforms = {
    uGaborMap: { value: null },
    uHasGaborMap: { value: 0 },
    uGaborDomainMin: { value: DEFAULT_GABOR_DOMAIN_MIN.clone() },
    uGaborDomainSize: { value: DEFAULT_GABOR_DOMAIN_SIZE.clone() },
  };

  material.userData.painterlyRampColors = rampColors;
  material.userData.painterlyWavePhaseUniform = wavePhaseUniform;
  material.userData.painterlyGaborUniforms = gaborUniforms;
  material.customProgramCacheKey = () => "painterly-voronoi-gabor-v11";
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uBBoxMin = { value: bboxMin.clone() };
    shader.uniforms.uBBoxSize = {
      value: new THREE.Vector3(
        Math.max(bboxSize.x, 1e-4),
        Math.max(bboxSize.y, 1e-4),
        Math.max(bboxSize.z, 1e-4),
      ),
    };
    shader.uniforms.uGaborScale = { value: gaborScale };
    shader.uniforms.uGaborWaveVec = { value: gaborWaveVec };
    shader.uniforms.uGaborMap = gaborUniforms.uGaborMap;
    shader.uniforms.uHasGaborMap = gaborUniforms.uHasGaborMap;
    shader.uniforms.uGaborDomainMin = gaborUniforms.uGaborDomainMin;
    shader.uniforms.uGaborDomainSize = gaborUniforms.uGaborDomainSize;
    shader.uniforms.uGaborOffsetSub = {
      value: new THREE.Vector3(0.02, -0.68, 0.32),
    };
    shader.uniforms.uGaborOffsetScale = { value: gaborOffsetScale };
    shader.uniforms.uWaveWarp = { value: waveWarp };
    shader.uniforms.uWavePhase = wavePhaseUniform;
    shader.uniforms.uVoronoiScale = { value: 1.8 };
    shader.uniforms.uVoronoiRandomness = { value: 1.0 };
    shader.uniforms.uNormalBlend = { value: normalBlend };
    shader.uniforms.uRimStrength = { value: rimStrength };
    shader.uniforms.uRampColors = { value: rampColors };
    shader.uniforms.uRampPositions = { value: rampPositions };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        varying vec3 vPainterlyLocalPos;
        `,
      )
      .replace(
        "#include <project_vertex>",
        /* glsl */ `
        #include <project_vertex>
        vPainterlyLocalPos = transformed;
        `,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        uniform vec3 uBBoxMin;
        uniform vec3 uBBoxSize;
        uniform float uGaborScale;
        uniform vec2 uGaborWaveVec;
        uniform sampler2D uGaborMap;
        uniform float uHasGaborMap;
        uniform vec2 uGaborDomainMin;
        uniform vec2 uGaborDomainSize;
        uniform vec3 uGaborOffsetSub;
        uniform float uGaborOffsetScale;
        uniform float uWaveWarp;
        uniform float uWavePhase;
        uniform float uVoronoiScale;
        uniform float uVoronoiRandomness;
        uniform float uNormalBlend;
        uniform float uRimStrength;
        uniform vec3 uRampColors[6];
        uniform float uRampPositions[6];
        varying vec3 vPainterlyLocalPos;

        ${PAINTERLY_GABOR_GLSL}

        vec3 evalVoronoi3DF1Pos(vec3 coord, float scale, float randomness) {
          vec3 w = coord * scale;
          vec3 baseCell = floor(w);
          vec3 fw = w - baseCell;

          vec3 centerSite = painterlyHash33(baseCell) * randomness;
          vec3 centerDiff = centerSite - fw;
          float minDist2 = dot(centerDiff, centerDiff);
          vec3 bestRelSite = centerSite;

          vec3 minNeg = max(vec3(0.0), fw + 1.0 - randomness);
          vec3 minPos = max(vec3(0.0), 1.0 - fw);

          for (int dz = -1; dz <= 1; dz++) {
            float mz = dz < 0 ? minNeg.z : (dz > 0 ? minPos.z : 0.0);
            float mz2 = mz * mz;
            if (mz2 >= minDist2) continue;
            float cz = baseCell.z + float(dz);
            for (int dy = -1; dy <= 1; dy++) {
              float my = dy < 0 ? minNeg.y : (dy > 0 ? minPos.y : 0.0);
              float myz2 = mz2 + my * my;
              if (myz2 >= minDist2) continue;
              float cy = baseCell.y + float(dy);
              vec2 cyz = vec2(cy, cz);
              vec3 baseQYZ = vec3(
                dot(cyz, vec2(311.7, 74.7)),
                dot(cyz, vec2(183.3, 246.1)),
                dot(cyz, vec2(271.9, 124.6))
              );
              for (int dx = -1; dx <= 1; dx++) {
                if (dx == 0 && dy == 0 && dz == 0) continue;
                float mx = dx < 0 ? minNeg.x : (dx > 0 ? minPos.x : 0.0);
                if (myz2 + mx * mx >= minDist2) continue;
                float cx = baseCell.x + float(dx);
                vec3 q = baseQYZ + cx * vec3(127.1, 269.5, 113.5);
                vec3 rnd = fract(sin(q) * 43758.5453123);
                vec3 relSite = vec3(float(dx), float(dy), float(dz)) + rnd * randomness;
                vec3 diff = relSite - fw;
                float d2 = dot(diff, diff);
                if (d2 < minDist2) {
                  minDist2 = d2;
                  bestRelSite = relSite;
                }
              }
            }
          }
          return (baseCell + bestRelSite) / max(scale, 1e-4);
        }

        vec3 evalPainterlyRamp(float t) {
          vec3 col = uRampColors[0];
          for (int i = 0; i < 5; i++) {
            float p0 = uRampPositions[i];
            float p1 = uRampPositions[i + 1];
            float segT = clamp((t - p0) / max(p1 - p0, 1e-5), 0.0, 1.0);
            col = mix(col, uRampColors[i + 1], segT);
          }
          return col;
        }
        `,
      )
      .replace(
        "#include <normal_fragment_maps>",
        /* glsl */ `
        #include <normal_fragment_maps>
        vec3 painterlyGeoViewNormal = normal;
        {
          vec3 normGen = clamp((vPainterlyLocalPos - uBBoxMin) / uBBoxSize, 0.0, 1.0);
          vec3 blGen = vec3(normGen.x, 1.0 - normGen.z, normGen.y);
          vec2 blObjXY = vec2(vPainterlyLocalPos.x, -vPainterlyLocalPos.z);
          vec2 warpedObjXY = blObjXY + uWaveWarp * vec2(
            sin(blObjXY.y * 2.6 + blObjXY.x * 1.3 + uWavePhase),
            cos(blObjXY.x * 2.4 - blObjXY.y * 1.5 - uWavePhase)
          );
          float gVal;
          if (uHasGaborMap > 0.5) {
            vec2 gUv = (warpedObjXY - uGaborDomainMin) / uGaborDomainSize;
            if (gUv.x >= 0.0 && gUv.x <= 1.0 && gUv.y >= 0.0 && gUv.y <= 1.0) {
              gVal = texture2D(uGaborMap, gUv).r;
            } else {
              gVal = evalGabor2D(warpedObjXY, uGaborScale, uGaborWaveVec);
            }
          } else {
            gVal = evalGabor2D(warpedObjXY, uGaborScale, uGaborWaveVec);
          }
          vec3 vorIn = blGen + (vec3(gVal) - uGaborOffsetSub) * uGaborOffsetScale;
          vec3 vorPos = evalVoronoi3DF1Pos(vorIn, uVoronoiScale, uVoronoiRandomness);
          vec3 centeredVor = (vorPos - vec3(0.93, 1.56, 0.66)) * 1.65 + vec3(0.35, 0.55, 0.50);
          vec3 vorWorldRaw = vec3(centeredVor.x, centeredVor.z, -centeredVor.y);
          vec3 vorWorld = length(vorWorldRaw) > 1e-4 ? normalize(vorWorldRaw) : vec3(0.0, 1.0, 0.0);
          vec3 vorView = normalize((viewMatrix * vec4(vorWorld, 0.0)).xyz);
          normal = normalize(mix(painterlyGeoViewNormal, vorView, uNormalBlend));
        }
        `,
      )
      .replace(
        "#include <opaque_fragment>",
        /* glsl */ `
        #include <opaque_fragment>
        {
          float rawLum = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
          float lightingFac = clamp((rawLum - 0.03) * 1.15, 0.0, 1.0);
          vec3 rampCol = evalPainterlyRamp(lightingFac);
          vec3 pViewDir = normalize(vViewPosition);
          float rimFactor = pow(
            clamp(1.0 - abs(dot(normalize(painterlyGeoViewNormal), pViewDir)), 0.0, 1.0),
            3.0
          );
          vec3 rimTint = min(rampCol * 1.25 + vec3(0.03), vec3(1.0));
          gl_FragColor.rgb = mix(rampCol, rimTint, rimFactor * uRimStrength);
        }
        `,
      );
  };

  return material;
};

const TONE_HSL_TEMP = { h: 0, s: 0, l: 0 };
const TONE_BASE_TEMP = new THREE.Color();

/**
 * Updates a painterly material's 6-stop color ramp from a single base hex color.
 * Restores the exact hand-tuned ramp stops when matching the default base color.
 */
export const updatePainterlyMaterialRamp = (
  material,
  baseHex,
  defaultRampStops,
) => {
  const rampColors = material?.userData?.painterlyRampColors;
  if (!rampColors || !baseHex) return;

  if (
    typeof baseHex === "string" &&
    defaultRampStops &&
    defaultRampStops[3]?.color?.toLowerCase() === baseHex.toLowerCase()
  ) {
    for (let i = 0; i < 6; i++) {
      rampColors[i].set(
        (defaultRampStops[i] ?? defaultRampStops[defaultRampStops.length - 1])
          .color,
      );
    }
    return;
  }

  TONE_BASE_TEMP.set(baseHex).getHSL(TONE_HSL_TEMP);
  const { h, s, l } = TONE_HSL_TEMP;
  const lightnessStops = [
    l * 0.48,
    l * 0.68,
    l * 0.85,
    l,
    THREE.MathUtils.lerp(l, 1, 0.22),
    THREE.MathUtils.lerp(l, 1, 0.4),
  ];

  for (let i = 0; i < 6; i++) {
    const satScale = i >= 4 ? 0.92 : 1;
    rampColors[i].setHSL(
      h,
      THREE.MathUtils.clamp(s * satScale, 0, 1),
      THREE.MathUtils.clamp(lightnessStops[i], 0.02, 0.96),
    );
  }
};

export const createFloorPencilMaterial = (pencilUniforms) => {
  const material = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    depthWrite: false,
    fog: false,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  material.customProgramCacheKey = () => "floor-pencil-shader-v7";
  material.onBeforeCompile = (shader) => {
    bindFloorPencilUniforms(shader, pencilUniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vPencilWorldPos;`,
      )
      .replace(
        "#include <project_vertex>",
        `vec4 pencilWorldPos = modelMatrix * vec4(transformed, 1.0);
        vPencilWorldPos = pencilWorldPos.xyz;
        #include <project_vertex>`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        ${FLOOR_PENCIL_FRAGMENT_PARS}`,
      )
      .replace(
        "#include <fog_fragment>",
        `float alpha = evalFloorPencilMask(vPencilWorldPos.xz);
        if (alpha <= 0.002) discard;
        vec3 pencilSrgb = linearToOutputTexel(vec4(uRibbonColor, 1.0)).rgb;
        gl_FragColor = vec4(pencilSrgb, alpha);
        #include <fog_fragment>`,
      );
  };
  return material;
};

/**
 * Creates a BackSide MeshBasicMaterial with smooth mitered extrusion and subtle
 * hand-drawn vertex wobble so the book's outline reads like an ink sketch.
 */
export const createSketchOutlineMaterial = ({
  color = OUTLINE_COLOR,
  thickness = COVER_OUTLINE_BASE,
  wobble = 0.75,
  worldScale = DEFAULT_WORLD_SCALE,
  side = THREE.BackSide,
} = {}) => {
  const uniforms = {
    uOutlineThickness: { value: thickness.clone() },
    uSketchWobble: { value: wobble },
    uWorldScale: { value: worldScale.clone() },
  };

  const material = new THREE.MeshBasicMaterial({
    color,
    side,
    toneMapped: false,
    fog: false,
  });

  material.userData.outlineUniforms = uniforms;
  material.customProgramCacheKey = () => "book-sketch-outline-v8";

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uOutlineThickness = uniforms.uOutlineThickness;
    shader.uniforms.uSketchWobble = uniforms.uSketchWobble;
    shader.uniforms.uWorldScale = uniforms.uWorldScale;

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        attribute vec3 outlineNormal;
        uniform vec3 uOutlineThickness;
        uniform float uSketchWobble;
        uniform vec3 uWorldScale;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vec3 sketchPos = position * uWorldScale;
        float w1 = sin(sketchPos.x * 26.0 + sketchPos.y * 19.0) * cos(sketchPos.y * 31.0 - sketchPos.z * 23.0);
        float w2 = sin(sketchPos.x * 61.0 - sketchPos.y * 47.0 + sketchPos.z * 37.0);
        float strokeMod = max(0.45, 1.0 + uSketchWobble * (0.35 * w1 + 0.2 * w2));
        transformed += outlineNormal * ((uOutlineThickness / uWorldScale) * strokeMod);`,
      );
  };

  return material;
};

export const updateSketchOutlineMaterial = (
  material,
  { color, baseThickness, thicknessScale, wobble },
) => {
  if (!material) return;
  material.color.set(color);
  const { uOutlineThickness, uSketchWobble } =
    material.userData.outlineUniforms;
  uOutlineThickness.value.copy(baseThickness).multiplyScalar(thicknessScale);
  uSketchWobble.value = wobble;
};

export const setPainterlyGaborMap = (
  material,
  texture,
  domainMin,
  domainSize,
) => {
  const uniforms = material?.userData?.painterlyGaborUniforms;
  if (!uniforms) return;
  uniforms.uGaborMap.value = texture;
  uniforms.uHasGaborMap.value = texture ? 1 : 0;
  if (domainMin) uniforms.uGaborDomainMin.value.copy(domainMin);
  if (domainSize) uniforms.uGaborDomainSize.value.copy(domainSize);
};

const renderFullscreenBakeQuad = (gl, width, height, type, fragmentShader, uniforms) => {
  const target = new THREE.WebGLRenderTarget(width, height, {
    type,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  });

  const bakeScene = new THREE.Scene();
  const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const quadMat = new THREE.ShaderMaterial({
    uniforms,
    depthTest: false,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader,
  });
  const quadMesh = new THREE.Mesh(quadGeo, quadMat);
  bakeScene.add(quadMesh);

  const prevTarget = gl.getRenderTarget();
  const prevAutoClear = gl.autoClear;
  gl.autoClear = true;
  gl.setRenderTarget(target);
  gl.clear();
  gl.render(bakeScene, bakeCam);
  gl.setRenderTarget(prevTarget);
  gl.autoClear = prevAutoClear;

  quadGeo.dispose();
  quadMat.dispose();
  return target;
};

/**
 * Bakes expensive procedural GPU fields once at startup into offscreen textures:
 * - Two 512x512 HalfFloatType Gabor scalar LUTs (purple vs colored furniture)
 *   so runtime shading replaces 72 Gabor impulses with a single bilinear lookup.
 * - One 1024x768 UnsignedByteType floor pencil SDF distance early-out map so ~90%
 *   of empty floor pixels skip all Bezier curve solvers and simplex noise.
 */
export const bakeSceneShaderMaps = (gl) => {
  if (!gl) return null;

  const canBakeHalfFloat =
    gl.capabilities.isWebGL2 &&
    Boolean(
      gl.extensions.has("EXT_color_buffer_float") ||
        gl.extensions.has("EXT_color_buffer_half_float"),
    );

  const targetsToDispose = [];
  let purpleGabor = null;
  let propGabor = null;

  if (canBakeHalfFloat) {
    const gaborRad = (128.0 * Math.PI) / 180.0;
    const makeGaborBakeConfig = (gaborScale, gaborFrequency, minVal, spanVal) => {
      const domainMin = new THREE.Vector2(minVal, minVal);
      const domainSize = new THREE.Vector2(spanVal, spanVal);
      const waveVec = new THREE.Vector2(
        Math.cos(gaborRad),
        Math.sin(gaborRad),
      ).multiplyScalar(Math.PI * 2 * gaborFrequency);
      const rt = renderFullscreenBakeQuad(
        gl,
        512,
        512,
        THREE.HalfFloatType,
        /* glsl */ `
          uniform float uGaborScale;
          uniform vec2 uGaborWaveVec;
          uniform vec2 uDomainMin;
          uniform vec2 uDomainSize;
          varying vec2 vUv;
          ${PAINTERLY_GABOR_GLSL}
          void main() {
            vec2 coord = uDomainMin + vUv * uDomainSize;
            float val = evalGabor2D(coord, uGaborScale, uGaborWaveVec);
            gl_FragColor = vec4(val, 0.0, 0.0, 1.0);
          }
        `,
        {
          uGaborScale: { value: gaborScale },
          uGaborWaveVec: { value: waveVec },
          uDomainMin: { value: domainMin },
          uDomainSize: { value: domainSize },
        },
      );
      targetsToDispose.push(rt);
      return { texture: rt.texture, domainMin, domainSize };
    };

    purpleGabor = makeGaborBakeConfig(1.65, 2.8, -1.02, 2.04);
    propGabor = makeGaborBakeConfig(2.6, 4.0, -0.65, 1.3);
  }

  const pencilDistRt = renderFullscreenBakeQuad(
    gl,
    1024,
    768,
    THREE.UnsignedByteType,
    /* glsl */ `
      uniform vec2 uPencilMapMin;
      uniform vec2 uPencilMapSize;
      varying vec2 vUv;
      ${FLOOR_PENCIL_CURVES_GLSL}
      ${FLOOR_PENCIL_SHAPE_DEFS_GLSL}
      void main() {
        vec2 p = uPencilMapMin + vUv * uPencilMapSize;
        float d = min(sdCurve1(p), min(sdCurve1ExtA(p, 1.0), sdCurve1ExtB(p, 1.0)));
        d = min(d, min(sdCurve2(p), min(sdCurve2ExtA(p, 1.0), sdCurve2ExtB(p, 1.0))));
        d = min(d, min(sdCurve3(p), min(sdCurve3ExtA(p, 1.0), sdCurve3ExtB(p, 1.0))));
        d = min(d, min(sdCurve4(p), min(sdCurve4ExtA(p, 1.0), sdCurve4ExtB(p, 1.0))));
        d = min(d, min(sdCurve5(p), min(sdCurve5ExtA(p, 1.0), sdCurve5ExtB(p, 1.0))));
        d = min(d, min(sdCurve6(p), min(sdCurve6ExtA(p, 1.0), sdCurve6ExtB(p, 1.0))));
        d = min(d, min(sdCurve7(p), min(sdCurve7ExtA(p, 1.0), sdCurve7ExtB(p, 1.0))));
        d = min(d, sdCurve8(p, 1.0));
        d = min(d, sdCurve9(p, 1.0));
        d = min(d, sdCurve10(p, 1.0));
        d = min(d, sdCurve11(p, 1.0));
        d = min(d, sdCurve12(p, 1.0));
        d = min(d, sdCurve13(p, 1.0));
        gl_FragColor = vec4(clamp(d / ${PENCIL_DIST_ENCODE_SCALE.toFixed(4)}, 0.0, 1.0), 0.0, 0.0, 1.0);
      }
    `,
    {
      uPencilMapMin: { value: PENCIL_MAP_MIN },
      uPencilMapSize: { value: PENCIL_MAP_SIZE },
    },
  );
  targetsToDispose.push(pencilDistRt);

  return {
    purpleGabor,
    propGabor,
    floorPencilDistMap: pencilDistRt.texture,
    dispose: () => {
      for (const rt of targetsToDispose) {
        rt.dispose();
      }
    },
  };
};

export const updateMaterialColor = (material, color) => {
  if (!material?.color || !color) return;
  material.color.set(color);
};
