import * as THREE from "three";

export const TOTAL_PAGES = 48;
export const COVER_DEPTH = 0.04;
export const PAGE_DEPTH = 0.002;
export const PAGE_WIDTH = 1;
export const PAGE_HEIGHT = 1.42;
export const SPINE_WIDTH = 0.1;
export const HINGE_RADIUS = 0.012;
export const COVER_BEVEL = 0.006;
export const COVER_OVERHANG = 0.02;
export const COVER_TOTAL_WIDTH =
  PAGE_WIDTH * 2 + SPINE_WIDTH + COVER_OVERHANG * 2;

export const PAPER_TEXTURE_PATHS = {
  map: "/textures/Paper001_1K-JPG/Paper001_1K_Color.jpg",
  normalMap: "/textures/Paper001_1K-JPG/Paper001_1K_NormalGL.jpg",
  roughnessMap: "/textures/Paper001_1K-JPG/Paper001_1K_Roughness.jpg",
};

// Leather026_1K-JPG_Color.jpg is near-black, so we omit `map` and tint with a light cover color
// while keeping the leather grain from normalMap + roughnessMap.
export const COVER_TEXTURE_PATHS = {
  normalMap: "/textures/Leather026_1K-JPG/Leather026_1K-JPG_NormalGL.jpg",
  roughnessMap: "/textures/Leather026_1K-JPG/Leather026_1K-JPG_Roughness.jpg",
};

export const PAGE_COLOR = "#FAF6F0";
export const COVER_COLOR = PAGE_COLOR;
export const OUTLINE_COLOR = "#1d1d1d";
export const PAPER_SHEET_COLOR = PAGE_COLOR;
export const DEFAULT_PENCIL_COLOR = "#343434";
export const SHOW_CARPET = true;
export const CARPET_SCALE = 1.5;

// Per-object colors for meshes in public/book_scene.glb (excluding the book)
export const TABLE_COLOR = "#C8BAA4"; // Circle
export const FLOOR_COLOR = "#BF7EA8"; // Circle.001
export const CUBE_RIGHT_COLOR = "#E64C4C"; // Cube
export const CUBE_LEFT_COLOR = "#379E62"; // Cube.001
export const CUBE_FRONT_COLOR = "#4772E4"; // Cube.003
export const PLANT_COLOR = "#379E62"; // geometry_0 (leaves)
export const PLANT_POT_COLOR = "#FAF6F0"; // geometry_0 (pot)
export const ZZ_PLANT_COLOR = "#379E62"; // ZZPlant (leaves)
export const ZZ_PLANT_POT_COLOR = "#F5E8D8"; // ZZPlant (pot)

export const SCENE_OBJECT_COLORS = {
  Circle: TABLE_COLOR,
  "Circle.001": FLOOR_COLOR,
  Cube: CUBE_RIGHT_COLOR,
  "Cube.001": CUBE_LEFT_COLOR,
  "Cube.003": CUBE_FRONT_COLOR,
  geometry_0: PLANT_COLOR,
  geometry_0_pot: PLANT_POT_COLOR,
  ZZPlant: ZZ_PLANT_COLOR,
  ZZPlant_pot: ZZ_PLANT_POT_COLOR,
};

export const BOOK_TABLE_SCALE = 0.25;
export const TABLE_CENTER_XZ = [-0.1944, -0.2101];
export const TABLE_TOP_Y = 0.3849;
export const FLOOR_PENCIL_CENTER_XZ = new THREE.Vector2(
  TABLE_CENTER_XZ[0],
  TABLE_CENTER_XZ[1],
);
export const COVER_OUTLINE_BASE = new THREE.Vector3(0.008, 0.008, 0.004);
export const PAGE_OUTLINE_BASE = new THREE.Vector3(0.006, 0.006, 0.0004);
export const SCENE_OUTLINE_BASE = new THREE.Vector3(0.006, 0.006, 0.006);
export const BOOK_POSITION = [
  TABLE_CENTER_XZ[0],
  TABLE_TOP_Y + (COVER_DEPTH + COVER_OUTLINE_BASE.z) * BOOK_TABLE_SCALE,
  TABLE_CENTER_XZ[1],
];
export const BOOK_ROTATION_Z = 30;
export const CAMERA_OVERHEAD_HEIGHT = 4;
export const CAMERA_OVERHEAD_TILT = 0.03;
export const CAMERA_TARGET = [
  TABLE_CENTER_XZ[0],
  TABLE_TOP_Y,
  TABLE_CENTER_XZ[1],
];
export const DEFAULT_CAMERA_POSITION = [
  TABLE_CENTER_XZ[0] + Math.sin(BOOK_ROTATION_Z) * CAMERA_OVERHEAD_TILT,
  TABLE_TOP_Y + CAMERA_OVERHEAD_HEIGHT,
  TABLE_CENTER_XZ[1] + Math.cos(BOOK_ROTATION_Z) * CAMERA_OVERHEAD_TILT,
];
export const CAMERA_CLOSE_HEIGHT = 0.36;
export const CAMERA_CLOSE_TILT = 0.025;
export const CAMERA_CLOSE_VECTOR = new THREE.Vector3(
  TABLE_CENTER_XZ[0] + Math.sin(BOOK_ROTATION_Z) * CAMERA_CLOSE_TILT,
  TABLE_TOP_Y + CAMERA_CLOSE_HEIGHT,
  TABLE_CENTER_XZ[1] + Math.cos(BOOK_ROTATION_Z) * CAMERA_CLOSE_TILT,
);
export const CAMERA_OVERHEAD_VECTOR = new THREE.Vector3(
  ...DEFAULT_CAMERA_POSITION,
);
export const CAMERA_TARGET_VECTOR = new THREE.Vector3(...CAMERA_TARGET);

export const DEFAULT_WORLD_SCALE = new THREE.Vector3(1, 1, 1);
export const PAGE_BONE1_POS = 0.25 * PAGE_WIDTH;
export const PAGE_BONE2_POS = 0.65 * PAGE_WIDTH;
export const MAX_TEXTURE_ANISOTROPY = 4;
export const BEGINNING_SCENE_LINGER = 4;
export const SVG_HTML_DISTANCE = 0.6;

export const DEFAULT_ENDING_VIDEO = "/mp4/blue_knight.mp4";
export const CHARACTER_ENDING_VIDEOS = {
  "een ridder": "/mp4/blue_knight.mp4",
  "een draak": "/mp4/blue_knight.mp4",
  "een heks": "/mp4/blue_knight.mp4",
  "een piraat": "/mp4/blue_knight.mp4",
  "een robot": "/mp4/blue_knight.mp4",
  "een konijn": "/mp4/blue_knight.mp4",
};

export const getEndingVideoForCharacter = (characterSlotText) =>
  CHARACTER_ENDING_VIDEOS[characterSlotText] ?? DEFAULT_ENDING_VIDEO;
