import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import {
  assignMeshMaterial,
  createSpreadVideoGeometry,
  markTextureNeedsUpdate,
  noopRaycast,
  setMaterialOpacity,
  setMeshVisibility,
} from "../utils/sceneUtils";

const BOOKLET_TRANSITION_PLAYTIME_SEC = 8;

/**
 * Keeps a single reusable `<video>` element, `VideoTexture`, and spread mesh across
 * exhibition loops to prevent hardware decoder churn over multi-hour sessions.
 * Preloads the active character's MP4 during linger, plays across both open pages,
 * and fires `onEnded` after 8 seconds while keeping playback running into reset.
 */
export const BookEndingSpread = ({ videoSrc = null, playing = false, onEnded }) => {
  const meshRef = useRef(null);
  const onEndedRef = useRef(onEnded);
  const finishOnceRef = useRef(null);
  const textureRef = useRef(null);
  const videoRef = useRef(null);
  const materialRef = useRef(null);
  const loadedSrcRef = useRef(null);

  useEffect(() => {
    onEndedRef.current = onEnded;
  }, [onEnded]);

  const geometry = useMemo(() => createSpreadVideoGeometry(), []);

  useEffect(() => {
    const mesh = meshRef.current;

    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.loop = false;
    video.playbackRate = 1;
    video.setAttribute("aria-hidden", "true");
    video.style.position = "fixed";
    video.style.left = "-9999px";
    video.style.top = "0";
    video.style.width = "2px";
    video.style.height = "2px";
    video.style.opacity = "0.001";
    video.style.pointerEvents = "none";
    document.body.appendChild(video);
    videoRef.current = video;

    const texture = new THREE.VideoTexture(video);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    textureRef.current = texture;

    const material = new THREE.MeshBasicMaterial({
      map: texture,
      color: "#ffffff",
      transparent: true,
      opacity: 0,
      premultipliedAlpha: true,
      blending: THREE.MultiplyBlending,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    materialRef.current = material;
    assignMeshMaterial(mesh, material);
    setMeshVisibility(mesh, false);

    const handleLoadedData = () => {
      video.currentTime = 0;
      markTextureNeedsUpdate(texture);
    };

    const handleEnded = () => {
      finishOnceRef.current?.();
    };

    let errorTimerId = null;
    const handleError = () => {
      if (!video.error) return;
      if (errorTimerId) clearTimeout(errorTimerId);
      errorTimerId = setTimeout(() => {
        errorTimerId = null;
        finishOnceRef.current?.();
      }, 1000);
    };

    video.addEventListener("loadeddata", handleLoadedData);
    video.addEventListener("ended", handleEnded);
    video.addEventListener("error", handleError);

    return () => {
      if (errorTimerId) clearTimeout(errorTimerId);
      video.removeEventListener("loadeddata", handleLoadedData);
      video.removeEventListener("ended", handleEnded);
      video.removeEventListener("error", handleError);
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
      loadedSrcRef.current = null;
      if (videoRef.current === video) videoRef.current = null;
      if (textureRef.current === texture) textureRef.current = null;
      if (materialRef.current === material) materialRef.current = null;
      assignMeshMaterial(mesh, null);
      texture.dispose();
      material.dispose();
    };
  }, []);

  useEffect(() => {
    const mesh = meshRef.current;
    const video = videoRef.current;
    const texture = textureRef.current;
    const material = materialRef.current;
    if (!video || !texture || !material) return;

    if (!videoSrc) {
      video.pause();
      if (video.readyState >= 1) {
        video.currentTime = 0;
      }
      setMaterialOpacity(material, 0);
      setMeshVisibility(mesh, false);
      return;
    }

    if (loadedSrcRef.current !== videoSrc) {
      loadedSrcRef.current = videoSrc;
      video.src = videoSrc;
      video.load();
    } else if (video.readyState >= 1) {
      video.currentTime = 0;
      markTextureNeedsUpdate(texture);
    }
  }, [videoSrc]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  useGSAP(
    (context) => {
      const mesh = meshRef.current;
      const video = videoRef.current;
      const texture = textureRef.current;
      const material = materialRef.current;
      if (!mesh || !video || !texture || !material || !playing || !videoSrc) {
        finishOnceRef.current = null;
        if (mesh) setMeshVisibility(mesh, false);
        if (material) setMaterialOpacity(material, 0);
        if (video) video.pause();
        return undefined;
      }

      let isCleanedUp = false;
      let hasFinished = false;
      const finishOnce = () => {
        if (isCleanedUp || hasFinished) return;
        hasFinished = true;
        onEndedRef.current?.();
      };
      finishOnceRef.current = finishOnce;

      let playFallbackTimer = null;
      let hasStartedPlayback = false;
      const startVideoAndReveal = () => {
        if (isCleanedUp) return;
        video.currentTime = 0;
        video.playbackRate = 1;
        hasStartedPlayback = true;
        markTextureNeedsUpdate(texture);
        setMeshVisibility(mesh, true);
        video.play().catch(() => {
          playFallbackTimer = setTimeout(() => {
            finishOnceRef.current?.();
          }, 1500);
        });

        context.add(() => {
          const fadeProxy = { opacity: 0 };
          gsap.to(fadeProxy, {
            opacity: 1,
            duration: 0.22,
            ease: "power2.out",
            onUpdate: () => setMaterialOpacity(material, fadeProxy.opacity),
          });
        });
      };

      const tickTexture = () => {
        if (video.readyState >= 2 && !video.paused) {
          markTextureNeedsUpdate(texture);
        }
        if (
          hasStartedPlayback &&
          video.currentTime >= BOOKLET_TRANSITION_PLAYTIME_SEC
        ) {
          finishOnce();
        }
      };

      gsap.ticker.add(tickTexture);

      let onCanPlay = null;
      if (video.readyState >= 3) {
        startVideoAndReveal();
      } else {
        onCanPlay = () => {
          video.removeEventListener("canplay", onCanPlay);
          startVideoAndReveal();
        };
        video.addEventListener("canplay", onCanPlay);
      }

      return () => {
        isCleanedUp = true;
        if (finishOnceRef.current === finishOnce) finishOnceRef.current = null;
        if (playFallbackTimer) clearTimeout(playFallbackTimer);
        gsap.ticker.remove(tickTexture);
        if (onCanPlay) video.removeEventListener("canplay", onCanPlay);
        video.pause();
        setMaterialOpacity(material, 0);
        setMeshVisibility(mesh, false);
      };
    },
    { dependencies: [playing, videoSrc], revertOnUpdate: true },
  );

  return (
    <mesh
      ref={meshRef}
      geometry={geometry}
      raycast={noopRaycast}
      renderOrder={5}
      visible={false}
    />
  );
};
