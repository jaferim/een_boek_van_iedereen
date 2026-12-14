import { useTexture } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import gsap from "gsap";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import {
  BOOKLET_CTA_RIGHT_SHIFT,
  BOOKLET_FADE_DELAY,
  BOOKLET_FADE_DURATION,
  BOOK_ROTATION_Z,
  MAX_TEXTURE_ANISOTROPY,
  TABLE_CENTER_XZ,
  TABLE_TOP_Y,
} from "../utils/sceneConstants";
import { noopRaycast } from "../utils/sceneUtils";

const CTA_TEXTURE_PATH = "/booklet/cta.png";
const CTA_IMAGE_W = 646;
const CTA_IMAGE_H = 558;

const CTA_PLANE_WIDTH = 0.305;
const CTA_PLANE_HEIGHT = CTA_PLANE_WIDTH * (CTA_IMAGE_H / CTA_IMAGE_W);

// Positioned in table-plane screen coordinates directly to the right of the booklet.
const CTA_OFFSET_RIGHT = 0.135 + BOOKLET_CTA_RIGHT_SHIFT;
const CTA_OFFSET_UP = 0.012;
const CTA_ETCH_Y = TABLE_TOP_Y + 0.00018;

const CTA_LEFT_CAM_RIGHT = CTA_OFFSET_RIGHT - CTA_PLANE_WIDTH * 0.5;
const CTA_RIGHT_CAM_RIGHT = CTA_OFFSET_RIGHT + CTA_PLANE_WIDTH * 0.5;
const CTA_HIDDEN_SWIPE_X = 1.5;

const BOOK_BASE_QUAT = new THREE.Quaternion().setFromEuler(
  new THREE.Euler(-Math.PI / 2, 0, BOOK_ROTATION_Z, "XYZ"),
);

const CTA_WORLD_POSITION = (() => {
  const rightVec = new THREE.Vector3(1, 0, 0).applyQuaternion(BOOK_BASE_QUAT);
  const upVec = new THREE.Vector3(0, 1, 0).applyQuaternion(BOOK_BASE_QUAT);
  return new THREE.Vector3(TABLE_CENTER_XZ[0], CTA_ETCH_Y, TABLE_CENTER_XZ[1])
    .addScaledVector(rightVec, CTA_OFFSET_RIGHT)
    .addScaledVector(upVec, CTA_OFFSET_UP);
})();

const createCtaWipeMaterial = (ctaTexture, swipeUniform, fadeUniform) => {
  const material = new THREE.MeshBasicMaterial({
    map: ctaTexture,
    toneMapped: false,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    fog: false,
  });

  material.customProgramCacheKey = () => "table-cta-clean-wipe-v2";
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSwipeCamRight = swipeUniform;
    shader.uniforms.uFadeAlpha = fadeUniform;
    shader.uniforms.uCtaLeftRight = {
      value: new THREE.Vector2(CTA_LEFT_CAM_RIGHT, CTA_RIGHT_CAM_RIGHT),
    };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec2 vCtaUv;`,
      )
      .replace(
        "#include <uv_vertex>",
        `#include <uv_vertex>
        vCtaUv = uv;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uSwipeCamRight;
        uniform float uFadeAlpha;
        uniform vec2 uCtaLeftRight;
        varying vec2 vCtaUv;`,
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        float fragCamRight = mix(uCtaLeftRight.x, uCtaLeftRight.y, vCtaUv.x);
        float wipeMask = smoothstep(
          uSwipeCamRight - 0.008,
          uSwipeCamRight + 0.022,
          fragCamRight
        );
        diffuseColor.a *= wipeMask * uFadeAlpha;`,
      );
  };

  return material;
};

/**
 * Displays `/booklet/cta.png` cleanly on top of `Table_Main` to the right of
 * the booklet, wiped into view from right to left as the booklet slides past.
 */
export const TableCtaEtching = ({ active = false, swipeEdgeRef = null }) => {
  const { invalidate } = useThree();
  const meshRef = useRef(null);
  const swipeUniformRef = useRef(null);
  const fadeUniformRef = useRef(null);
  const ctaTexture = useTexture(CTA_TEXTURE_PATH, (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = MAX_TEXTURE_ANISOTROPY;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
  });

  const { geometry, material, swipeUniform, fadeUniform } = useMemo(() => {
    const geo = new THREE.PlaneGeometry(CTA_PLANE_WIDTH, CTA_PLANE_HEIGHT);
    const uniform = { value: CTA_HIDDEN_SWIPE_X };
    const alphaUniform = { value: 1 };
    const mat = createCtaWipeMaterial(ctaTexture, uniform, alphaUniform);

    return {
      geometry: geo,
      material: mat,
      swipeUniform: uniform,
      fadeUniform: alphaUniform,
    };
  }, [ctaTexture]);

  useEffect(() => {
    swipeUniformRef.current = swipeUniform;
    fadeUniformRef.current = fadeUniform;
    return () => {
      swipeUniformRef.current = null;
      fadeUniformRef.current = null;
    };
  }, [swipeUniform, fadeUniform]);

  useEffect(() => {
    if (!active) {
      if (swipeUniformRef.current) {
        swipeUniformRef.current.value = CTA_HIDDEN_SWIPE_X;
      }
      if (fadeUniformRef.current) {
        fadeUniformRef.current.value = 1;
      }
      if (meshRef.current) {
        meshRef.current.visible = false;
      }
      invalidate();
      return undefined;
    }

    if (fadeUniformRef.current) {
      fadeUniformRef.current.value = 1;
    }
    const tween = gsap.to(fadeUniformRef.current, {
      value: 0,
      delay: BOOKLET_FADE_DELAY,
      duration: BOOKLET_FADE_DURATION,
      ease: "power2.inOut",
      onUpdate: () => invalidate(),
      onComplete: () => {
        if (meshRef.current) {
          meshRef.current.visible = false;
        }
        invalidate();
      },
    });
    return () => {
      tween.kill();
    };
  }, [active, invalidate]);

  useEffect(() => {
    return () => {
      geometry.dispose();
      material.dispose();
    };
  }, [geometry, material]);

  useFrame(() => {
    const mesh = meshRef.current;
    const uniform = swipeUniformRef.current;
    if (!mesh || !uniform) return;

    if (!active) {
      if (mesh.visible) {
        mesh.visible = false;
      }
      return;
    }

    const edge = swipeEdgeRef?.current;
    const nextSwipeX = Number.isFinite(edge) ? edge : CTA_HIDDEN_SWIPE_X;
    uniform.value = nextSwipeX;
    const alpha = fadeUniformRef.current?.value ?? 1;
    mesh.visible = nextSwipeX < CTA_RIGHT_CAM_RIGHT + 0.04 && alpha > 0.002;
  });

  return (
    <mesh
      ref={meshRef}
      geometry={geometry}
      material={material}
      position={[
        CTA_WORLD_POSITION.x,
        CTA_WORLD_POSITION.y,
        CTA_WORLD_POSITION.z,
      ]}
      quaternion={[
        BOOK_BASE_QUAT.x,
        BOOK_BASE_QUAT.y,
        BOOK_BASE_QUAT.z,
        BOOK_BASE_QUAT.w,
      ]}
      visible={false}
      receiveShadow={false}
      castShadow={false}
      renderOrder={0}
      raycast={noopRaycast}
    />
  );
};
