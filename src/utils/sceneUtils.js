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
 * Builds a perimeter ribbon geometry for zero-thickness flat meshes (such as the
 * floor carpet disk) so the existing sketch outline shader can expand outward cleanly.
 */
export const createFlatBoundaryOutlineGeometry = (geo) => {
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
export const createSharedPageGeometry = (depth = PAGE_DEPTH) => {
  const geo = new THREE.BoxGeometry(PAGE_WIDTH, PAGE_HEIGHT, depth, 10, 1, 1);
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

/**
 * Splits potted plant geometries into two submesh index groups so pot and foliage
 * can take separate materials while keeping a single outline mesh.
 */
export function splitPlantAndPotGeometry(geo, objectName) {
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

const FURNITURE_AND_PLANT_ORDER = [
  "Table_Side",
  "Armchair_Green",
  "Armchair_Blue",
  "Armchair_Yellow",
  "Bookshelf_1",
  "Bookshelf_2",
  "Chest",
  "Plant_ZZ",
  "Plant_Monstera_1",
  "Plant_Monstera_2",
  "Inkwell_Quills",
  "Porcelain_Cup",
  "Lamp",
  "Cube.001",
  "Cube.003",
  "Cube",
  "ZZPlant",
  "geometry_0",
];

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

const scheduleMeshScaleIn = (
  timeline,
  entry,
  { startTime, duration, ease },
) => {
  const proxy = { s: 0 };
  timeline.to(
    proxy,
    {
      s: 1,
      duration,
      ease,
      onStart: () => {
        entry.mesh.visible = true;
      },
      onUpdate: () => {
        entry.mesh.scale
          .copy(entry.baseScale)
          .multiplyScalar(Math.max(0, proxy.s));
      },
      onComplete: () => {
        entry.mesh.scale.copy(entry.baseScale);
      },
      onReverseComplete: () => {
        entry.mesh.visible = false;
        entry.mesh.scale.set(0, 0, 0);
      },
    },
    startTime,
  );
};

/**
 * Builds the GSAP intro timeline scaling furniture/plants in before the book
 * drops, then popping the table and carpet into place and animating floor pencil lines.
 * Returns `{ reverse, cleanup }` so the exact timeline can play backward via `reverse()`.
 */
export const createSceneIntroTimeline = (
  animEntries,
  floorPencilUniforms,
  started = true,
  onFloorPencilComplete = null,
) => {
  const carpetEntry = animEntries.find(
    (e) => e.objectName === "Rug" || e.objectName === "Circle.001",
  );
  const tableEntry = animEntries.find(
    (e) => e.objectName === "Table_Main" || e.objectName === "Circle",
  );
  const propEntries = animEntries
    .filter((e) => e !== carpetEntry && e !== tableEntry)
    .sort((a, b) => {
      const ia = FURNITURE_AND_PLANT_ORDER.indexOf(a.objectName);
      const ib = FURNITURE_AND_PLANT_ORDER.indexOf(b.objectName);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

  for (const entry of animEntries) {
    entry.mesh.visible = false;
    entry.mesh.scale.set(0, 0, 0);
  }

  if (floorPencilUniforms?.uDrawProgress) {
    floorPencilUniforms.uDrawProgress.value = 0;
  }

  if (!started) {
    return {
      reverse: ({ onReverseComplete } = {}) => {
        onReverseComplete?.();
      },
      cleanup: () => {},
    };
  }

  const sceneTl = gsap.timeline();
  const pencilTl = gsap.timeline();
  let reverseDelayCall = null;
  let pencilReverseDelayCall = null;

  if (floorPencilUniforms?.uDrawProgress) {
    pencilTl.to(
      floorPencilUniforms.uDrawProgress,
      {
        value: 1,
        duration: 15,
        ease: "power3.out",
        onComplete: () => {
          onFloorPencilComplete?.();
        },
      },
      0,
    );
  } else {
    onFloorPencilComplete?.();
  }

  propEntries.forEach((entry, idx) => {
    scheduleMeshScaleIn(sceneTl, entry, {
      startTime: 1.8 + idx * 0.22,
      duration: 0.85,
      ease: "back.out(1.7)",
    });
  });

  if (tableEntry) {
    scheduleMeshScaleIn(sceneTl, tableEntry, {
      startTime: 2.6,
      duration: 0.75,
      ease: "back.out(1.4)",
    });
  }

  if (carpetEntry) {
    scheduleMeshScaleIn(sceneTl, carpetEntry, {
      startTime: 2,
      duration: 0.75,
      ease: "power2.out",
    });
  }

  const reverse = ({ delaySceneSeconds = 3.9, onReverseComplete } = {}) => {
    reverseDelayCall?.kill();
    pencilReverseDelayCall?.kill();
    pencilReverseDelayCall = gsap.delayedCall(2.2, () => {
      pencilReverseDelayCall = null;
      if (pencilTl.duration() > 0 && pencilTl.progress() > 0) {
        pencilTl.timeScale(4.0).reverse();
      }
    });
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
    pencilReverseDelayCall?.kill();
    pencilReverseDelayCall = null;
    sceneTl.kill();
    pencilTl.kill();
    if (floorPencilUniforms?.uDrawProgress) {
      floorPencilUniforms.uDrawProgress.value = 1;
    }
    for (const entry of animEntries) {
      entry.mesh.visible = true;
      entry.mesh.scale.copy(entry.baseScale);
    }
  };

  return { reverse, cleanup };
};
