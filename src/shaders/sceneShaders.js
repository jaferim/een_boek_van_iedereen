import * as THREE from "three";
import {
  BOOK_TABLE_SCALE,
  COVER_OUTLINE_BASE,
  DEFAULT_PENCIL_COLOR,
  DEFAULT_WORLD_SCALE,
  FLOOR_PENCIL_CENTER_XZ,
  OUTLINE_COLOR,
  PAGE_WIDTH,
} from "../utils/sceneConstants";

export const FLOOR_SHADER_Y = 0.0075;
const PATTERN_WORLD_HEIGHT = 2.6;

// Matches the book page texture scale (~0.25 world units per Paper001 tile)
const PAPER_CUTOUT_UV_SCALE = 1 / (PAGE_WIDTH * BOOK_TABLE_SCALE);
const PAPER_CUTOUT_NORMAL_SCALE = 1.4;

const DEFAULT_OBJ_ORIGIN = new THREE.Vector3();
const DEFAULT_OBJ_ROT = new THREE.Matrix3();

export const createFloorPencilUniforms = () => ({
  uPencilCenterXZ: { value: FLOOR_PENCIL_CENTER_XZ },
  uRibbonColor: { value: new THREE.Color(DEFAULT_PENCIL_COLOR) },
  uPatternWorldHeight: { value: PATTERN_WORLD_HEIGHT },
  uClearRadius: { value: 1.98 },
  uRibbonScale: { value: 1.0 },
  uRibbonWidth: { value: 0.0011 },
  uRibbonOpacity: { value: 1 },
  uDrawProgress: { value: 0 },
});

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

const FLOOR_PENCIL_FRAGMENT_PARS = /* glsl */ `
uniform vec2 uPencilCenterXZ;
uniform vec3 uRibbonColor;
uniform float uPatternWorldHeight;
uniform float uClearRadius;
uniform float uRibbonScale;
uniform float uRibbonWidth;
uniform float uRibbonOpacity;
uniform float uDrawProgress;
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

  // Subtle hand-drawn paper tremor across all strokes
  vec2 qp = p
    + 0.0032 * vec2(snoise2D(p * 8.0), snoise2D(p * 8.0 + vec2(13.7, 5.1)))
    + 0.0008 * vec2(snoise2D(p * 34.0 + vec2(4.2, 9.8)), snoise2D(p * 34.0 + vec2(19.3, 2.7)));

  float pxSize = clamp(length(vec2(length(dpdx), length(dpdy))) * 0.85, 0.0006, 0.028);
  float strokeWidth = uRibbonWidth / max(pow(scaleDiv, 0.8), 0.2);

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
};

export const createSceneSurfaceMaterial = (
  side,
  paperTextures,
  color = "#ffffff",
  objOrigin = DEFAULT_OBJ_ORIGIN,
  objRot = DEFAULT_OBJ_ROT,
) => {
  const material = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.9,
    metalness: 0,
    side,
    fog: true,
  });

  const invObjRot = objRot.clone().transpose();

  material.customProgramCacheKey = () => "paper-cutout-triplanar-v3";
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uPaperMap = { value: paperTextures.map };
    shader.uniforms.uPaperNormalMap = { value: paperTextures.normalMap };
    shader.uniforms.uPaperRoughnessMap = { value: paperTextures.roughnessMap };
    shader.uniforms.uPaperUvScale = { value: PAPER_CUTOUT_UV_SCALE };
    shader.uniforms.uPaperNormalScale = { value: PAPER_CUTOUT_NORMAL_SCALE };
    shader.uniforms.uPaperObjOrigin = { value: objOrigin };
    shader.uniforms.uPaperObjRot = { value: objRot };
    shader.uniforms.uPaperInvObjRot = { value: invObjRot };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        uniform vec3 uPaperObjOrigin;
        uniform mat3 uPaperInvObjRot;
        varying vec3 vPaperObjPos;
        `,
      )
      .replace(
        "#include <project_vertex>",
        /* glsl */ `
        #include <project_vertex>
        vec4 paperWorldPos = modelMatrix * vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          paperWorldPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
        #endif
        vPaperObjPos = uPaperInvObjRot * (paperWorldPos.xyz - uPaperObjOrigin);
        `,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        uniform sampler2D uPaperMap;
        uniform sampler2D uPaperNormalMap;
        uniform sampler2D uPaperRoughnessMap;
        uniform float uPaperUvScale;
        uniform float uPaperNormalScale;
        uniform mat3 uPaperObjRot;
        uniform mat3 uPaperInvObjRot;
        varying vec3 vPaperObjPos;
        `,
      )
      .replace(
        "#include <normal_fragment_maps>",
        /* glsl */ `
        #include <normal_fragment_maps>
        {
          vec3 paperWorldN = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
          vec3 paperObjN = normalize(uPaperInvObjRot * paperWorldN);

          // Suppress grazing triplanar projections so angled/curved faces do not smear
          vec3 rawW = max(abs(paperObjN) - 0.35, 0.0);
          vec3 blendW = rawW * rawW * rawW;
          float sumW = dot(blendW, vec3(1.0));
          if (sumW < 1e-5) {
            blendW = pow(max(abs(paperObjN), vec3(1e-5)), vec3(8.0));
            sumW = max(dot(blendW, vec3(1.0)), 1e-5);
          }
          blendW /= sumW;

          vec2 uvX = vPaperObjPos.zy * uPaperUvScale;
          vec2 uvY = vPaperObjPos.xz * uPaperUvScale;
          vec2 uvZ = vPaperObjPos.xy * uPaperUvScale;

          vec3 axisSign = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), paperObjN));
          vec3 objPerturbed;

          // Fast path for flat axial faces (floor carpet, table top, cube faces): 3 fetches instead of 9
          if (blendW.y > 0.995) {
            diffuseColor.rgb *= texture2D(uPaperMap, uvY).rgb;
            roughnessFactor *= texture2D(uPaperRoughnessMap, uvY).g;
            vec3 tnY = texture2D(uPaperNormalMap, uvY).xyz * 2.0 - 1.0;
            tnY.xy *= uPaperNormalScale;
            objPerturbed = normalize(vec3(tnY.xy * vec2(axisSign.y, 1.0) + paperObjN.xz, paperObjN.y).xzy);
          } else if (blendW.x > 0.995) {
            diffuseColor.rgb *= texture2D(uPaperMap, uvX).rgb;
            roughnessFactor *= texture2D(uPaperRoughnessMap, uvX).g;
            vec3 tnX = texture2D(uPaperNormalMap, uvX).xyz * 2.0 - 1.0;
            tnX.xy *= uPaperNormalScale;
            objPerturbed = normalize(vec3(tnX.xy * vec2(axisSign.x, 1.0) + paperObjN.zy, paperObjN.x).zyx);
          } else if (blendW.z > 0.995) {
            diffuseColor.rgb *= texture2D(uPaperMap, uvZ).rgb;
            roughnessFactor *= texture2D(uPaperRoughnessMap, uvZ).g;
            vec3 tnZ = texture2D(uPaperNormalMap, uvZ).xyz * 2.0 - 1.0;
            tnZ.xy *= uPaperNormalScale;
            objPerturbed = normalize(vec3(tnZ.xy * vec2(axisSign.z, 1.0) + paperObjN.xy, paperObjN.z).xyz);
          } else {
            vec3 paperColX = texture2D(uPaperMap, uvX).rgb;
            vec3 paperColY = texture2D(uPaperMap, uvY).rgb;
            vec3 paperColZ = texture2D(uPaperMap, uvZ).rgb;
            diffuseColor.rgb *= paperColX * blendW.x + paperColY * blendW.y + paperColZ * blendW.z;

            float paperRoughX = texture2D(uPaperRoughnessMap, uvX).g;
            float paperRoughY = texture2D(uPaperRoughnessMap, uvY).g;
            float paperRoughZ = texture2D(uPaperRoughnessMap, uvZ).g;
            roughnessFactor *= paperRoughX * blendW.x + paperRoughY * blendW.y + paperRoughZ * blendW.z;

            vec3 tnX = texture2D(uPaperNormalMap, uvX).xyz * 2.0 - 1.0;
            vec3 tnY = texture2D(uPaperNormalMap, uvY).xyz * 2.0 - 1.0;
            vec3 tnZ = texture2D(uPaperNormalMap, uvZ).xyz * 2.0 - 1.0;
            tnX.xy *= uPaperNormalScale;
            tnY.xy *= uPaperNormalScale;
            tnZ.xy *= uPaperNormalScale;

            vec3 nX = vec3(tnX.xy * vec2(axisSign.x, 1.0) + paperObjN.zy, paperObjN.x);
            vec3 nY = vec3(tnY.xy * vec2(axisSign.y, 1.0) + paperObjN.xz, paperObjN.y);
            vec3 nZ = vec3(tnZ.xy * vec2(axisSign.z, 1.0) + paperObjN.xy, paperObjN.z);
            objPerturbed = normalize(
              nX.zyx * blendW.x +
              nY.xzy * blendW.y +
              nZ.xyz * blendW.z
            );
          }
          vec3 worldPerturbed = normalize(uPaperObjRot * objPerturbed);
          normal = normalize((viewMatrix * vec4(worldPerturbed, 0.0)).xyz);
        }
        `,
      );
  };

  return material;
};

export const updateSceneSurfaceColors = (surfaceEntries, objectColors) => {
  for (const entry of surfaceEntries) {
    entry.material.color.set(objectColors[entry.objectName] ?? "#ffffff");
  }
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

/**
 * Recreates the Blender Painterly shader pipeline in Three.js/WebGL:
 * Texture Coordinate (Generated + Object) -> 2D Gabor -> Vector Subtract/Scale/Add
 * -> 3D Voronoi F1 Position -> Principled BSDF Normal -> Shader to RGB -> 6-stop Color Ramp
 * -> Painterly Fresnel Rim.
 */
export const createPainterlySceneMaterial = ({
  side = THREE.DoubleSide,
  bboxMin = DEFAULT_BBOX_MIN,
  bboxSize = DEFAULT_BBOX_SIZE,
  rampStops = PURPLE_PAINTERLY_RAMP,
  normalBlend = 0.78,
  rimStrength = 0.05,
} = {}) => {
  const material = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    roughness: 0.85,
    metalness: 0,
    envMapIntensity: 0,
    side,
    fog: true,
  });

  const rampColors = Array.from({ length: 6 }, (_, i) =>
    new THREE.Color((rampStops[i] ?? rampStops[rampStops.length - 1]).color),
  );
  const rampPositions = Array.from(
    { length: 6 },
    (_, i) => (rampStops[i] ?? rampStops[rampStops.length - 1]).pos,
  );

  material.customProgramCacheKey = () => "painterly-voronoi-gabor-v7";
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uBBoxMin = { value: bboxMin.clone() };
    shader.uniforms.uBBoxSize = {
      value: new THREE.Vector3(
        Math.max(bboxSize.x, 1e-4),
        Math.max(bboxSize.y, 1e-4),
        Math.max(bboxSize.z, 1e-4),
      ),
    };
    shader.uniforms.uGaborScale = { value: 2.6 };
    shader.uniforms.uGaborFrequency = { value: 4.0 };
    shader.uniforms.uGaborOrientation = { value: (128.0 * Math.PI) / 180.0 };
    shader.uniforms.uGaborOffsetSub = {
      value: new THREE.Vector3(0.02, -0.68, 0.32),
    };
    shader.uniforms.uGaborOffsetScale = { value: 0.9 };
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
        uniform float uGaborFrequency;
        uniform float uGaborOrientation;
        uniform vec3 uGaborOffsetSub;
        uniform float uGaborOffsetScale;
        uniform float uVoronoiScale;
        uniform float uVoronoiRandomness;
        uniform float uNormalBlend;
        uniform float uRimStrength;
        uniform vec3 uRampColors[6];
        uniform float uRampPositions[6];
        varying vec3 vPainterlyLocalPos;

        vec3 painterlyHash33(vec3 p) {
          vec3 q = vec3(
            dot(p, vec3(127.1, 311.7, 74.7)),
            dot(p, vec3(269.5, 183.3, 246.1)),
            dot(p, vec3(113.5, 271.9, 124.6))
          );
          return fract(sin(q) * 43758.5453123);
        }

        float evalGabor2D(vec2 coord, float scale, float frequency, float orientationRad) {
          vec2 p = coord * scale;
          vec2 ip = floor(p);
          vec2 fp = p - ip;
          vec2 dir = vec2(cos(orientationRad), sin(orientationRad));
          float sum = 0.0;
          for (int dy = -1; dy <= 1; dy++) {
            for (int dx = -1; dx <= 1; dx++) {
              vec2 neighbor = vec2(float(dx), float(dy));
              for (int k = 0; k < 8; k++) {
                vec3 rnd = painterlyHash33(vec3(ip + neighbor, float(k) * 19.31 + 3.7));
                vec2 d = (neighbor + rnd.xy) - fp;
                float r2 = dot(d, d);
                if (r2 < 1.0) {
                  float gauss = exp(-3.14159265 * r2);
                  float wave = cos(6.2831853 * frequency * dot(d, dir) + rnd.z * 6.2831853);
                  sum += gauss * wave;
                }
              }
            }
          }
          return 0.5 + sum * 0.117851;
        }

        vec3 evalVoronoi3DF1Pos(vec3 coord, float scale, float randomness) {
          vec3 w = coord * scale;
          vec3 baseCell = floor(w);
          float minDist2 = 1e6;
          vec3 bestSite = baseCell;
          for (int dz = -1; dz <= 1; dz++) {
            for (int dy = -1; dy <= 1; dy++) {
              for (int dx = -1; dx <= 1; dx++) {
                vec3 cell = baseCell + vec3(float(dx), float(dy), float(dz));
                vec3 site = cell + painterlyHash33(cell) * randomness;
                vec3 diff = site - w;
                float d2 = dot(diff, diff);
                if (d2 < minDist2) {
                  minDist2 = d2;
                  bestSite = site;
                }
              }
            }
          }
          return bestSite / max(scale, 1e-4);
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
          float gVal = evalGabor2D(blObjXY, uGaborScale, uGaborFrequency, uGaborOrientation);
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

export const createFloorPencilMaterial = (pencilUniforms) => {
  const material = new THREE.MeshBasicMaterial({
    color: "#ffffff",
    transparent: true,
    depthWrite: false,
    fog: true,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  material.customProgramCacheKey = () => "floor-pencil-shader-v6";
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
    fog: true,
  });

  material.userData.outlineUniforms = uniforms;
  material.customProgramCacheKey = () => "book-sketch-outline-v7";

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

const ATMOSPHERE_NOISE_GLSL = /* glsl */ `
float atmHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float atmNoise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = atmHash21(i);
  float b = atmHash21(i + vec2(1.0, 0.0));
  float c = atmHash21(i + vec2(0.0, 1.0));
  float d = atmHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
`;

/**
 * Volumetric additive spotlight beam shader with soft silhouette Fresnel fade,
 * axial falloff, wispy spatial mist, and close-up camera fade so the beam stays
 * unobtrusive when zoomed in on the book.
 */
export const createVolumetricSpotMaterial = ({
  color = "#ffebd2",
  opacity = 0.14,
  height = 3.5,
  targetPos = DEFAULT_OBJ_ORIGIN,
} = {}) =>
  new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
      uIntensity: { value: 1 },
      uHeight: { value: height },
      uTargetPos: { value: targetPos.clone() },
    },
    vertexShader: /* glsl */ `
      uniform float uHeight;
      varying float vNormY;
      varying vec3 vWorldPos;
      varying vec3 vViewNormal;
      varying vec3 vViewPos;

      void main() {
        vNormY = clamp((position.y + uHeight * 0.5) / max(uHeight, 1e-4), 0.0, 1.0);
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vViewNormal = normalize(normalMatrix * normal);
        vec4 mvPos = viewMatrix * worldPos;
        vViewPos = -mvPos.xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uIntensity;
      uniform vec3 uTargetPos;
      varying float vNormY;
      varying vec3 vWorldPos;
      varying vec3 vViewNormal;
      varying vec3 vViewPos;
      ${ATMOSPHERE_NOISE_GLSL}

      void main() {
        float facing = abs(dot(normalize(vViewNormal), normalize(vViewPos)));
        float silhouetteFade = pow(facing, 0.75);
        float topFade = smoothstep(1.0, 0.72, vNormY);
        float bottomFade = smoothstep(0.0, 0.08, vNormY);
        float axialWeight = mix(0.65, 1.15, vNormY);
        float closeFade = smoothstep(0.65, 1.65, distance(cameraPosition, uTargetPos));
        float mist = 0.8 + 0.2 * atmNoise2D(vWorldPos.xz * 2.2 + vec2(vWorldPos.y * 0.65, -vWorldPos.y * 0.45));
        float alpha = clamp(
          uOpacity * uIntensity * silhouetteFade * topFade * bottomFade * axialWeight * closeFade * mist,
          0.0,
          0.55
        );
        if (alpha <= 0.002) discard;
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `,
  });

/**
 * Radial atmospheric edge fog material that keeps the central table clear while
 * softly enveloping the perimeter of the room in moody mist blending into the background.
 */
export const createEdgeFogMaterial = ({
  fogColor = "#130f18",
  tintColor = "#241b30",
  centerXZ = FLOOR_PENCIL_CENTER_XZ,
  targetPos = DEFAULT_OBJ_ORIGIN,
  innerRadius = 1.15,
  outerRadius = 3.6,
  maxOpacity = 0.72,
  seed = 0,
} = {}) =>
  new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      uFogColor: { value: new THREE.Color(fogColor) },
      uTintColor: { value: new THREE.Color(tintColor) },
      uCenterXZ: { value: centerXZ.clone() },
      uTargetPos: { value: targetPos.clone() },
      uInnerRadius: { value: innerRadius },
      uOuterRadius: { value: outerRadius },
      uMaxOpacity: { value: maxOpacity },
      uSeed: { value: seed },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uFogColor;
      uniform vec3 uTintColor;
      uniform vec2 uCenterXZ;
      uniform vec3 uTargetPos;
      uniform float uInnerRadius;
      uniform float uOuterRadius;
      uniform float uMaxOpacity;
      uniform float uSeed;
      varying vec3 vWorldPos;
      ${ATMOSPHERE_NOISE_GLSL}

      void main() {
        float dist = length(vWorldPos.xz - uCenterXZ);
        float n1 = atmNoise2D(vWorldPos.xz * 0.65 + vec2(uSeed * 3.1, uSeed * 1.7));
        float n2 = atmNoise2D(vWorldPos.xz * 1.45 - vec2(uSeed * 2.3, uSeed * 4.1));
        float mist = n1 * 0.65 + n2 * 0.35;
        float fogMask = smoothstep(uInnerRadius, uOuterRadius, dist + (mist - 0.5) * 0.65);
        float closeFade = smoothstep(0.7, 1.6, distance(cameraPosition, uTargetPos));
        float alpha = clamp(fogMask * (0.72 + 0.28 * mist) * uMaxOpacity * closeFade, 0.0, 0.92);
        if (alpha <= 0.002) discard;
        vec3 col = mix(uTintColor, uFogColor, smoothstep(0.15, 0.85, fogMask));
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

export const updateVolumetricSpotMaterial = (material, intensityScale) => {
  if (!material?.uniforms?.uIntensity) return;
  material.uniforms.uIntensity.value = intensityScale;
};

export const updateEdgeFogMaterial = (
  material,
  { fogColor, tintColor, innerRadius, outerRadius, maxOpacity },
) => {
  if (!material?.uniforms) return;
  if (fogColor != null) material.uniforms.uFogColor.value.set(fogColor);
  if (tintColor != null) material.uniforms.uTintColor.value.set(tintColor);
  if (typeof innerRadius === "number") {
    material.uniforms.uInnerRadius.value = innerRadius;
  }
  if (typeof outerRadius === "number") {
    material.uniforms.uOuterRadius.value = outerRadius;
  }
  if (typeof maxOpacity === "number") {
    material.uniforms.uMaxOpacity.value = maxOpacity;
  }
};
