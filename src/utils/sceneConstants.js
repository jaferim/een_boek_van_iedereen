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
export const DEFAULT_PENCIL_COLOR = "#BF4394";

// Default base colors for materials in public/book_scene_advanced.glb (excluding the book)
export const SCENE_BASE_COLORS = {
  "Material-Purple": "#9c6088",
  "Material-Green": "#336e51",
  "Material-Blue": "#426ba1",
  "Material-Yellow": "#847038",
  "Material-Red": "#92464b",
  Rug: "#c286af",
};

export const BOOK_TABLE_SCALE = 0.25;
export const TABLE_CENTER_XZ = [-0.015, -0.21];
export const TABLE_TOP_Y = 0.4302;
export const FLOOR_PENCIL_CENTER_XZ = new THREE.Vector2(
  TABLE_CENTER_XZ[0],
  TABLE_CENTER_XZ[1],
);
export const COVER_OUTLINE_BASE = new THREE.Vector3(0.008, 0.008, 0.004);
export const SCENE_OUTLINE_BASE = new THREE.Vector3(0.006, 0.006, 0.006);
export const BOOK_POSITION = [
  TABLE_CENTER_XZ[0],
  TABLE_TOP_Y + (COVER_DEPTH + COVER_OUTLINE_BASE.z) * BOOK_TABLE_SCALE,
  TABLE_CENTER_XZ[1],
];
export const BOOK_ROTATION_Z = 0.72;
export const CAMERA_OVERHEAD_HEIGHT = 5.4;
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
export const CAMERA_CLOSE_HEIGHT = 0.31;
export const CAMERA_CLOSE_TILT = 0.05;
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
