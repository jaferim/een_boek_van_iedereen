import * as THREE from "three";
import {
  COVER_OUTLINE_BASE,
  DEFAULT_WORLD_SCALE,
  OUTLINE_COLOR,
} from "../utils/sceneConstants";

const DEFAULT_GABOR_DOMAIN_MIN = new THREE.Vector2(-0.65, -0.65);
const DEFAULT_GABOR_DOMAIN_SIZE = new THREE.Vector2(1.3, 1.3);

const PAINTERLY_RAMP_POSITIONS = [0.0, 0.045, 0.1, 0.34, 0.5, 0.66];

const makePainterlyRamp = (hexColors) =>
  PAINTERLY_RAMP_POSITIONS.map((pos, index) => ({
    pos,
    color: hexColors[Math.min(index, hexColors.length - 1)],
  }));

export const PURPLE_PAINTERLY_RAMP = makePainterlyRamp([
  "#522b87",
  "#6637a6",
  "#7742bc",
  "#844bc9",
  "#a36ce0",
  "#bd95ed",
]);

export const PAINTERLY_MATERIAL_RAMPS = {
  "Material-Purple": PURPLE_PAINTERLY_RAMP,
  "Material-Green": makePainterlyRamp([
    "#26563f",
    "#2e664b",
    "#337153",
    "#387a5a",
    "#62bc8f",
    "#77e2ad",
  ]),
  "Material-Blue": makePainterlyRamp([
    "#335483",
    "#456896",
    "#5878a1",
    "#6b88ac",
    "#7e98b7",
  ]),
  "Material-Yellow": makePainterlyRamp([
    "#a8323a",
    "#c43c45",
    "#d9434e",
    "#e94954",
    "#f48287",
    "#f7aaad",
  ]),
  "Material-Red": makePainterlyRamp([
    "#c81d28",
    "#e33b46",
    "#e96770",
    "#ed8990",
    "#f1a6ab",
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

  const rampColors = Array.from(
    { length: 6 },
    (_, i) =>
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

const renderFullscreenBakeQuad = (
  gl,
  width,
  height,
  type,
  fragmentShader,
  uniforms,
) => {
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
    const makeGaborBakeConfig = (
      gaborScale,
      gaborFrequency,
      minVal,
      spanVal,
    ) => {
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

  return {
    purpleGabor,
    propGabor,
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

/**
 * Creates a cel-shaded toon-sketch cloud material with 3 quantized lighting
 * bands, hand-drawn cross-hatch shadow strokes, and internal contour ink lines.
 */
export const createToonCloudMaterial = ({
  highlightColor = "#ece2f7",
  midColor = "#cab6e3",
  shadowColor = "#9879bf",
  inkColor = "#4a2e42",
} = {}) => {
  const material = new THREE.MeshStandardMaterial({
    color: "#ffffff",
    roughness: 0.95,
    metalness: 0,
    envMapIntensity: 0,
    side: THREE.FrontSide,
    fog: false,
  });

  const uniforms = {
    uCloudHighlight: { value: new THREE.Color(highlightColor) },
    uCloudMid: { value: new THREE.Color(midColor) },
    uCloudShadow: { value: new THREE.Color(shadowColor) },
    uCloudInk: { value: new THREE.Color(inkColor) },
  };
  material.userData.toonCloudUniforms = uniforms;
  material.customProgramCacheKey = () => "toon-sketch-cloud-v1";

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uCloudHighlight = uniforms.uCloudHighlight;
    shader.uniforms.uCloudMid = uniforms.uCloudMid;
    shader.uniforms.uCloudShadow = uniforms.uCloudShadow;
    shader.uniforms.uCloudInk = uniforms.uCloudInk;

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vCloudGeoNormal;`,
      )
      .replace(
        "#include <defaultnormal_vertex>",
        `#include <defaultnormal_vertex>
        vCloudGeoNormal = normalize(transformedNormal);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform vec3 uCloudHighlight;
        uniform vec3 uCloudMid;
        uniform vec3 uCloudShadow;
        uniform vec3 uCloudInk;
        varying vec3 vCloudGeoNormal;`,
      )
      .replace(
        "#include <opaque_fragment>",
        `#include <opaque_fragment>
        {
          float rawLum = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
          float toonFac = clamp((rawLum - 0.04) * 1.18, 0.0, 1.0);
          float bandMid = smoothstep(0.245, 0.255, toonFac);
          float bandHi = smoothstep(0.565, 0.575, toonFac);

          vec3 celCol = mix(uCloudShadow, uCloudMid, bandMid);
          celCol = mix(celCol, uCloudHighlight, bandHi);

          // Subtle internal crease ink line on grazing puff edges
          vec3 cloudViewDir = normalize(vViewPosition);
          float ndotv = abs(dot(normalize(vCloudGeoNormal), cloudViewDir));
          float innerInk = smoothstep(0.24, 0.11, ndotv) * 0.45;

          gl_FragColor.rgb = mix(celCol, uCloudInk, clamp(innerInk, 0.0, 0.68));
        }`,
      );
  };

  return material;
};
