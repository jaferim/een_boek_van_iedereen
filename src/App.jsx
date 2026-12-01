import { useGSAP } from "@gsap/react";
import {
  Environment,
  Html,
  OrbitControls,
  useGLTF,
  useTexture,
} from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import gsap from "gsap";
import GUI from "lil-gui";
import {
  Suspense,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as THREE from "three";
import { BookEndingSpread } from "./Components/BookEndingSpread";
import { BookSpreadHtml } from "./Components/BookSpreadHtml";
import { CalibrationOverlay } from "./Components/CalibrationOverlay";
import { CameraPreviewHud } from "./Components/CameraPreviewHud";
import BeginningScene from "./Components/svgs/BeginningScene";
import { useCrowdWebcam } from "./hooks/useCrowdWebcam";
import { useBookDropPhysics } from "./physics/bookPhysics";
import {
  FLOOR_SHADER_Y,
  createFloorPencilMaterial,
  createFloorPencilUniforms,
  createSceneSurfaceMaterial,
  createSketchOutlineMaterial,
  updateFloorPencilUniforms,
  updateSceneSurfaceColors,
  updateSketchOutlineMaterial,
} from "./shaders/sceneShaders";
import useStoryStore from "./store/useStoryStore";
import storyData from "./utils/data";
import {
  BEGINNING_SCENE_LINGER,
  BOOK_ROTATION_Z,
  BOOK_TABLE_SCALE,
  CAMERA_OVERHEAD_VECTOR,
  CAMERA_TARGET,
  CAMERA_TARGET_VECTOR,
  CARPET_SCALE,
  COVER_BEVEL,
  COVER_COLOR,
  COVER_DEPTH,
  COVER_OUTLINE_BASE,
  COVER_TEXTURE_PATHS,
  COVER_TOTAL_WIDTH,
  DEFAULT_CAMERA_POSITION,
  DEFAULT_PENCIL_COLOR,
  FLOOR_COLOR,
  HINGE_RADIUS,
  OUTLINE_COLOR,
  PAGE_BONE1_POS,
  PAGE_BONE2_POS,
  PAGE_COLOR,
  PAGE_DEPTH,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  PAPER_SHEET_COLOR,
  PAPER_TEXTURE_PATHS,
  SCENE_OBJECT_COLORS,
  SCENE_OUTLINE_BASE,
  SHOW_CARPET,
  SPINE_WIDTH,
  SVG_HTML_DISTANCE,
  TABLE_CENTER_XZ,
  TOTAL_PAGES,
  getEndingVideoForCharacter,
} from "./utils/sceneConstants";
import { createMoonFloorGeometries } from "./utils/moonFloorGeometry";
import {
  addMiteredOutlineNormals,
  configureCoverTextures,
  configurePaperTextures,
  createAttachedOutlineMesh,
  createFlatBoundaryOutlineGeometry,
  createSceneIntroTimeline,
  createSharedPageGeometry,
  noopRaycast,
  splitPlantAndPotGeometry,
  syncRendererShadows,
  updateSceneOutlines,
} from "./utils/sceneUtils";

/**
 * A page component using a 3-bone SkinnedMesh so it can curve smoothly
 * from the spine to the outer edge. Bones & transforms are driven imperatively by Book.
 */
const Page = ({
  depth = PAGE_DEPTH,
  geometry,
  material,
  faceSide = null,
  castShadow = false,
  registerPage,
  pageIndex,
  children = null,
}) => {
  const groupRef = useRef(null);

  const { mesh, skeleton } = useMemo(() => {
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

    return { mesh: skinnedMesh, skeleton: skel };
  }, [geometry, material, castShadow]);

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
  color = COVER_COLOR,
  outlineEnabled = true,
  outlineThickness = 1,
  sketchWobble = 0.75,
  outlineColor = OUTLINE_COLOR,
  registerCoverBones = null,
}) => {
  const { mesh, outlineMesh, outlineMaterial, skeleton } = useMemo(() => {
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
    };
  }, [textures]);

  useEffect(() => {
    registerCoverBones?.(skeleton.bones);
    return () => {
      registerCoverBones?.(null);
      skeleton.dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
      outlineMaterial.dispose();
    };
  }, [registerCoverBones, mesh, outlineMaterial, skeleton]);

  useEffect(() => {
    mesh.material.color.set(color);
  }, [mesh, color]);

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
  const { invalidate } = useThree();
  const paperTextures = useTexture(PAPER_TEXTURE_PATHS, configurePaperTextures);
  const coverTextures = useTexture(COVER_TEXTURE_PATHS, configureCoverTextures);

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
      new THREE.MeshStandardMaterial({
        ...paperTextures,
        color: PAGE_COLOR,
        roughness: 0.9,
        normalScale: new THREE.Vector2(1.4, 1.4),
      }),
    [paperTextures],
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

const BookSceneEnvironment = ({
  replayKey = 0,
  started = true,
  bgColor = PAPER_SHEET_COLOR,
  outlineEnabled = true,
  outlineThickness = 1,
  sketchWobble = 0.75,
  outlineColor = OUTLINE_COLOR,
  clearRadius = 1.98,
  ribbonScale = 1.0,
  ribbonWidth = 0.0011,
  ribbonOpacity = 1,
  ribbonColor = DEFAULT_PENCIL_COLOR,
  onFloorPencilComplete = null,
}) => {
  const { scene } = useGLTF("/book_scene.glb");
  const paperTextures = useTexture(PAPER_TEXTURE_PATHS, configurePaperTextures);

  const {
    sceneObject,
    surfaceEntries,
    outlineEntries,
    animEntries,
    flatOutlineGeometries,
    floorPencilMaterial,
    floorPencilUniforms,
    moonStrokeMaterials,
    moonTransition,
  } = useMemo(() => {
    const cloned = scene.clone(true);
    cloned.updateMatrixWorld(true);

    const sharedPencilUniforms = createFloorPencilUniforms();
    const floorMat = createFloorPencilMaterial(sharedPencilUniforms);

    const meshes = [];
    cloned.traverse((obj) => {
      if (obj.isMesh) meshes.push(obj);
    });

    const surfaces = [];
    const entries = [];
    const animatedMeshes = [];
    const extraGeometries = [];
    const moonStrokeMats = [];
    let moonTransitionData = null;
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
        const { fillGeometry, solidDiskGeometry, outerStrokeGeometry, holes } =
          createMoonFloorGeometries();
        if (fillGeometry) {
          extraGeometries.push(fillGeometry);
          mesh.geometry = fillGeometry;
        }
        if (solidDiskGeometry) {
          extraGeometries.push(solidDiskGeometry);
        }
        mesh.castShadow = false;
        mesh.receiveShadow = true;

        mesh.getWorldPosition(worldPos);
        mesh.position.set(TABLE_CENTER_XZ[0], worldPos.y, TABLE_CENTER_XZ[1]);
        mesh.rotation.set(0, BOOK_ROTATION_Z, 0);
        mesh.scale.multiplyScalar(CARPET_SCALE);
        mesh.updateMatrixWorld(true);

        mesh.getWorldPosition(worldPos);
        mesh.getWorldQuaternion(worldQuat);
        rotMat4.makeRotationFromQuaternion(worldQuat);
        const objOrigin = worldPos.clone();
        const objRot = new THREE.Matrix3().setFromMatrix4(rotMat4);

        const moonFillMat = createSceneSurfaceMaterial(
          THREE.FrontSide,
          paperTextures,
          SCENE_OBJECT_COLORS[objectName] ?? FLOOR_COLOR,
          objOrigin,
          objRot,
        );
        mesh.material = moonFillMat;
        surfaces.push({ objectName, material: moonFillMat });

        const holeTransitionEntries = holes.map((hole) => {
          extraGeometries.push(hole.geometry);
          const holeMesh = new THREE.Mesh(hole.geometry, moonFillMat);
          holeMesh.position.set(...hole.position);
          holeMesh.scale.set(0.001, 1, 0.001);
          holeMesh.visible = false;
          holeMesh.castShadow = false;
          holeMesh.receiveShadow = true;
          holeMesh.raycast = noopRaycast;
          mesh.add(holeMesh);

          let strokeMesh = null;
          let strokeMaterial = null;
          if (hole.strokeGeometry) {
            extraGeometries.push(hole.strokeGeometry);
            strokeMaterial = new THREE.MeshBasicMaterial({
              color: PAPER_SHEET_COLOR,
              transparent: true,
              opacity: 1,
              side: THREE.DoubleSide,
              toneMapped: false,
              fog: false,
              depthWrite: false,
            });
            moonStrokeMats.push(strokeMaterial);
            strokeMesh = new THREE.Mesh(hole.strokeGeometry, strokeMaterial);
            strokeMesh.position.y = 0.0005;
            strokeMesh.castShadow = false;
            strokeMesh.receiveShadow = false;
            strokeMesh.raycast = noopRaycast;
            mesh.add(strokeMesh);
          }

          return { holeMesh, strokeMesh, strokeMaterial };
        });

        if (outerStrokeGeometry) {
          extraGeometries.push(outerStrokeGeometry);
          const outerStrokeMaterial = new THREE.MeshBasicMaterial({
            color: PAPER_SHEET_COLOR,
            side: THREE.DoubleSide,
            toneMapped: false,
            fog: false,
          });
          moonStrokeMats.push(outerStrokeMaterial);
          const outerStrokeMesh = new THREE.Mesh(
            outerStrokeGeometry,
            outerStrokeMaterial,
          );
          outerStrokeMesh.position.y = 0.0005;
          outerStrokeMesh.castShadow = false;
          outerStrokeMesh.receiveShadow = false;
          outerStrokeMesh.raycast = noopRaycast;
          mesh.add(outerStrokeMesh);
        }

        moonTransitionData = {
          mesh,
          fillGeometry,
          solidDiskGeometry,
          holes: holeTransitionEntries,
        };
        continue;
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
      if (objectName !== "Circle.001") {
        animatedMeshes.push({
          mesh,
          objectName,
          baseScale: mesh.scale.clone(),
        });
      }
    }

    return {
      sceneObject: cloned,
      surfaceEntries: surfaces,
      outlineEntries: entries,
      animEntries: animatedMeshes,
      flatOutlineGeometries: extraGeometries,
      floorPencilMaterial: floorMat,
      floorPencilUniforms: sharedPencilUniforms,
      moonStrokeMaterials: moonStrokeMats,
      moonTransition: moonTransitionData,
    };
  }, [scene, paperTextures]);

  useGSAP(
    () =>
      createSceneIntroTimeline(
        animEntries,
        floorPencilUniforms,
        started,
        moonTransition,
        onFloorPencilComplete,
      ),
    {
      dependencies: [
        animEntries,
        floorPencilUniforms,
        replayKey,
        started,
        moonTransition,
        onFloorPencilComplete,
      ],
      revertOnUpdate: true,
    },
  );

  useEffect(() => {
    return () => {
      floorPencilMaterial.dispose();
      for (const strokeMat of moonStrokeMaterials) {
        strokeMat.dispose();
      }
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
    floorPencilMaterial,
    moonStrokeMaterials,
  ]);

  useEffect(() => {
    for (const strokeMat of moonStrokeMaterials) {
      strokeMat.color.set(bgColor);
    }
  }, [moonStrokeMaterials, bgColor]);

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
    updateFloorPencilUniforms(floorPencilUniforms, {
      clearRadius,
      ribbonScale,
      ribbonWidth,
      ribbonOpacity,
      ribbonColor,
    });
  }, [
    floorPencilUniforms,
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
        material={floorPencilMaterial}
        raycast={noopRaycast}
      >
        <planeGeometry args={[26, 26, 1, 1]} />
      </mesh>
    </>
  );
};

useGLTF.preload("/book_scene.glb");

const AnimatedDroppingBook = ({
  replayKey,
  manualOpenKey,
  started = true,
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
    onOpennessUiSync,
    onBookOpenChange,
    onBeginningLeftBehind,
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
 * Places BeginningScene as a transformed Drei Html layer along the overhead
 * camera ray so it stays fixed in 3D world space and gets left behind outside/behind
 * the camera frustum as the camera descends toward the falling book.
 */
const BeginningSceneHtml = memo(() => {
  const { camera, size } = useThree();

  const { position, quaternion, scale } = useMemo(() => {
    const dirToTarget = CAMERA_TARGET_VECTOR.clone()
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
          pointerEvents: "none",
        }}
      >
        <BeginningScene width={size.width} height={size.height} />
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
}) => {
  const { gl, invalidate } = useThree();

  useEffect(() => {
    syncRendererShadows(gl, shadowAnimated, shadowTriggerKey > 0);
    invalidate();
  }, [gl, invalidate, shadowAnimated, shadowTriggerKey, invalidateKey]);

  return null;
};

const App = () => {
  const [isCalibrationOpen, setIsCalibrationOpen] = useState(false);
  const [isHudOpen, setIsHudOpen] = useState(false);
  const [showBeginningOverlay, setShowBeginningOverlay] = useState(true);
  const crowdWebcam = useCrowdWebcam({ isCalibrationOpen, isHudOpen });
  const crowdActionsRef = useRef({});
  const crowdTrackingCtrlRef = useRef(null);
  const hudToggleCtrlRef = useRef(null);
  const votingGuiStateRef = useRef(null);
  const openCtrlRef = useRef(null);
  const bookGuiStateRef = useRef(null);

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

  const opennessRef = useRef(0);
  const [isBookOpen, setIsBookOpen] = useState(false);
  const [isFloorPencilComplete, setIsFloorPencilComplete] = useState(false);
  const [isOrbitActive, setIsOrbitActive] = useState(false);
  const orbitEndTimerRef = useRef(null);

  const [params, setParams] = useState({
    isAnimComplete: false,
    isIntroStarted: false,
    coverColor: COVER_COLOR,
    outlineEnabled: true,
    outlineThickness: 0.6,
    sketchWobble: 1.5,
    outlineColor: OUTLINE_COLOR,
    replayKey: 0,
    manualOpenKey: 0,
    envIntensity: 0.35,
    bgColor: PAPER_SHEET_COLOR,
    ambientIntensity: 0.35,
    keyIntensity: 2,
    fillIntensity: 3,
    rimIntensity: 8,
    radialBlurEnabled: true,
    radialBlurAmount: 21,
    radialBlurStart: 54,
    radialBlurEnd: 100,
    orbitEnabled: true,
  });

  const isStoryComplete = useStoryStore((state) =>
    state.rowStates.every((status) => status === "filled-in"),
  );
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
        2.0,
      );
      tl.call(
        () => setEndingTimerState({ key: endingSessionKey, stage: "video" }),
        null,
        2.5,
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

  const isEndingPlaying = currentEndingStage === "video";

  const triggerReplay = useCallback(({ resetStory = false } = {}) => {
    if (resetStory) {
      useStoryStore.getState().resetRows();
    }
    if (bookGuiStateRef.current) {
      bookGuiStateRef.current.openness = 0;
      openCtrlRef.current?.updateDisplay();
    }
    opennessRef.current = 0;
    setIsBookOpen(false);
    setIsFloorPencilComplete(false);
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
    triggerReplay({ resetStory: true });
  }, [triggerReplay]);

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
    orbitEndTimerRef.current = gsap.delayedCall(0.85, () => {
      orbitEndTimerRef.current = null;
      setIsOrbitActive(false);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (orbitEndTimerRef.current) {
        orbitEndTimerRef.current.kill();
      }
    };
  }, []);

  const handleFloorPencilComplete = useCallback(() => {
    setIsFloorPencilComplete(true);
  }, []);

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
      outlineThickness: 0.6,
      sketchWobble: 1.5,
      outlineColor: OUTLINE_COLOR,
      replayAnim: () => {
        const storyDone = useStoryStore
          .getState()
          .rowStates.every((status) => status === "filled-in");
        triggerReplayRef.current({ resetStory: storyDone });
      },
      envIntensity: 0.35,
      bgColor: PAPER_SHEET_COLOR,
      ambientIntensity: 0.35,
      keyIntensity: 2,
      fillIntensity: 3,
      rimIntensity: 8,
      radialBlurEnabled: true,
      radialBlurAmount: 21,
      radialBlurStart: 54,
      radialBlurEnd: 100,
      orbitEnabled: true,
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

    const votingState = {
      resetStory: () => useStoryStore.getState().resetRows(),
      voteNextRound: () => useStoryStore.getState().voteRandom(),
      cameraPreview: false,
      crowdTracking: false,
      openCalibration: () => crowdActionsRef.current.openCalibration(),
      captureEmpty: () => crowdActionsRef.current.captureEmpty(),
    };
    votingGuiStateRef.current = votingState;
    const votingFolder = gui.addFolder("Voting");
    votingFolder.add(votingState, "voteNextRound").name("Vote Random (Next)");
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

  const isRenderingActive =
    (params.isIntroStarted &&
      (!params.isAnimComplete || !isFloorPencilComplete)) ||
    isOrbitActive ||
    isEndingPlaying;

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
        frameloop={isRenderingActive ? "always" : "demand"}
        dpr={[1, 1.5]}
        shadows
        gl={{ powerPreference: "high-performance", antialias: true }}
        camera={{ position: DEFAULT_CAMERA_POSITION }}
        style={{ background: params.bgColor }}
      >
        <SceneController
          shadowAnimated={params.isIntroStarted && !params.isAnimComplete}
          shadowTriggerKey={
            params.manualOpenKey +
            params.replayKey +
            (params.outlineEnabled ? 1 : 0)
          }
          invalidateKey={params}
        />
        <color attach="background" args={[params.bgColor]} />

        <ambientLight intensity={params.ambientIntensity} />

        <directionalLight
          position={[-2.6, 2.2, 1.8]}
          intensity={params.keyIntensity}
          color="#fff0db"
          castShadow
          shadow-mapSize-width={1024}
          shadow-mapSize-height={1024}
          shadow-camera-left={-1.65}
          shadow-camera-right={1.65}
          shadow-camera-top={1.65}
          shadow-camera-bottom={-1.65}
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
          makeDefault
          enabled={params.orbitEnabled}
          target={CAMERA_TARGET}
          onStart={handleOrbitStart}
          onEnd={handleOrbitEnd}
        />

        <Suspense fallback={null}>
          <Environment
            files="/hdri/dancing_hall_1k.hdr"
            environmentIntensity={params.envIntensity}
          />
          <BookSceneEnvironment
            replayKey={params.replayKey}
            started={params.isIntroStarted}
            bgColor={params.bgColor}
            outlineEnabled={params.outlineEnabled}
            outlineThickness={params.outlineThickness}
            sketchWobble={params.sketchWobble}
            outlineColor={params.outlineColor}
            onFloorPencilComplete={handleFloorPencilComplete}
          />
          <AnimatedDroppingBook
            replayKey={params.replayKey}
            manualOpenKey={params.manualOpenKey}
            started={params.isIntroStarted}
            opennessRef={opennessRef}
            showHtml={isBookOpen}
            endingStage={currentEndingStage}
            endingVideoSrc={endingVideoSrc}
            onEndingComplete={handleEndingComplete}
            coverColor={params.coverColor}
            outlineEnabled={params.outlineEnabled}
            outlineThickness={params.outlineThickness}
            sketchWobble={params.sketchWobble}
            outlineColor={params.outlineColor}
            onOpennessUiSync={handleOpennessUiSync}
            onBookOpenChange={handleBookOpenChange}
            onBeginningLeftBehind={handleBeginningLeftBehind}
            onAnimComplete={handleAnimComplete}
          />
          {showBeginningOverlay && !params.isAnimComplete && (
            <BeginningSceneHtml />
          )}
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
