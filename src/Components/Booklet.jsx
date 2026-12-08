import { useEffect, useMemo } from "react";
import { useTexture } from "@react-three/drei";
import * as THREE from "three";
import {
  BOOK_POSITION,
  BOOK_ROTATION_Z,
  BOOK_TABLE_SCALE,
  MAX_TEXTURE_ANISOTROPY,
  PAGE_COLOR,
  PAGE_DEPTH,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  PAPER_TEXTURE_PATHS,
} from "../utils/sceneConstants";
import { configurePaperTextures, noopRaycast } from "../utils/sceneUtils";

const BOOKLET_DEPTH = PAGE_DEPTH * 2;
const BOOKLET_CREASE_HALF = BOOKLET_DEPTH;
const BOOKLET_TOTAL_WIDTH = PAGE_WIDTH * 2;
const BOOKLET_FRONT_TEXTURE_PATH = "/booklet/FRONT.png";

const applyBookletOpenness = (mesh, skeleton, openness) => {
  const fold = (1 - openness) * (Math.PI / 2);
  const closedLiftZ = BOOKLET_CREASE_HALF * Math.sin(fold);
  const closedOffsetX =
    BOOKLET_CREASE_HALF * (1 - Math.cos(fold)) -
    PAGE_WIDTH * 0.5 * (1 - openness);

  mesh.position.set(closedOffsetX, 0, closedLiftZ);
  mesh.rotation.y = fold;
  skeleton.bones[1].rotation.y = -fold;
  skeleton.bones[2].rotation.y = fold;
};

/**
 * Foldable, passport-size booklet SkinnedMesh matching the book's page dimensions
 * (`PAGE_WIDTH` x `PAGE_HEIGHT`), using the same paper texture as the book pages
 * and `FRONT.png` on the front panel, rendered in a closed position with no page bend.
 */
export const Booklet = ({ openness = 0 }) => {
  const paperTextures = useTexture(PAPER_TEXTURE_PATHS, configurePaperTextures);
  const frontTexture = useTexture(BOOKLET_FRONT_TEXTURE_PATH, (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = MAX_TEXTURE_ANISOTROPY;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
  });

  const { mesh, skeleton, materials } = useMemo(() => {
    const baseGeo = new THREE.BoxGeometry(
      BOOKLET_TOTAL_WIDTH,
      PAGE_HEIGHT,
      BOOKLET_DEPTH,
      24,
      1,
      1,
    );
    const geo = baseGeo.toNonIndexed();
    baseGeo.dispose();

    const pos = geo.attributes.position;
    const norm = geo.attributes.normal;
    const uv = geo.attributes.uv;
    const triCount = pos.count / 3;

    const paperIndices = [];
    const frontIndices = [];

    for (let t = 0; t < triCount; t++) {
      const i0 = t * 3;
      const i1 = i0 + 1;
      const i2 = i0 + 2;
      const nz = norm.getZ(i0);
      const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;

      if (nz < -0.5 && cx < 0) {
        frontIndices.push(i0, i1, i2);
        for (const idx of [i0, i1, i2]) {
          const u = uv.getX(idx);
          uv.setX(idx, THREE.MathUtils.clamp((u - 0.5) * 2.0, 0, 1));
        }
      } else {
        paperIndices.push(i0, i1, i2);
      }
    }

    const orderedIndex = [...paperIndices, ...frontIndices];
    geo.setIndex(orderedIndex);
    geo.clearGroups();
    geo.addGroup(0, paperIndices.length, 0);
    geo.addGroup(paperIndices.length, frontIndices.length, 1);

    const skinIndices = [];
    const skinWeights = [];
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      if (Math.abs(x) <= BOOKLET_CREASE_HALF * 0.5) {
        skinIndices.push(0, 0, 0, 0);
        skinWeights.push(1, 0, 0, 0);
      } else if (x > 0) {
        skinIndices.push(1, 0, 0, 0);
        skinWeights.push(1, 0, 0, 0);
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

    const boneCenter = new THREE.Bone();
    const boneRight = new THREE.Bone();
    const boneLeft = new THREE.Bone();
    boneRight.position.set(BOOKLET_CREASE_HALF, 0, 0);
    boneLeft.position.set(-BOOKLET_CREASE_HALF, 0, 0);
    boneCenter.add(boneRight);
    boneCenter.add(boneLeft);

    const skel = new THREE.Skeleton([boneCenter, boneRight, boneLeft]);

    const paperMat = new THREE.MeshStandardMaterial({
      ...paperTextures,
      color: PAGE_COLOR,
      roughness: 0.9,
      normalScale: new THREE.Vector2(1.4, 1.4),
    });

    const frontMat = new THREE.MeshStandardMaterial({
      map: frontTexture,
      normalMap: paperTextures.normalMap,
      roughnessMap: paperTextures.roughnessMap,
      color: "#ffffff",
      roughness: 0.9,
      normalScale: new THREE.Vector2(1.4, 1.4),
    });

    const mats = [paperMat, frontMat];
    const skinnedMesh = new THREE.SkinnedMesh(geo, mats);
    skinnedMesh.castShadow = true;
    skinnedMesh.receiveShadow = true;
    skinnedMesh.raycast = noopRaycast;
    skinnedMesh.add(boneCenter);
    skinnedMesh.bind(skel);

    return { mesh: skinnedMesh, skeleton: skel, materials: mats };
  }, [paperTextures, frontTexture]);

  useEffect(() => {
    applyBookletOpenness(mesh, skeleton, openness);
  }, [mesh, skeleton, openness]);

  useEffect(() => {
    return () => {
      skeleton.dispose();
      mesh.geometry.dispose();
      for (const mat of materials) {
        mat.dispose();
      }
    };
  }, [mesh, skeleton, materials]);

  return (
    <group
      position={BOOK_POSITION}
      rotation={[-Math.PI / 2, 0, BOOK_ROTATION_Z]}
      scale={BOOK_TABLE_SCALE}
    >
      <primitive object={mesh} />
    </group>
  );
};
