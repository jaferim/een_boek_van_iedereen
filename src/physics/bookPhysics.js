import { useGSAP } from "@gsap/react";
import { useThree } from "@react-three/fiber";
import * as CANNON from "cannon-es";
import gsap from "gsap";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import {
  BOOK_POSITION,
  BOOK_ROTATION_Z,
  BOOK_TABLE_SCALE,
  CAMERA_CLOSE_VECTOR,
  CAMERA_OVERHEAD_HEIGHT,
  CAMERA_OVERHEAD_VECTOR,
  CAMERA_TARGET_VECTOR,
  COVER_DEPTH,
  COVER_OUTLINE_BASE,
  COVER_OVERHANG,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  SPINE_WIDTH,
  SVG_HTML_DISTANCE,
  TABLE_CENTER_XZ,
  TABLE_TOP_Y,
} from "../utils/sceneConstants";

const CAMERA_ZOOM_DELAY = 0.1;
const CAMERA_FOLLOW_DURATION = 6.8;
const BOOK_DROP_DELAY = 2.15;
const BOOK_DROP_HEIGHT = CAMERA_OVERHEAD_HEIGHT + 0.35;
const BOOK_OPEN_DURATION = 1.65;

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
    onBeginningReenter,
    onBookOutOfSightReset,
    onReverseComplete,
  });

  useEffect(() => {
    callbacksRef.current = {
      onBeginningReenter,
      onBookOutOfSightReset,
      onReverseComplete,
    };
  }, [onBeginningReenter, onBookOutOfSightReset, onReverseComplete]);

  useGSAP(
    (context) => {
      if (opennessRef) {
        opennessRef.current = 0;
      }
      opennessApplyRef?.current?.(0);
      onBookOpenChange?.(false);
      onOpennessUiSync?.(0);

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
        startReverse: null,
      };
      simRef.current = sim;

      const checkAllSettled = () => {
        if (sim.bookSettled && sim.cameraSettled && !sim.completeFired) {
          sim.completeFired = true;
          onAnimComplete();
        }
      };

      const camStartOffset = new THREE.Vector3();
      const camCloseOffset = CAMERA_CLOSE_VECTOR.clone().sub(CAMERA_TARGET_VECTOR);
      const camStartDir = new THREE.Vector3();
      const camCloseDir = camCloseOffset.clone().normalize();
      const camCurrDir = new THREE.Vector3();
      const camForward = new THREE.Vector3();
      const toSvgPlane = new THREE.Vector3();
      const svgPlaneDir = CAMERA_TARGET_VECTOR.clone()
        .sub(CAMERA_OVERHEAD_VECTOR)
        .normalize();
      const svgPlanePos = CAMERA_OVERHEAD_VECTOR.clone().addScaledVector(
        svgPlaneDir,
        SVG_HTML_DISTANCE,
      );
      let leftBeginningBehind = false;
      let reenteredBeginning = false;
      let camCloseDist = camCloseOffset.length();
      let camStartDist = CAMERA_OVERHEAD_VECTOR.distanceTo(CAMERA_TARGET_VECTOR);
      const camProxy = { t: 0 };
      const openProxy = { t: 0 };

      const handleCollide = (event) => {
        if (event.body !== tableBody || !sim.dropped || sim.impacted) return;
        sim.impacted = true;
        context.add(() => {
          sim.openTween = gsap.to(openProxy, {
            t: 1,
            duration: BOOK_OPEN_DURATION,
            ease: "power3.out",
            onUpdate: () => {
              sim.openProgress = openProxy.t;
              if (opennessRef) {
                opennessRef.current = openProxy.t;
              }
              opennessApplyRef?.current?.(openProxy.t);
              if (Math.abs(openProxy.t - sim.lastReportedOpen) > 0.015) {
                sim.lastReportedOpen = openProxy.t;
                onOpennessUiSync?.(openProxy.t);
              }
              invalidate();
            },
            onComplete: () => {
              sim.openProgress = 1;
              sim.bookSettled = true;
              if (opennessRef) {
                opennessRef.current = 1;
              }
              opennessApplyRef?.current?.(1);
              sim.lastReportedOpen = 1;
              onOpennessUiSync?.(1);
              onBookOpenChange?.(true);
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
        });
      };
      bookBody.addEventListener("collide", handleCollide);

      const tl = gsap.timeline();
      sim.tl = tl;
      tl.call(
        () => {
          if (tl.reversed()) return;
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
            if (tl.reversed()) return;
            camStartOffset.copy(camera.position).sub(CAMERA_TARGET_VECTOR);
            camStartDist = Math.max(0.05, camStartOffset.length());
            camStartDir.copy(camStartOffset).divideScalar(camStartDist);
          },
          onUpdate: () => {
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
            if (!tl.reversed()) {
              if (!leftBeginningBehind && onBeginningLeftBehind) {
                camForward.set(0, 0, -1).applyQuaternion(camera.quaternion);
                toSvgPlane.copy(svgPlanePos).sub(camera.position);
                if (toSvgPlane.dot(camForward) < -0.05) {
                  leftBeginningBehind = true;
                  onBeginningLeftBehind();
                }
              }
            } else if (!reenteredBeginning && camProxy.t < 0.065) {
              camForward.set(0, 0, -1).applyQuaternion(camera.quaternion);
              toSvgPlane.copy(svgPlanePos).sub(camera.position);
              if (toSvgPlane.dot(camForward) > 0.05) {
                reenteredBeginning = true;
                callbacksRef.current.onBeginningReenter?.();
              }
            }
          },
          onComplete: () => {
            if (tl.reversed()) return;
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

      sim.startReverse = () => {
        reenteredBeginning = false;
        sim.openTween?.kill();
        sim.bookSettled = true;

        // Ensure endpoints match current overhead -> current camera pose before reversing
        camStartOffset.copy(CAMERA_OVERHEAD_VECTOR).sub(CAMERA_TARGET_VECTOR);
        camStartDist = Math.max(0.05, camStartOffset.length());
        camStartDir.copy(camStartOffset).divideScalar(camStartDist);

        camCloseOffset.copy(camera.position).sub(CAMERA_TARGET_VECTOR);
        camCloseDist = Math.max(0.05, camCloseOffset.length());
        camCloseDir.copy(camCloseOffset).divideScalar(camCloseDist);

        const scaleProxy = { s: 1 };
        const bookScaleTween = gsap.to(scaleProxy, {
          s: 0,
          duration: 0.47,
          delay: 4.08,
          ease: "back.in(1.4)",
          onUpdate: () => {
            if (groupRef.current) {
              groupRef.current.scale.setScalar(
                Math.max(0, scaleProxy.s) * BOOK_TABLE_SCALE,
              );
            }
          },
          onComplete: () => {
            if (groupRef.current) {
              groupRef.current.visible = false;
              groupRef.current.scale.setScalar(BOOK_TABLE_SCALE);
            }
            if (opennessRef) {
              opennessRef.current = 0;
            }
            opennessApplyRef?.current?.(0);
            onOpennessUiSync?.(0);
            callbacksRef.current.onBookOutOfSightReset?.();
          },
        });

        tl.eventCallback("onReverseComplete", () => {
          setCameraPose(
            camera,
            controls,
            CAMERA_OVERHEAD_VECTOR,
            CAMERA_TARGET_VECTOR,
          );
          if (!reenteredBeginning) {
            reenteredBeginning = true;
            callbacksRef.current.onBeginningReenter?.();
          }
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
          callbacksRef.current.onReverseComplete?.();
        });

        tl.progress(1, true).timeScale(0.8).reverse();

        return () => {
          bookScaleTween.kill();
          tl.timeScale(1);
          tl.eventCallback("onReverseComplete", null);
          if (groupRef.current) {
            groupRef.current.visible = true;
            groupRef.current.scale.setScalar(BOOK_TABLE_SCALE);
          }
        };
      };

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
        gsap.ticker.remove(stepPhysics);
        bookBody.removeEventListener("collide", handleCollide);
        simRef.current = null;
      };
    },
    { dependencies: [replayKey, started], revertOnUpdate: true },
  );

  useEffect(() => {
    if (!reversing) return undefined;
    const sim = simRef.current;
    if (!sim?.startReverse) return undefined;
    return sim.startReverse();
  }, [reversing]);

  useEffect(() => {
    if (manualOpenKey === 0) return;
    const sim = simRef.current;
    if (sim) {
      sim.openTween?.kill();
      sim.bookSettled = true;
    }
    if (groupRef.current) {
      groupRef.current.position.set(
        BOOK_POSITION[0],
        BOOK_POSITION[1],
        BOOK_POSITION[2],
      );
      groupRef.current.quaternion.copy(BOOK_BASE_QUAT);
    }
    opennessApplyRef?.current?.(opennessRef?.current ?? 0);
    invalidate();
  }, [groupRef, invalidate, manualOpenKey, opennessApplyRef, opennessRef]);
};
