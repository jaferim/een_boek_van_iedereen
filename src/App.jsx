import {
  Environment,
  Html,
  OrbitControls,
  useGLTF,
  useTexture,
} from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import GUI from "lil-gui";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { BookSpreadHtml } from "./Components/BookSpreadHtml";
import { CalibrationOverlay } from "./Components/CalibrationOverlay";
import { CameraPreviewHud } from "./Components/CameraPreviewHud";
import { useCrowdWebcam } from "./hooks/useCrowdWebcam";
import useStoryStore from "./store/useStoryStore";

const TOTAL_PAGES = 48;
const COVER_DEPTH = 0.04;
const PAGE_DEPTH = 0.002;
const PAGE_WIDTH = 1;
const PAGE_HEIGHT = 1.42;
const SPINE_WIDTH = 0.1;
const HINGE_RADIUS = 0.012;
const COVER_BEVEL = 0.006;
const COVER_OVERHANG = 0.02;
const COVER_TOTAL_WIDTH = PAGE_WIDTH * 2 + SPINE_WIDTH + COVER_OVERHANG * 2;

const PAPER_TEXTURE_PATHS = {
  map: "/textures/Paper001_4K-JPG/Paper001_4K_Color.jpg",
  normalMap: "/textures/Paper001_4K-JPG/Paper001_4K_NormalGL.jpg",
  roughnessMap: "/textures/Paper001_4K-JPG/Paper001_4K_Roughness.jpg",
};

// Leather026_1K-JPG_Color.jpg is near-black, so we omit `map` and tint with a light cover color
// while keeping the leather grain from normalMap + roughnessMap.
const COVER_TEXTURE_PATHS = {
  normalMap: "/textures/Leather026_1K-JPG/Leather026_1K-JPG_NormalGL.jpg",
  roughnessMap: "/textures/Leather026_1K-JPG/Leather026_1K-JPG_Roughness.jpg",
};

const PAGE_COLOR = "#FAF6F0";
const COVER_COLOR = PAGE_COLOR;
const OUTLINE_COLOR = "#1d1d1d";
const PAPER_SHEET_COLOR = PAGE_COLOR;
const DEFAULT_PENCIL_COLOR = "#343434";
const SHOW_CARPET = true;
const CARPET_SCALE = 1.5;

// Per-object colors for meshes in public/book_scene.glb (excluding the book)
const TABLE_COLOR = "#E7D6BD"; // Circle
const FLOOR_COLOR = PAGE_COLOR; // Circle.001
const CUBE_RIGHT_COLOR = "#E64C4C"; // Cube
const CUBE_LEFT_COLOR = "#379E62"; // Cube.001
const CUBE_FRONT_COLOR = "#4772E4"; // Cube.003
const PLANT_COLOR = "#379E62"; // geometry_0 (leaves)
const PLANT_POT_COLOR = PAGE_COLOR; // geometry_0 (pot)
const ZZ_PLANT_COLOR = "#379E62"; // ZZPlant (leaves)
const ZZ_PLANT_POT_COLOR = "#E7D6BD"; // ZZPlant (pot)

const SCENE_OBJECT_COLORS = {
  Circle: TABLE_COLOR,
  "Circle.001": FLOOR_COLOR,
  Cube: CUBE_RIGHT_COLOR,
  "Cube.001": CUBE_LEFT_COLOR,
  "Cube.003": CUBE_FRONT_COLOR,
  geometry_0: PLANT_COLOR,
  geometry_0_pot: PLANT_POT_COLOR,
  ZZPlant: ZZ_PLANT_COLOR,
  ZZPlant_pot: ZZ_PLANT_POT_COLOR,
};
const BOOK_TABLE_SCALE = 0.25;
const TABLE_CENTER_XZ = [-0.1944, -0.2101];
const TABLE_TOP_Y = 0.3849;
const SPOT_CENTER_XZ = new THREE.Vector2(
  TABLE_CENTER_XZ[0],
  TABLE_CENTER_XZ[1],
);
const COVER_OUTLINE_BASE = new THREE.Vector3(0.008, 0.008, 0.004);
const PAGE_OUTLINE_BASE = new THREE.Vector3(0.006, 0.006, 0.0004);
const SCENE_OUTLINE_BASE = new THREE.Vector3(0.006, 0.006, 0.006);
const BOOK_POSITION = [
  TABLE_CENTER_XZ[0],
  TABLE_TOP_Y + (COVER_DEPTH + COVER_OUTLINE_BASE.z) * BOOK_TABLE_SCALE,
  TABLE_CENTER_XZ[1],
];
const DEFAULT_WORLD_SCALE = new THREE.Vector3(1, 1, 1);
const PAGE_BONE1_POS = 0.25 * PAGE_WIDTH;
const PAGE_BONE2_POS = 0.65 * PAGE_WIDTH;

const MAX_TEXTURE_ANISOTROPY = 8;

/**
 * Computes mitered per-vertex normals across split mesh faces so an inverted hull
 * expands seamlessly at sharp corners/bevels without over-inflating smooth curves.
 */
const addMiteredOutlineNormals = (geo) => {
  if (geo.attributes.outlineNormal) return;

  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const groups = new Map();

  for (let i = 0; i < pos.count; i++) {
    const key = `${Math.round(pos.getX(i) * 10000)}_${Math.round(pos.getY(i) * 10000)}_${Math.round(pos.getZ(i) * 10000)}`;
    let group = groups.get(key);
    if (!group) {
      group = { indices: [], uniqueNormals: [] };
      groups.set(key, group);
    }
    group.indices.push(i);

    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    let isDuplicate = false;
    for (let u = 0; u < group.uniqueNormals.length; u += 3) {
      if (
        group.uniqueNormals[u] * nx +
          group.uniqueNormals[u + 1] * ny +
          group.uniqueNormals[u + 2] * nz >
        0.995
      ) {
        isDuplicate = true;
        break;
      }
    }
    if (!isDuplicate) {
      group.uniqueNormals.push(nx, ny, nz);
    }
  }

  const outlineNormals = new Float32Array(pos.count * 3);

  groups.forEach(({ indices, uniqueNormals }) => {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    const uniqueCount = uniqueNormals.length / 3;
    for (let u = 0; u < uniqueNormals.length; u += 3) {
      sx += uniqueNormals[u];
      sy += uniqueNormals[u + 1];
      sz += uniqueNormals[u + 2];
    }

    const len = Math.hypot(sx, sy, sz);
    if (len > 1e-5) {
      const miterScale = Math.min(2.0, uniqueCount / len);
      const factor = miterScale / len;
      sx *= factor;
      sy *= factor;
      sz *= factor;
    }

    for (let k = 0; k < indices.length; k++) {
      const idx = indices[k] * 3;
      outlineNormals[idx] = sx;
      outlineNormals[idx + 1] = sy;
      outlineNormals[idx + 2] = sz;
    }
  });

  geo.setAttribute(
    "outlineNormal",
    new THREE.BufferAttribute(outlineNormals, 3),
  );
};

/**
 * Builds a perimeter ribbon geometry for zero-thickness flat meshes (such as the
 * floor carpet disk) so the existing sketch outline shader can expand outward cleanly.
 */
const createFlatBoundaryOutlineGeometry = (geo) => {
  const pos = geo.attributes.position;
  const index = geo.index;
  const triCount = index ? index.count / 3 : pos.count / 3;
  if (triCount < 1) return null;

  const getIdx = (k) => (index ? index.getX(k) : k);
  const edgeMap = new Map();
  const faceNormal = new THREE.Vector3();
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const triNorm = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const i0 = getIdx(t * 3);
    const i1 = getIdx(t * 3 + 1);
    const i2 = getIdx(t * 3 + 2);
    vA.fromBufferAttribute(pos, i0);
    vB.fromBufferAttribute(pos, i1);
    vC.fromBufferAttribute(pos, i2);
    ab.subVectors(vB, vA);
    ac.subVectors(vC, vA);
    triNorm.crossVectors(ab, ac);
    faceNormal.add(triNorm);

    const triVerts = [
      [i0, i1, i2],
      [i1, i2, i0],
      [i2, i0, i1],
    ];
    for (const [a, b, opp] of triVerts) {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const key = `${lo}_${hi}`;
      let rec = edgeMap.get(key);
      if (!rec) {
        rec = { a, b, opp, count: 0 };
        edgeMap.set(key, rec);
      }
      rec.count += 1;
    }
  }

  if (faceNormal.lengthSq() < 1e-10) return null;
  faceNormal.normalize();

  const boundaryEdges = [];
  const vertNormalSum = new Map();
  const edgeDir = new THREE.Vector3();
  const outward = new THREE.Vector3();
  const toOpp = new THREE.Vector3();

  edgeMap.forEach((rec) => {
    if (rec.count !== 1) return;
    vA.fromBufferAttribute(pos, rec.a);
    vB.fromBufferAttribute(pos, rec.b);
    vC.fromBufferAttribute(pos, rec.opp);
    edgeDir.subVectors(vB, vA);
    outward.crossVectors(edgeDir, faceNormal);
    if (outward.lengthSq() < 1e-10) return;
    outward.normalize();
    toOpp.subVectors(vC, vA);
    if (outward.dot(toOpp) > 0) {
      outward.negate();
    }

    boundaryEdges.push({ a: rec.a, b: rec.b });
    for (const vi of [rec.a, rec.b]) {
      let acc = vertNormalSum.get(vi);
      if (!acc) {
        acc = { sum: new THREE.Vector3(), count: 0 };
        vertNormalSum.set(vi, acc);
      }
      acc.sum.add(outward);
      acc.count += 1;
    }
  });

  if (boundaryEdges.length === 0) return null;

  const vertMiter = new Map();
  vertNormalSum.forEach(({ sum, count }, vi) => {
    const len = sum.length();
    if (len > 1e-5) {
      const miterScale = Math.min(2.0, count / len);
      sum.multiplyScalar(miterScale / len);
    }
    vertMiter.set(vi, sum);
  });

  const positions = new Float32Array(boundaryEdges.length * 4 * 3);
  const outlineNormals = new Float32Array(boundaryEdges.length * 4 * 3);
  const indices = [];

  for (let e = 0; e < boundaryEdges.length; e++) {
    const { a, b } = boundaryEdges[e];
    vA.fromBufferAttribute(pos, a);
    vB.fromBufferAttribute(pos, b);
    const nA = vertMiter.get(a);
    const nB = vertMiter.get(b);
    const base = e * 4;

    positions.set([vA.x, vA.y, vA.z], (base + 0) * 3);
    positions.set([vB.x, vB.y, vB.z], (base + 1) * 3);
    positions.set([vA.x, vA.y, vA.z], (base + 2) * 3);
    positions.set([vB.x, vB.y, vB.z], (base + 3) * 3);

    outlineNormals.set([0, 0, 0], (base + 0) * 3);
    outlineNormals.set([0, 0, 0], (base + 1) * 3);
    outlineNormals.set([nA.x, nA.y, nA.z], (base + 2) * 3);
    outlineNormals.set([nB.x, nB.y, nB.z], (base + 3) * 3);

    indices.push(base, base + 2, base + 3, base, base + 3, base + 1);
  }

  const outlineGeo = new THREE.BufferGeometry();
  outlineGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  outlineGeo.setAttribute(
    "outlineNormal",
    new THREE.BufferAttribute(outlineNormals, 3),
  );
  outlineGeo.setIndex(indices);
  return outlineGeo;
};

/**
 * Builds the shared skinned geometry for all inner pages (pivot at x = 0 spine edge).
 */
const createSharedPageGeometry = (depth = PAGE_DEPTH) => {
  const geo = new THREE.BoxGeometry(PAGE_WIDTH, PAGE_HEIGHT, depth, 16, 4, 1);
  geo.translate(PAGE_WIDTH / 2, 0, 0);
  addMiteredOutlineNormals(geo);

  const pos = geo.attributes.position;
  const skinIndices = [];
  const skinWeights = [];

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);

    if (x <= PAGE_BONE1_POS) {
      const t = Math.max(0, x / PAGE_BONE1_POS);
      skinIndices.push(0, 1, 0, 0);
      skinWeights.push(1 - t, t, 0, 0);
    } else if (x <= PAGE_BONE2_POS) {
      const t = (x - PAGE_BONE1_POS) / (PAGE_BONE2_POS - PAGE_BONE1_POS);
      skinIndices.push(1, 2, 0, 0);
      skinWeights.push(1 - t, t, 0, 0);
    } else {
      skinIndices.push(2, 0, 0, 0);
      skinWeights.push(1, 0, 0, 0);
    }
  }

  geo.setAttribute(
    "skinIndex",
    new THREE.Uint16BufferAttribute(skinIndices, 4),
  );
  geo.setAttribute(
    "skinWeight",
    new THREE.Float32BufferAttribute(skinWeights, 4),
  );

  return geo;
};

const FLOOR_SHADER_Y = 0.0075;
const PATTERN_WORLD_HEIGHT = 2.6;

const createWavyFogUniforms = () => ({
  uFogCenterXZ: { value: SPOT_CENTER_XZ },
  uRibbonColor: { value: new THREE.Color(DEFAULT_PENCIL_COLOR) },
  uPatternWorldHeight: { value: PATTERN_WORLD_HEIGHT },
  uClearRadius: { value: 1.98 },
  uRibbonScale: { value: 1.0 },
  uRibbonWidth: { value: 0.0011 },
  uRibbonOpacity: { value: 1 },
});

const updateWavyFogUniforms = (
  fogUniforms,
  { clearRadius, ribbonScale, ribbonWidth, ribbonOpacity, ribbonColor },
) => {
  if (!fogUniforms) return;
  fogUniforms.uClearRadius.value = clearRadius;
  fogUniforms.uRibbonScale.value = ribbonScale;
  fogUniforms.uRibbonWidth.value = ribbonWidth;
  fogUniforms.uRibbonOpacity.value = ribbonOpacity;
  fogUniforms.uRibbonColor.value.set(ribbonColor);
};

const WAVY_FOG_FRAGMENT_PARS = /* glsl */ `
uniform vec2 uFogCenterXZ;
uniform vec3 uRibbonColor;
uniform float uPatternWorldHeight;
uniform float uClearRadius;
uniform float uRibbonScale;
uniform float uRibbonWidth;
uniform float uRibbonOpacity;
varying vec3 vWavyWorldPos;

vec3 permute_fog(vec3 x) {
  return mod(((x * 34.0) + 1.0) * x, 289.0);
}

// 2D Simplex noise + analytic gradient: vec3(value, df/dx, df/dy)
vec3 snoise2DGrad(vec2 v) {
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
  vec3 p = permute_fog(
    permute_fog(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0)
  );

  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  vec3 m2 = m * m;
  vec3 m3 = m2 * m;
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
  vec3 n = m4 * norm * g0;
  float val = 130.0 * dot(n, vec3(1.0));

  vec3 temp = -8.0 * m3 * norm * g0;
  vec2 grad = 130.0 * vec2(
    dot(temp, vec3(x0.x, x12.x, x12.z)) + dot(m4 * norm, a0),
    dot(temp, vec3(x0.y, x12.y, x12.w)) + dot(m4 * norm, h)
  );

  return vec3(val, grad);
}

float evalFogCoverage(vec2 xz) {
  float r = length(xz - uFogCenterXZ);
  float edgeWave = 0.14 * snoise2DGrad(xz * 1.15 + vec2(4.2, 1.9)).x;
  float waveWeight = smoothstep(uClearRadius * 0.8, uClearRadius + 0.35, r);
  return smoothstep(
    uClearRadius,
    uClearRadius + 0.35,
    r + edgeWave * waveWeight
  );
}

float dot2_fog(vec2 v) {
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
    res = dot2_fog(d + (c + b * t) * t);
  } else {
    float z = sqrt(-p);
    float v = acos(clamp(q / (p * z * 2.0), -1.0, 1.0)) / 3.0;
    float m = cos(v);
    float n = sin(v) * 1.732050808;
    vec3 t = clamp(vec3(m + m, -n - m, n - m) * z - kx, 0.0, 1.0);
    res = min(
      dot2_fog(d + (c + b * t.x) * t.x),
      dot2_fog(d + (c + b * t.y) * t.y)
    );
  }
  return sqrt(res);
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

float sdCurve1ExtA(vec2 p) {
  if (p.x < -3.995 || p.x > -0.326 || p.y < 0.470 || p.y > 2.595) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-0.371, 0.515), vec2(-0.580, 0.722), vec2(-0.715, 0.936)));
  d = min(d, sdBezier(p, vec2(-0.715, 0.936), vec2(-0.850, 1.150), vec2(-1.150, 1.100)));
  d = min(d, sdBezier(p, vec2(-1.150, 1.100), vec2(-1.450, 1.050), vec2(-1.700, 1.350)));
  d = min(d, sdBezier(p, vec2(-1.700, 1.350), vec2(-1.950, 1.650), vec2(-2.300, 1.600)));
  d = min(d, sdBezier(p, vec2(-2.300, 1.600), vec2(-2.650, 1.550), vec2(-2.950, 1.900)));
  d = min(d, sdBezier(p, vec2(-2.950, 1.900), vec2(-3.250, 2.250), vec2(-3.950, 2.550)));
  return d;
}

float sdCurve1ExtB(vec2 p) {
  if (p.x < -3.995 || p.x > -0.675 || p.y < -1.295 || p.y > 0.020) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-0.720, -0.292), vec2(-0.980, -0.025), vec2(-1.165, -0.102)));
  d = min(d, sdBezier(p, vec2(-1.165, -0.102), vec2(-1.350, -0.180), vec2(-1.550, -0.415)));
  d = min(d, sdBezier(p, vec2(-1.550, -0.415), vec2(-1.750, -0.650), vec2(-2.050, -0.550)));
  d = min(d, sdBezier(p, vec2(-2.050, -0.550), vec2(-2.350, -0.450), vec2(-2.650, -0.700)));
  d = min(d, sdBezier(p, vec2(-2.650, -0.700), vec2(-2.950, -0.950), vec2(-3.300, -0.850)));
  d = min(d, sdBezier(p, vec2(-3.300, -0.850), vec2(-3.650, -0.750), vec2(-3.950, -1.250)));
  return d;
}

float sdCurve2ExtA(vec2 p) {
  if (p.x < 0.675 || p.x > 3.995 || p.y < -0.895 || p.y > 0.267) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(0.720, -0.042), vec2(0.960, 0.222), vec2(1.170, 0.186)));
  d = min(d, sdBezier(p, vec2(1.170, 0.186), vec2(1.380, 0.150), vec2(1.615, -0.085)));
  d = min(d, sdBezier(p, vec2(1.615, -0.085), vec2(1.850, -0.320), vec2(2.150, -0.185)));
  d = min(d, sdBezier(p, vec2(2.150, -0.185), vec2(2.450, -0.050), vec2(2.750, -0.300)));
  d = min(d, sdBezier(p, vec2(2.750, -0.300), vec2(3.050, -0.550), vec2(3.350, -0.450)));
  d = min(d, sdBezier(p, vec2(3.350, -0.450), vec2(3.650, -0.350), vec2(3.950, -0.850)));
  return d;
}

float sdCurve2ExtB(vec2 p) {
  if (p.x < 0.325 || p.x > 1.495 || p.y < -2.845 || p.y > -0.470) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(0.456, -0.515), vec2(0.370, -0.779), vec2(0.495, -1.000)));
  d = min(d, sdBezier(p, vec2(0.495, -1.000), vec2(0.620, -1.220), vec2(0.785, -1.385)));
  d = min(d, sdBezier(p, vec2(0.785, -1.385), vec2(0.950, -1.550), vec2(0.815, -1.825)));
  d = min(d, sdBezier(p, vec2(0.815, -1.825), vec2(0.680, -2.100), vec2(0.915, -2.325)));
  d = min(d, sdBezier(p, vec2(0.915, -2.325), vec2(1.150, -2.550), vec2(1.450, -2.800)));
  return d;
}

float sdCurve3ExtA(vec2 p) {
  if (p.x < 0.675 || p.x > 3.995 || p.y < 0.460 || p.y > 1.895) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(0.720, 0.505), vec2(1.080, 0.714), vec2(1.315, 0.667)));
  d = min(d, sdBezier(p, vec2(1.315, 0.667), vec2(1.550, 0.620), vec2(1.765, 0.870)));
  d = min(d, sdBezier(p, vec2(1.765, 0.870), vec2(1.980, 1.120), vec2(2.280, 1.070)));
  d = min(d, sdBezier(p, vec2(2.280, 1.070), vec2(2.580, 1.020), vec2(2.865, 1.335)));
  d = min(d, sdBezier(p, vec2(2.865, 1.335), vec2(3.150, 1.650), vec2(3.950, 1.850)));
  return d;
}

float sdCurve3ExtB(vec2 p) {
  if (p.x < -0.395 || p.x > 0.325 || p.y < -2.795 || p.y > -0.470) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(0.172, -0.515), vec2(0.040, -0.800), vec2(-0.155, -0.990)));
  d = min(d, sdBezier(p, vec2(-0.155, -0.990), vec2(-0.350, -1.180), vec2(-0.265, -1.465)));
  d = min(d, sdBezier(p, vec2(-0.265, -1.465), vec2(-0.180, -1.750), vec2(0.050, -1.950)));
  d = min(d, sdBezier(p, vec2(0.050, -1.950), vec2(0.280, -2.150), vec2(0.050, -2.750)));
  return d;
}

float sdCurve4ExtA(vec2 p) {
  if (p.x < -0.395 || p.x > 0.595 || p.y < 0.470 || p.y > 2.845) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(0.068, 0.515), vec2(0.260, 0.765), vec2(0.405, 0.972)));
  d = min(d, sdBezier(p, vec2(0.405, 0.972), vec2(0.550, 1.180), vec2(0.350, 1.430)));
  d = min(d, sdBezier(p, vec2(0.350, 1.430), vec2(0.150, 1.680), vec2(-0.100, 1.865)));
  d = min(d, sdBezier(p, vec2(-0.100, 1.865), vec2(-0.350, 2.050), vec2(-0.085, 2.300)));
  d = min(d, sdBezier(p, vec2(-0.085, 2.300), vec2(0.180, 2.550), vec2(0.450, 2.800)));
  return d;
}

float sdCurve4ExtB(vec2 p) {
  if (p.x < -3.995 || p.x > -0.675 || p.y < -0.132 || p.y > 0.895) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-0.720, -0.087), vec2(-1.120, -0.067), vec2(-1.335, 0.141)));
  d = min(d, sdBezier(p, vec2(-1.335, 0.141), vec2(-1.550, 0.350), vec2(-1.850, 0.265)));
  d = min(d, sdBezier(p, vec2(-1.850, 0.265), vec2(-2.150, 0.180), vec2(-2.450, 0.415)));
  d = min(d, sdBezier(p, vec2(-2.450, 0.415), vec2(-2.750, 0.650), vec2(-3.100, 0.550)));
  d = min(d, sdBezier(p, vec2(-3.100, 0.550), vec2(-3.450, 0.450), vec2(-3.950, 0.850)));
  return d;
}

float sdCurve5ExtA(vec2 p) {
  if (p.x < -1.425 || p.x > -0.647 || p.y < 0.470 || p.y > 2.845) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-0.706, 0.515), vec2(-0.692, 0.812), vec2(-0.906, 1.046)));
  d = min(d, sdBezier(p, vec2(-0.906, 1.046), vec2(-1.120, 1.280), vec2(-1.000, 1.550)));
  d = min(d, sdBezier(p, vec2(-1.000, 1.550), vec2(-0.880, 1.820), vec2(-1.130, 2.050)));
  d = min(d, sdBezier(p, vec2(-1.130, 2.050), vec2(-1.380, 2.280), vec2(-1.150, 2.800)));
  return d;
}

float sdCurve5ExtB(vec2 p) {
  if (p.x < -1.995 || p.x > -0.265 || p.y < -2.845 || p.y > -0.470) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-0.496, -0.515), vec2(-0.310, -0.753), vec2(-0.495, -0.966)));
  d = min(d, sdBezier(p, vec2(-0.495, -0.966), vec2(-0.680, -1.180), vec2(-0.950, -1.330)));
  d = min(d, sdBezier(p, vec2(-0.950, -1.330), vec2(-1.220, -1.480), vec2(-1.135, -1.790)));
  d = min(d, sdBezier(p, vec2(-1.135, -1.790), vec2(-1.050, -2.100), vec2(-1.350, -2.325)));
  d = min(d, sdBezier(p, vec2(-1.350, -2.325), vec2(-1.650, -2.550), vec2(-1.950, -2.800)));
  return d;
}

float sdCurve6ExtA(vec2 p) {
  if (p.x < 0.417 || p.x > 1.465 || p.y < 0.470 || p.y > 2.845) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(0.462, 0.515), vec2(0.680, 0.823), vec2(0.865, 1.036)));
  d = min(d, sdBezier(p, vec2(0.865, 1.036), vec2(1.050, 1.250), vec2(0.950, 1.550)));
  d = min(d, sdBezier(p, vec2(0.950, 1.550), vec2(0.850, 1.850), vec2(1.135, 2.050)));
  d = min(d, sdBezier(p, vec2(1.135, 2.050), vec2(1.420, 2.250), vec2(1.250, 2.800)));
  return d;
}

float sdCurve6ExtB(vec2 p) {
  if (p.x < 0.315 || p.x > 3.195 || p.y < -2.795 || p.y > -0.470) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(0.581, -0.515), vec2(0.360, -0.678), vec2(0.620, -0.864)));
  d = min(d, sdBezier(p, vec2(0.620, -0.864), vec2(0.880, -1.050), vec2(1.180, -1.150)));
  d = min(d, sdBezier(p, vec2(1.180, -1.150), vec2(1.480, -1.250), vec2(1.700, -1.550)));
  d = min(d, sdBezier(p, vec2(1.700, -1.550), vec2(1.920, -1.850), vec2(2.235, -1.950)));
  d = min(d, sdBezier(p, vec2(2.235, -1.950), vec2(2.550, -2.050), vec2(3.150, -2.750)));
  return d;
}

float sdCurve7ExtA(vec2 p) {
  if (p.x < -0.895 || p.x > -0.306 || p.y < -2.845 || p.y > -0.470) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-0.351, -0.515), vec2(-0.360, -0.785), vec2(-0.555, -0.968)));
  d = min(d, sdBezier(p, vec2(-0.555, -0.968), vec2(-0.750, -1.150), vec2(-0.635, -1.415)));
  d = min(d, sdBezier(p, vec2(-0.635, -1.415), vec2(-0.520, -1.680), vec2(-0.685, -1.965)));
  d = min(d, sdBezier(p, vec2(-0.685, -1.965), vec2(-0.850, -2.250), vec2(-0.620, -2.800)));
  return d;
}

float sdCurve7ExtB(vec2 p) {
  if (p.x < -0.049 || p.x > 0.525 || p.y < -2.845 || p.y > -0.470) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-0.004, -0.515), vec2(0.025, -0.785), vec2(0.188, -0.968)));
  d = min(d, sdBezier(p, vec2(0.188, -0.968), vec2(0.350, -1.150), vec2(0.235, -1.400)));
  d = min(d, sdBezier(p, vec2(0.235, -1.400), vec2(0.120, -1.650), vec2(0.300, -1.925)));
  d = min(d, sdBezier(p, vec2(0.300, -1.925), vec2(0.480, -2.200), vec2(0.250, -2.800)));
  return d;
}

float sdCurve8(vec2 p) {
  if (p.x < -3.995 || p.x > -1.505 || p.y < 1.205 || p.y > 2.845) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-3.950, 1.550), vec2(-3.250, 1.350), vec2(-2.950, 1.650)));
  d = min(d, sdBezier(p, vec2(-2.950, 1.650), vec2(-2.650, 1.950), vec2(-2.350, 1.600)));
  d = min(d, sdBezier(p, vec2(-2.350, 1.600), vec2(-2.050, 1.250), vec2(-1.800, 1.650)));
  d = min(d, sdBezier(p, vec2(-1.800, 1.650), vec2(-1.550, 2.050), vec2(-1.850, 2.800)));
  return d;
}

float sdCurve9(vec2 p) {
  if (p.x < 1.805 || p.x > 3.995 || p.y < 0.605 || p.y > 2.845) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(2.150, 2.800), vec2(2.450, 2.050), vec2(2.150, 1.750)));
  d = min(d, sdBezier(p, vec2(2.150, 1.750), vec2(1.850, 1.450), vec2(2.250, 1.150)));
  d = min(d, sdBezier(p, vec2(2.250, 1.150), vec2(2.650, 0.850), vec2(3.000, 1.050)));
  d = min(d, sdBezier(p, vec2(3.000, 1.050), vec2(3.350, 1.250), vec2(3.950, 0.650)));
  return d;
}

float sdCurve10(vec2 p) {
  if (p.x < 1.405 || p.x > 3.995 || p.y < -1.895 || p.y > 0.795) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(3.950, -1.650), vec2(3.250, -1.350), vec2(2.900, -1.600)));
  d = min(d, sdBezier(p, vec2(2.900, -1.600), vec2(2.550, -1.850), vec2(2.250, -1.500)));
  d = min(d, sdBezier(p, vec2(2.250, -1.500), vec2(1.950, -1.150), vec2(2.150, -0.850)));
  d = min(d, sdBezier(p, vec2(2.150, -0.850), vec2(2.350, -0.550), vec2(2.000, -0.400)));
  d = min(d, sdBezier(p, vec2(2.000, -0.400), vec2(1.650, -0.250), vec2(1.550, 0.100)));
  d = min(d, sdBezier(p, vec2(1.550, 0.100), vec2(1.450, 0.450), vec2(1.800, 0.600)));
  d = min(d, sdBezier(p, vec2(1.800, 0.600), vec2(2.150, 0.750), vec2(2.450, 0.500)));
  d = min(d, sdBezier(p, vec2(2.450, 0.500), vec2(2.750, 0.250), vec2(3.100, 0.300)));
  d = min(d, sdBezier(p, vec2(3.100, 0.300), vec2(3.450, 0.350), vec2(3.950, -0.150)));
  return d;
}

float sdCurve11(vec2 p) {
  if (p.x < -3.995 || p.x > -1.205 || p.y < -2.845 || p.y > -0.605) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-3.950, -2.050), vec2(-3.150, -1.650), vec2(-2.800, -1.950)));
  d = min(d, sdBezier(p, vec2(-2.800, -1.950), vec2(-2.450, -2.250), vec2(-2.150, -1.900)));
  d = min(d, sdBezier(p, vec2(-2.150, -1.900), vec2(-1.850, -1.550), vec2(-2.050, -1.200)));
  d = min(d, sdBezier(p, vec2(-2.050, -1.200), vec2(-2.250, -0.850), vec2(-1.900, -0.750)));
  d = min(d, sdBezier(p, vec2(-1.900, -0.750), vec2(-1.550, -0.650), vec2(-1.400, -0.900)));
  d = min(d, sdBezier(p, vec2(-1.400, -0.900), vec2(-1.250, -1.150), vec2(-1.550, -1.500)));
  d = min(d, sdBezier(p, vec2(-1.550, -1.500), vec2(-1.850, -1.850), vec2(-2.550, -2.800)));
  return d;
}

float sdCurve12(vec2 p) {
  if (p.x < -2.495 || p.x > 3.995 || p.y < 1.905 || p.y > 2.845) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-2.450, 2.800), vec2(-1.750, 2.350), vec2(-1.350, 2.500)));
  d = min(d, sdBezier(p, vec2(-1.350, 2.500), vec2(-0.950, 2.650), vec2(-0.550, 2.400)));
  d = min(d, sdBezier(p, vec2(-0.550, 2.400), vec2(-0.150, 2.150), vec2(0.300, 2.350)));
  d = min(d, sdBezier(p, vec2(0.300, 2.350), vec2(0.750, 2.550), vec2(1.150, 2.250)));
  d = min(d, sdBezier(p, vec2(1.150, 2.250), vec2(1.550, 1.950), vec2(1.900, 2.150)));
  d = min(d, sdBezier(p, vec2(1.900, 2.150), vec2(2.250, 2.350), vec2(2.600, 2.150)));
  d = min(d, sdBezier(p, vec2(2.600, 2.150), vec2(2.950, 1.950), vec2(3.250, 2.200)));
  d = min(d, sdBezier(p, vec2(3.250, 2.200), vec2(3.550, 2.450), vec2(3.950, 2.250)));
  return d;
}

float sdCurve13(vec2 p) {
  if (p.x < -3.995 || p.x > -1.805 || p.y < -0.395 || p.y > 1.195) return 1e5;
  float d = 1e5;
  d = min(d, sdBezier(p, vec2(-3.950, -0.150), vec2(-3.250, 0.250), vec2(-3.050, -0.050)));
  d = min(d, sdBezier(p, vec2(-3.050, -0.050), vec2(-2.850, -0.350), vec2(-2.500, -0.150)));
  d = min(d, sdBezier(p, vec2(-2.500, -0.150), vec2(-2.150, 0.050), vec2(-2.000, 0.400)));
  d = min(d, sdBezier(p, vec2(-2.000, 0.400), vec2(-1.850, 0.750), vec2(-2.150, 0.900)));
  d = min(d, sdBezier(p, vec2(-2.150, 0.900), vec2(-2.450, 1.050), vec2(-2.800, 0.900)));
  d = min(d, sdBezier(p, vec2(-2.800, 0.900), vec2(-3.150, 0.750), vec2(-3.950, 1.150)));
  return d;
}

float evalPencilStroke(
  float d,
  vec2 qp,
  vec2 seed,
  float pxSize,
  float strokeWidth
) {
  if (d > strokeWidth * 2.5 + 0.015) return 0.0;
  float pressure = 0.48 + 0.85 * (0.5 + 0.5 * snoise2DGrad(qp * 4.4 + seed).x);
  float tooth = snoise2DGrad(qp * 95.0 + seed * 3.1).x;
  float halfW = strokeWidth * pressure;
  float roughDist = d + tooth * strokeWidth * 0.26;
  float stroke = 1.0 - smoothstep(halfW - pxSize, halfW + pxSize, roughDist);
  float graphite = clamp(0.84 + 0.16 * snoise2DGrad(qp * 140.0 + seed * 5.2).x, 0.70, 1.0);
  return stroke * graphite;
}

float evalFloorPencilMask(vec2 xz) {
  float scaleDiv = max(uRibbonScale, 0.2);
  vec2 rel = xz - uFogCenterXZ;
  vec2 p = vec2(rel.x, -rel.y) / (max(uPatternWorldHeight, 0.5) * scaleDiv);

  // Subtle hand-drawn paper tremor across all strokes
  vec2 qp = p
    + 0.0032 * vec2(snoise2DGrad(p * 8.0).x, snoise2DGrad(p * 8.0 + vec2(13.7, 5.1)).x)
    + 0.0008 * vec2(snoise2DGrad(p * 34.0 + vec2(4.2, 9.8)).x, snoise2DGrad(p * 34.0 + vec2(19.3, 2.7)).x);

  vec2 dpdx = dFdx(qp);
  vec2 dpdy = dFdy(qp);
  float pxSize = clamp(length(vec2(length(dpdx), length(dpdy))) * 0.85, 0.0006, 0.028);
  float strokeWidth = uRibbonWidth / max(pow(scaleDiv, 0.8), 0.2);

  float d1 = min(sdCurve1(qp), min(sdCurve1ExtA(qp), sdCurve1ExtB(qp)));
  float d2 = min(sdCurve2(qp), min(sdCurve2ExtA(qp), sdCurve2ExtB(qp)));
  float d3 = min(sdCurve3(qp), min(sdCurve3ExtA(qp), sdCurve3ExtB(qp)));
  float d4 = min(sdCurve4(qp), min(sdCurve4ExtA(qp), sdCurve4ExtB(qp)));
  float d5 = min(sdCurve5(qp), min(sdCurve5ExtA(qp), sdCurve5ExtB(qp)));
  float d6 = min(sdCurve6(qp), min(sdCurve6ExtA(qp), sdCurve6ExtB(qp)));
  float d7 = min(sdCurve7(qp), min(sdCurve7ExtA(qp), sdCurve7ExtB(qp)));

  float m = evalPencilStroke(d1, qp, vec2(1.3, 4.1), pxSize, strokeWidth);
  m = max(m, evalPencilStroke(d2, qp, vec2(7.2, 2.8), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(d3, qp, vec2(3.9, 8.6), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(d4, qp, vec2(11.4, 1.7), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(d5, qp, vec2(5.5, 12.9), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(d6, qp, vec2(9.1, 6.3), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(d7, qp, vec2(2.6, 15.4), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(sdCurve8(qp), qp, vec2(14.2, 3.7), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(sdCurve9(qp), qp, vec2(6.8, 17.1), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(sdCurve10(qp), qp, vec2(18.5, 9.4), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(sdCurve11(qp), qp, vec2(4.4, 21.3), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(sdCurve12(qp), qp, vec2(22.1, 11.8), pxSize, strokeWidth));
  m = max(m, evalPencilStroke(sdCurve13(qp), qp, vec2(12.7, 25.6), pxSize, strokeWidth));

  float fogMask = evalFogCoverage(xz);
  float outerFade = smoothstep(12.5, 9.0, length(rel));
  return m * fogMask * outerFade * uRibbonOpacity;
}
`;

const bindWavyFogUniforms = (shader, fogUniforms) => {
  shader.uniforms.uFogCenterXZ = fogUniforms.uFogCenterXZ;
  shader.uniforms.uRibbonColor = fogUniforms.uRibbonColor;
  shader.uniforms.uPatternWorldHeight = fogUniforms.uPatternWorldHeight;
  shader.uniforms.uClearRadius = fogUniforms.uClearRadius;
  shader.uniforms.uRibbonScale = fogUniforms.uRibbonScale;
  shader.uniforms.uRibbonWidth = fogUniforms.uRibbonWidth;
  shader.uniforms.uRibbonOpacity = fogUniforms.uRibbonOpacity;
};

// Matches the book page texture scale (~0.25 world units per Paper001 tile)
const PAPER_CUTOUT_UV_SCALE = 1 / (PAGE_WIDTH * BOOK_TABLE_SCALE);
const PAPER_CUTOUT_NORMAL_SCALE = 1.4;

const DEFAULT_OBJ_ORIGIN = new THREE.Vector3();
const DEFAULT_OBJ_ROT = new THREE.Matrix3();

const createSceneSurfaceMaterial = (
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

  material.customProgramCacheKey = () => "paper-cutout-triplanar-v2";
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

          vec3 axisSign = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), paperObjN));
          vec3 nX = vec3(tnX.xy * vec2(axisSign.x, 1.0) + paperObjN.zy, paperObjN.x);
          vec3 nY = vec3(tnY.xy * vec2(axisSign.y, 1.0) + paperObjN.xz, paperObjN.y);
          vec3 nZ = vec3(tnZ.xy * vec2(axisSign.z, 1.0) + paperObjN.xy, paperObjN.z);
          vec3 objPerturbed = normalize(
            nX.zyx * blendW.x +
            nY.xzy * blendW.y +
            nZ.xyz * blendW.z
          );
          vec3 worldPerturbed = normalize(uPaperObjRot * objPerturbed);
          normal = normalize((viewMatrix * vec4(worldPerturbed, 0.0)).xyz);
        }
        `,
      );
  };

  return material;
};

const updateSceneSurfaceColors = (surfaceEntries, objectColors) => {
  for (const entry of surfaceEntries) {
    entry.material.color.set(objectColors[entry.objectName] ?? "#ffffff");
  }
};

const createFloorShaderMaterial = (fogUniforms) => {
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
  material.customProgramCacheKey = () => "floor-pencil-shader-v3";
  material.onBeforeCompile = (shader) => {
    bindWavyFogUniforms(shader, fogUniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vWavyWorldPos;`,
      )
      .replace(
        "#include <project_vertex>",
        `vec4 wavyWorldPos = modelMatrix * vec4(transformed, 1.0);
        vWavyWorldPos = wavyWorldPos.xyz;
        #include <project_vertex>`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        ${WAVY_FOG_FRAGMENT_PARS}`,
      )
      .replace(
        "#include <fog_fragment>",
        `float alpha = evalFloorPencilMask(vWavyWorldPos.xz);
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
const createSketchOutlineMaterial = ({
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

const noopRaycast = () => {};

const createAttachedOutlineMesh = (geo, skeleton, bindMatrix, material) => {
  const outlineMesh = new THREE.SkinnedMesh(geo, material);
  outlineMesh.castShadow = false;
  outlineMesh.receiveShadow = false;
  outlineMesh.frustumCulled = false;
  outlineMesh.raycast = noopRaycast;
  outlineMesh.bind(skeleton, bindMatrix);
  return outlineMesh;
};

const updateSketchOutlineMaterial = (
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

const configureTexture = (texture, isColorMap, repeatX = PAGE_WIDTH) => {
  if (isColorMap) {
    texture.colorSpace = THREE.SRGBColorSpace;
  }

  // Enable trilinear mipmapping and anisotropic filtering so 4K paper/leather maps stay smooth across angles and screen sizes
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = MAX_TEXTURE_ANISOTROPY;

  // Match the mesh aspect ratio so the square 1:1 texture doesn't stretch
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeatX, PAGE_HEIGHT);

  texture.needsUpdate = true;
};

const configurePaperTextures = (textures) => {
  textures.forEach((texture, index) => configureTexture(texture, index === 0));
};

const configureCoverTextures = (textures) => {
  textures.forEach((texture) =>
    configureTexture(texture, false, COVER_TOTAL_WIDTH),
  );
};

/**
 * A page component using a 3-bone SkinnedMesh so it can curve smoothly
 * from the spine to the outer edge.
 */
const Page = ({
  position = [0, 0, 0],
  rotationY = 0,
  bend1 = 0,
  bend2 = 0,
  depth = PAGE_DEPTH,
  geometry,
  material,
  faceSide = null,
  castShadow = false,
  outlineMaterial = null,
  outlineEnabled = true,
  children = null,
}) => {
  const meshRef = useRef(null);

  const { mesh, outlineMesh } = useMemo(() => {
    const bone0 = new THREE.Bone();
    const bone1 = new THREE.Bone();
    const bone2 = new THREE.Bone();
    bone0.position.set(0, 0, 0);
    bone1.position.set(PAGE_BONE1_POS, 0, 0);
    bone2.position.set(PAGE_BONE2_POS - PAGE_BONE1_POS, 0, 0);
    bone0.add(bone1);
    bone1.add(bone2);

    const skeleton = new THREE.Skeleton([bone0, bone1, bone2]);

    const skinnedMesh = new THREE.SkinnedMesh(geometry, material);
    skinnedMesh.castShadow = castShadow;
    skinnedMesh.receiveShadow = true;
    // Only spread pages need raycasting for <Html occlude>; skip expensive CPU skinning raycasts on interior pages
    if (!faceSide) {
      skinnedMesh.raycast = noopRaycast;
    }

    skinnedMesh.add(bone0);
    skinnedMesh.bind(skeleton);

    const outline = outlineMaterial
      ? createAttachedOutlineMesh(
          geometry,
          skeleton,
          skinnedMesh.bindMatrix,
          outlineMaterial,
        )
      : null;

    return { mesh: skinnedMesh, outlineMesh: outline };
  }, [geometry, material, castShadow, faceSide, outlineMaterial]);

  // 6. BENDING: Update both bend bones inside an effect
  useEffect(() => {
    const bones = meshRef.current?.skeleton?.bones;
    if (bones) {
      bones[1].rotation.y = bend1;
      bones[2].rotation.y = bend2;
    }
  }, [bend1, bend2]);

  return (
    <group position={position} rotation-y={rotationY}>
      <primitive ref={meshRef} object={mesh} />
      {outlineMesh && (
        <primitive object={outlineMesh} visible={outlineEnabled} />
      )}

      {faceSide && children && (
        <Html
          transform
          occlude
          wrapperClass="mix-blend-multiply"
          distanceFactor={0.5}
          pointerEvents="none"
          position={[
            PAGE_WIDTH / 2,
            0,
            faceSide === "front" ? depth / 2 + 0.003 : -(depth / 2 + 0.003),
          ]}
          rotation-y={faceSide === "back" ? Math.PI : 0}
        >
          {children}
        </Html>
      )}
    </group>
  );
};

/**
 * Single continuous hardback cover (back cover + spine + front cover) using a 3-bone SkinnedMesh.
 * A tight HINGE_RADIUS keeps the spine flat and boxy while creasing cleanly at both corners.
 * - rightAngle / leftAngle: 0 = flat open, Math.PI / 2 = folded 90 deg closed
 */
const BookCover = ({
  rightAngle = 0,
  leftAngle = 0,
  textures,
  color = COVER_COLOR,
  outlineEnabled = true,
  outlineThickness = 1,
  sketchWobble = 0.75,
  outlineColor = OUTLINE_COLOR,
}) => {
  const meshRef = useRef(null);

  const { mesh, outlineMesh, outlineMaterial } = useMemo(() => {
    const halfSpine = SPINE_WIDTH / 2;
    const widthSegments = 96;
    const heightSegments = 13;
    const coverHeight = PAGE_HEIGHT + 0.05;
    const geo = new THREE.BoxGeometry(
      COVER_TOTAL_WIDTH,
      coverHeight,
      COVER_DEPTH,
      widthSegments,
      heightSegments,
      1,
    );

    // Bevel the front/back perimeter edges while keeping side edges watertight
    const bevel = Math.min(COVER_BEVEL, COVER_DEPTH / 2 - 0.002);
    const halfW = COVER_TOTAL_WIDTH / 2;
    const halfH = coverHeight / 2;
    const halfD = COVER_DEPTH / 2;
    const stepY = coverHeight / heightSegments;
    const geoPos = geo.attributes.position;
    const geoNorm = geo.attributes.normal;

    for (let i = 0; i < geoPos.count; i++) {
      const x = geoPos.getX(i);
      let y = geoPos.getY(i);
      let z = geoPos.getZ(i);
      const nz = geoNorm.getZ(i);

      // Pull the two outermost inner Y rings near top/bottom so only a thin rim bevels
      if (Math.abs(Math.abs(y) - (halfH - stepY)) < 0.001) {
        y = Math.sign(y) * (halfH - bevel);
      }

      if (Math.abs(nz) > 0.5) {
        const onOuterX = Math.abs(Math.abs(x) - halfW) < 0.0001;
        const onOuterY = Math.abs(Math.abs(y) - halfH) < 0.0001;
        if (onOuterX || onOuterY) {
          z = Math.sign(z) * (halfD - bevel);
        }
      } else {
        z = Math.sign(z) * (halfD - bevel);
      }

      geoPos.setXYZ(i, x, y, z);
    }
    geo.computeVertexNormals();

    // Shift backward by half thickness so the inner cover face stays flush at z = 0 behind pages
    geo.translate(0, 0, -COVER_DEPTH / 2);
    addMiteredOutlineNormals(geo);

    // 3-bone symmetric rig: stationary spine center, plus one hinge bone per cover edge
    const boneCenter = new THREE.Bone();
    const boneRight = new THREE.Bone();
    const boneLeft = new THREE.Bone();

    boneRight.position.set(halfSpine, 0, 0);
    boneLeft.position.set(-halfSpine, 0, 0);
    boneCenter.add(boneRight);
    boneCenter.add(boneLeft);

    const skeleton = new THREE.Skeleton([boneCenter, boneRight, boneLeft]);

    const pos = geo.attributes.position;
    const skinIndices = [];
    const skinWeights = [];
    const hingeStart = halfSpine - HINGE_RADIUS;
    const hingeEnd = halfSpine + HINGE_RADIUS;

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const absX = Math.abs(x);
      const sideBone = x >= 0 ? 1 : 2;

      if (absX <= hingeStart) {
        // Flat spine stays anchored to boneCenter (0)
        skinIndices.push(0, 0, 0, 0);
        skinWeights.push(1, 0, 0, 0);
      } else if (absX < hingeEnd) {
        // Tight crease transition across the hinge corner
        const t = (absX - hingeStart) / (2 * HINGE_RADIUS);
        skinIndices.push(0, sideBone, 0, 0);
        skinWeights.push(1 - t, t, 0, 0);
      } else {
        // Rigid cover board follows its side bone completely
        skinIndices.push(sideBone, 0, 0, 0);
        skinWeights.push(1, 0, 0, 0);
      }
    }

    geo.setAttribute(
      "skinIndex",
      new THREE.Uint16BufferAttribute(skinIndices, 4),
    );
    geo.setAttribute(
      "skinWeight",
      new THREE.Float32BufferAttribute(skinWeights, 4),
    );

    const mat = new THREE.MeshStandardMaterial({
      ...textures,
      color: COVER_COLOR,
      roughness: 0.75,
      normalScale: new THREE.Vector2(1.4, 1.4),
      wireframe: false,
    });
    const skinnedMesh = new THREE.SkinnedMesh(geo, mat);
    skinnedMesh.castShadow = true;
    skinnedMesh.receiveShadow = true;
    skinnedMesh.add(boneCenter);
    skinnedMesh.bind(skeleton);

    const outlineMat = createSketchOutlineMaterial();
    const outline = createAttachedOutlineMesh(
      geo,
      skeleton,
      skinnedMesh.bindMatrix,
      outlineMat,
    );

    return {
      mesh: skinnedMesh,
      outlineMesh: outline,
      outlineMaterial: outlineMat,
    };
  }, [textures]);

  useEffect(() => {
    return () => {
      mesh.geometry.dispose();
      mesh.material.dispose();
      outlineMaterial.dispose();
    };
  }, [mesh, outlineMaterial]);

  useEffect(() => {
    const currentMesh = meshRef.current;
    if (!currentMesh) return;

    currentMesh.material.color.set(color);

    const bones = currentMesh.skeleton?.bones;
    if (bones) {
      bones[1].rotation.y = -rightAngle;
      bones[2].rotation.y = leftAngle;
    }
  }, [color, rightAngle, leftAngle]);

  useEffect(() => {
    updateSketchOutlineMaterial(outlineMaterial, {
      color: outlineColor,
      baseThickness: COVER_OUTLINE_BASE,
      thicknessScale: outlineThickness,
      wobble: sketchWobble,
    });
  }, [outlineMaterial, outlineThickness, sketchWobble, outlineColor]);

  return (
    <>
      <primitive ref={meshRef} object={mesh} />
      <primitive object={outlineMesh} visible={outlineEnabled} />
    </>
  );
};

const INNER_PAGE_COUNT = TOTAL_PAGES - 2;

const Book = ({
  openness = 1,
  pageBend = 0.25,
  coverColor = COVER_COLOR,
  replayKey = 0,
  outlineEnabled = true,
  outlineThickness = 1,
  sketchWobble = 0.75,
  outlineColor = OUTLINE_COLOR,
}) => {
  // Load and configure paper & leather textures once for the whole book instead of per page
  const paperTextures = useTexture(PAPER_TEXTURE_PATHS, configurePaperTextures);
  const coverTextures = useTexture(COVER_TEXTURE_PATHS, configureCoverTextures);

  const pageGeometry = useMemo(() => createSharedPageGeometry(PAGE_DEPTH), []);

  const pageMaterial = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        ...paperTextures,
        color: PAGE_COLOR,
        roughness: 0.9,
        normalScale: new THREE.Vector2(1.4, 1.4),
      }),
    [paperTextures],
  );

  const pageOutlineMaterial = useMemo(
    () =>
      createSketchOutlineMaterial({
        thickness: PAGE_OUTLINE_BASE,
      }),
    [],
  );

  useEffect(() => {
    return () => {
      pageGeometry.dispose();
    };
  }, [pageGeometry]);

  useEffect(() => {
    return () => {
      pageMaterial.dispose();
    };
  }, [pageMaterial]);

  useEffect(() => {
    return () => {
      pageOutlineMaterial.dispose();
    };
  }, [pageOutlineMaterial]);

  useEffect(() => {
    updateSketchOutlineMaterial(pageOutlineMaterial, {
      color: outlineColor,
      baseThickness: PAGE_OUTLINE_BASE,
      thicknessScale: outlineThickness,
      wobble: sketchWobble,
    });
  }, [pageOutlineMaterial, outlineColor, outlineThickness, sketchWobble]);

  // Cover folds from 0 (flat open) to Math.PI / 2 (closed)
  const coverFold = (1 - openness) * (Math.PI / 2);

  // Tilt the rig while compensating for the right-hinge pivot so the back cover
  // stays anchored stationary on the table as the front cover opens right-to-left.
  const closedTilt = (1 - openness) * (Math.PI / 2);
  const halfSpine = SPINE_WIDTH / 2;
  const closedLiftZ = halfSpine * Math.sin(closedTilt);
  const closedOffsetX = halfSpine * (1 - Math.cos(closedTilt));

  // Inward fan curve peaks around mid-open (~0.45) and fades out when fully closed or fully open
  const inwardWeight = Math.sin(openness * Math.PI) * (1 - openness * openness);
  // Reading arch ramps up past ~0.35 so pages settle back down onto the cover when fully open
  const readingWeight = THREE.MathUtils.smoothstep(openness, 0.35, 1.0);
  // Fade HTML spread in only as the two reading pages settle flat
  const htmlOpacity = THREE.MathUtils.smoothstep(openness, 0.85, 1.0);

  return (
    <group position={[closedOffsetX, 0, closedLiftZ]} rotation-y={closedTilt}>
      <BookCover
        rightAngle={coverFold}
        leftAngle={coverFold}
        textures={coverTextures}
        color={coverColor}
        outlineEnabled={outlineEnabled}
        outlineThickness={outlineThickness}
        sketchWobble={sketchWobble}
        outlineColor={outlineColor}
      />

      {/* Inner pages (p = 0 .. INNER_PAGE_COUNT - 1, right-to-left across the spine) */}
      {Array.from({ length: INNER_PAGE_COUNT }).map((_, p) => {
        const halfCount = INNER_PAGE_COUNT / 2;
        const isRight = p < halfCount;
        const sideSign = isRight ? 1 : -1;

        // Only the two centermost pages face the reader when open down the middle
        const isRightSpread = p === halfCount - 1;
        const isLeftSpread = p === halfCount;
        const isSpreadPage = isRightSpread || isLeftSpread;
        const faceSide = isRightSpread ? "front" : isLeftSpread ? "back" : null;

        // t = 0 at outermost cover-resting page, t = 1 at innermost center page
        const t = isRight
          ? p / (halfCount - 1)
          : (INNER_PAGE_COUNT - 1 - p) / (halfCount - 1);

        // When closed, pages stack horizontally across SPINE_WIDTH; when open, the bound stack
        // rotates into a vertical Z stack near the center crease so outer page edges stay nearly flush
        const stackX = ((INNER_PAGE_COUNT - 1) / 2 - p) * PAGE_DEPTH;
        const openX = sideSign * (PAGE_DEPTH / 2 + 0.001);
        const xPos = THREE.MathUtils.lerp(stackX, openX, openness);

        const openZ =
          PAGE_DEPTH / 2 + 0.002 + t * ((halfCount - 1) * PAGE_DEPTH * 0.9);
        const zPos = openness * openZ;

        // Transition root angle from mid-open fan to flat-open reading spread.
        // The two center reading pages settle to a flat 0.06 rad plane so <Html transform> sits flush.
        const fanRise = 0.02 + Math.pow(t, 1.2) * 0.85;
        const readRise = isSpreadPage ? 0.06 : 0.015 + t * 0.09;
        const openRise = THREE.MathUtils.lerp(fanRise, readRise, readingWeight);
        const openRot = isRight ? -openRise : -Math.PI + openRise;

        // Closed rotation (-Math.PI / 2) points straight forward (+Z) inside the cover
        const pageRotation = THREE.MathUtils.lerp(
          -Math.PI / 2,
          openRot,
          openness,
        );

        // Curve inward while partially open; flatten the two center pages when open for <Html transform>
        const inwardBend = -sideSign * t * (pageBend * 1.4) * inwardWeight;
        const archFactor = isSpreadPage ? 0 : readingWeight;
        const readBend1 = sideSign * (0.01 + t * 0.075) * archFactor;
        const readBend2 = sideSign * (0.004 + t * 0.025) * archFactor;

        const bend1 = (inwardBend * 0.65 + readBend1) * openness;
        const bend2 = (inwardBend * 0.35 + readBend2) * openness;

        const isOuterPage = p === 0 || p === INNER_PAGE_COUNT - 1;
        const hasOutline = !isSpreadPage && (isOuterPage || p % 3 === 0);

        return (
          <Page
            key={p}
            position={[xPos, 0, zPos]}
            rotationY={pageRotation}
            depth={PAGE_DEPTH}
            bend1={bend1}
            bend2={bend2}
            geometry={pageGeometry}
            material={pageMaterial}
            faceSide={faceSide}
            castShadow={isOuterPage || isSpreadPage}
            outlineMaterial={hasOutline ? pageOutlineMaterial : null}
            outlineEnabled={outlineEnabled}
          >
            {isSpreadPage && (
              <BookSpreadHtml
                side={isLeftSpread ? "left" : "right"}
                opacity={htmlOpacity}
                replayKey={replayKey}
              />
            )}
          </Page>
        );
      })}
    </group>
  );
};

const updateSceneOutlines = (
  entries,
  { enabled, color, thicknessScale, wobble },
) => {
  for (const entry of entries) {
    entry.outlineMesh.visible = enabled;
    updateSketchOutlineMaterial(entry.material, {
      color,
      baseThickness: SCENE_OUTLINE_BASE,
      thicknessScale,
      wobble,
    });
  }
};

function splitPlantAndPotGeometry(geo, objectName) {
  const pos = geo.getAttribute("position");
  if (!pos) return null;

  const index = geo.getIndex();
  const triCount = Math.floor((index ? index.count : pos.count) / 3);
  if (triCount === 0) return null;

  const getVertexIndex = (slot) => (index ? index.getX(slot) : slot);
  const potIndices = [];
  const plantIndices = [];

  if (objectName === "ZZPlant") {
    const vertCount = pos.count;
    const vertWeld = new Int32Array(vertCount);
    const weldMap = new Map();
    let minY = Infinity;
    let seedWeld = 0;

    for (let i = 0; i < vertCount; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const key = `${Math.round(x * 10000)}_${Math.round(y * 10000)}_${Math.round(z * 10000)}`;
      let weldId = weldMap.get(key);
      if (weldId === undefined) {
        weldId = weldMap.size;
        weldMap.set(key, weldId);
      }
      vertWeld[i] = weldId;
      if (y < minY) {
        minY = y;
        seedWeld = weldId;
      }
    }

    const weldToTris = Array.from({ length: weldMap.size }, () => []);
    for (let t = 0; t < triCount; t++) {
      const base = t * 3;
      const wa = vertWeld[getVertexIndex(base)];
      const wb = vertWeld[getVertexIndex(base + 1)];
      const wc = vertWeld[getVertexIndex(base + 2)];
      weldToTris[wa].push(t);
      if (wb !== wa) weldToTris[wb].push(t);
      if (wc !== wa && wc !== wb) weldToTris[wc].push(t);
    }

    const isPotWeld = new Uint8Array(weldMap.size);
    const queue = [seedWeld];
    isPotWeld[seedWeld] = 1;
    for (let q = 0; q < queue.length; q++) {
      const tris = weldToTris[queue[q]];
      for (let j = 0; j < tris.length; j++) {
        const base = tris[j] * 3;
        for (let k = 0; k < 3; k++) {
          const w = vertWeld[getVertexIndex(base + k)];
          if (!isPotWeld[w]) {
            isPotWeld[w] = 1;
            queue.push(w);
          }
        }
      }
    }

    for (let t = 0; t < triCount; t++) {
      const base = t * 3;
      const a = getVertexIndex(base);
      const b = getVertexIndex(base + 1);
      const c = getVertexIndex(base + 2);
      const potVotes =
        isPotWeld[vertWeld[a]] +
        isPotWeld[vertWeld[b]] +
        isPotWeld[vertWeld[c]];
      const target = potVotes >= 2 ? potIndices : plantIndices;
      target.push(a, b, c);
    }
  } else if (objectName === "geometry_0") {
    for (let t = 0; t < triCount; t++) {
      const base = t * 3;
      const a = getVertexIndex(base);
      const b = getVertexIndex(base + 1);
      const c = getVertexIndex(base + 2);
      const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
      const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
      const cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
      const cr = Math.hypot(cx, cz);
      const isPot = cr >= 0.14 ? cy <= -0.155 : cy <= -0.185;
      const target = isPot ? potIndices : plantIndices;
      target.push(a, b, c);
    }
  } else {
    return null;
  }

  if (potIndices.length === 0 || plantIndices.length === 0) return null;

  const splitGeo = geo.clone();
  const totalCount = potIndices.length + plantIndices.length;
  const IndexArray = pos.count > 65535 ? Uint32Array : Uint16Array;
  const combined = new IndexArray(totalCount);
  combined.set(potIndices, 0);
  combined.set(plantIndices, potIndices.length);

  splitGeo.setIndex(new THREE.BufferAttribute(combined, 1));
  splitGeo.clearGroups();
  splitGeo.addGroup(0, potIndices.length, 0);
  splitGeo.addGroup(potIndices.length, plantIndices.length, 1);
  return splitGeo;
}

const BookSceneEnvironment = ({
  outlineEnabled = true,
  outlineThickness = 1,
  sketchWobble = 0.75,
  outlineColor = OUTLINE_COLOR,
  clearRadius = 1.98,
  ribbonScale = 1.0,
  ribbonWidth = 0.0011,
  ribbonOpacity = 1,
  ribbonColor = DEFAULT_PENCIL_COLOR,
}) => {
  const { scene } = useGLTF("/book_scene.glb");
  const paperTextures = useTexture(PAPER_TEXTURE_PATHS, configurePaperTextures);

  const {
    sceneObject,
    surfaceEntries,
    outlineEntries,
    flatOutlineGeometries,
    floorShaderMaterial,
    fogUniforms,
  } = useMemo(() => {
    const cloned = scene.clone(true);
    cloned.updateMatrixWorld(true);

    const sharedFogUniforms = createWavyFogUniforms();
    const floorMat = createFloorShaderMaterial(sharedFogUniforms);

    const meshes = [];
    cloned.traverse((obj) => {
      if (obj.isMesh) meshes.push(obj);
    });

    const surfaces = [];
    const entries = [];
    const extraGeometries = [];
    const worldScale = new THREE.Vector3();
    const worldPos = new THREE.Vector3();
    const worldQuat = new THREE.Quaternion();
    const rotMat4 = new THREE.Matrix4();
    const boxSize = new THREE.Vector3();

    for (const mesh of meshes) {
      mesh.raycast = noopRaycast;

      const objectName = mesh.userData?.name || mesh.name;
      if (objectName === "Circle.001") {
        if (!SHOW_CARPET) {
          mesh.visible = false;
          mesh.castShadow = false;
          mesh.receiveShadow = false;
          continue;
        }
        mesh.scale.multiplyScalar(CARPET_SCALE);
        mesh.updateMatrixWorld(true);
      }

      mesh.castShadow = objectName !== "Circle.001";
      mesh.receiveShadow = true;
      const isDoubleSided =
        mesh.material?.side === THREE.DoubleSide ||
        mesh.material?.name === "Material_0";
      const surfaceSide = isDoubleSided ? THREE.DoubleSide : THREE.FrontSide;
      const potObjectName = `${objectName}_pot`;

      const geo = mesh.geometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      geo.boundingBox.getSize(boxSize);

      mesh.getWorldScale(worldScale);
      mesh.getWorldPosition(worldPos);
      mesh.getWorldQuaternion(worldQuat);
      rotMat4.makeRotationFromQuaternion(worldQuat);
      const objOrigin = worldPos.clone();
      const objRot = new THREE.Matrix3().setFromMatrix4(rotMat4);
      const absScale = new THREE.Vector3(
        Math.abs(worldScale.x) || 1,
        Math.abs(worldScale.y) || 1,
        Math.abs(worldScale.z) || 1,
      );

      const isFlatPlane =
        boxSize.x < 1e-4 || boxSize.y < 1e-4 || boxSize.z < 1e-4;
      let outlineGeo = geo;
      let splitPlantGeo = null;
      if (isFlatPlane) {
        outlineGeo = createFlatBoundaryOutlineGeometry(geo);
        if (!outlineGeo) continue;
        extraGeometries.push(outlineGeo);
      } else {
        addMiteredOutlineNormals(geo);
        if (objectName === "geometry_0" || objectName === "ZZPlant") {
          splitPlantGeo = splitPlantAndPotGeometry(geo, objectName);
          if (splitPlantGeo) {
            extraGeometries.push(splitPlantGeo);
            mesh.geometry = splitPlantGeo;
            outlineGeo = splitPlantGeo;
          }
        }
      }

      if (splitPlantGeo) {
        const potMat = createSceneSurfaceMaterial(
          surfaceSide,
          paperTextures,
          SCENE_OBJECT_COLORS[potObjectName] ?? "#ffffff",
          objOrigin,
          objRot,
        );
        const leafMat = createSceneSurfaceMaterial(
          surfaceSide,
          paperTextures,
          SCENE_OBJECT_COLORS[objectName] ?? "#ffffff",
          objOrigin,
          objRot,
        );
        mesh.material = [potMat, leafMat];
        surfaces.push(
          { objectName: potObjectName, material: potMat },
          { objectName, material: leafMat },
        );
      } else {
        const surfaceMat = createSceneSurfaceMaterial(
          surfaceSide,
          paperTextures,
          SCENE_OBJECT_COLORS[objectName] ?? "#ffffff",
          objOrigin,
          objRot,
        );
        mesh.material = surfaceMat;
        surfaces.push({ objectName, material: surfaceMat });
      }

      const outlineMat = createSketchOutlineMaterial({
        thickness: SCENE_OUTLINE_BASE,
        worldScale: absScale,
        side: isFlatPlane ? THREE.DoubleSide : THREE.BackSide,
      });
      const outlineMesh = new THREE.Mesh(outlineGeo, outlineMat);
      outlineMesh.castShadow = false;
      outlineMesh.receiveShadow = false;
      outlineMesh.raycast = noopRaycast;
      mesh.add(outlineMesh);

      entries.push({ outlineMesh, material: outlineMat });
    }

    return {
      sceneObject: cloned,
      surfaceEntries: surfaces,
      outlineEntries: entries,
      flatOutlineGeometries: extraGeometries,
      floorShaderMaterial: floorMat,
      fogUniforms: sharedFogUniforms,
    };
  }, [scene, paperTextures]);

  useEffect(() => {
    return () => {
      floorShaderMaterial.dispose();
      for (const extraGeo of flatOutlineGeometries) {
        extraGeo.dispose();
      }
      for (const entry of surfaceEntries) {
        entry.material.dispose();
      }
      for (const entry of outlineEntries) {
        entry.material.dispose();
      }
    };
  }, [
    surfaceEntries,
    outlineEntries,
    flatOutlineGeometries,
    floorShaderMaterial,
  ]);

  useEffect(() => {
    updateSceneSurfaceColors(surfaceEntries, SCENE_OBJECT_COLORS);
  }, [surfaceEntries]);

  useEffect(() => {
    updateSceneOutlines(outlineEntries, {
      enabled: outlineEnabled,
      color: outlineColor,
      thicknessScale: outlineThickness,
      wobble: sketchWobble,
    });
  }, [
    outlineEntries,
    outlineEnabled,
    outlineThickness,
    sketchWobble,
    outlineColor,
  ]);

  useEffect(() => {
    updateWavyFogUniforms(fogUniforms, {
      clearRadius,
      ribbonScale,
      ribbonWidth,
      ribbonOpacity,
      ribbonColor,
    });
  }, [
    fogUniforms,
    clearRadius,
    ribbonScale,
    ribbonWidth,
    ribbonOpacity,
    ribbonColor,
  ]);

  return (
    <>
      <primitive object={sceneObject} />
      {!SHOW_CARPET && (
        <mesh
          position={[
            TABLE_CENTER_XZ[0],
            FLOOR_SHADER_Y - 0.0005,
            TABLE_CENTER_XZ[1],
          ]}
          rotation={[-Math.PI / 2, 0, 0]}
          receiveShadow
          raycast={noopRaycast}
        >
          <planeGeometry args={[12, 12, 1, 1]} />
          <shadowMaterial transparent opacity={0.22} />
        </mesh>
      )}
      <mesh
        position={[TABLE_CENTER_XZ[0], FLOOR_SHADER_Y, TABLE_CENTER_XZ[1]]}
        rotation={[-Math.PI / 2, 0, 0]}
        material={floorShaderMaterial}
        raycast={noopRaycast}
      >
        <planeGeometry args={[26, 26, 1, 1]} />
      </mesh>
    </>
  );
};

useGLTF.preload("/book_scene.glb");

const App = () => {
  const [isCalibrationOpen, setIsCalibrationOpen] = useState(false);
  const [isHudOpen, setIsHudOpen] = useState(false);
  const crowdWebcam = useCrowdWebcam({ isCalibrationOpen, isHudOpen });
  const crowdActionsRef = useRef({});
  const crowdTrackingCtrlRef = useRef(null);
  const hudToggleCtrlRef = useRef(null);
  const votingGuiStateRef = useRef(null);

  useEffect(() => {
    crowdActionsRef.current = {
      openCalibration: () => setIsCalibrationOpen((prev) => !prev),
      captureEmpty: () => crowdWebcam.captureEmptyReference(0),
      setTracking: (enabled) => {
        if (enabled && !crowdWebcam.hasReference) {
          crowdWebcam.captureEmptyReference(0);
        } else {
          crowdWebcam.setIsTracking(enabled);
        }
      },
      setHudOpen: (open) => setIsHudOpen(open),
    };
    if (votingGuiStateRef.current) {
      if (crowdTrackingCtrlRef.current) {
        votingGuiStateRef.current.crowdTracking = crowdWebcam.isTracking;
        crowdTrackingCtrlRef.current.updateDisplay();
      }
      if (hudToggleCtrlRef.current) {
        votingGuiStateRef.current.cameraPreview = isHudOpen;
        hudToggleCtrlRef.current.updateDisplay();
      }
    }
  }, [crowdWebcam, isHudOpen]);

  const [params, setParams] = useState({
    openness: 1,
    pageBend: 0.25,
    coverColor: COVER_COLOR,
    outlineEnabled: true,
    outlineThickness: 0.6,
    sketchWobble: 1.5,
    outlineColor: OUTLINE_COLOR,
    replayKey: 0,
    envIntensity: 0.35,
    bgColor: PAPER_SHEET_COLOR,
    showHdriBg: false,
    ambientIntensity: 0.35,
    keyIntensity: 2,
    fillIntensity: 3,
    rimIntensity: 8,
    fogEnabled: false,
    fogNear: 2.8,
    fogFar: 6.2,
    clearRadius: 1.98,
    ribbonScale: 1,
    ribbonWidth: 0.0011,
    ribbonOpacity: 1,
    ribbonColor: DEFAULT_PENCIL_COLOR,
    radialBlurEnabled: true,
    radialBlurAmount: 24,
    radialBlurStart: 32,
    radialBlurEnd: 88,
  });

  useEffect(() => {
    const gui = new GUI({ title: "Book Controls" });
    const state = {
      openness: 1,
      pageBend: 0.25,
      coverColor: COVER_COLOR,
      outlineEnabled: true,
      outlineThickness: 0.6,
      sketchWobble: 1.5,
      outlineColor: OUTLINE_COLOR,
      replayAnim: () =>
        setParams((prev) => ({ ...prev, replayKey: prev.replayKey + 1 })),
      envIntensity: 0.35,
      bgColor: PAPER_SHEET_COLOR,
      showHdriBg: false,
      ambientIntensity: 0.35,
      keyIntensity: 2,
      fillIntensity: 3,
      rimIntensity: 8,
      fogEnabled: false,
      fogNear: 2.8,
      fogFar: 6.2,
      clearRadius: 1.98,
      ribbonScale: 1,
      ribbonWidth: 0.0011,
      ribbonOpacity: 1,
      ribbonColor: DEFAULT_PENCIL_COLOR,
      radialBlurEnabled: true,
      radialBlurAmount: 24,
      radialBlurStart: 32,
      radialBlurEnd: 88,
    };

    const update = () => setParams((prev) => ({ ...prev, ...state }));

    const bookFolder = gui.addFolder("Book");
    bookFolder.add(state, "openness", 0, 1, 0.01).name("Open").onChange(update);
    bookFolder
      .add(state, "pageBend", 0, 0.5, 0.01)
      .name("Page Bend")
      .onChange(update);
    bookFolder
      .addColor(state, "coverColor")
      .name("Cover Color")
      .onChange(update);
    bookFolder.add(state, "replayAnim").name("Replay Anim");

    const outlineFolder = gui.addFolder("Sketch Outline");
    outlineFolder.add(state, "outlineEnabled").name("Enabled").onChange(update);
    outlineFolder
      .add(state, "outlineThickness", 0, 2.5, 0.05)
      .name("Thickness")
      .onChange(update);
    outlineFolder
      .add(state, "sketchWobble", 0, 1.5, 0.05)
      .name("Sketchiness")
      .onChange(update);
    outlineFolder
      .addColor(state, "outlineColor")
      .name("Ink Color")
      .onChange(update);

    const lightFolder = gui.addFolder("Lighting");
    lightFolder
      .add(state, "envIntensity", 0, 2, 0.05)
      .name("HDRI Base")
      .onChange(update);
    lightFolder.addColor(state, "bgColor").name("Background").onChange(update);
    lightFolder.add(state, "showHdriBg").name("Show HDRI BG").onChange(update);
    lightFolder
      .add(state, "ambientIntensity", 0, 1, 0.02)
      .name("Ambient")
      .onChange(update);
    lightFolder
      .add(state, "keyIntensity", 0, 6, 0.1)
      .name("Key Light")
      .onChange(update);
    lightFolder
      .add(state, "fillIntensity", 0, 10, 0.2)
      .name("Fill Light")
      .onChange(update);
    lightFolder
      .add(state, "rimIntensity", 0, 25, 0.5)
      .name("Rim Light")
      .onChange(update);

    const threeFogFolder = gui.addFolder("Fog");
    threeFogFolder.add(state, "fogEnabled").name("Enabled").onChange(update);
    threeFogFolder
      .add(state, "fogNear", 0.5, 8, 0.1)
      .name("Near")
      .onChange(update);
    threeFogFolder
      .add(state, "fogFar", 2, 15, 0.1)
      .name("Far")
      .onChange(update);

    const fogFolder = gui.addFolder("Paper Fog Marks");
    fogFolder
      .add(state, "clearRadius", 0.4, 2.0, 0.02)
      .name("Clear Radius")
      .onChange(update);
    fogFolder
      .add(state, "ribbonScale", 0.2, 2.5, 0.05)
      .name("Spread Scale")
      .onChange(update);
    fogFolder
      .add(state, "ribbonWidth", 0.0005, 0.006, 0.0001)
      .name("Stroke Width")
      .onChange(update);
    fogFolder
      .add(state, "ribbonOpacity", 0, 1, 0.02)
      .name("Pencil Opacity")
      .onChange(update);
    fogFolder
      .addColor(state, "ribbonColor")
      .name("Pencil Color")
      .onChange(update);

    const radialBlurFolder = gui.addFolder("Radial Blur");
    radialBlurFolder
      .add(state, "radialBlurEnabled")
      .name("Enabled")
      .onChange(update);
    radialBlurFolder
      .add(state, "radialBlurAmount", 0, 48, 1)
      .name("Max Blur (px)")
      .onChange(update);
    radialBlurFolder
      .add(state, "radialBlurStart", 0, 80, 1)
      .name("Clear Center %")
      .onChange(update);
    radialBlurFolder
      .add(state, "radialBlurEnd", 20, 120, 1)
      .name("Outer Edge %")
      .onChange(update);

    const votingState = {
      resetStory: () => useStoryStore.getState().resetRows(),
      cameraPreview: false,
      crowdTracking: false,
      openCalibration: () => crowdActionsRef.current.openCalibration(),
      captureEmpty: () => crowdActionsRef.current.captureEmpty(),
    };
    votingGuiStateRef.current = votingState;
    const votingFolder = gui.addFolder("Voting");
    votingFolder.add(votingState, "resetStory").name("Reset Story");
    hudToggleCtrlRef.current = votingFolder
      .add(votingState, "cameraPreview")
      .name("Camera Preview")
      .onChange((value) => crowdActionsRef.current.setHudOpen(value));
    votingFolder
      .add(votingState, "openCalibration")
      .name("Camera Calibration (C)");
    votingFolder.add(votingState, "captureEmpty").name("Capture Empty Floor");
    crowdTrackingCtrlRef.current = votingFolder
      .add(votingState, "crowdTracking")
      .name("Crowd Tracking")
      .onChange((value) => crowdActionsRef.current.setTracking(value));

    const handleKeyDown = (event) => {
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(
          document.activeElement?.tagName,
        )
      ) {
        return;
      }
      if (event.key === "c" || event.key === "C") {
        crowdActionsRef.current.openCalibration();
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      gui.destroy();
    };
  }, []);

  const blurSpan = Math.max(5, params.radialBlurEnd - params.radialBlurStart);
  const radialBlurLayers =
    params.radialBlurEnabled && params.radialBlurAmount > 0
      ? [
          {
            blur: Math.round((params.radialBlurAmount / 3) * 10) / 10,
            start: params.radialBlurStart,
            end: Math.round(params.radialBlurStart + blurSpan * 0.68),
          },
          {
            blur: params.radialBlurAmount,
            start: Math.round(params.radialBlurStart + blurSpan * 0.23),
            end: params.radialBlurStart + blurSpan,
          },
        ]
      : [];

  return (
    <main className="w-screen h-screen relative">
      {isCalibrationOpen && (
        <CalibrationOverlay
          crowdWebcam={crowdWebcam}
          onClose={() => setIsCalibrationOpen(false)}
        />
      )}
      {!isCalibrationOpen && isHudOpen && (
        <CameraPreviewHud
          crowdWebcam={crowdWebcam}
          onOpenCalibration={() => setIsCalibrationOpen(true)}
          onClose={() => setIsHudOpen(false)}
        />
      )}
      <Canvas
        shadows="soft"
        camera={{ position: [-0.1944, 1.7, 1.9] }}
        style={{ background: params.bgColor }}
      >
        {!params.showHdriBg && (
          <color attach="background" args={[params.bgColor]} />
        )}
        {params.fogEnabled && (
          <fog
            attach="fog"
            args={[params.bgColor, params.fogNear, params.fogFar]}
          />
        )}

        <ambientLight intensity={params.ambientIntensity} />

        <directionalLight
          position={[-2.6, 2.2, 1.8]}
          intensity={params.keyIntensity}
          color="#fff0db"
          castShadow
          shadow-mapSize-width={2048}
          shadow-mapSize-height={2048}
          shadow-camera-left={-2}
          shadow-camera-right={2}
          shadow-camera-top={2}
          shadow-camera-bottom={-2}
          shadow-camera-near={0.5}
          shadow-camera-far={8}
          shadow-bias={-0.0001}
          shadow-normalBias={0.002}
        />

        <pointLight
          position={[2.6, 0.9, 2.0]}
          intensity={params.fillIntensity}
          color="#b8d0ff"
        />

        <spotLight
          position={[0.5, 2.6, -2.4]}
          angle={0.65}
          penumbra={0.85}
          intensity={params.rimIntensity}
          color="#fff7ec"
        />

        <OrbitControls
          target={[TABLE_CENTER_XZ[0], TABLE_TOP_Y, TABLE_CENTER_XZ[1]]}
        />

        <Suspense fallback={null}>
          <Environment
            files="/hdri/dancing_hall_1k.hdr"
            background={params.showHdriBg}
            backgroundBlurriness={0.35}
            environmentIntensity={params.envIntensity}
          />
          <BookSceneEnvironment
            outlineEnabled={params.outlineEnabled}
            outlineThickness={params.outlineThickness}
            sketchWobble={params.sketchWobble}
            outlineColor={params.outlineColor}
            clearRadius={params.clearRadius}
            ribbonScale={params.ribbonScale}
            ribbonWidth={params.ribbonWidth}
            ribbonOpacity={params.ribbonOpacity}
            ribbonColor={params.ribbonColor}
          />
          <group
            position={BOOK_POSITION}
            rotation={[-Math.PI / 2, 0, 30]}
            scale={BOOK_TABLE_SCALE}
          >
            <Book
              openness={params.openness}
              pageBend={params.pageBend}
              coverColor={params.coverColor}
              outlineEnabled={params.outlineEnabled}
              outlineThickness={params.outlineThickness}
              sketchWobble={params.sketchWobble}
              outlineColor={params.outlineColor}
            />
          </group>
        </Suspense>
      </Canvas>
      {radialBlurLayers.map((layer, index) => {
        const mask = `radial-gradient(ellipse at center, transparent ${layer.start}%, black ${layer.end}%)`;
        return (
          <div
            key={index}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              backdropFilter: `blur(${layer.blur}px)`,
              WebkitBackdropFilter: `blur(${layer.blur}px)`,
              maskImage: mask,
              WebkitMaskImage: mask,
            }}
          />
        );
      })}
    </main>
  );
};

export default App;
