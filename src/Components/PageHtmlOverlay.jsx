import { useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import ReactDOM from "react-dom/client";
import * as THREE from "three";
import { PAGE_HTML_PX_PER_UNIT } from "../utils/sceneConstants";
import { subscribeViewportResize } from "../utils/sceneUtils";

// Scales Three.js world units into CSS pixel range before CSS perspective division
// so compositor matrix3d transforms avoid tiny (<0.001) scale factors on close pages.
const CSS_WORLD_SCALE = 1000;

const tempObjPos = new THREE.Vector3();
const tempCamPos = new THREE.Vector3();
const tempCamDir = new THREE.Vector3();

const eps = (value) => (Math.abs(value) < 1e-10 ? 0 : value);

const buildCameraCssMatrix = (mc, worldScale) =>
  `matrix3d(${eps(mc[0])},${eps(-mc[1])},${eps(mc[2])},${eps(mc[3])},${eps(mc[4])},${eps(-mc[5])},${eps(mc[6])},${eps(mc[7])},${eps(mc[8])},${eps(-mc[9])},${eps(mc[10])},${eps(mc[11])},${eps(mc[12] * worldScale)},${eps(-mc[13] * worldScale)},${eps(mc[14] * worldScale)},${eps(mc[15])})`;

const buildObjectCssMatrix = (mw, invScale, worldScale) =>
  `matrix3d(${eps(mw[0] * invScale)},${eps(mw[1] * invScale)},${eps(mw[2] * invScale)},${eps(mw[3] * invScale)},${eps(-mw[4] * invScale)},${eps(-mw[5] * invScale)},${eps(-mw[6] * invScale)},${eps(-mw[7] * invScale)},${eps(mw[8] * invScale)},${eps(mw[9] * invScale)},${eps(mw[10] * invScale)},${eps(mw[11] * invScale)},${eps(mw[12] * worldScale)},${eps(mw[13] * worldScale)},${eps(mw[14] * worldScale)},${eps(mw[15])})`;

/**
 * Projects an HTML overlay synchronously onto a 3D plane (`1x1.42` local units)
 * using live WebGL canvas dimensions and camera projection on every frame and resize/
 * fullscreen change, eliminating `@react-three/drei` `<Html>` closure/root lag in demand mode.
 */
export const PageHtmlOverlay = ({
  position = [0, 0, 0],
  rotationY = 0,
  pxPerUnit = PAGE_HTML_PX_PER_UNIT,
  wrapperClass = "mix-blend-multiply",
  children,
}) => {
  const { gl, invalidate, get } = useThree();
  const anchorRef = useRef(null);
  const viewportRef = useRef(null);
  const outerRef = useRef(null);
  const innerRef = useRef(null);
  const rootRef = useRef(null);
  const isVisibleRef = useRef(true);

  const portalTarget = gl.domElement?.parentNode ?? null;

  const syncTransform = useCallback(() => {
    const anchor = anchorRef.current;
    const viewport = viewportRef.current;
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!anchor || !viewport || !outer || !inner) return;

    const { camera, size } = get();
    const width = gl.domElement?.clientWidth || size.width;
    const height = gl.domElement?.clientHeight || size.height;
    if (width <= 0 || height <= 0) return;

    if (!camera.manual && !camera.isOrthographicCamera) {
      const targetAspect = width / height;
      if (Math.abs(camera.aspect - targetAspect) > 1e-5) {
        camera.aspect = targetAspect;
        camera.updateProjectionMatrix();
      }
    }

    camera.updateMatrixWorld();
    anchor.updateWorldMatrix(true, false);

    tempObjPos.setFromMatrixPosition(anchor.matrixWorld);
    tempCamPos.setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(tempCamDir);
    const visible = tempObjPos.sub(tempCamPos).dot(tempCamDir) > 0;

    if (isVisibleRef.current !== visible) {
      isVisibleRef.current = visible;
      viewport.style.display = visible ? "block" : "none";
    }
    if (!visible) return;

    const fov = camera.projectionMatrix.elements[5] * (height * 0.5);
    const widthHalf = width * 0.5;
    const heightHalf = height * 0.5;
    const invScale = CSS_WORLD_SCALE / pxPerUnit;

    viewport.style.perspective = camera.isOrthographicCamera
      ? ""
      : `${fov}px`;

    const camTransform = camera.isOrthographicCamera
      ? `scale(${fov})translate(${eps(-(camera.right + camera.left) * 0.5)}px,${eps((camera.top + camera.bottom) * 0.5)}px)`
      : `translateZ(${fov}px)`;

    outer.style.transform = `${camTransform}${buildCameraCssMatrix(
      camera.matrixWorldInverse.elements,
      CSS_WORLD_SCALE,
    )}translate(${widthHalf}px,${heightHalf}px)`;

    inner.style.transform = `translate(-50%,-50%)${buildObjectCssMatrix(
      anchor.matrixWorld.elements,
      invScale,
      CSS_WORLD_SCALE,
    )}`;
  }, [get, gl, pxPerUnit]);

  useLayoutEffect(() => {
    if (!portalTarget) return undefined;

    const viewportEl = document.createElement("div");
    viewportEl.className = `${wrapperClass} pointer-events-none`;
    viewportEl.style.cssText =
      "position:absolute;inset:0;overflow:hidden;pointer-events:none;";

    const outerEl = document.createElement("div");
    outerEl.style.cssText =
      "position:absolute;inset:0;transform-style:preserve-3d;pointer-events:none;";

    const innerEl = document.createElement("div");
    innerEl.style.cssText =
      "position:absolute;top:0;left:0;pointer-events:none;";

    outerEl.appendChild(innerEl);
    viewportEl.appendChild(outerEl);
    portalTarget.appendChild(viewportEl);

    const root = ReactDOM.createRoot(innerEl);
    viewportRef.current = viewportEl;
    outerRef.current = outerEl;
    innerRef.current = innerEl;
    rootRef.current = root;
    isVisibleRef.current = true;

    return () => {
      if (viewportRef.current === viewportEl) viewportRef.current = null;
      if (outerRef.current === outerEl) outerRef.current = null;
      if (innerRef.current === innerEl) innerRef.current = null;
      if (rootRef.current === root) rootRef.current = null;
      viewportEl.remove();
      queueMicrotask(() => root.unmount());
    };
  }, [portalTarget, wrapperClass]);

  useLayoutEffect(() => {
    rootRef.current?.render(children ?? null);
    syncTransform();
  }, [children, position, rotationY, syncTransform]);

  useEffect(() => {
    return subscribeViewportResize(gl.domElement, () => {
      syncTransform();
      invalidate();
    });
  }, [gl, invalidate, syncTransform]);

  useFrame(syncTransform);

  return <group ref={anchorRef} position={position} rotation-y={rotationY} />;
};
