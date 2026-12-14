import { useTexture } from "@react-three/drei";
import { useCallback, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useBookletThrowPhysics } from "../physics/bookPhysics";
import {
  createSketchOutlineMaterial,
  updateSketchOutlineMaterial,
} from "../shaders/sceneShaders";
import {
  BOOKLET_TABLE_SCALE,
  MAX_TEXTURE_ANISOTROPY,
  OUTLINE_COLOR,
  PAGE_DEPTH,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  PAPER_TEXTURE_PATHS,
} from "../utils/sceneConstants";
import {
  addMiteredOutlineNormals,
  applyLightNeutralMap,
  configurePaperTextures,
  createAttachedOutlineMesh,
  noopRaycast,
} from "../utils/sceneUtils";

const BOOKLET_DEPTH = PAGE_DEPTH * 0.15;
const BOOKLET_CREASE_HALF = BOOKLET_DEPTH * 0.5;
const BOOKLET_FRONT_TEXTURE_PATH = "/booklet/FRONT.png";
const BOOKLET_INNER_TEXTURE_PATH = "/booklet/INNER.png";
const BOOKLET_OUTLINE_BASE = new THREE.Vector3(0.006, 0.006, 0.00025);

// Keeps the back panel flat and stationary on the left side of the table while the
// front cover hinges from closed (+PI, z = BOOKLET_DEPTH..2*BOOKLET_DEPTH) to flat open (0).
const applyBookletOpenness = (mesh, outlineMesh, skeleton, openness) => {
  const foldAngle = (1 - openness) * Math.PI;
  const xOffset = -PAGE_WIDTH * 0.5;

  mesh.position.set(xOffset, 0, 0);
  mesh.rotation.y = 0;
  if (outlineMesh) {
    outlineMesh.position.set(xOffset, 0, 0);
    outlineMesh.rotation.y = 0;
  }
  skeleton.bones[1].rotation.y = 0;
  skeleton.bones[2].rotation.y = foldAngle;
};

/**
 * Foldable, passport-size booklet SkinnedMesh matching the book's page dimensions
 * (`PAGE_WIDTH` x `PAGE_HEIGHT`), using `FRONT.png` on the closed top cover and
 * `INNER.png` mapped across both open interior faces.
 */
export const Booklet = ({
  openness = 0,
  registerApplyOpenness = null,
  outlineEnabled = true,
  outlineThickness = 0.75,
  sketchWobble = 1.5,
  outlineColor = OUTLINE_COLOR,
}) => {
  const paperTextures = useTexture(PAPER_TEXTURE_PATHS, configurePaperTextures);
  const configureBookletSpreadTex = useCallback((tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = MAX_TEXTURE_ANISOTROPY;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
  }, []);
  const frontTexture = useTexture(
    BOOKLET_FRONT_TEXTURE_PATH,
    configureBookletSpreadTex,
  );
  const innerTexture = useTexture(
    BOOKLET_INNER_TEXTURE_PATH,
    configureBookletSpreadTex,
  );

  const { mesh, outlineMesh, outlineMaterial, skeleton, materials } =
    useMemo(() => {
      const buildPanelGeo = (offsetX) => {
        const box = new THREE.BoxGeometry(
          PAGE_WIDTH,
          PAGE_HEIGHT,
          BOOKLET_DEPTH,
          1,
          1,
          1,
        );
        box.translate(offsetX, 0, BOOKLET_CREASE_HALF);
        const nonIndexed = box.toNonIndexed();
        box.dispose();
        addMiteredOutlineNormals(nonIndexed);
        return nonIndexed;
      };

      const leftGeo = buildPanelGeo(-PAGE_WIDTH * 0.5);
      const rightGeo = buildPanelGeo(PAGE_WIDTH * 0.5);

      const leftCount = leftGeo.attributes.position.count;
      const rightCount = rightGeo.attributes.position.count;
      const totalCount = leftCount + rightCount;

      const mergedPos = new Float32Array(totalCount * 3);
      const mergedNorm = new Float32Array(totalCount * 3);
      const mergedUv = new Float32Array(totalCount * 2);
      const mergedOutlineNorm = new Float32Array(totalCount * 3);

      mergedPos.set(leftGeo.attributes.position.array, 0);
      mergedPos.set(rightGeo.attributes.position.array, leftCount * 3);
      mergedNorm.set(leftGeo.attributes.normal.array, 0);
      mergedNorm.set(rightGeo.attributes.normal.array, leftCount * 3);
      mergedUv.set(leftGeo.attributes.uv.array, 0);
      mergedUv.set(rightGeo.attributes.uv.array, leftCount * 2);
      mergedOutlineNorm.set(leftGeo.attributes.outlineNormal.array, 0);
      mergedOutlineNorm.set(
        rightGeo.attributes.outlineNormal.array,
        leftCount * 3,
      );

      leftGeo.dispose();
      rightGeo.dispose();

      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(mergedPos, 3));
      geo.setAttribute("normal", new THREE.BufferAttribute(mergedNorm, 3));
      geo.setAttribute("uv", new THREE.BufferAttribute(mergedUv, 2));
      geo.setAttribute(
        "outlineNormal",
        new THREE.BufferAttribute(mergedOutlineNorm, 3),
      );

      const norm = geo.attributes.normal;
      const uvAttr = geo.attributes.uv;
      const triCount = totalCount / 3;

      const paperIndices = [];
      const frontIndices = [];
      const innerIndices = [];
      const skinIndices = new Array(totalCount * 4).fill(0);
      const skinWeights = new Array(totalCount * 4).fill(0);

      for (let t = 0; t < triCount; t++) {
        const i0 = t * 3;
        const i1 = i0 + 1;
        const i2 = i0 + 2;
        const isLeftPanel = i0 < leftCount;
        const nz = norm.getZ(i0);
        const boneIdx = isLeftPanel ? 2 : 1;

        for (const idx of [i0, i1, i2]) {
          skinIndices[idx * 4] = boneIdx;
          skinWeights[idx * 4] = 1;
        }

        if (nz < -0.5 && isLeftPanel) {
          frontIndices.push(i0, i1, i2);
        } else if (nz > 0.5) {
          // Remap each interior panel half onto the shared 2-page INNER.png spread ([0..0.5] left, [0.5..1] right)
          for (const idx of [i0, i1, i2]) {
            const u = uvAttr.getX(idx);
            uvAttr.setX(idx, isLeftPanel ? u * 0.5 : 0.5 + u * 0.5);
          }
          innerIndices.push(i0, i1, i2);
        } else {
          paperIndices.push(i0, i1, i2);
        }
      }

      const orderedIndex = [...paperIndices, ...frontIndices, ...innerIndices];
      geo.setIndex(orderedIndex);
      geo.clearGroups();
      geo.addGroup(0, paperIndices.length, 0);
      geo.addGroup(paperIndices.length, frontIndices.length, 1);
      geo.addGroup(
        paperIndices.length + frontIndices.length,
        innerIndices.length,
        2,
      );

      geo.setAttribute(
        "skinIndex",
        new THREE.Uint16BufferAttribute(skinIndices, 4),
      );
      geo.setAttribute(
        "skinWeight",
        new THREE.Float32BufferAttribute(skinWeights, 4),
      );

      const boneCenter = new THREE.Bone();
      const boneRight = new THREE.Bone();
      const boneLeft = new THREE.Bone();
      boneRight.position.set(0, 0, 0);
      boneLeft.position.set(0, 0, BOOKLET_DEPTH);
      boneCenter.add(boneRight);
      boneCenter.add(boneLeft);

      const skel = new THREE.Skeleton([boneCenter, boneRight, boneLeft]);

      const paperMat = applyLightNeutralMap(
        new THREE.MeshStandardMaterial({
          ...paperTextures,
          color: "#ffffff",
          emissive: "#faf6f0",
          emissiveIntensity: 0.36,
          roughness: 0.9,
          normalScale: new THREE.Vector2(2.4, 2.4),
        }),
      );

      const frontMat = new THREE.MeshStandardMaterial({
        map: frontTexture,
        emissiveMap: frontTexture,
        emissive: "#ffffff",
        emissiveIntensity: 0.42,
        normalMap: paperTextures.normalMap,
        roughnessMap: paperTextures.roughnessMap,
        color: "#ffffff",
        roughness: 0.9,
        normalScale: new THREE.Vector2(0.35, 0.35),
      });

      const innerMat = new THREE.MeshStandardMaterial({
        map: innerTexture,
        emissiveMap: innerTexture,
        emissive: "#ffffff",
        emissiveIntensity: 0.24,
        normalMap: paperTextures.normalMap,
        roughnessMap: paperTextures.roughnessMap,
        color: "#f5f5f5",
        roughness: 0.9,
        normalScale: new THREE.Vector2(0.35, 0.35),
      });

      const mats = [paperMat, frontMat, innerMat];
      const skinnedMesh = new THREE.SkinnedMesh(geo, mats);
      skinnedMesh.castShadow = true;
      skinnedMesh.receiveShadow = true;
      skinnedMesh.raycast = noopRaycast;
      skinnedMesh.add(boneCenter);
      skinnedMesh.bind(skel);

      const outlineMat = createSketchOutlineMaterial();
      const outline = createAttachedOutlineMesh(
        geo,
        skel,
        skinnedMesh.bindMatrix,
        outlineMat,
      );

      return {
        mesh: skinnedMesh,
        outlineMesh: outline,
        outlineMaterial: outlineMat,
        skeleton: skel,
        materials: mats,
      };
    }, [paperTextures, frontTexture, innerTexture]);

  const applyOpenness = useCallback(
    (nextOpenness) => {
      applyBookletOpenness(mesh, outlineMesh, skeleton, nextOpenness);
    },
    [mesh, outlineMesh, skeleton],
  );

  useEffect(() => {
    registerApplyOpenness?.(applyOpenness);
    applyOpenness(openness);
    return () => {
      registerApplyOpenness?.(null);
    };
  }, [applyOpenness, openness, registerApplyOpenness]);

  useEffect(() => {
    updateSketchOutlineMaterial(outlineMaterial, {
      color: outlineColor,
      baseThickness: BOOKLET_OUTLINE_BASE,
      thicknessScale: outlineThickness,
      wobble: sketchWobble,
    });
  }, [outlineMaterial, outlineThickness, sketchWobble, outlineColor]);

  useEffect(() => {
    return () => {
      skeleton.dispose();
      mesh.geometry.dispose();
      for (const mat of materials) {
        mat.dispose();
      }
      outlineMaterial.dispose();
    };
  }, [mesh, skeleton, materials, outlineMaterial]);

  return (
    <>
      <primitive object={mesh} />
      <primitive object={outlineMesh} visible={outlineEnabled} />
    </>
  );
};

/**
 * Scene-integrated wrapper that keeps the booklet hidden until `active` becomes
 * true (after the ending video completes), then slides it onto the table via Cannon.js.
 */
export const ThrownBooklet = ({
  active = false,
  outlineEnabled = true,
  outlineThickness = 0.75,
  sketchWobble = 1.5,
  outlineColor = OUTLINE_COLOR,
  onRightEdgeChange = null,
  registerJumpTrigger = null,
}) => {
  const groupRef = useRef(null);
  const applyOpennessRef = useRef(null);

  const registerApplyOpenness = useCallback((fn) => {
    applyOpennessRef.current = fn;
  }, []);

  useBookletThrowPhysics({
    groupRef,
    active,
    applyOpennessRef,
    onRightEdgeChange,
    registerJumpTrigger,
  });

  return (
    <group ref={groupRef} visible={false} scale={BOOKLET_TABLE_SCALE}>
      <Booklet
        openness={0}
        registerApplyOpenness={registerApplyOpenness}
        outlineEnabled={outlineEnabled}
        outlineThickness={outlineThickness}
        sketchWobble={sketchWobble}
        outlineColor={outlineColor}
      />
    </group>
  );
};
