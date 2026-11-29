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

const COVER_COLOR = "#f6f6f6";
const OUTLINE_COLOR = "#666666";
const BOOK_TABLE_SCALE = 0.25;
const TABLE_CENTER_XZ = [-0.1944, -0.2101];
const TABLE_TOP_Y = 0.3849;
const COVER_OUTLINE_BASE = new THREE.Vector3(0.015, 0.015, 0.008);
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

/**
 * Creates a BackSide MeshBasicMaterial with smooth mitered extrusion and subtle
 * hand-drawn vertex wobble so the book's outline reads like an ink sketch.
 */
const createSketchOutlineMaterial = ({
  color = OUTLINE_COLOR,
  thickness = COVER_OUTLINE_BASE,
  wobble = 0.75,
  worldScale = DEFAULT_WORLD_SCALE,
} = {}) => {
  const uniforms = {
    uOutlineThickness: { value: thickness.clone() },
    uSketchWobble: { value: wobble },
    uWorldScale: { value: worldScale.clone() },
  };

  const material = new THREE.MeshBasicMaterial({
    color,
    side: THREE.BackSide,
    toneMapped: false,
  });

  material.userData.outlineUniforms = uniforms;
  material.customProgramCacheKey = () => "book-sketch-outline-v3";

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
        color: "#FAF6F0",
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

  // Inward fan curve peaks around mid-open (~0.45) and fades out when fully closed or fully open
  const inwardWeight = Math.sin(openness * Math.PI) * (1 - openness * openness);
  // Reading arch ramps up past ~0.35 so pages settle back down onto the cover when fully open
  const readingWeight = THREE.MathUtils.smoothstep(openness, 0.35, 1.0);
  // Fade HTML spread in only as the two reading pages settle flat
  const htmlOpacity = THREE.MathUtils.smoothstep(openness, 0.85, 1.0);

  return (
    <>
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
    </>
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

const BookSceneEnvironment = ({
  outlineEnabled = true,
  outlineThickness = 1,
  sketchWobble = 0.75,
  outlineColor = OUTLINE_COLOR,
}) => {
  const { scene } = useGLTF("/book_scene.glb");

  const { sceneObject, outlineEntries, plainMaterial } = useMemo(() => {
    const cloned = scene.clone(true);
    cloned.updateMatrixWorld(true);

    const plainMat = new THREE.MeshStandardMaterial({
      color: "#ffffff",
      roughness: 1,
      metalness: 0,
      side: THREE.DoubleSide,
    });

    const meshes = [];
    cloned.traverse((obj) => {
      if (obj.isMesh) meshes.push(obj);
    });

    const entries = [];
    const worldScale = new THREE.Vector3();
    const boxSize = new THREE.Vector3();

    for (const mesh of meshes) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.raycast = noopRaycast;

      // Strip textured/colored plant materials so the whole GLB scene stays clean white matte
      if (
        mesh.material &&
        (mesh.material.map ||
          mesh.material.roughnessMap ||
          mesh.material.metalnessMap ||
          mesh.material.name === "Material_0")
      ) {
        mesh.material = plainMat;
      }

      const geo = mesh.geometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      geo.boundingBox.getSize(boxSize);

      // Skip inverted hull on zero-thickness flat planes (e.g. floor disk)
      if (boxSize.x < 1e-4 || boxSize.y < 1e-4 || boxSize.z < 1e-4) {
        continue;
      }

      addMiteredOutlineNormals(geo);

      mesh.getWorldScale(worldScale);
      const absScale = new THREE.Vector3(
        Math.abs(worldScale.x) || 1,
        Math.abs(worldScale.y) || 1,
        Math.abs(worldScale.z) || 1,
      );

      const outlineMat = createSketchOutlineMaterial({
        thickness: SCENE_OUTLINE_BASE,
        worldScale: absScale,
      });
      const outlineMesh = new THREE.Mesh(geo, outlineMat);
      outlineMesh.castShadow = false;
      outlineMesh.receiveShadow = false;
      outlineMesh.raycast = noopRaycast;
      mesh.add(outlineMesh);

      entries.push({ outlineMesh, material: outlineMat });
    }

    return {
      sceneObject: cloned,
      outlineEntries: entries,
      plainMaterial: plainMat,
    };
  }, [scene]);

  useEffect(() => {
    return () => {
      plainMaterial.dispose();
      for (const entry of outlineEntries) {
        entry.material.dispose();
      }
    };
  }, [outlineEntries, plainMaterial]);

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

  return <primitive object={sceneObject} />;
};

useGLTF.preload("/book_scene.glb");

const App = () => {
  const [isCalibrationOpen, setIsCalibrationOpen] = useState(false);
  const [isHudOpen, setIsHudOpen] = useState(true);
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
    outlineThickness: 1,
    sketchWobble: 0.75,
    outlineColor: OUTLINE_COLOR,
    replayKey: 0,
    envIntensity: 0.6,
    showHdriBg: false,
    ambientIntensity: 0,
    keyIntensity: 1.9,
    fillIntensity: 3.2,
    rimIntensity: 4.5,
  });

  useEffect(() => {
    const gui = new GUI({ title: "Book Controls" });
    const state = {
      openness: 1,
      pageBend: 0.25,
      coverColor: COVER_COLOR,
      outlineEnabled: true,
      outlineThickness: 1,
      sketchWobble: 0.75,
      outlineColor: OUTLINE_COLOR,
      replayAnim: () =>
        setParams((prev) => ({ ...prev, replayKey: prev.replayKey + 1 })),
      envIntensity: 0.35,
      showHdriBg: false,
      ambientIntensity: 0.05,
      keyIntensity: 2.4,
      fillIntensity: 3.5,
      rimIntensity: 10,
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

    const votingState = {
      resetStory: () => useStoryStore.getState().resetRows(),
      cameraPreview: true,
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
      <Canvas shadows="soft" camera={{ position: [-0.1944, 1.7, 1.9] }}>
        <ambientLight intensity={params.ambientIntensity} />

        <directionalLight
          position={[-2.6, 2.2, 1.8]}
          intensity={params.keyIntensity}
          color="#fff0db"
          castShadow
          shadow-mapSize-width={2048}
          shadow-mapSize-height={2048}
          shadow-camera-left={-2.5}
          shadow-camera-right={2.5}
          shadow-camera-top={2.5}
          shadow-camera-bottom={-2.5}
          shadow-camera-near={0.5}
          shadow-camera-far={10}
          shadow-bias={-0.0003}
          shadow-normalBias={0.008}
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
    </main>
  );
};

export default App;
