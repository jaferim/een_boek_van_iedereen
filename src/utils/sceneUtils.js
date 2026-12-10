import gsap from "gsap";
import * as THREE from "three";
import { updateSketchOutlineMaterial } from "../shaders/sceneShaders";
import {
  COVER_TOTAL_WIDTH,
  MAX_TEXTURE_ANISOTROPY,
  PAGE_BONE1_POS,
  PAGE_BONE2_POS,
  PAGE_DEPTH,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  SCENE_OUTLINE_BASE,
} from "./sceneConstants";

export const noopRaycast = () => {};

/**
 * Computes mitered per-vertex normals across split mesh faces so an inverted hull
 * expands seamlessly at sharp corners/bevels without over-inflating smooth curves.
 */
export const addMiteredOutlineNormals = (geo) => {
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
 * Builds the shared skinned geometry for all inner pages (pivot at x = 0 spine edge).
 */
export const createSharedPageGeometry = (depth = PAGE_DEPTH) => {
  const geo = new THREE.BoxGeometry(PAGE_WIDTH, PAGE_HEIGHT, depth, 10, 1, 1);
  geo.translate(PAGE_WIDTH / 2, 0, 0);
  addMiteredOutlineNormals(geo);

  const pos = geo.attributes.position;
  const outlineNormal = geo.attributes.outlineNormal;
  if (outlineNormal) {
    for (let i = 0; i < pos.count; i++) {
      if (pos.getX(i) < 1e-4) {
        outlineNormal.setX(i, 0);
      }
    }
  }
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

export const createAttachedOutlineMesh = (
  geo,
  skeleton,
  bindMatrix,
  material,
) => {
  const outlineMesh = new THREE.SkinnedMesh(geo, material);
  outlineMesh.castShadow = false;
  outlineMesh.receiveShadow = false;
  outlineMesh.frustumCulled = false;
  outlineMesh.raycast = noopRaycast;
  outlineMesh.bind(skeleton, bindMatrix);
  return outlineMesh;
};

export const configureTexture = (texture, isColorMap, repeatX = PAGE_WIDTH) => {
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

export const configurePaperTextures = (textures) => {
  textures.forEach((texture, index) => configureTexture(texture, index === 0));
};

export const configureCoverTextures = (textures) => {
  textures.forEach((texture) =>
    configureTexture(texture, false, COVER_TOTAL_WIDTH),
  );
};

export const updateSceneOutlines = (
  entries,
  { enabled, color, thicknessScale, wobble },
) => {
  for (const entry of entries) {
    entry.outlineMesh.visible = enabled;
    if (entry.material?.userData?.outlineUniforms) {
      updateSketchOutlineMaterial(entry.material, {
        color: entry.fixedColor ?? color,
        baseThickness: entry.baseThickness ?? SCENE_OUTLINE_BASE,
        thicknessScale,
        wobble,
      });
    }
  }
};

export const syncRendererShadows = (
  gl,
  shadowAnimated,
  forceUpdate,
  toneMappingExposure,
) => {
  if (typeof toneMappingExposure === "number" && gl) {
    gl.toneMappingExposure = toneMappingExposure;
  }
  if (!gl?.shadowMap) return;
  gl.shadowMap.autoUpdate = shadowAnimated;
  if (shadowAnimated || forceUpdate) {
    gl.shadowMap.needsUpdate = true;
  }
};

/**
 * Builds a V-folded 2-page spread geometry sitting flush above both open
 * spread pages (left page + crease bridge + right page) so full-spread
 * ending animations stretch seamlessly across the open book.
 */
export const createSpreadVideoGeometry = () => {
  const openX = PAGE_DEPTH / 2 + 0.001;
  const openZ = PAGE_DEPTH / 2 + 0.002 + 22 * PAGE_DEPTH * 0.9;
  const readRise = 0.06;
  const lift = PAGE_DEPTH / 2 + 0.004;
  const cosR = Math.cos(readRise);
  const sinR = Math.sin(readRise);
  const halfH = PAGE_HEIGHT / 2;

  const lsX = -openX - sinR * lift;
  const lsZ = openZ + cosR * lift;
  const loX = lsX - cosR * PAGE_WIDTH;
  const loZ = lsZ + sinR * PAGE_WIDTH;

  const rsX = openX + sinR * lift;
  const rsZ = openZ + cosR * lift;
  const roX = rsX + cosR * PAGE_WIDTH;
  const roZ = rsZ + sinR * PAGE_WIDTH;

  const totalWidth = roX - loX;
  const uLs = (lsX - loX) / totalWidth;
  const uRs = (rsX - loX) / totalWidth;

  const positions = new Float32Array([
    loX,
    -halfH,
    loZ,
    lsX,
    -halfH,
    lsZ,
    rsX,
    -halfH,
    rsZ,
    roX,
    -halfH,
    roZ,
    loX,
    halfH,
    loZ,
    lsX,
    halfH,
    lsZ,
    rsX,
    halfH,
    rsZ,
    roX,
    halfH,
    roZ,
  ]);

  const uvs = new Float32Array([
    0,
    0,
    uLs,
    0,
    uRs,
    0,
    1,
    0,
    0,
    1,
    uLs,
    1,
    uRs,
    1,
    1,
    1,
  ]);

  const indices = [0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6];

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
};

export const assignMeshMaterial = (mesh, material) => {
  if (!mesh) return;
  if (material) {
    mesh.material = material;
    mesh.visible = true;
  } else {
    mesh.visible = false;
  }
};

export const setMeshVisibility = (mesh, visible) => {
  if (!mesh) return;
  mesh.visible = visible;
};

export const setMaterialOpacity = (material, opacity) => {
  if (!material) return;
  material.opacity = opacity;
};

export const markTextureNeedsUpdate = (texture) => {
  if (!texture) return;
  texture.needsUpdate = true;
};

export const updateRugWidth = (animEntries, rugWidth) => {
  const rugEntry = animEntries?.find((e) => e.objectName === "Rug");
  if (!rugEntry || !Number.isFinite(rugWidth)) return;
  rugEntry.baseScale.set(rugWidth, 1, rugWidth);
  rugEntry.mesh.scale.set(rugWidth, 1, rugWidth);
};

/**
 * Builds the GSAP intro timeline scaling furniture/plants in before the book
 * drops, then popping the table and carpet into place and animating floor pencil lines.
 * Returns `{ reverse, cleanup }` so the exact timeline can play backward via `reverse()`.
 */
export const precompileSceneShaders = (
  gl,
  r3fScene,
  camera,
  animEntries,
) => {
  if (!gl || !r3fScene || !camera || !animEntries?.length) return;
  const prevVisibility = animEntries.map((entry) => entry.mesh.visible);
  for (const entry of animEntries) {
    entry.mesh.visible = true;
  }
  gl.compile(r3fScene, camera);
  animEntries.forEach((entry, index) => {
    entry.mesh.visible = prevVisibility[index];
  });
};

export const createSceneIntroTimeline = (animEntries, started = true) => {
  const fadeMaterials = [];
  const seenMats = new Set();
  for (const entry of animEntries) {
    entry.mesh.visible = false;
    entry.mesh.scale.copy(entry.baseScale);
    entry.mesh.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat || seenMats.has(mat)) continue;
        seenMats.add(mat);
        fadeMaterials.push({
          mat,
          baseOpacity: mat.opacity ?? 1,
          baseTransparent: Boolean(mat.transparent),
          baseDepthWrite: mat.depthWrite !== false,
        });
      }
    });
  }

  const applyFade = (opacity) => {
    const visible = opacity > 0.001;
    const isOpaqueDone = opacity >= 0.999;
    for (const entry of animEntries) {
      entry.mesh.visible = visible;
    }
    for (const item of fadeMaterials) {
      if (isOpaqueDone) {
        item.mat.opacity = item.baseOpacity;
        item.mat.transparent = item.baseTransparent;
        item.mat.depthWrite = item.baseDepthWrite;
      } else {
        item.mat.transparent = true;
        item.mat.opacity = item.baseOpacity * opacity;
        item.mat.depthWrite = item.baseDepthWrite;
      }
    }
  };

  applyFade(0);

  if (!started) {
    return {
      reverse: ({ onReverseComplete } = {}) => {
        onReverseComplete?.();
      },
      cleanup: () => {
        applyFade(1);
      },
    };
  }

  const sceneTl = gsap.timeline();
  let reverseDelayCall = null;

  if (animEntries.length > 0) {
    const sceneFadeProxy = { opacity: 0 };
    sceneTl.to(
      sceneFadeProxy,
      {
        opacity: 1,
        duration: 1.4,
        ease: "power2.out",
        onStart: () => {
          applyFade(Math.max(0.002, sceneFadeProxy.opacity));
        },
        onUpdate: () => {
          applyFade(THREE.MathUtils.clamp(sceneFadeProxy.opacity, 0, 1));
        },
        onComplete: () => {
          applyFade(1);
        },
        onReverseComplete: () => {
          applyFade(0);
        },
      },
      2.0,
    );
  }

  const reverse = ({ delaySceneSeconds = 3.9, onReverseComplete } = {}) => {
    reverseDelayCall?.kill();
    reverseDelayCall = gsap.delayedCall(delaySceneSeconds, () => {
      reverseDelayCall = null;
      if (sceneTl.duration() <= 0) {
        onReverseComplete?.();
        return;
      }
      sceneTl.eventCallback("onReverseComplete", () => {
        onReverseComplete?.();
      });
      sceneTl.progress(1, true).timeScale(1.6).reverse();
    });
  };

  const cleanup = () => {
    reverseDelayCall?.kill();
    reverseDelayCall = null;
    sceneTl.kill();
    applyFade(1);
    for (const entry of animEntries) {
      entry.mesh.visible = true;
      entry.mesh.scale.copy(entry.baseScale);
    }
  };

  return { reverse, cleanup };
};

/**
 * Desaturates and brightens a concrete color map so it reads as a light,
 * neutral off-white surface without a yellow cast.
 */
export const applyLightNeutralMap = (material) => {
  if (!material) return material;
  material.customProgramCacheKey = () => "light-neutral-concrete-v3";
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <map_fragment>",
      `#include <map_fragment>
      float luma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
      float lifted = pow(max(luma, 0.001), 0.42);
      float contrasted = clamp((lifted - 0.68) * 3.4 + 0.80, 0.42, 1.0);
      diffuseColor.rgb = vec3(contrasted);`,
    );
  };
  return material;
};
