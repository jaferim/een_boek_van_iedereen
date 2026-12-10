import { useThree } from "@react-three/fiber";
import * as CANNON from "cannon-es";
import gsap from "gsap";
import { useEffect, useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import {
  BOOK_POSITION,
  BOOK_ROTATION_Z,
  BOOK_TABLE_SCALE,
  BOOKLET_TABLE_SCALE,
  CAMERA_CLOSE_VECTOR,
  CAMERA_OVERHEAD_HEIGHT,
  CAMERA_OVERHEAD_VECTOR,
  CAMERA_TARGET_VECTOR,
  COVER_DEPTH,
  COVER_OUTLINE_BASE,
  COVER_OVERHANG,
  PAGE_DEPTH,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  SPINE_WIDTH,
  SVG_HTML_DISTANCE,
  TABLE_CENTER_XZ,
  TABLE_TOP_Y,
} from "../utils/sceneConstants";

const CAMERA_ZOOM_DELAY = 0.1;
const CAMERA_FOLLOW_DURATION = 7.4;
const BOOK_DROP_DELAY = 2.45;
const BOOK_DROP_HEIGHT = CAMERA_OVERHEAD_HEIGHT + 0.35;
const BOOK_OPEN_DURATION = 1.65;

const SVG_PLANE_POS = (() => {
  const dir = CAMERA_TARGET_VECTOR.clone()
    .sub(CAMERA_OVERHEAD_VECTOR)
    .normalize();
  return CAMERA_OVERHEAD_VECTOR.clone().addScaledVector(dir, SVG_HTML_DISTANCE);
})();

const BOOK_CLOSED_HALF_EXTENTS = new CANNON.Vec3(
  (PAGE_WIDTH + COVER_OVERHANG + SPINE_WIDTH / 2) * BOOK_TABLE_SCALE * 0.5,
  (COVER_DEPTH + COVER_OUTLINE_BASE.z) * BOOK_TABLE_SCALE,
  (PAGE_HEIGHT + 0.05) * BOOK_TABLE_SCALE * 0.5,
);
const BOOK_BASE_QUAT = new THREE.Quaternion().setFromEuler(
  new THREE.Euler(-Math.PI / 2, 0, BOOK_ROTATION_Z, "XYZ"),
);
const BOOK_YAW_QUAT = (() => {
  const rightVec = new THREE.Vector3(1, 0, 0).applyQuaternion(BOOK_BASE_QUAT);
  const upVec = new THREE.Vector3(0, 1, 0);
  const backVec = new THREE.Vector3().crossVectors(rightVec, upVec).normalize();
  const mat = new THREE.Matrix4().makeBasis(rightVec, upVec, backVec);
  return new THREE.Quaternion().setFromRotationMatrix(mat);
})();
const BOOK_YAW_INV_QUAT = BOOK_YAW_QUAT.clone().invert();
const BOOK_DROP_INIT_TILT = new THREE.Quaternion().setFromEuler(
  new THREE.Euler(0.11, 0, -0.08, "XYZ"),
);

export const initBookDropBody = (bookBody) => {
  const initQuat = BOOK_DROP_INIT_TILT.clone().multiply(BOOK_YAW_QUAT);
  bookBody.type = CANNON.Body.KINEMATIC;
  bookBody.mass = 0;
  bookBody.updateMassProperties();
  bookBody.position.set(
    BOOK_POSITION[0],
    BOOK_POSITION[1] + BOOK_DROP_HEIGHT,
    BOOK_POSITION[2],
  );
  bookBody.velocity.set(0, 0, 0);
  bookBody.angularVelocity.set(0, 0, 0);
  bookBody.quaternion.set(initQuat.x, initQuat.y, initQuat.z, initQuat.w);
  bookBody.wakeUp();
};

export const setCameraPose = (camera, controls, positionVec, targetVec) => {
  camera.position.copy(positionVec);
  if (controls) {
    controls.target.copy(targetVec);
    controls.update();
  } else {
    camera.lookAt(targetVec);
  }
};

export const useBookDropPhysics = ({
  groupRef,
  opennessRef,
  opennessApplyRef,
  replayKey,
  manualOpenKey,
  started = true,
  reversing = false,
  onOpennessUiSync,
  onBookOpenChange,
  onBeginningLeftBehind,
  onBeginningReenter,
  onBookOutOfSightReset,
  onReverseComplete,
  onAnimComplete,
}) => {
  const { camera, controls, invalidate } = useThree();
  const simRef = useRef(null);
  const tempBodyQuatRef = useRef(new THREE.Quaternion());
  const tempTiltQuatRef = useRef(new THREE.Quaternion());
  const identityQuatRef = useRef(new THREE.Quaternion());
  const callbacksRef = useRef({
    onOpennessUiSync,
    onBookOpenChange,
    onBeginningLeftBehind,
    onBeginningReenter,
    onBookOutOfSightReset,
    onReverseComplete,
    onAnimComplete,
  });

  useEffect(() => {
    callbacksRef.current = {
      onOpennessUiSync,
      onBookOpenChange,
      onBeginningLeftBehind,
      onBeginningReenter,
      onBookOutOfSightReset,
      onReverseComplete,
      onAnimComplete,
    };
  }, [
    onOpennessUiSync,
    onBookOpenChange,
    onBeginningLeftBehind,
    onBeginningReenter,
    onBookOutOfSightReset,
    onReverseComplete,
    onAnimComplete,
  ]);

  useLayoutEffect(() => {
    if (opennessRef) {
      opennessRef.current = 0;
    }
    opennessApplyRef?.current?.(0);
    callbacksRef.current.onBookOpenChange?.(false);
    callbacksRef.current.onOpennessUiSync?.(0);

    if (groupRef.current) {
      groupRef.current.visible = true;
      groupRef.current.scale.setScalar(BOOK_TABLE_SCALE);
      groupRef.current.position.set(
        BOOK_POSITION[0],
        BOOK_POSITION[1] + BOOK_DROP_HEIGHT,
        BOOK_POSITION[2],
      );
      groupRef.current.quaternion
        .copy(BOOK_DROP_INIT_TILT)
        .multiply(BOOK_BASE_QUAT);
    }
    setCameraPose(
      camera,
      controls,
      CAMERA_OVERHEAD_VECTOR,
      CAMERA_TARGET_VECTOR,
    );
    invalidate();

    if (!started) {
      simRef.current = null;
      return undefined;
    }

    const world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -9.81, 0),
    });

    const tableMat = new CANNON.Material("table");
    const bookMat = new CANNON.Material("book");
    world.addContactMaterial(
      new CANNON.ContactMaterial(tableMat, bookMat, {
        restitution: 0.24,
        friction: 0.55,
      }),
    );

    const tableBody = new CANNON.Body({
      mass: 0,
      material: tableMat,
      shape: new CANNON.Box(new CANNON.Vec3(0.8, 0.1, 0.8)),
      position: new CANNON.Vec3(
        TABLE_CENTER_XZ[0],
        TABLE_TOP_Y - 0.1,
        TABLE_CENTER_XZ[1],
      ),
    });
    world.addBody(tableBody);

    const bookBody = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      material: bookMat,
      shape: new CANNON.Box(BOOK_CLOSED_HALF_EXTENTS),
      linearDamping: 0.08,
      angularDamping: 0.45,
    });
    initBookDropBody(bookBody);
    world.addBody(bookBody);

    const sim = {
      world,
      bookBody,
      dropped: false,
      impacted: false,
      openProgress: 0,
      bookSettled: false,
      cameraSettled: false,
      completeFired: false,
      lastReportedOpen: 0,
      tl: null,
      openTween: null,
    };
    simRef.current = sim;

    let isDisposed = false;

    const checkAllSettled = () => {
      if (sim.bookSettled && sim.cameraSettled && !sim.completeFired) {
        sim.completeFired = true;
        callbacksRef.current.onAnimComplete?.();
      }
    };

    const camStartOffset =
      CAMERA_OVERHEAD_VECTOR.clone().sub(CAMERA_TARGET_VECTOR);
    const camCloseOffset =
      CAMERA_CLOSE_VECTOR.clone().sub(CAMERA_TARGET_VECTOR);
    let camStartDist = Math.max(0.05, camStartOffset.length());
    const camCloseDist = camCloseOffset.length();
    const camStartDir = camStartOffset.clone().divideScalar(camStartDist);
    const camCloseDir = camCloseOffset.clone().normalize();
    const camCurrDir = new THREE.Vector3();
    const camForward = new THREE.Vector3();
    const toSvgPlane = new THREE.Vector3();
    let leftBeginningBehind = false;
    let hasCapturedCamStart = false;
    const camProxy = { t: 0 };
    const openProxy = { t: 0 };

    const ensureCamStart = () => {
      if (hasCapturedCamStart) return;
      hasCapturedCamStart = true;
      camStartOffset.copy(camera.position).sub(CAMERA_TARGET_VECTOR);
      const dist = camStartOffset.length();
      if (dist > 0.05) {
        camStartDist = dist;
        camStartDir.copy(camStartOffset).divideScalar(dist);
      }
    };

    const handleCollide = (event) => {
      if (
        event.body !== tableBody ||
        !sim.dropped ||
        sim.impacted ||
        isDisposed
      ) {
        return;
      }
      sim.impacted = true;
      sim.openTween = gsap.to(openProxy, {
        t: 1,
        duration: BOOK_OPEN_DURATION,
        ease: "power3.out",
        onUpdate: () => {
          if (isDisposed) return;
          sim.openProgress = openProxy.t;
          if (opennessRef) {
            opennessRef.current = openProxy.t;
          }
          opennessApplyRef?.current?.(openProxy.t);
          if (Math.abs(openProxy.t - sim.lastReportedOpen) > 0.015) {
            sim.lastReportedOpen = openProxy.t;
            callbacksRef.current.onOpennessUiSync?.(openProxy.t);
          }
          invalidate();
        },
        onComplete: () => {
          if (isDisposed) return;
          sim.openProgress = 1;
          sim.bookSettled = true;
          if (opennessRef) {
            opennessRef.current = 1;
          }
          opennessApplyRef?.current?.(1);
          sim.lastReportedOpen = 1;
          callbacksRef.current.onOpennessUiSync?.(1);
          callbacksRef.current.onBookOpenChange?.(true);
          if (groupRef.current) {
            groupRef.current.position.set(
              BOOK_POSITION[0],
              BOOK_POSITION[1],
              BOOK_POSITION[2],
            );
            groupRef.current.quaternion.copy(BOOK_BASE_QUAT);
          }
          invalidate();
          checkAllSettled();
        },
      });
    };
    bookBody.addEventListener("collide", handleCollide);

    const tl = gsap.timeline();
    sim.tl = tl;
    tl.call(
      () => {
        if (isDisposed || tl.reversed()) return;
        sim.dropped = true;
        bookBody.type = CANNON.Body.DYNAMIC;
        bookBody.mass = 1.6;
        bookBody.updateMassProperties();
        bookBody.wakeUp();
      },
      null,
      BOOK_DROP_DELAY,
    );
    tl.to(
      camProxy,
      {
        t: 1,
        duration: CAMERA_FOLLOW_DURATION,
        ease: "power3.inOut",
        onStart: () => {
          if (isDisposed || tl.reversed()) return;
          ensureCamStart();
        },
        onUpdate: () => {
          if (isDisposed || tl.reversed()) return;
          ensureCamStart();
          // Exponential distance interpolation keeps screen-space magnification silky smooth near the book
          const dist =
            camStartDist * Math.pow(camCloseDist / camStartDist, camProxy.t);
          camCurrDir
            .copy(camStartDir)
            .lerp(camCloseDir, camProxy.t)
            .normalize();
          camera.position
            .copy(CAMERA_TARGET_VECTOR)
            .addScaledVector(camCurrDir, dist);
          if (controls) {
            controls.target.copy(CAMERA_TARGET_VECTOR);
            controls.update();
          } else {
            camera.lookAt(CAMERA_TARGET_VECTOR);
          }
          invalidate();
          if (
            !leftBeginningBehind &&
            callbacksRef.current.onBeginningLeftBehind
          ) {
            camForward.set(0, 0, -1).applyQuaternion(camera.quaternion);
            toSvgPlane.copy(SVG_PLANE_POS).sub(camera.position);
            if (toSvgPlane.dot(camForward) < -0.05) {
              leftBeginningBehind = true;
              callbacksRef.current.onBeginningLeftBehind();
            }
          }
        },
        onComplete: () => {
          if (isDisposed || tl.reversed()) return;
          setCameraPose(
            camera,
            controls,
            CAMERA_CLOSE_VECTOR,
            CAMERA_TARGET_VECTOR,
          );
          sim.cameraSettled = true;
          checkAllSettled();
        },
      },
      CAMERA_ZOOM_DELAY,
    );

    const stepPhysics = (_time, deltaMs) => {
      const group = groupRef.current;
      if (!group || !sim.dropped || sim.bookSettled) return;

      const dt = Math.min((deltaMs || 16.67) / 1000, 0.05);
      sim.world.step(1 / 60, dt, 3);

      if (sim.impacted) {
        sim.bookBody.position.x = THREE.MathUtils.lerp(
          sim.bookBody.position.x,
          BOOK_POSITION[0],
          Math.min(1, dt * 10),
        );
        sim.bookBody.position.z = THREE.MathUtils.lerp(
          sim.bookBody.position.z,
          BOOK_POSITION[2],
          Math.min(1, dt * 10),
        );
      }

      const settleWeight = THREE.MathUtils.smoothstep(
        sim.openProgress,
        0.25,
        0.75,
      );
      const bq = sim.bookBody.quaternion;
      const bodyQuat = tempBodyQuatRef.current.set(bq.x, bq.y, bq.z, bq.w);
      const tiltQuat = tempTiltQuatRef.current
        .copy(bodyQuat)
        .multiply(BOOK_YAW_INV_QUAT)
        .slerp(identityQuatRef.current, settleWeight);

      const bp = sim.bookBody.position;
      group.position.set(
        THREE.MathUtils.lerp(bp.x, BOOK_POSITION[0], settleWeight),
        THREE.MathUtils.lerp(
          Math.max(bp.y, BOOK_POSITION[1]),
          BOOK_POSITION[1],
          settleWeight,
        ),
        THREE.MathUtils.lerp(bp.z, BOOK_POSITION[2], settleWeight),
      );
      group.quaternion.copy(tiltQuat).multiply(BOOK_BASE_QUAT);
    };

    gsap.ticker.add(stepPhysics);

    return () => {
      isDisposed = true;
      tl.kill();
      sim.openTween?.kill();
      gsap.ticker.remove(stepPhysics);
      bookBody.removeEventListener("collide", handleCollide);
      simRef.current = null;
    };
  }, [
    camera,
    controls,
    groupRef,
    invalidate,
    opennessApplyRef,
    opennessRef,
    replayKey,
    started,
  ]);

  useLayoutEffect(() => {
    if (!reversing) return undefined;

    const bookGroup = groupRef.current;
    const sim = simRef.current;
    if (sim) {
      sim.tl?.kill();
      sim.openTween?.kill();
      sim.bookSettled = true;
    }

    let isReverted = false;

    const flyWorld = new CANNON.World({
      gravity: new CANNON.Vec3(0, -9.82, 0),
    });
    const flyTableMat = new CANNON.Material("flyTable");
    const flyBookMat = new CANNON.Material("flyBook");
    flyWorld.addContactMaterial(
      new CANNON.ContactMaterial(flyTableMat, flyBookMat, {
        friction: 0,
        restitution: 0,
      }),
    );
    const flyTableBody = new CANNON.Body({ mass: 0, material: flyTableMat });
    flyTableBody.addShape(new CANNON.Plane());
    flyTableBody.position.set(0, TABLE_TOP_Y, 0);
    flyTableBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    flyWorld.addBody(flyTableBody);

    const flyBody = new CANNON.Body({
      mass: 1.6,
      material: flyBookMat,
      shape: new CANNON.Box(BOOK_CLOSED_HALF_EXTENTS),
      linearDamping: 0,
      angularDamping: 0,
    });
    flyBody.angularFactor.set(0, 1, 0);
    flyBody.updateMassProperties();
    flyBody.position.set(BOOK_POSITION[0], BOOK_POSITION[1], BOOK_POSITION[2]);
    flyBody.quaternion.set(
      BOOK_YAW_QUAT.x,
      BOOK_YAW_QUAT.y,
      BOOK_YAW_QUAT.z,
      BOOK_YAW_QUAT.w,
    );
    flyBody.velocity.set(0, 0, 0);
    flyBody.angularVelocity.set(0, 0, 0);
    flyWorld.addBody(flyBody);

    let flyElapsed = 0;
    let flyResetDone = false;
    const finishFlyOff = () => {
      if (flyResetDone || isReverted) return;
      flyResetDone = true;
      if (groupRef.current) {
        groupRef.current.visible = false;
        groupRef.current.scale.setScalar(BOOK_TABLE_SCALE);
      }
      if (opennessRef) {
        opennessRef.current = 0;
      }
      opennessApplyRef?.current?.(0);
      callbacksRef.current.onOpennessUiSync?.(0);
      callbacksRef.current.onBookOutOfSightReset?.();
      invalidate();
    };

    const stepFlyOff = (_time, deltaMs) => {
      if (isReverted || flyResetDone) return;
      const dt = Math.min((deltaMs || 16.67) / 1000, 0.05);
      flyElapsed += dt;
      const u = Math.min(1, flyElapsed / 1.85);
      const easeIn = u * u;
      flyBody.velocity.set(-1.65 * easeIn, 0, 1.32 * easeIn);
      flyBody.angularVelocity.set(0, 0.55 * easeIn, 0);
      flyWorld.step(1 / 60, dt, 3);
      if (groupRef.current) {
        groupRef.current.position.set(
          flyBody.position.x,
          flyBody.position.y,
          flyBody.position.z,
        );
        const q = flyBody.quaternion;
        tempBodyQuatRef.current.set(q.x, q.y, q.z, q.w);
        groupRef.current.quaternion
          .copy(tempBodyQuatRef.current)
          .multiply(BOOK_YAW_INV_QUAT)
          .multiply(BOOK_BASE_QUAT);
      }
      invalidate();
      const slideDist = Math.hypot(
        flyBody.position.x - BOOK_POSITION[0],
        flyBody.position.z - BOOK_POSITION[2],
      );
      if (slideDist > 1.0 || flyElapsed >= 1.95) {
        finishFlyOff();
      }
    };
    gsap.ticker.add(stepFlyOff);

    return () => {
      isReverted = true;
      gsap.ticker.remove(stepFlyOff);
      if (bookGroup) {
        bookGroup.visible = true;
        bookGroup.scale.setScalar(BOOK_TABLE_SCALE);
      }
    };
  }, [groupRef, invalidate, opennessApplyRef, opennessRef, reversing]);

  useEffect(() => {
    if (manualOpenKey === 0) return;
    const sim = simRef.current;
    if (sim) {
      sim.tl?.kill();
      sim.openTween?.kill();
      sim.bookSettled = true;
      sim.cameraSettled = true;
    }
    if (groupRef.current) {
      groupRef.current.position.set(
        BOOK_POSITION[0],
        BOOK_POSITION[1],
        BOOK_POSITION[2],
      );
      groupRef.current.quaternion.copy(BOOK_BASE_QUAT);
    }
    setCameraPose(camera, controls, CAMERA_CLOSE_VECTOR, CAMERA_TARGET_VECTOR);
    opennessApplyRef?.current?.(opennessRef?.current ?? 0);
    invalidate();
  }, [
    camera,
    controls,
    groupRef,
    invalidate,
    manualOpenKey,
    opennessApplyRef,
    opennessRef,
  ]);
};

const BOOKLET_HALF_EXTENTS = new CANNON.Vec3(
  PAGE_WIDTH * BOOKLET_TABLE_SCALE * 0.5,
  PAGE_DEPTH * 0.15 * BOOKLET_TABLE_SCALE,
  PAGE_HEIGHT * BOOKLET_TABLE_SCALE * 0.5,
);
const TABLE_SCREEN_RIGHT_VEC = new THREE.Vector3(1, 0, 0).applyQuaternion(
  BOOK_YAW_QUAT,
);

/**
 * Slides the scaled-down passport booklet onto the table using Cannon.js when
 * `active` becomes true (at the end of the story video), settles and opens it
 * slightly, and scales it out as the camera pulls back overhead.
 */
export const useBookletThrowPhysics = ({
  groupRef,
  active = false,
  applyOpennessRef = null,
  onRightEdgeChange = null,
}) => {
  const { invalidate } = useThree();
  const tempBodyQuatRef = useRef(new THREE.Quaternion());
  const onRightEdgeChangeRef = useRef(onRightEdgeChange);

  useEffect(() => {
    onRightEdgeChangeRef.current = onRightEdgeChange;
  }, [onRightEdgeChange]);

  useLayoutEffect(() => {
    const group = groupRef.current;
    if (!group) return undefined;

    if (!active) {
      group.visible = false;
      group.scale.setScalar(BOOKLET_TABLE_SCALE);
      applyOpennessRef?.current?.(0);
      onRightEdgeChangeRef.current?.(Infinity);
      return undefined;
    }

    const restY =
      TABLE_TOP_Y + (PAGE_DEPTH * 0.15 + 0.0003) * BOOKLET_TABLE_SCALE;
    const world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -9.82, 0),
    });
    const tableMat = new CANNON.Material("bookletTable");
    const bookletMat = new CANNON.Material("booklet");
    world.addContactMaterial(
      new CANNON.ContactMaterial(tableMat, bookletMat, {
        friction: 0,
        restitution: 0,
      }),
    );

    const tableBody = new CANNON.Body({ mass: 0, material: tableMat });
    tableBody.addShape(new CANNON.Plane());
    tableBody.position.set(0, TABLE_TOP_Y, 0);
    tableBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    world.addBody(tableBody);

    const body = new CANNON.Body({
      mass: 0.45,
      material: bookletMat,
      shape: new CANNON.Box(BOOKLET_HALF_EXTENTS),
      linearDamping: 0.78,
      angularDamping: 0.78,
    });
    body.angularFactor.set(0, 1, 0);
    body.updateMassProperties();
    const initQuat = new THREE.Quaternion()
      .setFromEuler(new THREE.Euler(0, -0.14, 0, "XYZ"))
      .multiply(BOOK_YAW_QUAT);
    body.position.set(BOOK_POSITION[0] + 0.6, restY, BOOK_POSITION[2] - 0.45);
    body.quaternion.set(initQuat.x, initQuat.y, initQuat.z, initQuat.w);
    body.velocity.set(-1.12, 0, 0.84);
    body.angularVelocity.set(0, 0.34, 0);
    world.addBody(body);

    group.visible = false;
    group.scale.setScalar(BOOKLET_TABLE_SCALE);
    group.position.set(body.position.x, restY, body.position.z);
    group.quaternion
      .copy(initQuat)
      .multiply(BOOK_YAW_INV_QUAT)
      .multiply(BOOK_BASE_QUAT);
    applyOpennessRef?.current?.(0);

    const BOOKLET_SLIDE_DELAY = 0.95;
    let isDisposed = false;
    let totalElapsed = 0;
    let startedSlide = false;
    let opened = false;
    let settled = false;
    const openProxy = { t: 0 };
    let openTween = null;

    const stepThrow = (_time, deltaMs) => {
      if (isDisposed || settled || !groupRef.current) return;
      const dt = Math.min((deltaMs || 16.67) / 1000, 0.05);
      totalElapsed += dt;

      if (totalElapsed < BOOKLET_SLIDE_DELAY) return;

      if (!startedSlide) {
        startedSlide = true;
        groupRef.current.visible = true;
      }

      const slideTime = totalElapsed - BOOKLET_SLIDE_DELAY;
      world.step(1 / 60, dt, 3);

      if (!opened && slideTime >= 0.1) {
        opened = true;
        openTween = gsap.to(openProxy, {
          t: 0.032,
          duration: 2.2,
          ease: "power2.out",
          onUpdate: () => {
            if (isDisposed) return;
            applyOpennessRef?.current?.(openProxy.t);
            invalidate();
          },
        });
      }

      const bq = body.quaternion;
      const bodyQuat = tempBodyQuatRef.current.set(bq.x, bq.y, bq.z, bq.w);
      groupRef.current.position.set(body.position.x, restY, body.position.z);
      groupRef.current.quaternion
        .copy(bodyQuat)
        .multiply(BOOK_YAW_INV_QUAT)
        .multiply(BOOK_BASE_QUAT);
      if (onRightEdgeChangeRef.current) {
        const relX = body.position.x - TABLE_CENTER_XZ[0];
        const relZ = body.position.z - TABLE_CENTER_XZ[1];
        const centerR =
          relX * TABLE_SCREEN_RIGHT_VEC.x + relZ * TABLE_SCREEN_RIGHT_VEC.z;
        onRightEdgeChangeRef.current(
          centerR + PAGE_WIDTH * BOOKLET_TABLE_SCALE * 0.5,
        );
      }
      invalidate();

      if (slideTime >= 3.4) {
        settled = true;
      }
    };
    gsap.ticker.add(stepThrow);

    return () => {
      isDisposed = true;
      gsap.ticker.remove(stepThrow);
      openTween?.kill();
      onRightEdgeChangeRef.current?.(Infinity);
      group.visible = false;
      group.scale.setScalar(BOOKLET_TABLE_SCALE);
    };
  }, [active, applyOpennessRef, groupRef, invalidate]);
};
