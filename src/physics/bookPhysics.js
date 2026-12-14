import { useThree } from "@react-three/fiber";
import * as CANNON from "cannon-es";
import gsap from "gsap";
import { useEffect, useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import {
  BOOK_POSITION,
  BOOK_ROTATION_Z,
  BOOK_TABLE_SCALE,
  BOOKLET_CTA_RIGHT_SHIFT,
  BOOKLET_TABLE_SCALE,
  CAMERA_CLOSE_TILT,
  CAMERA_CLOSE_VECTOR,
  CAMERA_OVERHEAD_TARGET_VECTOR,
  CAMERA_OVERHEAD_VECTOR,
  CAMERA_REVERSE_DURATION,
  CAMERA_TARGET_VECTOR,
  COVER_DEPTH,
  COVER_OUTLINE_BASE,
  COVER_OVERHANG,
  PAGE_DEPTH,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  REVERSE_ZOOM_DELAY,
  SPINE_WIDTH,
  SVG_HTML_DISTANCE,
  TABLE_CENTER_XZ,
  TABLE_TOP_Y,
} from "../utils/sceneConstants";

const CAMERA_ZOOM_DELAY = 0.1;
const CAMERA_FOLLOW_DURATION = 7.4;
const BOOK_OPEN_DELAY = 3.8;
const BOOK_OPEN_DURATION = 2.8;
const LOOP_DROP_HEIGHT = 3.2;
const BOOKLET_EXIT_LIFT = 2.8;

const SVG_PLANE_POS = (() => {
  const dir = CAMERA_OVERHEAD_TARGET_VECTOR.clone()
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
  new THREE.Euler(0.09, 0, -0.07, "XYZ"),
);

const setCameraPose = (camera, controls, positionVec, targetVec) => {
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
  onBookLandImpact,
  onReverseComplete,
  onAnimComplete,
}) => {
  const { camera, controls, invalidate } = useThree();
  const simRef = useRef(null);
  const tempBodyQuatRef = useRef(new THREE.Quaternion());
  const callbacksRef = useRef({
    onOpennessUiSync,
    onBookOpenChange,
    onBeginningLeftBehind,
    onBeginningReenter,
    onBookOutOfSightReset,
    onBookLandImpact,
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
      onBookLandImpact,
      onReverseComplete,
      onAnimComplete,
    };
  }, [
    onOpennessUiSync,
    onBookOpenChange,
    onBeginningLeftBehind,
    onBeginningReenter,
    onBookOutOfSightReset,
    onBookLandImpact,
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
        BOOK_POSITION[1],
        BOOK_POSITION[2],
      );
      groupRef.current.quaternion.copy(BOOK_BASE_QUAT);
    }
    setCameraPose(
      camera,
      controls,
      CAMERA_OVERHEAD_VECTOR,
      CAMERA_OVERHEAD_TARGET_VECTOR,
    );
    invalidate();

    if (!started) {
      simRef.current = null;
      return undefined;
    }

    const sim = {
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

    const camStartOffset = CAMERA_OVERHEAD_VECTOR.clone().sub(
      CAMERA_OVERHEAD_TARGET_VECTOR,
    );
    const camCloseOffset =
      CAMERA_CLOSE_VECTOR.clone().sub(CAMERA_TARGET_VECTOR);
    let camStartDist = Math.max(0.05, camStartOffset.length());
    const camCloseDist = camCloseOffset.length();
    const camStartDir = camStartOffset.clone().divideScalar(camStartDist);
    const camCloseDir = camCloseOffset.clone().normalize();
    const camCurrDir = new THREE.Vector3();
    const camCurrTarget = new THREE.Vector3();
    const camForward = new THREE.Vector3();
    const toSvgPlane = new THREE.Vector3();
    let leftBeginningBehind = false;
    let hasCapturedCamStart = false;
    let startPolar = Math.acos(THREE.MathUtils.clamp(camStartDir.y, -1, 1));
    let startAzimuth = Math.atan2(camStartDir.x, camStartDir.z);
    const closePolar = Math.acos(THREE.MathUtils.clamp(camCloseDir.y, -1, 1));
    const closeAzimuth = BOOK_ROTATION_Z;
    let deltaAzimuth =
      ((closeAzimuth - startAzimuth + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (deltaAzimuth < -Math.PI) deltaAzimuth += Math.PI * 2;
    const camProxy = { t: 0 };
    const openProxy = { t: 0 };

    const ensureCamStart = () => {
      if (hasCapturedCamStart) return;
      hasCapturedCamStart = true;
      camStartOffset.copy(camera.position).sub(CAMERA_OVERHEAD_TARGET_VECTOR);
      const dist = camStartOffset.length();
      if (dist > 0.05) {
        camStartDist = dist;
        camStartDir.copy(camStartOffset).divideScalar(dist);
        startPolar = Math.acos(THREE.MathUtils.clamp(camStartDir.y, -1, 1));
        startAzimuth = Math.atan2(camStartDir.x, camStartDir.z);
        deltaAzimuth =
          ((closeAzimuth - startAzimuth + Math.PI) % (Math.PI * 2)) - Math.PI;
        if (deltaAzimuth < -Math.PI) deltaAzimuth += Math.PI * 2;
      }
    };

    const tl = gsap.timeline();
    sim.tl = tl;
    tl.to(
      openProxy,
      {
        t: 1,
        duration: BOOK_OPEN_DURATION,
        ease: "power2.inOut",
        onUpdate: () => {
          if (isDisposed || tl.reversed()) return;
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
          if (isDisposed || tl.reversed()) return;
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
      },
      BOOK_OPEN_DELAY,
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
          // Spherical direction interpolation rotates azimuth smoothly to BOOK_ROTATION_Z in sync with zoom
          const polar = THREE.MathUtils.lerp(
            startPolar,
            closePolar,
            camProxy.t,
          );
          const azimuth = startAzimuth + deltaAzimuth * camProxy.t;
          const sinPolar = Math.sin(polar);
          camCurrDir.set(
            sinPolar * Math.sin(azimuth),
            Math.cos(polar),
            sinPolar * Math.cos(azimuth),
          );
          camCurrTarget
            .copy(CAMERA_OVERHEAD_TARGET_VECTOR)
            .lerp(CAMERA_TARGET_VECTOR, camProxy.t);
          camera.position.copy(camCurrTarget).addScaledVector(camCurrDir, dist);
          if (controls) {
            controls.target.copy(camCurrTarget);
            controls.update();
          } else {
            camera.lookAt(camCurrTarget);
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

    return () => {
      isDisposed = true;
      tl.kill();
      sim.openTween?.kill();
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

    const revStartTarget = CAMERA_TARGET_VECTOR.clone();
    const revCloseOffset =
      CAMERA_CLOSE_VECTOR.clone().sub(CAMERA_TARGET_VECTOR);
    const revOverheadOffset = CAMERA_OVERHEAD_VECTOR.clone().sub(
      CAMERA_OVERHEAD_TARGET_VECTOR,
    );
    let revStartDist = Math.max(0.05, revCloseOffset.length());
    const revEndDist = Math.max(0.05, revOverheadOffset.length());
    const revStartDir = revCloseOffset.clone().divideScalar(revStartDist);
    const revEndDir = revOverheadOffset.clone().divideScalar(revEndDist);
    let revStartPolar = Math.acos(THREE.MathUtils.clamp(revStartDir.y, -1, 1));
    const revEndPolar = Math.acos(THREE.MathUtils.clamp(revEndDir.y, -1, 1));
    const revStartAzimuth = BOOK_ROTATION_Z;
    const revEndAzimuth = Math.atan2(revEndDir.x, revEndDir.z);
    let revDeltaAzimuth =
      ((revEndAzimuth - revStartAzimuth + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (revDeltaAzimuth < -Math.PI) revDeltaAzimuth += Math.PI * 2;
    let hasCapturedRevCamStart = false;
    const ensureRevCamStart = () => {
      if (hasCapturedRevCamStart) return;
      hasCapturedRevCamStart = true;
      if (controls?.target) {
        revStartTarget.copy(controls.target);
      }
      revCloseOffset.copy(camera.position).sub(revStartTarget);
      const dist = revCloseOffset.length();
      if (dist > 0.05) {
        revStartDist = dist;
        revStartDir.copy(revCloseOffset).divideScalar(dist);
        revStartPolar = Math.acos(THREE.MathUtils.clamp(revStartDir.y, -1, 1));
      }
    };
    const revCurrDir = new THREE.Vector3();
    const revCurrTarget = new THREE.Vector3();
    const revForward = new THREE.Vector3();
    const revToSvgPlane = new THREE.Vector3();
    let reenteredBeginning = false;
    let activeDropCleanup = null;
    const revCamProxy = { t: 0 };

    const startSkyDropForNextLoop = () => {
      if (isReverted || !groupRef.current) return;

      const dropWorld = new CANNON.World({
        gravity: new CANNON.Vec3(0, -9.81, 0),
      });
      const dropTableMat = new CANNON.Material("loopDropTable");
      const dropBookMat = new CANNON.Material("loopDropBook");
      dropWorld.addContactMaterial(
        new CANNON.ContactMaterial(dropTableMat, dropBookMat, {
          restitution: 0.22,
          friction: 0.55,
        }),
      );
      const dropTableBody = new CANNON.Body({
        mass: 0,
        material: dropTableMat,
      });
      dropTableBody.addShape(new CANNON.Plane());
      dropTableBody.position.set(0, TABLE_TOP_Y, 0);
      dropTableBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
      dropWorld.addBody(dropTableBody);

      const initDropQuat = BOOK_DROP_INIT_TILT.clone().multiply(BOOK_YAW_QUAT);
      const dropBody = new CANNON.Body({
        mass: 1.6,
        material: dropBookMat,
        shape: new CANNON.Box(BOOK_CLOSED_HALF_EXTENTS),
        linearDamping: 0.08,
        angularDamping: 0.45,
        position: new CANNON.Vec3(
          BOOK_POSITION[0],
          BOOK_POSITION[1] + LOOP_DROP_HEIGHT,
          BOOK_POSITION[2],
        ),
      });
      dropBody.quaternion.set(
        initDropQuat.x,
        initDropQuat.y,
        initDropQuat.z,
        initDropQuat.w,
      );
      dropWorld.addBody(dropBody);

      groupRef.current.visible = true;
      groupRef.current.scale.setScalar(BOOK_TABLE_SCALE);
      groupRef.current.position.set(
        BOOK_POSITION[0],
        BOOK_POSITION[1] + LOOP_DROP_HEIGHT,
        BOOK_POSITION[2],
      );
      groupRef.current.quaternion
        .copy(BOOK_DROP_INIT_TILT)
        .multiply(BOOK_BASE_QUAT);
      invalidate();

      let dropElapsed = 0;
      let impacted = false;
      let settled = false;
      const onDropCollide = (event) => {
        if (event.body !== dropTableBody || impacted || isReverted) return;
        impacted = true;
        // Startle the booklet upward at the exact moment the book hits the table
        callbacksRef.current.onBookLandImpact?.();
      };
      dropBody.addEventListener("collide", onDropCollide);

      const stepDrop = (_time, deltaMs) => {
        if (isReverted || settled || !groupRef.current) return;
        const dt = Math.min((deltaMs || 16.67) / 1000, 0.05);
        dropElapsed += dt;
        dropWorld.step(1 / 60, dt, 3);

        if (impacted) {
          dropBody.position.x = THREE.MathUtils.lerp(
            dropBody.position.x,
            BOOK_POSITION[0],
            Math.min(1, dt * 10),
          );
          dropBody.position.z = THREE.MathUtils.lerp(
            dropBody.position.z,
            BOOK_POSITION[2],
            Math.min(1, dt * 10),
          );
        }

        const settleWeight = impacted
          ? THREE.MathUtils.smoothstep(dropElapsed, 1.0, 2.0)
          : 0;
        const bp = dropBody.position;
        groupRef.current.position.set(
          THREE.MathUtils.lerp(bp.x, BOOK_POSITION[0], settleWeight),
          THREE.MathUtils.lerp(
            Math.max(bp.y, BOOK_POSITION[1]),
            BOOK_POSITION[1],
            settleWeight,
          ),
          THREE.MathUtils.lerp(bp.z, BOOK_POSITION[2], settleWeight),
        );
        const bq = dropBody.quaternion;
        tempBodyQuatRef.current
          .set(bq.x, bq.y, bq.z, bq.w)
          .multiply(BOOK_YAW_INV_QUAT)
          .multiply(BOOK_BASE_QUAT);
        groupRef.current.quaternion
          .copy(tempBodyQuatRef.current)
          .slerp(BOOK_BASE_QUAT, settleWeight);
        invalidate();

        if (settleWeight >= 1 || dropElapsed >= 2.15) {
          settled = true;
          if (!impacted) {
            impacted = true;
            callbacksRef.current.onBookLandImpact?.();
          }
          groupRef.current.position.set(
            BOOK_POSITION[0],
            BOOK_POSITION[1],
            BOOK_POSITION[2],
          );
          groupRef.current.quaternion.copy(BOOK_BASE_QUAT);
          gsap.ticker.remove(stepDrop);
          dropBody.removeEventListener("collide", onDropCollide);
          invalidate();
          callbacksRef.current.onReverseComplete?.();
        }
      };
      gsap.ticker.add(stepDrop);

      activeDropCleanup = () => {
        gsap.ticker.remove(stepDrop);
        dropBody.removeEventListener("collide", onDropCollide);
      };
    };

    const reverseCamTween = gsap.to(revCamProxy, {
      t: 1,
      delay: REVERSE_ZOOM_DELAY,
      duration: CAMERA_REVERSE_DURATION,
      ease: "power3.inOut",
      onStart: () => {
        if (isReverted) return;
        ensureRevCamStart();
      },
      onUpdate: () => {
        if (isReverted) return;
        ensureRevCamStart();
        const dist =
          revStartDist * Math.pow(revEndDist / revStartDist, revCamProxy.t);
        const polar = THREE.MathUtils.lerp(
          revStartPolar,
          revEndPolar,
          revCamProxy.t,
        );
        const azimuth = revStartAzimuth + revDeltaAzimuth * revCamProxy.t;
        const sinPolar = Math.sin(polar);
        revCurrDir.set(
          sinPolar * Math.sin(azimuth),
          Math.cos(polar),
          sinPolar * Math.cos(azimuth),
        );
        revCurrTarget
          .copy(revStartTarget)
          .lerp(CAMERA_OVERHEAD_TARGET_VECTOR, revCamProxy.t);
        camera.position.copy(revCurrTarget).addScaledVector(revCurrDir, dist);
        if (controls) {
          controls.target.copy(revCurrTarget);
          controls.update();
        } else {
          camera.lookAt(revCurrTarget);
        }
        invalidate();
        if (!reenteredBeginning && callbacksRef.current.onBeginningReenter) {
          revForward.set(0, 0, -1).applyQuaternion(camera.quaternion);
          revToSvgPlane.copy(SVG_PLANE_POS).sub(camera.position);
          if (revToSvgPlane.dot(revForward) > 0.05) {
            reenteredBeginning = true;
            callbacksRef.current.onBeginningReenter();
          }
        }
      },
      onComplete: () => {
        if (isReverted) return;
        setCameraPose(
          camera,
          controls,
          CAMERA_OVERHEAD_VECTOR,
          CAMERA_OVERHEAD_TARGET_VECTOR,
        );
        invalidate();
        startSkyDropForNextLoop();
      },
    });

    return () => {
      isReverted = true;
      activeDropCleanup?.();
      reverseCamTween.kill();
      gsap.ticker.remove(stepFlyOff);
      if (bookGroup) {
        bookGroup.visible = true;
        bookGroup.scale.setScalar(BOOK_TABLE_SCALE);
      }
    };
  }, [
    camera,
    controls,
    groupRef,
    invalidate,
    opennessApplyRef,
    opennessRef,
    reversing,
  ]);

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
const BOOKLET_OPEN_CAMERA_HEIGHT = 0.35;
const BOOKLET_OPEN_TARGET_RIGHT_OFFSET = -0.075 + BOOKLET_CTA_RIGHT_SHIFT;
const BOOKLET_OPEN_TARGET_VECTOR = CAMERA_TARGET_VECTOR.clone().addScaledVector(
  TABLE_SCREEN_RIGHT_VEC,
  BOOKLET_OPEN_TARGET_RIGHT_OFFSET,
);
const BOOKLET_OPEN_CAMERA_VECTOR = new THREE.Vector3(
  BOOKLET_OPEN_TARGET_VECTOR.x + Math.sin(BOOK_ROTATION_Z) * CAMERA_CLOSE_TILT,
  TABLE_TOP_Y + BOOKLET_OPEN_CAMERA_HEIGHT,
  BOOKLET_OPEN_TARGET_VECTOR.z + Math.cos(BOOK_ROTATION_Z) * CAMERA_CLOSE_TILT,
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
  registerJumpTrigger = null,
}) => {
  const { camera, controls, invalidate } = useThree();
  const tempBodyQuatRef = useRef(new THREE.Quaternion());
  const onRightEdgeChangeRef = useRef(onRightEdgeChange);
  const registerJumpTriggerRef = useRef(registerJumpTrigger);

  useEffect(() => {
    onRightEdgeChangeRef.current = onRightEdgeChange;
  }, [onRightEdgeChange]);

  useEffect(() => {
    registerJumpTriggerRef.current = registerJumpTrigger;
  }, [registerJumpTrigger]);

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

    const restY = TABLE_TOP_Y + 0.0004 * BOOKLET_TABLE_SCALE;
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
    body.position.set(
      BOOK_POSITION[0] +
        0.6 +
        TABLE_SCREEN_RIGHT_VEC.x * BOOKLET_CTA_RIGHT_SHIFT,
      restY,
      BOOK_POSITION[2] -
        0.45 +
        TABLE_SCREEN_RIGHT_VEC.z * BOOKLET_CTA_RIGHT_SHIFT,
    );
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
    const BOOKLET_CRACK_OPENNESS = 0.032;
    const BOOKLET_OPEN_FINAL = 0.935;
    const BOOKLET_OPEN_DURATION = 3.4;
    const BOOKLET_HALFWAY_TIME =
      BOOKLET_SLIDE_DELAY + (REVERSE_ZOOM_DELAY - BOOKLET_SLIDE_DELAY) * 0.5;
    const BOOKLET_OPEN_START =
      BOOKLET_HALFWAY_TIME - BOOKLET_OPEN_DURATION * 0.5;
    const BOOKLET_CLOSE_DURATION = 3.4;
    const BOOKLET_CLOSE_START =
      REVERSE_ZOOM_DELAY - BOOKLET_CLOSE_DURATION - 0.4;
    const BOOKLET_CAM_ZOOM_SCALE = 0.65;
    const BOOKLET_OPEN_CAM_DURATION =
      BOOKLET_OPEN_DURATION * BOOKLET_CAM_ZOOM_SCALE;
    const BOOKLET_OPEN_CAM_START =
      BOOKLET_OPEN_START +
      (BOOKLET_OPEN_DURATION - BOOKLET_OPEN_CAM_DURATION) * 0.5;
    const BOOKLET_CLOSE_CAM_DURATION =
      BOOKLET_CLOSE_DURATION * BOOKLET_CAM_ZOOM_SCALE;
    const BOOKLET_CLOSE_CAM_START =
      BOOKLET_CLOSE_START +
      (BOOKLET_CLOSE_DURATION - BOOKLET_CLOSE_CAM_DURATION) * 0.5;

    let isDisposed = false;
    let totalElapsed = 0;
    let startedSlide = false;
    let settled = false;
    const openProxy = { t: 0 };
    const camZoomProxy = { t: 0 };
    const currCamPos = new THREE.Vector3();
    const currCamTarget = new THREE.Vector3();
    const jumpProxy = { t: 0 };
    let jumpTween = null;
    let jumped = false;

    const syncOpenness = () => {
      if (isDisposed) return;
      applyOpennessRef?.current?.(THREE.MathUtils.clamp(openProxy.t, 0, 1));
      invalidate();
    };

    const syncOpenCamera = () => {
      if (isDisposed) return;
      currCamPos
        .copy(CAMERA_CLOSE_VECTOR)
        .lerp(BOOKLET_OPEN_CAMERA_VECTOR, camZoomProxy.t);
      currCamTarget
        .copy(CAMERA_TARGET_VECTOR)
        .lerp(BOOKLET_OPEN_TARGET_VECTOR, camZoomProxy.t);
      setCameraPose(camera, controls, currCamPos, currCamTarget);
      invalidate();
    };

    // Subtle slide-in crack, centered elastic.inOut open/close so both the
    // booklet and centered power2.inOut camera zoom move from rest and cross
    // midpoint together smoothly.
    const openTimeline = gsap.timeline();
    openTimeline
      .to(
        openProxy,
        {
          t: BOOKLET_CRACK_OPENNESS,
          duration: 2.2,
          ease: "power2.out",
          onUpdate: syncOpenness,
        },
        BOOKLET_SLIDE_DELAY + 0.1,
      )
      .to(
        openProxy,
        {
          t: BOOKLET_OPEN_FINAL,
          duration: BOOKLET_OPEN_DURATION,
          ease: "elastic.inOut(1, 0.95)",
          onUpdate: syncOpenness,
        },
        BOOKLET_OPEN_START,
      )
      .to(
        camZoomProxy,
        {
          t: 1,
          duration: BOOKLET_OPEN_CAM_DURATION,
          ease: "power2.inOut",
          onUpdate: syncOpenCamera,
        },
        BOOKLET_OPEN_CAM_START,
      )
      .to(
        openProxy,
        {
          t: BOOKLET_CRACK_OPENNESS,
          duration: BOOKLET_CLOSE_DURATION,
          ease: "elastic.inOut(1, 0.95)",
          onUpdate: syncOpenness,
        },
        BOOKLET_CLOSE_START,
      )
      .to(
        camZoomProxy,
        {
          t: 0,
          duration: BOOKLET_CLOSE_CAM_DURATION,
          ease: "power2.inOut",
          onUpdate: syncOpenCamera,
        },
        BOOKLET_CLOSE_CAM_START,
      );

    const triggerJump = () => {
      if (jumped || isDisposed || !groupRef.current) return;
      jumped = true;
      settled = true;
      openTimeline.kill();
      openProxy.t = 0;
      applyOpennessRef?.current?.(0);
      groupRef.current.visible = true;

      const startY = groupRef.current.position.y;
      const startQuat = groupRef.current.quaternion.clone();
      const jumpTilt = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(-0.42, 0.14, -0.22, "XYZ"),
      );
      const endQuat = startQuat.clone().multiply(jumpTilt);

      jumpTween = gsap.to(jumpProxy, {
        t: 1,
        duration: 0.46,
        ease: "power2.out",
        onUpdate: () => {
          if (isDisposed || !groupRef.current) return;
          groupRef.current.position.y =
            startY + BOOKLET_EXIT_LIFT * jumpProxy.t;
          groupRef.current.quaternion
            .copy(startQuat)
            .slerp(endQuat, jumpProxy.t);
          invalidate();
        },
        onComplete: () => {
          if (isDisposed || !groupRef.current) return;
          groupRef.current.visible = false;
          invalidate();
        },
      });
    };

    registerJumpTriggerRef.current?.(triggerJump);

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
      registerJumpTriggerRef.current?.(null);
      gsap.ticker.remove(stepThrow);
      openTimeline.kill();
      jumpTween?.kill();
      onRightEdgeChangeRef.current?.(Infinity);
      group.visible = false;
      group.scale.setScalar(BOOKLET_TABLE_SCALE);
    };
  }, [active, applyOpennessRef, camera, controls, groupRef, invalidate]);
};
