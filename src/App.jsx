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
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as THREE from "three";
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
  PAGE_OUTLINE_BASE,
  PAGE_WIDTH,
  PAPER_SHEET_COLOR,
  PAPER_TEXTURE_PATHS,
  SCENE_OBJECT_COLORS,
  SCENE_OUTLINE_BASE,
  SHOW_CARPET,
  SPINE_WIDTH,
  TABLE_CENTER_XZ,
  TOTAL_PAGES,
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
  updateSceneOutlines,
} from "./utils/sceneUtils";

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

  // Update both bend bones inside an effect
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
  showHtml = false,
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
            {isSpreadPage && showHtml && (
              <BookSpreadHtml
                side={isLeftSpread ? "left" : "right"}
                opacity={1}
                replayKey={replayKey}
              />
            )}
          </Page>
        );
      })}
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
        const {
          fillGeometry,
          solidDiskGeometry,
          outerStrokeGeometry,
          holes,
        } = createMoonFloorGeometries();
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
      ),
    {
      dependencies: [
        animEntries,
        floorPencilUniforms,
        replayKey,
        started,
        moonTransition,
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
  openness,
  showHtml,
  coverColor,
  outlineEnabled,
  outlineThickness,
  sketchWobble,
  outlineColor,
  onOpennessChange,
  onAnimComplete,
}) => {
  const groupRef = useRef(null);

  useBookDropPhysics({
    groupRef,
    replayKey,
    manualOpenKey,
    started,
    onOpennessChange,
    onAnimComplete,
  });

  return (
    <group ref={groupRef} scale={BOOK_TABLE_SCALE}>
      <Book
        openness={openness}
        showHtml={showHtml}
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

const SVG_HTML_DISTANCE = 0.6;
const SVG_HTML_DISTANCE_FACTOR = 10;

/**
 * Places BeginningScene as a transformed Drei Html layer along the overhead
 * camera ray so it stays fixed in 3D world space and gets left behind outside/behind
 * the camera frustum as the camera descends toward the falling book.
 */
const BeginningSceneHtml = () => {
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

  const [params, setParams] = useState({
    openness: 0,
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

  const handleAnimOpenness = useCallback((nextOpenness) => {
    setParams((prev) => ({ ...prev, openness: nextOpenness }));
    if (bookGuiStateRef.current) {
      bookGuiStateRef.current.openness = nextOpenness;
      openCtrlRef.current?.updateDisplay();
    }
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
        state.openness = 0;
        openCtrlRef.current?.updateDisplay();
        setShowBeginningOverlay(true);
        setParams((prev) => ({
          ...prev,
          openness: 0,
          isAnimComplete: false,
          isIntroStarted: false,
          replayKey: prev.replayKey + 1,
        }));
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
        setShowBeginningOverlay(false);
        setParams((prev) => ({
          ...prev,
          openness: state.openness,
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
        camera={{ position: DEFAULT_CAMERA_POSITION }}
        style={{ background: params.bgColor }}
      >
        <color attach="background" args={[params.bgColor]} />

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
          makeDefault
          enabled={params.orbitEnabled}
          target={CAMERA_TARGET}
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
          />
          <AnimatedDroppingBook
            replayKey={params.replayKey}
            manualOpenKey={params.manualOpenKey}
            started={params.isIntroStarted}
            openness={params.openness}
            showHtml={params.openness >= 1}
            coverColor={params.coverColor}
            outlineEnabled={params.outlineEnabled}
            outlineThickness={params.outlineThickness}
            sketchWobble={params.sketchWobble}
            outlineColor={params.outlineColor}
            onOpennessChange={handleAnimOpenness}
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
