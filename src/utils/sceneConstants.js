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
  map: "/textures/concrete_wall_01_1k/concrete_wall_01_color_1k.png",
  normalMap: "/textures/concrete_wall_01_1k/concrete_wall_01_normal_gl_1k.png",
  roughnessMap:
    "/textures/concrete_wall_01_1k/concrete_wall_01_roughness_1k.png",
};

// Leather026_1K-JPG_Color.jpg is near-black, so we omit `map` and tint with a light cover color
// while keeping the leather grain from normalMap + roughnessMap.
export const COVER_TEXTURE_PATHS = {
  normalMap: "/textures/Leather026_1K-JPG/Leather026_1K-JPG_NormalGL.jpg",
  roughnessMap: "/textures/Leather026_1K-JPG/Leather026_1K-JPG_Roughness.jpg",
};
export const BOOK_FRONT_TEXTURE_PATH = "/book/front.png";

const PAGE_COLOR = "#FAF6F0";
export const COVER_COLOR = PAGE_COLOR;
export const OUTLINE_COLOR = "#faf6f0";
export const PAPER_SHEET_COLOR = PAGE_COLOR;

// Default base colors for materials in public/book_scene_advanced.glb (excluding the book)
export const SCENE_BASE_COLORS = {
  "Material-Purple": "#844bc9",
  "Material-Green": "#387a5a",
  "Material-Blue": "#426ba1",
  "Material-Yellow": "#e94954",
  "Material-Red": "#e2aa32",
  Rug: "#f297d5",
};

export const BOOK_TABLE_SCALE = 0.25;
export const BOOKLET_TABLE_SCALE = BOOK_TABLE_SCALE * 0.78;
export const BOOKLET_CTA_RIGHT_SHIFT = 0.045;
export const TABLE_CENTER_XZ = [-0.015, -0.21];
export const TABLE_TOP_Y = 0.4302;
export const COVER_OUTLINE_BASE = new THREE.Vector3(0.008, 0.008, 0.004);
export const SCENE_OUTLINE_BASE = new THREE.Vector3(0.006, 0.006, 0.006);
export const BOOK_POSITION = [
  TABLE_CENTER_XZ[0],
  TABLE_TOP_Y + (COVER_DEPTH + COVER_OUTLINE_BASE.z) * BOOK_TABLE_SCALE,
  TABLE_CENTER_XZ[1],
];
export const BOOK_ROTATION_Z = 0.72;
export const CAMERA_TARGET = [
  TABLE_CENTER_XZ[0],
  TABLE_TOP_Y,
  TABLE_CENTER_XZ[1],
];
export const CAMERA_OVERHEAD_TARGET = [0.1549, -0.4236, 0.3285];
export const DEFAULT_CAMERA_POSITION = [2.6443, 2.75, 2.0301];
export const CAMERA_CLOSE_HEIGHT = 0.32;
export const CAMERA_CLOSE_TILT = 0.0001;
export const CAMERA_CLOSE_VECTOR = new THREE.Vector3(
  TABLE_CENTER_XZ[0] + Math.sin(BOOK_ROTATION_Z) * CAMERA_CLOSE_TILT,
  TABLE_TOP_Y + CAMERA_CLOSE_HEIGHT,
  TABLE_CENTER_XZ[1] + Math.cos(BOOK_ROTATION_Z) * CAMERA_CLOSE_TILT,
);
export const CAMERA_OVERHEAD_VECTOR = new THREE.Vector3(
  ...DEFAULT_CAMERA_POSITION,
);
export const CAMERA_TARGET_VECTOR = new THREE.Vector3(...CAMERA_TARGET);
export const CAMERA_OVERHEAD_TARGET_VECTOR = new THREE.Vector3(
  ...CAMERA_OVERHEAD_TARGET,
);

export const DEFAULT_WORLD_SCALE = new THREE.Vector3(1, 1, 1);
export const PAGE_BONE1_POS = 0.25 * PAGE_WIDTH;
export const PAGE_BONE2_POS = 0.65 * PAGE_WIDTH;
export const MAX_TEXTURE_ANISOTROPY = 4;
export const PAGE_HTML_PX_PER_UNIT = 800;
export const BEGINNING_SCENE_LINGER = 4;
export const SVG_HTML_DISTANCE = 0.6;
export const REVERSE_ZOOM_DELAY = 14.5;
export const CAMERA_REVERSE_DURATION = 3.8;
export const BOOKLET_FADE_DELAY = REVERSE_ZOOM_DELAY + CAMERA_REVERSE_DURATION;
export const BOOKLET_FADE_DURATION = 1.0;

const DEFAULT_ENDING_VIDEO = "/mp4/knight.mp4";
const CHARACTER_ENDING_VIDEOS = {
  "een ridder": "/mp4/knight.mp4",
  "een draak": "/mp4/dragon.mp4",
  "een heks": "/mp4/witch.mp4",
  "een piraat": "/mp4/pirate_ship.mp4",
  "een robot": "/mp4/robot.mp4",
  "een konijn": "/mp4/rabbit.mp4",
};

export const getEndingVideoForCharacter = (characterSlotText) =>
  CHARACTER_ENDING_VIDEOS[characterSlotText] ?? DEFAULT_ENDING_VIDEO;
