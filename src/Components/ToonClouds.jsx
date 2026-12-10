import { useGSAP } from "@gsap/react";
import { useThree } from "@react-three/fiber";
import gsap from "gsap";
import { memo, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  createSketchOutlineMaterial,
  createToonCloudMaterial,
  updateSketchOutlineMaterial,
} from "../shaders/sceneShaders";
import { OUTLINE_COLOR } from "../utils/sceneConstants";
import { addMiteredOutlineNormals, noopRaycast } from "../utils/sceneUtils";

const CLOUD_INK_COLOR = "#4a2e42";
const CLOUD_OUTLINE_BASE = new THREE.Vector3(0.032, 0.032, 0.032);

const CLOUD_VARIANTS = [
  // Variant 0: tall billowy cumulo-puff cluster
  [
    { x: 0, y: 0.08, z: 0, r: 0.44, sy: 0.96 },
    { x: -0.34, y: -0.02, z: 0.06, r: 0.32, sy: 0.92 },
    { x: 0.35, y: -0.03, z: -0.04, r: 0.33, sy: 0.92 },
    { x: -0.14, y: 0.2, z: -0.16, r: 0.3, sy: 1.0 },
    { x: 0.18, y: 0.16, z: 0.18, r: 0.29, sy: 0.96 },
    { x: -0.18, y: -0.04, z: 0.24, r: 0.25, sy: 0.9 },
  ],
  // Variant 1: elongated volumetric cloud
  [
    { x: -0.12, y: 0.08, z: 0, r: 0.38, sy: 0.95 },
    { x: 0.24, y: 0.05, z: 0.05, r: 0.34, sy: 0.93 },
    { x: 0.54, y: -0.04, z: -0.02, r: 0.26, sy: 0.9 },
    { x: -0.44, y: -0.03, z: 0.04, r: 0.27, sy: 0.9 },
    { x: 0.05, y: 0.2, z: -0.14, r: 0.29, sy: 1.0 },
  ],
  // Variant 2: round pillowy puff
  [
    { x: 0, y: 0.1, z: 0, r: 0.4, sy: 1.0 },
    { x: -0.26, y: -0.01, z: 0.12, r: 0.28, sy: 0.94 },
    { x: 0.26, y: 0, z: -0.1, r: 0.29, sy: 0.94 },
    { x: 0.04, y: -0.02, z: 0.25, r: 0.26, sy: 0.92 },
    { x: -0.06, y: -0.01, z: -0.24, r: 0.25, sy: 0.92 },
  ],
];

const UNITED_CLOUD_LAYOUT = [
  { x: 1.3, y: -0.45, z: -1.25, scale: 1.8, rotX: 0.01, rotY: 1.71, rotZ: -0.29, variant: 1 },
  { x: -2.05, y: -0.2, z: 0.05, scale: 1.65, rotX: -0.04, rotY: -1.24, rotZ: 0.41, variant: 2 },
  { x: -1.55, y: 0, z: 1.3, scale: 1.65, rotX: 0, rotY: -1.19, rotZ: 0, variant: 1 },
  { x: -1.7, y: -0.05, z: -1, scale: 1.05, rotX: 0.96, rotY: 1.56, rotZ: 1.31, variant: 2 },
  { x: -0.2, y: -0.35, z: -1.8, scale: 1.35, rotX: 1.21, rotY: 3.22, rotZ: 0, variant: 1 },
  { x: 0.85, y: -0.05, z: -1.7, scale: 1.05, rotX: 0, rotY: 4.02, rotZ: 0, variant: 0 },
  { x: -1, y: -0.1, z: -1.45, scale: 0.9, rotX: 1.21, rotY: -2.69, rotZ: 0, variant: 0 },
  { x: -0.1, y: -0.6, z: 1.3, scale: 2.2, rotX: 0.26, rotY: -3.14, rotZ: 0, variant: 1 },
  { x: 1.05, y: -0.7, z: 0.4, scale: 1.6, rotX: -0.04, rotY: 2.04, rotZ: 0, variant: 0 },
  { x: 2.65, y: 1.3, z: -1.8, scale: 1.25, rotX: 0.51, rotY: 1.46, rotZ: 0, variant: 0 },
  { x: 2.5, y: 1.1, z: -2.6, scale: 0.85, rotX: 1.21, rotY: 1.06, rotZ: 0, variant: 2 },
  { x: -4.5, y: 1.75, z: 0.17, scale: 1.2, rotX: -0.39, rotY: -3.14, rotZ: 0, variant: 0 },
  { x: -4.2, y: 0.7, z: 1.89, scale: 0.9, rotX: -1.79, rotY: 0.86, rotZ: 0, variant: 2 },
  { x: -3.75, y: -0.6, z: -3.05, scale: 1.55, rotX: 0, rotY: 0.16, rotZ: 0, variant: 0 },
  { x: -1.1, y: 2, z: 2.1, scale: 1.25, rotX: 0, rotY: 2.47, rotZ: 0, variant: 2 },
  { x: 2.1, y: 2, z: -3.85, scale: 1.65, rotX: 0, rotY: 3.28, rotZ: 0, variant: 1 },
  { x: -0.35, y: -1.55, z: -4.5, scale: 1.65, rotX: 0.06, rotY: -0.19, rotZ: 0.06, variant: 2 },
  { x: 3.15, y: 2, z: -0.05, scale: 1.35, rotX: 0, rotY: 0.81, rotZ: 0, variant: 1 },
];

const buildCloudVariantGeometry = (puffs) => {
  const parts = puffs.map(({ x, y, z, r, sy }, puffIdx) => {
    const sphere = new THREE.SphereGeometry(r, 24, 18);
    sphere.scale(1, sy, 1);

    // Subtle organic puff irregularity while keeping full top-to-bottom volume
    const pos = sphere.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const wobble =
        1 +
        0.055 * Math.sin(vx * 9.5 + puffIdx * 1.7) * Math.cos(vz * 8.5 - vy * 6.0);
      const baseY = vy < 0 ? vy * 0.94 : vy;
      pos.setXYZ(i, vx * wobble, baseY * wobble, vz * wobble);
    }

    // Compute smooth vertex normals on the indexed sphere before unindexing so cel bands stay round
    sphere.computeVertexNormals();
    sphere.translate(x, y, z);
    const nonIndexed = sphere.toNonIndexed();
    sphere.dispose();
    return nonIndexed;
  });

  const merged = mergeGeometries(parts, false);
  for (const part of parts) {
    part.dispose();
  }
  addMiteredOutlineNormals(merged);
  return merged;
};

const buildUnitedCloudsGeometry = () => {
  const variantGeos = CLOUD_VARIANTS.map(buildCloudVariantGeometry);
  const posVec = new THREE.Vector3();
  const scaleVec = new THREE.Vector3();
  const euler = new THREE.Euler();
  const quat = new THREE.Quaternion();
  const mat = new THREE.Matrix4();
  const outlineVec = new THREE.Vector3();

  const parts = UNITED_CLOUD_LAYOUT.map((item) => {
    const part = variantGeos[item.variant % variantGeos.length].clone();
    posVec.set(item.x, item.y, item.z);
    scaleVec.setScalar(item.scale);
    euler.set(item.rotX, item.rotY, item.rotZ, "XYZ");
    quat.setFromEuler(euler);
    mat.compose(posVec, quat, scaleVec);
    part.applyMatrix4(mat);

    const outlineAttr = part.attributes.outlineNormal;
    if (outlineAttr) {
      for (let i = 0; i < outlineAttr.count; i++) {
        outlineVec.fromBufferAttribute(outlineAttr, i).applyQuaternion(quat).normalize();
        outlineAttr.setXYZ(i, outlineVec.x, outlineVec.y, outlineVec.z);
      }
    }
    return part;
  });

  for (const variantGeo of variantGeos) {
    variantGeo.dispose();
  }

  const united = mergeGeometries(parts, false);
  for (const part of parts) {
    part.dispose();
  }
  return united;
};

/**
 * Renders the chosen 18-cloud layout united into a single cel-shaded
 * toon-sketch mesh with an ink outline framing the floating room island.
 */
export const ToonClouds = memo(
  ({
    started = false,
    replayKey = 0,
    isAnimComplete = false,
    reversing = false,
    isOrbitActive = false,
    outlineEnabled = true,
    outlineThickness = 0.5,
    sketchWobble = 1.5,
    outlineColor = OUTLINE_COLOR,
  }) => {
    const { invalidate } = useThree();
    const rootRef = useRef(null);

    const { geometry, cloudMaterial, outlineMaterial } = useMemo(() => {
      const geo = buildUnitedCloudsGeometry();
      const mat = createToonCloudMaterial({ inkColor: CLOUD_INK_COLOR });
      const outlineMat = createSketchOutlineMaterial({
        color: outlineColor,
        thickness: CLOUD_OUTLINE_BASE,
        wobble: sketchWobble,
        side: THREE.BackSide,
      });

      return {
        geometry: geo,
        cloudMaterial: mat,
        outlineMaterial: outlineMat,
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      updateSketchOutlineMaterial(outlineMaterial, {
        color: outlineColor,
        baseThickness: CLOUD_OUTLINE_BASE,
        thicknessScale: outlineThickness,
        wobble: sketchWobble,
      });
      invalidate();
    }, [outlineMaterial, outlineColor, outlineThickness, sketchWobble, invalidate]);

    useEffect(() => {
      return () => {
        geometry.dispose();
        cloudMaterial.dispose();
        outlineMaterial.dispose();
      };
    }, [geometry, cloudMaterial, outlineMaterial]);

    // Fade in together with the floating scene island
    useGSAP(
      () => {
        const root = rootRef.current;
        if (!root) return undefined;

        const applyOpacity = (op) => {
          const visible = op > 0.001;
          const opaqueDone = op >= 0.999;
          root.visible = visible;
          for (const mat of [cloudMaterial, outlineMaterial]) {
            if (opaqueDone) {
              mat.opacity = 1;
              mat.transparent = false;
              mat.depthWrite = true;
            } else {
              mat.transparent = true;
              mat.opacity = op;
              mat.depthWrite = true;
            }
          }
          invalidate();
        };

        if (!started) {
          applyOpacity(0);
          return undefined;
        }

        applyOpacity(0);
        const fadeProxy = { opacity: 0 };
        const tween = gsap.to(fadeProxy, {
          opacity: 1,
          delay: 1.85,
          duration: 1.5,
          ease: "power2.out",
          onStart: () => applyOpacity(0.002),
          onUpdate: () => applyOpacity(fadeProxy.opacity),
          onComplete: () => applyOpacity(1),
        });

        return () => {
          tween.kill();
        };
      },
      {
        dependencies: [started, replayKey, cloudMaterial, outlineMaterial, invalidate],
        revertOnUpdate: true,
      },
    );

    // Gentle collective floating bob
    useEffect(() => {
      if (!started) return undefined;
      let elapsed = 0;
      let lastInvalidateAt = 0;

      const tick = (_time, deltaMs) => {
        const root = rootRef.current;
        if (!root?.visible) return;
        const dt = Math.min((deltaMs || 16.67) / 1000, 0.05);
        elapsed += dt;
        root.position.y = Math.sin(elapsed * 0.42) * 0.025;

        if (isAnimComplete && !reversing && !isOrbitActive) {
          const now = performance.now();
          if (now - lastInvalidateAt < 50) return;
          lastInvalidateAt = now;
        }
        invalidate();
      };

      gsap.ticker.add(tick);
      return () => {
        gsap.ticker.remove(tick);
      };
    }, [started, isAnimComplete, reversing, isOrbitActive, invalidate]);

    return (
      <group ref={rootRef} visible={false}>
        <mesh
          geometry={geometry}
          material={cloudMaterial}
          castShadow={false}
          receiveShadow
          raycast={noopRaycast}
        />
        <mesh
          geometry={geometry}
          material={outlineMaterial}
          visible={outlineEnabled}
          castShadow={false}
          receiveShadow={false}
          raycast={noopRaycast}
        />
      </group>
    );
  },
);
