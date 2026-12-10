import { useGSAP } from "@gsap/react";
import { Html, OrbitControls, useGLTF, useTexture } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import gsap from "gsap";
import GUI from "lil-gui";
import {
  Suspense,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as THREE from "three";
import { RectAreaLightUniformsLib } from "three/examples/jsm/lights/RectAreaLightUniformsLib.js";
import { BookEndingSpread } from "./Components/BookEndingSpread";
import { BookSpreadHtml } from "./Components/BookSpreadHtml";
import { ThrownBooklet } from "./Components/Booklet";
import { CalibrationOverlay } from "./Components/CalibrationOverlay";
import { CameraPreviewHud } from "./Components/CameraPreviewHud";
import { SceneSky } from "./Components/SceneSky";
import { TableCtaEtching } from "./Components/TableCtaEtching";
import { ToonClouds } from "./Components/ToonClouds";
import { BeginningText } from "./Components/svgs/BeginningScene";
import { useCrowdWebcam } from "./hooks/useCrowdWebcam";
import { useBookDropPhysics } from "./physics/bookPhysics";
import {
  PAINTERLY_MATERIAL_RAMPS,
  PURPLE_PAINTERLY_RAMP,
  bakeSceneShaderMaps,
  createPainterlySceneMaterial,
  createSketchOutlineMaterial,
  setPainterlyGaborMap,
  updateMaterialColor,
  updatePainterlyMaterialRamp,
  updateSketchOutlineMaterial,
} from "./shaders/sceneShaders";
import useStoryStore from "./store/useStoryStore";
import storyData from "./utils/data";
import {
  BEGINNING_SCENE_LINGER,
  BOOK_FRONT_TEXTURE_PATH,
  BOOK_TABLE_SCALE,
  CAMERA_OVERHEAD_TARGET,
  CAMERA_OVERHEAD_TARGET_VECTOR,
  CAMERA_OVERHEAD_VECTOR,
  CAMERA_REVERSE_DURATION,
  CAMERA_TARGET,
  COVER_BEVEL,
  COVER_COLOR,
  COVER_DEPTH,
  COVER_OUTLINE_BASE,
  COVER_TEXTURE_PATHS,
  COVER_TOTAL_WIDTH,
  DEFAULT_CAMERA_POSITION,
  HINGE_RADIUS,
  MAX_TEXTURE_ANISOTROPY,
  OUTLINE_COLOR,
  PAGE_BONE1_POS,
  PAGE_BONE2_POS,
  PAGE_DEPTH,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  PAPER_SHEET_COLOR,
  PAPER_TEXTURE_PATHS,
  REVERSE_ZOOM_DELAY,
  SCENE_BASE_COLORS,
  SPINE_WIDTH,
  SVG_HTML_DISTANCE,
  TOTAL_PAGES,
  getEndingVideoForCharacter,
} from "./utils/sceneConstants";
import {
  addMiteredOutlineNormals,
  applyLightNeutralMap,
  configureCoverTextures,
  configurePaperTextures,
  createAttachedOutlineMesh,
  createSceneIntroTimeline,
  createSharedPageGeometry,
  noopRaycast,
  precompileSceneShaders,
  refreshShadowMap,
  syncRendererShadows,
  updateRugWidth,
  updateSceneOutlines,
} from "./utils/sceneUtils";

/**
 * A page component using a 3-bone SkinnedMesh so it can curve smoothly
 * from the spine to the outer edge. Bones & transforms are driven imperatively by Book.
 */
const PAGE_OUTLINE_BASE = new THREE.Vector3(0.006, 0.006, 0.0012);

const Page = ({
  depth = PAGE_DEPTH,
  geometry,
  material,
  outlineMaterial = null,
  outlineEnabled = true,
  faceSide = null,
  castShadow = false,
  registerPage,
  pageIndex,
  children = null,
}) => {
  const groupRef = useRef(null);

  const { mesh, outlineMesh, skeleton } = useMemo(() => {
    const bone0 = new THREE.Bone();
    const bone1 = new THREE.Bone();
    const bone2 = new THREE.Bone();
    bone0.position.set(0, 0, 0);
    bone1.position.set(PAGE_BONE1_POS, 0, 0);
    bone2.position.set(PAGE_BONE2_POS - PAGE_BONE1_POS, 0, 0);
    bone0.add(bone1);
    bone1.add(bone2);

    const skel = new THREE.Skeleton([bone0, bone1, bone2]);

    const skinnedMesh = new THREE.SkinnedMesh(geometry, material);
    skinnedMesh.castShadow = castShadow;
    skinnedMesh.receiveShadow = true;
    skinnedMesh.raycast = noopRaycast;

    skinnedMesh.add(bone0);
    skinnedMesh.bind(skel);

    const outline = outlineMaterial
      ? createAttachedOutlineMesh(
          geometry,
          skel,
          skinnedMesh.bindMatrix,
          outlineMaterial,
        )
      : null;

    return { mesh: skinnedMesh, outlineMesh: outline, skeleton: skel };
  }, [geometry, material, outlineMaterial, castShadow]);

  useEffect(() => {
    registerPage?.(pageIndex, {
      group: groupRef.current,
      bones: skeleton.bones,
    });
    return () => {
      registerPage?.(pageIndex, null);
      skeleton.dispose();
    };
  }, [pageIndex, registerPage, skeleton]);

  return (
    <group ref={groupRef}>
      <primitive object={mesh} />
      {outlineMesh && (
        <primitive object={outlineMesh} visible={outlineEnabled} />
      )}

      {faceSide && children && (
        <Html
          transform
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
 */
const BookCover = ({
  textures,
  frontTexture = null,
  color = COVER_COLOR,
  outlineEnabled = true,
  outlineThickness = 1,
  sketchWobble = 0.75,
  outlineColor = OUTLINE_COLOR,
  registerCoverBones = null,
}) => {
  const { invalidate } = useThree();
  const { mesh, leatherMaterial, materials, outlineMesh, outlineMaterial, skeleton } =
    useMemo(() => {
    const halfSpine = SPINE_WIDTH / 2;
    const widthSegments = 48;
    const heightSegments = 3;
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

    const skel = new THREE.Skeleton([boneCenter, boneRight, boneLeft]);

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

    const uvAttr = geo.attributes.uv;
    const oldIndex = geo.getIndex();
    const leatherIndices = [];
    const frontIndices = [];
    const frontBoardWidth = Math.max(0.001, halfW - halfSpine);

    if (oldIndex) {
      const idxArr = oldIndex.array;
      for (let t = 0; t < idxArr.length; t += 3) {
        const i0 = idxArr[t];
        const i1 = idxArr[t + 1];
        const i2 = idxArr[t + 2];
        const avgNz =
          (geoNorm.getZ(i0) + geoNorm.getZ(i1) + geoNorm.getZ(i2)) / 3;
        const avgX = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
        if (avgNz < -0.5 && avgX <= -halfSpine && frontTexture) {
          frontIndices.push(i0, i1, i2);
          for (const vi of [i0, i1, i2]) {
            const u = THREE.MathUtils.clamp(
              (-pos.getX(vi) - halfSpine) / frontBoardWidth,
              0,
              1,
            );
            const v = THREE.MathUtils.clamp(
              (pos.getY(vi) + halfH) / coverHeight,
              0,
              1,
            );
            uvAttr.setXY(vi, u, v);
          }
        } else {
          leatherIndices.push(i0, i1, i2);
        }
      }
      uvAttr.needsUpdate = true;
      geo.setIndex([...leatherIndices, ...frontIndices]);
      geo.clearGroups();
      geo.addGroup(0, leatherIndices.length, 0);
      if (frontIndices.length > 0) {
        geo.addGroup(leatherIndices.length, frontIndices.length, 1);
      }
    }

    const mat = new THREE.MeshStandardMaterial({
      ...textures,
      color: COVER_COLOR,
      roughness: 0.75,
      normalScale: new THREE.Vector2(1.4, 1.4),
      wireframe: false,
    });
    const mats = [mat];
    if (frontIndices.length > 0 && frontTexture) {
      const frontMat = new THREE.MeshStandardMaterial({
        map: frontTexture,
        normalMap: textures.normalMap,
        roughnessMap: textures.roughnessMap,
        color: "#ffffff",
        roughness: 0.75,
        normalScale: new THREE.Vector2(0.5, 0.5),
      });
      mats.push(frontMat);
    }

    const skinnedMesh = new THREE.SkinnedMesh(geo, mats.length > 1 ? mats : mat);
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
      leatherMaterial: mat,
      materials: mats,
      outlineMesh: outline,
      outlineMaterial: outlineMat,
      skeleton: skel,
    };
  }, [textures, frontTexture]);

  useEffect(() => {
    registerCoverBones?.(skeleton.bones);
    return () => {
      registerCoverBones?.(null);
      skeleton.dispose();
      mesh.geometry.dispose();
      for (const m of materials) {
        m.dispose();
      }
      outlineMaterial.dispose();
    };
  }, [registerCoverBones, mesh, materials, outlineMaterial, skeleton]);

  useEffect(() => {
    leatherMaterial.color.set(color);
  }, [leatherMaterial, color]);

  useEffect(() => {
    updateSketchOutlineMaterial(outlineMaterial, {
      color: outlineColor,
      baseThickness: COVER_OUTLINE_BASE,
      thicknessScale: outlineThickness,
      wobble: sketchWobble,
    });
    invalidate();
  }, [outlineMaterial, outlineThickness, sketchWobble, outlineColor, invalidate]);

  return (
    <>
      <primitive object={mesh} />
      <primitive object={outlineMesh} visible={outlineEnabled} />
    </>
  );
};

const INNER_PAGE_COUNT = TOTAL_PAGES - 2;
const RENDER_LEAF_COUNT = 26;
const STACK_SPAN_WIDTH = (INNER_PAGE_COUNT - 1) * PAGE_DEPTH;
const RENDER_LEAF_INDICES = Array.from(
  { length: RENDER_LEAF_COUNT },
  (_, i) => i,
);

const Book = ({
  opennessRef,
  registerApplyOpenness = null,
  pageBend = 0.25,
  coverColor = COVER_COLOR,
  replayKey = 0,
  showHtml = false,
  endingStage = "idle",
  endingVideoSrc = null,
  onEndingComplete = null,
  outlineEnabled = true,
  outlineThickness = 1,
  sketchWobble = 0.75,
  outlineColor = OUTLINE_COLOR,
}) => {
  // Load and configure paper & leather textures once for the whole book instead of per page
  const { gl, invalidate } = useThree();
  const paperTextures = useTexture(PAPER_TEXTURE_PATHS, configurePaperTextures);
  const coverTextures = useTexture(COVER_TEXTURE_PATHS, configureCoverTextures);
  const frontTexture = useTexture(BOOK_FRONT_TEXTURE_PATH, (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = MAX_TEXTURE_ANISOTROPY;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
  });

  useLayoutEffect(() => {
    refreshShadowMap(gl);
    invalidate();
  }, [gl, invalidate]);

  const rootGroupRef = useRef(null);
  const coverBonesRef = useRef(null);
  const pageEntriesRef = useRef([]);
  const lastAppliedOpennessRef = useRef(-1);

  const registerCoverBones = useCallback((bones) => {
    coverBonesRef.current = bones;
    if (bones) {
      lastAppliedOpennessRef.current = -1;
    }
  }, []);

  const registerPage = useCallback((idx, entry) => {
    pageEntriesRef.current[idx] = entry;
    if (entry) {
      lastAppliedOpennessRef.current = -1;
    }
  }, []);

  const pageGeometry = useMemo(() => createSharedPageGeometry(PAGE_DEPTH), []);

  const pageMaterial = useMemo(
    () =>
      applyLightNeutralMap(
        new THREE.MeshStandardMaterial({
          ...paperTextures,
          color: "#ffffff",
          roughness: 0.9,
          normalScale: new THREE.Vector2(2.4, 2.4),
        }),
      ),
    [paperTextures],
  );

  const pageOutlineMaterial = useMemo(() => createSketchOutlineMaterial(), []);

  useEffect(() => {
    updateSketchOutlineMaterial(pageOutlineMaterial, {
      color: outlineColor,
      baseThickness: PAGE_OUTLINE_BASE,
      thicknessScale: outlineThickness,
      wobble: sketchWobble,
    });
    invalidate();
  }, [
    pageOutlineMaterial,
    outlineThickness,
    sketchWobble,
    outlineColor,
    invalidate,
  ]);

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
    lastAppliedOpennessRef.current = -1;
  }, [pageBend, replayKey]);

  const applyOpennessPose = useCallback(
    (openness) => {
      const root = rootGroupRef.current;
      if (!root) return;

      const coverFold = (1 - openness) * (Math.PI / 2);
      const halfSpine = SPINE_WIDTH / 2;
      const closedLiftZ = halfSpine * Math.sin(coverFold);
      const closedOffsetX = halfSpine * (1 - Math.cos(coverFold));

      root.position.set(closedOffsetX, 0, closedLiftZ);
      root.rotation.y = coverFold;

      const coverBones = coverBonesRef.current;
      if (coverBones) {
        coverBones[1].rotation.y = -coverFold;
        coverBones[2].rotation.y = coverFold;
      }

      const inwardWeight =
        Math.sin(openness * Math.PI) * (1 - openness * openness);
      const readingWeight = THREE.MathUtils.smoothstep(openness, 0.35, 1.0);
      const halfCount = RENDER_LEAF_COUNT / 2;
      const fullHalfCount = INNER_PAGE_COUNT / 2;
      const leafStep = STACK_SPAN_WIDTH / (RENDER_LEAF_COUNT - 1);

      for (let p = 0; p < RENDER_LEAF_COUNT; p++) {
        const entry = pageEntriesRef.current[p];
        if (!entry || !entry.group) continue;

        const isRight = p < halfCount;
        const sideSign = isRight ? 1 : -1;
        const isSpreadPage = p === halfCount - 1 || p === halfCount;
        const t = isRight
          ? p / (halfCount - 1)
          : (RENDER_LEAF_COUNT - 1 - p) / (halfCount - 1);

        const stackX = ((RENDER_LEAF_COUNT - 1) / 2 - p) * leafStep;
        const openX = sideSign * (PAGE_DEPTH / 2 + 0.001);
        const xPos = THREE.MathUtils.lerp(stackX, openX, openness);
        const openZ =
          PAGE_DEPTH / 2 + 0.002 + t * ((fullHalfCount - 1) * PAGE_DEPTH * 0.9);
        const zPos = openness * openZ;

        const fanRise = 0.02 + Math.pow(t, 1.2) * 0.85;
        const readRise = isSpreadPage ? 0.06 : 0.01 + t * 0.04;
        const openRise = THREE.MathUtils.lerp(fanRise, readRise, readingWeight);
        const openRot = isRight ? -openRise : -Math.PI + openRise;
        const pageRotation = THREE.MathUtils.lerp(
          -Math.PI / 2,
          openRot,
          openness,
        );

        const inwardBend = -sideSign * t * (pageBend * 1.4) * inwardWeight;
        const archFactor = isSpreadPage ? 0 : readingWeight;
        const readBend1 = sideSign * (0.004 + t * 0.024) * archFactor;
        const readBend2 = sideSign * (0.002 + t * 0.012) * archFactor;
        const bend1 = (inwardBend * 0.65 + readBend1) * openness;
        const bend2 = (inwardBend * 0.35 + readBend2) * openness;

        entry.group.position.set(xPos, 0, zPos);
        entry.group.rotation.y = pageRotation;
        if (entry.bones) {
          entry.bones[1].rotation.y = bend1;
          entry.bones[2].rotation.y = bend2;
        }
      }
    },
    [pageBend],
  );

  const applyOpennessIfChanged = useCallback(
    (nextOpenness) => {
      if (nextOpenness === lastAppliedOpennessRef.current) return;
      lastAppliedOpennessRef.current = nextOpenness;
      applyOpennessPose(nextOpenness);
    },
    [applyOpennessPose],
  );

  useEffect(() => {
    registerApplyOpenness?.(applyOpennessIfChanged);
    lastAppliedOpennessRef.current = opennessRef?.current ?? 0;
    applyOpennessPose(lastAppliedOpennessRef.current);
    invalidate();
    return () => {
      registerApplyOpenness?.(null);
    };
  }, [
    applyOpennessIfChanged,
    applyOpennessPose,
    invalidate,
    opennessRef,
    registerApplyOpenness,
  ]);

  return (
    <group ref={rootGroupRef}>
      <BookCover
        textures={coverTextures}
        frontTexture={frontTexture}
        color={coverColor}
        outlineEnabled={outlineEnabled}
        outlineThickness={outlineThickness}
        sketchWobble={sketchWobble}
        outlineColor={outlineColor}
        registerCoverBones={registerCoverBones}
      />

      {RENDER_LEAF_INDICES.map((p) => {
        const halfCount = RENDER_LEAF_COUNT / 2;
        const isRightSpread = p === halfCount - 1;
        const isLeftSpread = p === halfCount;
        const isSpreadPage = isRightSpread || isLeftSpread;
        const faceSide = isRightSpread ? "front" : isLeftSpread ? "back" : null;
        const isOuterPage = p === 0 || p === RENDER_LEAF_COUNT - 1;

        return (
          <Page
            key={p}
            pageIndex={p}
            registerPage={registerPage}
            depth={PAGE_DEPTH}
            geometry={pageGeometry}
            material={pageMaterial}
            outlineMaterial={pageOutlineMaterial}
            outlineEnabled={outlineEnabled}
            faceSide={faceSide}
            castShadow={isOuterPage || isSpreadPage}
          >
            {isSpreadPage && showHtml && endingStage !== "video" && (
              <BookSpreadHtml
                side={isLeftSpread ? "left" : "right"}
                opacity={1}
                isFadingOut={endingStage === "fading"}
                replayKey={replayKey}
              />
            )}
          </Page>
        );
      })}
      {showHtml && endingStage !== "idle" && endingVideoSrc && (
        <BookEndingSpread
          key={`${replayKey}-${endingVideoSrc}`}
          videoSrc={endingVideoSrc}
          playing={endingStage === "video"}
          onEnded={onEndingComplete}
        />
      )}
    </group>
  );
};

const SCENE_INVERTED_STROKE_BASE = new THREE.Vector3(-0.0065, -0.0065, -0.0065);

const BookSceneEnvironment = ({
  replayKey = 0,
  started = true,
  reversing = false,
  isAnimComplete = false,
  isOrbitActive = false,
  outlineEnabled = true,
  outlineThickness = 1,
  sketchWobble = 0.75,
  outlineColor = OUTLINE_COLOR,
  objectColors = SCENE_BASE_COLORS,
  tableColor = null,
  rugWidth = 1.2,
}) => {
  const { scene } = useGLTF("/book_scene_advanced.glb");
  const { scene: r3fScene, gl, camera, invalidate } = useThree();

  const {
    sceneObject,
    outlineEntries,
    painterlyEntries,
    wavePhaseUniform,
    rugMaterial,
    animEntries,
    disposableMaterials,
    disposableGeometries,
  } = useMemo(() => {
    const cloned = scene.clone(true);
    cloned.updateMatrixWorld(true);

    const sharedWavePhaseUniform = { value: 0 };

    const entries = [];
    const painterlyMats = [];
    let rugMatRef = null;
    const animatedObjects = [];
    const extraMaterials = [];
    const extraGeometries = [];
    const bboxSize = new THREE.Vector3();

    for (const node of cloned.children) {
      if (node.isCamera) {
        node.visible = false;
        continue;
      }

      const objectName = node.userData?.name || node.name;

      if (objectName === "Inkwell_Quills") {
        node.position.set(-0.305, node.position.y, -0.465);
        node.rotation.y += 0.52;
      }

      if (objectName === "Porcelain_Cup") {
        node.position.x -= 0.045;
        node.position.z -= 0.055;
      }

      if (objectName === "Table_Side" || objectName === "Lamp") {
        node.position.y -= 0.089;
      }

      let isSceneObject = false;
      node.traverse((obj) => {
        if (!obj.isMesh) return;
        obj.raycast = noopRaycast;

        const matName = obj.material?.name;
        if (matName === "Material" || matName === "Outline_White") {
          isSceneObject = true;
          obj.castShadow = false;
          obj.receiveShadow = false;
          if (objectName === "Rug") {
            const rugOutlineMat = new THREE.MeshBasicMaterial({
              color: OUTLINE_COLOR,
              side: obj.material?.side ?? THREE.FrontSide,
              toneMapped: false,
              fog: false,
            });
            obj.material = rugOutlineMat;
            extraMaterials.push(rugOutlineMat);
            entries.push({ outlineMesh: obj, material: rugOutlineMat });
            return;
          }
          addMiteredOutlineNormals(obj.geometry);
          const outlineMat = createSketchOutlineMaterial({
            color: OUTLINE_COLOR,
            thickness: SCENE_INVERTED_STROKE_BASE,
            wobble: 0.75,
            side: obj.material?.side ?? THREE.FrontSide,
          });
          obj.material = outlineMat;
          extraMaterials.push(outlineMat);
          entries.push({
            outlineMesh: obj,
            material: outlineMat,
            baseThickness: SCENE_INVERTED_STROKE_BASE,
          });
          return;
        }

        isSceneObject = true;
        if (objectName === "Rug") {
          obj.castShadow = false;
          obj.receiveShadow = true;
          const rugMat = new THREE.MeshStandardMaterial({
            color: new THREE.Color(SCENE_BASE_COLORS.Rug),
            roughness: 0.92,
            metalness: 0.0,
            side: obj.material?.side ?? THREE.DoubleSide,
          });
          obj.material = rugMat;
          rugMatRef = rugMat;
          extraMaterials.push(rugMat);
          return;
        }

        const geo = obj.geometry;
        if (!geo.boundingBox) geo.computeBoundingBox();
        geo.boundingBox.getSize(bboxSize);

        const isPurple = matName === "Material-Purple";
        const rampStops =
          PAINTERLY_MATERIAL_RAMPS[matName] ?? PURPLE_PAINTERLY_RAMP;
        const painterlyMat = createPainterlySceneMaterial({
          side: obj.material?.side ?? THREE.DoubleSide,
          bboxMin: geo.boundingBox.min,
          bboxSize,
          rampStops,
          waveWarp: isPurple ? 0.24 : 0.08,
          wavePhaseUniform: sharedWavePhaseUniform,
          ...(isPurple && {
            gaborScale: 1.65,
            gaborFrequency: 2.8,
            gaborOffsetScale: 1.1,
          }),
        });
        obj.material = painterlyMat;
        painterlyMats.push({ objectName, matName, material: painterlyMat });
        extraMaterials.push(painterlyMat);
        obj.castShadow =
          objectName !== "Bookshelf_1" && objectName !== "Bookshelf_2";
        obj.receiveShadow = true;
      });

      if (objectName === "Table_Main") {
        const shadowCatcherGeo = new THREE.CircleGeometry(0.52, 48);
        const shadowCatcherMat = new THREE.ShadowMaterial({
          color: "#2f2238",
          opacity: 0.11,
          transparent: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });
        const shadowCatcher = new THREE.Mesh(
          shadowCatcherGeo,
          shadowCatcherMat,
        );
        shadowCatcher.position.set(0, 0.2195, 0);
        shadowCatcher.rotation.x = -Math.PI / 2;
        shadowCatcher.receiveShadow = true;
        shadowCatcher.castShadow = false;
        shadowCatcher.raycast = noopRaycast;
        shadowCatcher.renderOrder = 1;
        node.add(shadowCatcher);
        extraGeometries.push(shadowCatcherGeo);
        extraMaterials.push(shadowCatcherMat);
      }

      if (isSceneObject || node.isMesh || node.children.length > 0) {
        animatedObjects.push({
          mesh: node,
          objectName,
          baseScale: node.scale.clone(),
        });
      }
    }

    return {
      sceneObject: cloned,
      outlineEntries: entries,
      painterlyEntries: painterlyMats,
      wavePhaseUniform: sharedWavePhaseUniform,
      rugMaterial: rugMatRef,
      animEntries: animatedObjects,
      disposableMaterials: extraMaterials,
      disposableGeometries: extraGeometries,
    };
  }, [scene]);

  useEffect(() => {
    const bakedMaps = bakeSceneShaderMaps(gl);
    if (bakedMaps) {
      for (const { matName, material } of painterlyEntries) {
        const gaborEntry =
          matName === "Material-Purple"
            ? bakedMaps.purpleGabor
            : bakedMaps.propGabor;
        if (gaborEntry) {
          setPainterlyGaborMap(
            material,
            gaborEntry.texture,
            gaborEntry.domainMin,
            gaborEntry.domainSize,
          );
        }
      }
    }
    precompileSceneShaders(gl, r3fScene, camera, animEntries);
    refreshShadowMap(gl);
    invalidate();
    return () => {
      for (const { material } of painterlyEntries) {
        setPainterlyGaborMap(material, null);
      }
      bakedMaps?.dispose();
    };
  }, [animEntries, camera, gl, invalidate, painterlyEntries, r3fScene, sceneObject]);

  useLayoutEffect(() => {
    refreshShadowMap(gl);
    invalidate();
  }, [gl, sceneObject, invalidate]);

  const introTimelineCtrlRef = useRef(null);

  useGSAP(
    () => {
      const ctrl = createSceneIntroTimeline(animEntries, started);
      introTimelineCtrlRef.current = ctrl;
      return () => {
        if (introTimelineCtrlRef.current === ctrl) {
          introTimelineCtrlRef.current = null;
        }
        ctrl.cleanup();
      };
    },
    {
      dependencies: [animEntries, replayKey, started],
      revertOnUpdate: true,
    },
  );

  useEffect(() => {
    return () => {
      for (const extraGeo of disposableGeometries) {
        extraGeo.dispose();
      }
      for (const extraMat of disposableMaterials) {
        extraMat.dispose();
      }
    };
  }, [disposableGeometries, disposableMaterials]);

  useEffect(() => {
    updateRugWidth(animEntries, rugWidth);
  }, [animEntries, rugWidth]);

  useGSAP(
    () => {
      if (!started || painterlyEntries.length === 0) return undefined;
      const waveProxy = { phase: wavePhaseUniform.value };
      let lastInvalidateAt = 0;
      const tween = gsap.to(waveProxy, {
        phase: waveProxy.phase + Math.PI * 2,
        duration: 400,
        repeat: -1,
        ease: "none",
        onUpdate: () => {
          wavePhaseUniform.value = waveProxy.phase;
          if (isAnimComplete && !reversing && !isOrbitActive) {
            const now = performance.now();
            if (now - lastInvalidateAt < 50) return;
            lastInvalidateAt = now;
          }
          invalidate();
        },
      });
      return () => {
        tween.kill();
      };
    },
    {
      dependencies: [
        started,
        painterlyEntries,
        wavePhaseUniform,
        isAnimComplete,
        reversing,
        isOrbitActive,
        invalidate,
      ],
    },
  );

  const tableColorProxyRef = useRef(
    new THREE.Color(SCENE_BASE_COLORS["Material-Purple"]),
  );

  useEffect(() => {
    if (rugMaterial && objectColors.Rug) {
      updateMaterialColor(rugMaterial, objectColors.Rug);
    }
    for (const { objectName, matName, material } of painterlyEntries) {
      if (objectName === "Table_Main") continue;
      const baseColor = objectColors[matName];
      if (!baseColor) continue;
      updatePainterlyMaterialRamp(
        material,
        baseColor,
        PAINTERLY_MATERIAL_RAMPS[matName] ?? PURPLE_PAINTERLY_RAMP,
      );
    }
    invalidate();
  }, [objectColors, painterlyEntries, rugMaterial, invalidate]);

  useGSAP(
    () => {
      const targetHex =
        tableColor ??
        objectColors["Material-Purple"] ??
        SCENE_BASE_COLORS["Material-Purple"];
      const target = new THREE.Color(targetHex);
      if (
        Math.abs(tableColorProxyRef.current.r - target.r) < 1e-4 &&
        Math.abs(tableColorProxyRef.current.g - target.g) < 1e-4 &&
        Math.abs(tableColorProxyRef.current.b - target.b) < 1e-4
      ) {
        return undefined;
      }
      const applyTableColor = () => {
        const hex = `#${tableColorProxyRef.current.getHexString()}`;
        for (const { objectName, matName, material } of painterlyEntries) {
          if (objectName !== "Table_Main") continue;
          updatePainterlyMaterialRamp(
            material,
            hex,
            PAINTERLY_MATERIAL_RAMPS[matName] ?? PURPLE_PAINTERLY_RAMP,
          );
        }
        invalidate();
      };

      const tween = gsap.to(tableColorProxyRef.current, {
        r: target.r,
        g: target.g,
        b: target.b,
        duration: 0.45,
        ease: "power2.out",
        onUpdate: applyTableColor,
      });

      return () => {
        tween.kill();
      };
    },
    {
      dependencies: [
        tableColor,
        objectColors["Material-Purple"],
        painterlyEntries,
        invalidate,
      ],
    },
  );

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

useGLTF.preload("/book_scene_advanced.glb");

const AnimatedDroppingBook = ({
  replayKey,
  manualOpenKey,
  started = true,
  reversing = false,
  opennessRef,
  showHtml,
  endingStage,
  endingVideoSrc,
  onEndingComplete,
  coverColor,
  outlineEnabled,
  outlineThickness,
  sketchWobble,
  outlineColor,
  onOpennessUiSync,
  onBookOpenChange,
  onBeginningLeftBehind,
  onBeginningReenter,
  onBookOutOfSightReset,
  onBookLandImpact,
  onReverseComplete,
  onAnimComplete,
}) => {
  const groupRef = useRef(null);
  const opennessApplyRef = useRef(null);

  const registerApplyOpenness = useCallback((fn) => {
    opennessApplyRef.current = fn;
  }, []);

  useBookDropPhysics({
    groupRef,
    opennessRef,
    opennessApplyRef,
    replayKey,
    manualOpenKey,
    started,
    reversing,
    onOpennessUiSync,
    onBookOpenChange,
    onBeginningLeftBehind,
    onBeginningReenter,
    onBookOutOfSightReset,
    onBookLandImpact,
    onReverseComplete,
    onAnimComplete,
  });

  return (
    <group ref={groupRef} scale={BOOK_TABLE_SCALE}>
      <Book
        opennessRef={opennessRef}
        registerApplyOpenness={registerApplyOpenness}
        showHtml={showHtml}
        endingStage={endingStage}
        endingVideoSrc={endingVideoSrc}
        onEndingComplete={onEndingComplete}
        coverColor={coverColor}
        replayKey={replayKey}
        outlineEnabled={outlineEnabled}
        outlineThickness={outlineThickness}
        sketchWobble={sketchWobble}
        outlineColor={outlineColor}
      />
    </group>
  );
};

const SVG_HTML_DISTANCE_FACTOR = 10;

/**
 * Places BeginningText as a transformed Drei Html layer along the overhead
 * camera ray in the bottom-left corner so it stays fixed in 3D world space
 * and gets left behind outside/behind the camera frustum as the camera descends.
 */
const BeginningSceneHtml = memo(() => {
  const { camera, size } = useThree();

  const { position, quaternion, scale } = useMemo(() => {
    const dirToTarget = CAMERA_OVERHEAD_TARGET_VECTOR.clone()
      .sub(CAMERA_OVERHEAD_VECTOR)
      .normalize();
    const pos = CAMERA_OVERHEAD_VECTOR.clone().addScaledVector(
      dirToTarget,
      SVG_HTML_DISTANCE,
    );
    const camZ = dirToTarget.clone().negate();
    const camX = new THREE.Vector3(0, 1, 0).cross(camZ).normalize();
    const camY = new THREE.Vector3().crossVectors(camZ, camX).normalize();
    const quat = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(camX, camY, camZ),
    );

    const fovDeg = camera.fov || 75;
    const frustumHeight =
      2 * SVG_HTML_DISTANCE * Math.tan((fovDeg * Math.PI) / 360);
    const htmlWorldRatio = SVG_HTML_DISTANCE_FACTOR / 400;
    const s = frustumHeight / (Math.max(1, size.height) * htmlWorldRatio);

    return {
      position: [pos.x, pos.y, pos.z],
      quaternion: [quat.x, quat.y, quat.z, quat.w],
      scale: s,
    };
  }, [camera.fov, size.height]);

  return (
    <group position={position} quaternion={quaternion} scale={scale}>
      <Html
        transform
        distanceFactor={SVG_HTML_DISTANCE_FACTOR}
        zIndexRange={[10, 0]}
        pointerEvents="none"
        style={{
          width: `${size.width}px`,
          height: `${size.height}px`,
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "flex-start",
          paddingLeft: "1.5rem",
          paddingBottom: "1.5rem",
          boxSizing: "border-box",
          pointerEvents: "none",
        }}
      >
        <BeginningText
          style={{
            width: "clamp(200px, 27vw, 475px)",
            maxWidth: "100%",
            height: "auto",
            display: "block",
          }}
        />
      </Html>
    </group>
  );
});

/**
 * Coordinates demand-mode invalidations and static shadow map caching so idle
 * periods consume near-zero GPU work while keeping sliders and orbit crisp.
 */
const SceneController = ({
  shadowAnimated,
  shadowTriggerKey,
  invalidateKey,
  sceneThreeRef,
}) => {
  const { gl, invalidate, camera, controls } = useThree();

  useEffect(() => {
    if (sceneThreeRef) {
      sceneThreeRef.current = { camera, controls };
    }
  }, [sceneThreeRef, camera, controls]);

  useEffect(() => {
    syncRendererShadows(gl, shadowAnimated, shadowTriggerKey > 0);
    invalidate();
  }, [gl, invalidate, shadowAnimated, shadowTriggerKey, invalidateKey]);

  return null;
};

RectAreaLightUniformsLib.init();

/**
 * Transitions the scene background from the original light paper color to the
 * target background color as the camera starts zooming in, and back on reverse.
 */
const BackgroundTransition = ({
  started,
  reversing,
  showBeginningOverlay,
  isAnimComplete,
  targetBgColor,
  bgColorRef,
  mainRef,
}) => {
  const { invalidate } = useThree();
  const colorRef = useRef(new THREE.Color(PAPER_SHEET_COLOR));
  const reverseOverlayVisible = reversing && showBeginningOverlay;

  useGSAP(
    () => {
      const applyColor = () => {
        if (bgColorRef?.current) {
          bgColorRef.current.copy(colorRef.current);
        }
        if (mainRef?.current) {
          mainRef.current.style.backgroundColor = `#${colorRef.current.getHexString()}`;
        }
        invalidate();
      };

      if (!started) {
        colorRef.current.set(PAPER_SHEET_COLOR);
        applyColor();
        return undefined;
      }

      if (reversing && !reverseOverlayVisible) {
        return undefined;
      }

      const target = new THREE.Color(
        reversing ? PAPER_SHEET_COLOR : targetBgColor,
      );
      if (
        Math.abs(colorRef.current.r - target.r) < 1e-4 &&
        Math.abs(colorRef.current.g - target.g) < 1e-4 &&
        Math.abs(colorRef.current.b - target.b) < 1e-4
      ) {
        applyColor();
        return undefined;
      }
      const duration = reversing ? 1.8 : isAnimComplete ? 0.25 : 1.5;

      const tween = gsap.to(colorRef.current, {
        r: target.r,
        g: target.g,
        b: target.b,
        duration,
        ease: reversing ? "power2.out" : "power2.inOut",
        onUpdate: applyColor,
      });

      return () => {
        tween.kill();
      };
    },
    {
      dependencies: [
        started,
        reversing,
        reverseOverlayVisible,
        isAnimComplete,
        targetBgColor,
      ],
    },
  );

  return null;
};
const SCENE_LIGHT_AIM_TARGET = [-0.06, 0.35, -0.27];
const CENTER_SPOT_TARGET_POS = [-0.06, 0, -0.27];
const CENTER_SPOT_HEIGHT = 3.5;
const CENTER_SPOT_ANGLE = 0.27;
const CENTER_SPOT_DEFAULT_INTENSITY = 2.5;
const BOOKLET_LIGHT_DIM_FACTOR = 0.62;
const BOOKLET_LIGHT_DIM_DURATION = 0.65;
const DIR_LIGHT_DEFAULT_INTENSITY = 0.62;

/**
 * Orients a Three.js RectAreaLight so its local -Z emission axis aims at `target`.
 */
const AimedRectAreaLight = ({
  lightRef = null,
  position,
  target = SCENE_LIGHT_AIM_TARGET,
  width,
  height,
  intensity,
  color,
}) => {
  const internalRef = useRef(null);
  const resolvedRef = lightRef ?? internalRef;

  useLayoutEffect(() => {
    resolvedRef.current?.lookAt(target[0], target[1], target[2]);
  }, [position, target, resolvedRef]);

  return (
    <rectAreaLight
      ref={resolvedRef}
      position={position}
      width={width}
      height={height}
      intensity={intensity}
      color={color}
    />
  );
};

/**
 * Aims the overhead spotlight straight down through the center of the table and rug.
 */
const CenterSpotLight = ({ lightRef = null, intensity }) => {
  const target = useMemo(() => {
    const obj = new THREE.Object3D();
    obj.position.set(...CENTER_SPOT_TARGET_POS);
    return obj;
  }, []);

  return (
    <>
      <primitive object={target} />
      <spotLight
        ref={lightRef}
        position={[
          CENTER_SPOT_TARGET_POS[0],
          CENTER_SPOT_HEIGHT,
          CENTER_SPOT_TARGET_POS[2],
        ]}
        target={target}
        angle={CENTER_SPOT_ANGLE}
        penumbra={0.55}
        decay={1.4}
        distance={9}
        intensity={intensity}
        color="#fff7ec"
        visible={intensity > 0}
        castShadow={intensity > 0}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-near={0.5}
        shadow-camera-far={7}
        shadow-bias={-0.0002}
        shadow-normalBias={0.002}
        shadow-radius={5.5}
      />
    </>
  );
};

const SceneLights = ({
  area1Intensity,
  area2Intensity,
  centerSpotIntensity,
  reversing = false,
  dimActive = false,
}) => {
  const { invalidate } = useThree();
  const area1Ref = useRef(null);
  const dirRef = useRef(null);
  const area2Ref = useRef(null);
  const spotRef = useRef(null);
  const dimFactorRef = useRef(1);
  const baseIntensitiesRef = useRef({
    area1: area1Intensity,
    dir: DIR_LIGHT_DEFAULT_INTENSITY,
    area2: area2Intensity,
    spot: centerSpotIntensity,
  });

  useEffect(() => {
    baseIntensitiesRef.current = {
      area1: area1Intensity,
      dir: DIR_LIGHT_DEFAULT_INTENSITY,
      area2: area2Intensity,
      spot: centerSpotIntensity,
    };
    const f = dimFactorRef.current;
    if (area1Ref.current) area1Ref.current.intensity = area1Intensity * f;
    if (dirRef.current)
      dirRef.current.intensity = DIR_LIGHT_DEFAULT_INTENSITY * f;
    if (area2Ref.current) area2Ref.current.intensity = area2Intensity * f;
    if (spotRef.current) spotRef.current.intensity = centerSpotIntensity * f;
    invalidate();
  }, [area1Intensity, area2Intensity, centerSpotIntensity, invalidate]);

  const applyDimFactor = useCallback(
    (factor) => {
      dimFactorRef.current = factor;
      const base = baseIntensitiesRef.current;
      if (area1Ref.current) area1Ref.current.intensity = base.area1 * factor;
      if (dirRef.current) dirRef.current.intensity = base.dir * factor;
      if (area2Ref.current) area2Ref.current.intensity = base.area2 * factor;
      if (spotRef.current) spotRef.current.intensity = base.spot * factor;
      invalidate();
    },
    [invalidate],
  );

  // Dim lights at the exact moment the book clears the table and the table turns purple
  useGSAP(
    () => {
      if (!dimActive) return undefined;
      const proxy = { factor: dimFactorRef.current };
      const dimTween = gsap.to(proxy, {
        factor: BOOKLET_LIGHT_DIM_FACTOR,
        duration: BOOKLET_LIGHT_DIM_DURATION,
        ease: "power2.out",
        onUpdate: () => applyDimFactor(proxy.factor),
        onComplete: () => applyDimFactor(BOOKLET_LIGHT_DIM_FACTOR),
      });
      return () => {
        dimTween.kill();
      };
    },
    { dependencies: [dimActive, applyDimFactor] },
  );

  // Return lights smoothly to full strength while the camera zooms out
  useGSAP(
    () => {
      const proxy = { factor: dimFactorRef.current };
      if (!reversing) {
        if (Math.abs(dimFactorRef.current - 1) < 1e-4) {
          applyDimFactor(1);
          return undefined;
        }
        const restoreTween = gsap.to(proxy, {
          factor: 1,
          duration: 0.9,
          ease: "power2.out",
          onUpdate: () => applyDimFactor(proxy.factor),
          onComplete: () => applyDimFactor(1),
        });
        return () => {
          restoreTween.kill();
        };
      }

      const progressProxy = { t: 0 };
      let startFactor = dimFactorRef.current;
      const returnTween = gsap.to(progressProxy, {
        t: 1,
        delay: REVERSE_ZOOM_DELAY,
        duration: CAMERA_REVERSE_DURATION * 0.9,
        ease: "power2.inOut",
        onStart: () => {
          startFactor = dimFactorRef.current;
        },
        onUpdate: () => {
          applyDimFactor(
            THREE.MathUtils.lerp(startFactor, 1, progressProxy.t),
          );
        },
        onComplete: () => applyDimFactor(1),
      });
      return () => {
        returnTween.kill();
      };
    },
    { dependencies: [reversing, applyDimFactor] },
  );

  return (
    <>
      <AimedRectAreaLight
        lightRef={area1Ref}
        position={[-0.7, 2.7, 1.5]}
        width={3.6}
        height={2.4}
        intensity={area1Intensity}
        color="#fff4e4"
      />
      <directionalLight
        ref={dirRef}
        position={[-0.9, 2.2, 1.6]}
        intensity={DIR_LIGHT_DEFAULT_INTENSITY}
        color="#fff4e4"
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-near={0.5}
        shadow-camera-far={7}
        shadow-camera-left={-1.4}
        shadow-camera-right={1.4}
        shadow-camera-top={1.4}
        shadow-camera-bottom={-1.4}
        shadow-bias={-0.0006}
        shadow-normalBias={0.012}
        shadow-radius={5.5}
      />
      <AimedRectAreaLight
        lightRef={area2Ref}
        position={[1.3, 2.4, -1.8]}
        width={3.2}
        height={2.4}
        intensity={area2Intensity}
        color="#eef3ff"
      />
      <CenterSpotLight lightRef={spotRef} intensity={centerSpotIntensity} />
    </>
  );
};

const HUD_STORAGE_KEY = "ebvi-camera-hud-open-v1";

const loadSavedHudOpen = () => {
  try {
    return localStorage.getItem(HUD_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
};

const App = () => {
  const mainRef = useRef(null);
  const bgColorRef = useRef(null);
  const [isCalibrationOpen, setIsCalibrationOpen] = useState(false);
  const [isHudOpen, setIsHudOpen] = useState(loadSavedHudOpen);
  const [showBeginningOverlay, setShowBeginningOverlay] = useState(true);
  const opennessRef = useRef(0);
  const [isBookOpen, setIsBookOpen] = useState(false);
  const [isReversing, setIsReversing] = useState(false);
  const [isReverseTableReset, setIsReverseTableReset] = useState(false);
  const [isOrbitActive, setIsOrbitActive] = useState(false);
  const sceneThreeRef = useRef(null);
  const orbitEndTimerRef = useRef(null);

  const [params, setParams] = useState({
    isAnimComplete: false,
    isIntroStarted: false,
    coverColor: COVER_COLOR,
    outlineEnabled: true,
    outlineThickness: 0.55,
    sketchWobble: 1.5,
    outlineColor: OUTLINE_COLOR,
    replayKey: 0,
    manualOpenKey: 0,
    bgColor: PAPER_SHEET_COLOR,
    area1Intensity: 0.9,
    area2Intensity: 1.7,
    centerSpotIntensity: CENTER_SPOT_DEFAULT_INTENSITY,
    purpleColor: SCENE_BASE_COLORS["Material-Purple"],
    greenColor: SCENE_BASE_COLORS["Material-Green"],
    blueColor: SCENE_BASE_COLORS["Material-Blue"],
    yellowColor: SCENE_BASE_COLORS["Material-Yellow"],
    redColor: SCENE_BASE_COLORS["Material-Red"],
    rugColor: SCENE_BASE_COLORS.Rug,
    rugWidth: 1.2,
    radialBlurEnabled: true,
    radialBlurAmount: 21,
    radialBlurStart: 70,
    radialBlurEnd: 88,
    skyTurbidity: 0,
    skyRayleigh: 1.35,
    skyMieCoefficient: 0.004,
    skyMieDirectionalG: 0.82,
    skySunElevation: 10,
    skySunAzimuth: 180,
    skyCloudCoverage: 0.45,
    skyCloudDensity: 0.13,
    skyCloudElevation: 0,
    skyShowSunDisc: false,
    skyTintColor: "#bc58d0",
    skyTintStrength: 0.71,
    orbitEnabled: false,
  });

  const isStoryComplete = useStoryStore((state) =>
    state.rowStates.every((status) => status === "filled-in"),
  );
  const isVoteTransitioning = useStoryStore((state) =>
    Boolean(state.voteFeedback),
  );
  const hoveredVoteColor = useStoryStore((state) => state.hoveredColor);
  const voteFeedbackColorKey = useStoryStore(
    (state) => state.voteFeedback?.colorKey ?? null,
  );
  const lastFilledVoteColor = useStoryStore((state) => {
    const lastFilledIdx = state.rowStates.lastIndexOf("filled-in");
    if (lastFilledIdx === -1) return null;
    const optionIdx = state.selectedOptions[lastFilledIdx] ?? 0;
    return storyData[lastFilledIdx]?.options?.[optionIdx]?.color ?? null;
  });
  const winningTableColor = useMemo(() => {
    const activeColorVar =
      voteFeedbackColorKey === "red"
        ? "var(--color-red)"
        : voteFeedbackColorKey === "blue"
          ? "var(--color-blue)"
          : voteFeedbackColorKey === "green"
            ? "var(--color-green)"
            : (hoveredVoteColor ?? lastFilledVoteColor);
    if (activeColorVar === "var(--color-red)") return "#8f383b";
    if (activeColorVar === "var(--color-blue)") return "#36528c";
    if (activeColorVar === "var(--color-green)") return "#2c6b49";
    return null;
  }, [hoveredVoteColor, voteFeedbackColorKey, lastFilledVoteColor]);
  const bookletRightEdgeRef = useRef(Infinity);
  const bookletJumpTriggerRef = useRef(null);
  const handleBookletRightEdgeChange = useCallback((edge) => {
    bookletRightEdgeRef.current = edge;
  }, []);
  const registerBookletJumpTrigger = useCallback((fn) => {
    bookletJumpTriggerRef.current = fn;
  }, []);
  const handleBookLandImpact = useCallback(() => {
    bookletJumpTriggerRef.current?.();
  }, []);
  const selectedCharacterSlot = useStoryStore(
    (state) =>
      storyData[0]?.options?.[state.selectedOptions[0] ?? 0]?.slotText ?? "",
  );
  const endingVideoSrc = getEndingVideoForCharacter(selectedCharacterSlot);
  const endingSessionKey =
    isBookOpen && isStoryComplete ? `${params.replayKey}-ending` : null;
  const [endingTimerState, setEndingTimerState] = useState({
    key: null,
    stage: "linger",
  });

  useGSAP(
    () => {
      if (!endingSessionKey) return undefined;
      const tl = gsap.timeline();
      tl.call(
        () => setEndingTimerState({ key: endingSessionKey, stage: "fading" }),
        null,
        4.0,
      );
      tl.call(
        () => setEndingTimerState({ key: endingSessionKey, stage: "video" }),
        null,
        4.6,
      );
      return undefined;
    },
    { dependencies: [endingSessionKey], revertOnUpdate: true },
  );

  const currentEndingStage = !endingSessionKey
    ? "idle"
    : endingTimerState.key === endingSessionKey
      ? endingTimerState.stage
      : "linger";

  const isEndingPlaying = currentEndingStage === "video" && !isReversing;
  const isVotingReady =
    isBookOpen &&
    params.isAnimComplete &&
    !isReversing &&
    currentEndingStage === "idle" &&
    !isStoryComplete &&
    !isVoteTransitioning;

  useEffect(() => {
    useStoryStore.getState().setVotingEnabled(isVotingReady);
  }, [isVotingReady]);

  const crowdWebcam = useCrowdWebcam({
    isCalibrationOpen,
    isHudOpen,
    canVote: isVotingReady,
  });
  const crowdActionsRef = useRef({});
  const crowdTrackingCtrlRef = useRef(null);
  const hudToggleCtrlRef = useRef(null);
  const votingGuiStateRef = useRef(null);
  const openCtrlRef = useRef(null);
  const bookGuiStateRef = useRef(null);

  useEffect(() => {
    try {
      localStorage.setItem(HUD_STORAGE_KEY, String(isHudOpen));
    } catch {
      // Ignore storage quota / private mode failures
    }
  }, [isHudOpen]);

  useEffect(() => {
    crowdActionsRef.current = {
      openCalibration: () => setIsCalibrationOpen((prev) => !prev),
      captureEmpty: () => crowdWebcam.captureEmptyReference(0),
      getTracking: () => crowdWebcam.isTracking,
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

  const triggerReplay = useCallback(({ resetStory = false } = {}) => {
    if (resetStory) {
      useStoryStore.getState().resetRows();
    }
    if (bookGuiStateRef.current) {
      bookGuiStateRef.current.openness = 0;
      openCtrlRef.current?.updateDisplay();
    }
    opennessRef.current = 0;
    setIsReversing(false);
    setIsReverseTableReset(false);
    setIsBookOpen(false);
    setShowBeginningOverlay(true);
    setParams((prev) => ({
      ...prev,
      isAnimComplete: false,
      isIntroStarted: false,
      replayKey: prev.replayKey + 1,
    }));
  }, []);

  const triggerReplayRef = useRef(triggerReplay);
  useEffect(() => {
    triggerReplayRef.current = triggerReplay;
  }, [triggerReplay]);

  const handleEndingComplete = useCallback(() => {
    setIsReverseTableReset(false);
    setIsReversing(true);
  }, []);

  const handleBookOutOfSightReset = useCallback(() => {
    useStoryStore.getState().resetRows();
    setIsBookOpen(false);
    setIsReverseTableReset(true);
  }, []);

  const handleReverseComplete = useCallback(() => {
    triggerReplay({ resetStory: true });
  }, [triggerReplay]);

  const handleBeginningReenter = useCallback(() => {
    setShowBeginningOverlay(true);
  }, []);

  const { contextSafe: orbitContextSafe } = useGSAP();

  const handleOrbitStart = useCallback(() => {
    if (orbitEndTimerRef.current) {
      orbitEndTimerRef.current.kill();
      orbitEndTimerRef.current = null;
    }
    setIsOrbitActive(true);
  }, []);

  const handleOrbitEnd = useCallback(() => {
    if (orbitEndTimerRef.current) {
      orbitEndTimerRef.current.kill();
    }
    orbitContextSafe(() => {
      orbitEndTimerRef.current = gsap.delayedCall(0.85, () => {
        orbitEndTimerRef.current = null;
        setIsOrbitActive(false);
      });
    })();
  }, [orbitContextSafe]);

  const handleBeginningLeftBehind = useCallback(() => {
    setShowBeginningOverlay(false);
  }, []);

  const handleOpennessUiSync = useCallback((nextOpenness) => {
    if (bookGuiStateRef.current) {
      bookGuiStateRef.current.openness = nextOpenness;
      openCtrlRef.current?.updateDisplay();
    }
  }, []);

  const handleBookOpenChange = useCallback((open) => {
    setIsBookOpen(open);
  }, []);

  const handleAnimComplete = useCallback(() => {
    setParams((prev) => ({ ...prev, isAnimComplete: true }));
  }, []);

  useEffect(() => {
    const gui = new GUI({ title: "Book Controls" });
    const state = {
      openness: 0,
      coverColor: COVER_COLOR,
      outlineEnabled: true,
      outlineThickness: 0.55,
      sketchWobble: 1.5,
      outlineColor: OUTLINE_COLOR,
      replayAnim: () => {
        const storyDone = useStoryStore
          .getState()
          .rowStates.every((status) => status === "filled-in");
        triggerReplayRef.current({ resetStory: storyDone });
      },
      copyCameraPose: () => {
        const three = sceneThreeRef.current;
        if (!three?.camera) return;
        const round = (v) => Math.round(v * 10000) / 10000;
        const p = three.camera.position;
        const t = three.controls?.target;
        const payload = {
          position: [round(p.x), round(p.y), round(p.z)],
          target: t ? [round(t.x), round(t.y), round(t.z)] : null,
          fov: round(three.camera.fov ?? 75),
        };
        const json = JSON.stringify(payload, null, 2);
        console.log("Camera Pose:", json);
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(json).catch(() => {
            window.prompt("Copy camera pose:", json);
          });
        } else {
          window.prompt("Copy camera pose:", json);
        }
      },
      bgColor: PAPER_SHEET_COLOR,
      area1Intensity: 0.9,
      area2Intensity: 1.7,
      centerSpotIntensity: CENTER_SPOT_DEFAULT_INTENSITY,
      purpleColor: SCENE_BASE_COLORS["Material-Purple"],
      greenColor: SCENE_BASE_COLORS["Material-Green"],
      blueColor: SCENE_BASE_COLORS["Material-Blue"],
      yellowColor: SCENE_BASE_COLORS["Material-Yellow"],
      redColor: SCENE_BASE_COLORS["Material-Red"],
      rugColor: SCENE_BASE_COLORS.Rug,
      rugWidth: 1.2,
      radialBlurEnabled: true,
      radialBlurAmount: 21,
      radialBlurStart: 70,
      radialBlurEnd: 88,
      skyTurbidity: 0,
      skyRayleigh: 1.35,
      skyMieCoefficient: 0.004,
      skyMieDirectionalG: 0.82,
      skySunElevation: 10,
      skySunAzimuth: 180,
      skyCloudCoverage: 0.45,
      skyCloudDensity: 0.13,
      skyCloudElevation: 0,
      skyShowSunDisc: false,
      skyTintColor: "#bc58d0",
      skyTintStrength: 0.71,
      orbitEnabled: false,
    };
    bookGuiStateRef.current = state;

    const update = () => setParams((prev) => ({ ...prev, ...state }));

    const bookFolder = gui.addFolder("Book");
    openCtrlRef.current = bookFolder
      .add(state, "openness", 0, 1, 0.01)
      .name("Open")
      .onChange(() => {
        opennessRef.current = state.openness;
        setIsBookOpen(state.openness >= 1);
        setShowBeginningOverlay(false);
        setParams((prev) => ({
          ...prev,
          isAnimComplete: state.openness >= 1,
          isIntroStarted: true,
          manualOpenKey: prev.manualOpenKey + 1,
        }));
      });
    bookFolder
      .addColor(state, "coverColor")
      .name("Cover Color")
      .onChange(update);
    bookFolder.add(state, "replayAnim").name("Replay Anim");

    const cameraFolder = gui.addFolder("Camera");
    cameraFolder
      .add(state, "orbitEnabled")
      .name("Orbit Controls")
      .onChange(update);
    cameraFolder.add(state, "copyCameraPose").name("Copy Camera Pose");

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
    lightFolder.addColor(state, "bgColor").name("Background").onChange(update);
    lightFolder
      .add(state, "area1Intensity", 0, 8, 0.1)
      .name("Area Light 1")
      .onChange(update);
    lightFolder
      .add(state, "area2Intensity", 0, 8, 0.1)
      .name("Area Light 2")
      .onChange(update);
    lightFolder
      .add(state, "centerSpotIntensity", 0, 25, 0.5)
      .name("Center Spot")
      .onChange(update);

    const colorsFolder = gui.addFolder("Object Colors");
    colorsFolder
      .addColor(state, "purpleColor")
      .name("Purple Furniture")
      .onChange(update);
    colorsFolder
      .addColor(state, "greenColor")
      .name("Green Chair")
      .onChange(update);
    colorsFolder
      .addColor(state, "blueColor")
      .name("Blue Chair")
      .onChange(update);
    colorsFolder
      .addColor(state, "yellowColor")
      .name("Yellow Chair")
      .onChange(update);
    colorsFolder.addColor(state, "redColor").name("Red Props").onChange(update);
    colorsFolder.addColor(state, "rugColor").name("Rug").onChange(update);
    colorsFolder
      .add(state, "rugWidth", 0.5, 2.5, 0.05)
      .name("Rug Width")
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
      .add(state, "radialBlurStart", 0, 95, 1)
      .name("Clear Center %")
      .onChange(update);
    radialBlurFolder
      .add(state, "radialBlurEnd", 20, 120, 1)
      .name("Outer Edge %")
      .onChange(update);

    const skyFolder = gui.addFolder("Sky");
    skyFolder
      .add(state, "skyTurbidity", 0, 20, 0.1)
      .name("Turbidity")
      .onChange(update);
    skyFolder
      .add(state, "skyRayleigh", 0, 4, 0.05)
      .name("Rayleigh")
      .onChange(update);
    skyFolder
      .add(state, "skyMieCoefficient", 0, 0.1, 0.001)
      .name("Mie Coeff")
      .onChange(update);
    skyFolder
      .add(state, "skyMieDirectionalG", 0, 0.999, 0.01)
      .name("Mie Dir G")
      .onChange(update);
    skyFolder
      .add(state, "skySunElevation", -5, 90, 1)
      .name("Sun Elevation")
      .onChange(update);
    skyFolder
      .add(state, "skySunAzimuth", -180, 180, 1)
      .name("Sun Azimuth")
      .onChange(update);
    skyFolder
      .add(state, "skyCloudCoverage", 0, 1, 0.01)
      .name("Cloud Coverage")
      .onChange(update);
    skyFolder
      .add(state, "skyCloudDensity", 0, 1, 0.01)
      .name("Cloud Density")
      .onChange(update);
    skyFolder
      .add(state, "skyCloudElevation", 0, 1, 0.01)
      .name("Cloud Elevation")
      .onChange(update);
    skyFolder
      .add(state, "skyShowSunDisc")
      .name("Sun Disc")
      .onChange(update);
    skyFolder
      .addColor(state, "skyTintColor")
      .name("Tint Color")
      .onChange(update);
    skyFolder
      .add(state, "skyTintStrength", 0, 1, 0.01)
      .name("Tint Strength")
      .onChange(update);

    const votingState = {
      resetStory: () => useStoryStore.getState().resetRows(),
      voteNextRound: () => useStoryStore.getState().voteRandom(),
      skipToEnd: () => {
        useStoryStore.getState().completeStoryRandom();
        opennessRef.current = 1;
        if (bookGuiStateRef.current) {
          bookGuiStateRef.current.openness = 1;
          openCtrlRef.current?.updateDisplay();
        }
        setIsBookOpen(true);
        setShowBeginningOverlay(false);
        setParams((prev) => ({
          ...prev,
          isIntroStarted: true,
          isAnimComplete: true,
          manualOpenKey: prev.manualOpenKey + 1,
        }));
        requestAnimationFrame(() => {
          setIsReverseTableReset(false);
          setIsReversing(true);
        });
      },
      cameraPreview: loadSavedHudOpen(),
      crowdTracking: crowdActionsRef.current.getTracking?.() ?? false,
      openCalibration: () => crowdActionsRef.current.openCalibration(),
      captureEmpty: () => crowdActionsRef.current.captureEmpty(),
    };
    votingGuiStateRef.current = votingState;
    const votingFolder = gui.addFolder("Voting");
    votingFolder.add(votingState, "voteNextRound").name("Vote Random (Next)");
    votingFolder.add(votingState, "skipToEnd").name("Skip to End");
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
      bookGuiStateRef.current = null;
      openCtrlRef.current = null;
      window.removeEventListener("keydown", handleKeyDown);
      gui.destroy();
    };
  }, []);

  useGSAP(
    () => {
      const tl = gsap.timeline();
      tl.call(
        () => {
          setParams((prev) =>
            prev.isIntroStarted ? prev : { ...prev, isIntroStarted: true },
          );
        },
        null,
        BEGINNING_SCENE_LINGER,
      );
    },
    { dependencies: [params.replayKey], revertOnUpdate: true },
  );

  const isCameraScripted =
    (params.isIntroStarted && !params.isAnimComplete) || isReversing;

  const isRenderingActive =
    isCameraScripted || isOrbitActive || isEndingPlaying;

  const blurLayerRefs = useRef([]);
  const isBlurTweeningRef = useRef(false);

  const applyRadialBlurMasks = useCallback((startVal, endVal) => {
    const span = Math.max(5, endVal - startVal);
    const ranges = [
      [startVal, Math.round(startVal + span * 0.68)],
      [Math.round(startVal + span * 0.23), startVal + span],
    ];
    ranges.forEach(([s, e], idx) => {
      const el = blurLayerRefs.current[idx];
      if (!el) return;
      const mask = `radial-gradient(ellipse at center, transparent ${s}%, black ${e}%)`;
      el.style.maskImage = mask;
      el.style.webkitMaskImage = mask;
    });
  }, []);

  useEffect(() => {
    if (
      !isBlurTweeningRef.current &&
      params.radialBlurEnabled &&
      params.radialBlurAmount > 0
    ) {
      applyRadialBlurMasks(params.radialBlurStart, params.radialBlurEnd);
    }
  }, [
    applyRadialBlurMasks,
    params.radialBlurEnabled,
    params.radialBlurAmount,
    params.radialBlurStart,
    params.radialBlurEnd,
  ]);

  useEffect(() => {
    isBlurTweeningRef.current = false;
    if (params.radialBlurEnabled && params.radialBlurAmount > 0) {
      applyRadialBlurMasks(params.radialBlurStart, params.radialBlurEnd);
    }
  }, [
    applyRadialBlurMasks,
    params.radialBlurEnabled,
    params.radialBlurAmount,
    params.radialBlurStart,
    params.radialBlurEnd,
    params.replayKey,
  ]);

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
    <main
      ref={mainRef}
      className="w-screen h-screen relative"
      style={{ backgroundColor: PAPER_SHEET_COLOR }}
    >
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
        frameloop={isRenderingActive ? "always" : "demand"}
        dpr={[1, 1.5]}
        shadows="percentage"
        gl={{ powerPreference: "high-performance", antialias: true }}
        camera={{ position: DEFAULT_CAMERA_POSITION, fov: 75 }}
        style={{ background: "transparent" }}
      >
        <BackgroundTransition
          started={params.isIntroStarted}
          reversing={isReversing}
          showBeginningOverlay={showBeginningOverlay}
          isAnimComplete={params.isAnimComplete}
          targetBgColor={params.bgColor}
          bgColorRef={bgColorRef}
          mainRef={mainRef}
        />
        <SceneController
          sceneThreeRef={sceneThreeRef}
          shadowAnimated={
            (params.isIntroStarted && !params.isAnimComplete) ||
            isReversing ||
            (!params.isIntroStarted && params.replayKey > 0)
          }
          shadowTriggerKey={
            params.manualOpenKey +
            params.replayKey +
            (params.outlineEnabled ? 1 : 0)
          }
          invalidateKey={params}
        />
        <color
          ref={bgColorRef}
          attach="background"
          args={[PAPER_SHEET_COLOR]}
        />
        <SceneSky
          started={params.isIntroStarted}
          replayKey={params.replayKey}
          turbidity={params.skyTurbidity}
          rayleigh={params.skyRayleigh}
          mieCoefficient={params.skyMieCoefficient}
          mieDirectionalG={params.skyMieDirectionalG}
          sunElevation={params.skySunElevation}
          sunAzimuth={params.skySunAzimuth}
          cloudCoverage={params.skyCloudCoverage}
          cloudDensity={params.skyCloudDensity}
          cloudElevation={params.skyCloudElevation}
          showSunDisc={params.skyShowSunDisc}
          tintColor={params.skyTintColor}
          tintStrength={params.skyTintStrength}
        />

        <SceneLights
          area1Intensity={params.area1Intensity}
          area2Intensity={params.area2Intensity}
          centerSpotIntensity={params.centerSpotIntensity}
          reversing={isReversing}
          dimActive={isReversing && isReverseTableReset}
        />

        <OrbitControls
          makeDefault
          enabled={params.orbitEnabled && !isCameraScripted}
          target={params.isIntroStarted ? CAMERA_TARGET : CAMERA_OVERHEAD_TARGET}
          onStart={handleOrbitStart}
          onEnd={handleOrbitEnd}
        />

        <Suspense fallback={null}>
          <BookSceneEnvironment
            replayKey={params.replayKey}
            started={params.isIntroStarted}
            reversing={isReversing}
            isAnimComplete={params.isAnimComplete}
            isOrbitActive={isOrbitActive}
            outlineEnabled={params.outlineEnabled}
            outlineThickness={params.outlineThickness}
            sketchWobble={params.sketchWobble}
            outlineColor={params.outlineColor}
            objectColors={{
              "Material-Purple": params.purpleColor,
              "Material-Green": params.greenColor,
              "Material-Blue": params.blueColor,
              "Material-Yellow": params.yellowColor,
              "Material-Red": params.redColor,
              Rug: params.rugColor,
            }}
            tableColor={winningTableColor}
            rugWidth={params.rugWidth}
          />
          <ToonClouds
            started={params.isIntroStarted}
            replayKey={params.replayKey}
            isAnimComplete={params.isAnimComplete}
            reversing={isReversing}
            isOrbitActive={isOrbitActive}
            outlineEnabled={params.outlineEnabled}
            outlineThickness={params.outlineThickness}
            sketchWobble={params.sketchWobble}
            outlineColor={params.outlineColor}
          />
          <AnimatedDroppingBook
            replayKey={params.replayKey}
            manualOpenKey={params.manualOpenKey}
            started={params.isIntroStarted}
            reversing={isReversing}
            opennessRef={opennessRef}
            showHtml={isBookOpen}
            endingStage={currentEndingStage}
            endingVideoSrc={endingVideoSrc}
            onEndingComplete={handleEndingComplete}
            coverColor={params.coverColor}
            outlineEnabled={params.outlineEnabled}
            outlineThickness={params.outlineThickness * 1.2}
            sketchWobble={params.sketchWobble}
            outlineColor={params.outlineColor}
            onOpennessUiSync={handleOpennessUiSync}
            onBookOpenChange={handleBookOpenChange}
            onBeginningLeftBehind={handleBeginningLeftBehind}
            onBeginningReenter={handleBeginningReenter}
            onBookOutOfSightReset={handleBookOutOfSightReset}
            onBookLandImpact={handleBookLandImpact}
            onReverseComplete={handleReverseComplete}
            onAnimComplete={handleAnimComplete}
          />
          <ThrownBooklet
            active={isReversing}
            outlineEnabled={params.outlineEnabled}
            outlineThickness={params.outlineThickness * 1.2}
            sketchWobble={params.sketchWobble}
            outlineColor={params.outlineColor}
            onRightEdgeChange={handleBookletRightEdgeChange}
            registerJumpTrigger={registerBookletJumpTrigger}
          />
          <TableCtaEtching
            active={isReversing}
            swipeEdgeRef={bookletRightEdgeRef}
          />
          {showBeginningOverlay && <BeginningSceneHtml />}
        </Suspense>
      </Canvas>
      {radialBlurLayers.map((layer, index) => (
        <div
          key={index}
          ref={(el) => {
            blurLayerRefs.current[index] = el;
          }}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backdropFilter: `blur(${layer.blur}px)`,
            WebkitBackdropFilter: `blur(${layer.blur}px)`,
          }}
        />
      ))}
    </main>
  );
};

export default App;
