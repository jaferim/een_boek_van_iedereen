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
 * Preloads the character's ending MP4 while the final story lingers, then plays
 * it seamlessly stretched across both book pages using GSAP for the fade-in and
 * ticker updates, triggering `onEnded` after 8 seconds of playback while keeping
 * the video running throughout the transition.
 */
export const BookEndingSpread = ({ videoSrc, playing = false, onEnded }) => {
  const meshRef = useRef(null);
  const onEndedRef = useRef(onEnded);
  const finishOnceRef = useRef(null);
  const textureRef = useRef(null);
  const videoRef = useRef(null);
  const materialRef = useRef(null);

  useEffect(() => {
    onEndedRef.current = onEnded;
  }, [onEnded]);

  const geometry = useMemo(() => createSpreadVideoGeometry(), []);

  useEffect(() => {
    const mesh = meshRef.current;
    let isDisposed = false;
    let hasFinished = false;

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

    const finishOnce = () => {
      if (isDisposed || hasFinished) return;
      hasFinished = true;
      onEndedRef.current?.();
    };
    finishOnceRef.current = finishOnce;

    const handleLoadedData = () => {
      if (isDisposed) return;
      video.currentTime = 0;
      markTextureNeedsUpdate(texture);
    };

    const handleEnded = () => {
      finishOnce();
    };

    let errorTimerId = null;
    const handleError = () => {
      if (isDisposed || !video.error) return;
      errorTimerId = setTimeout(finishOnce, 1000);
    };

    video.addEventListener("loadeddata", handleLoadedData);
    video.addEventListener("ended", handleEnded);
    video.addEventListener("error", handleError);
    video.src = videoSrc;
    video.load();

    return () => {
      isDisposed = true;
      if (finishOnceRef.current === finishOnce) finishOnceRef.current = null;
      if (errorTimerId) clearTimeout(errorTimerId);
      video.removeEventListener("loadeddata", handleLoadedData);
      video.removeEventListener("ended", handleEnded);
      video.removeEventListener("error", handleError);
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
      if (videoRef.current === video) videoRef.current = null;
      if (textureRef.current === texture) textureRef.current = null;
      if (materialRef.current === material) materialRef.current = null;
      assignMeshMaterial(mesh, null);
      texture.dispose();
      material.dispose();
    };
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
      if (!mesh || !video || !texture || !material || !playing) {
        if (mesh) setMeshVisibility(mesh, false);
        if (material) setMaterialOpacity(material, 0);
        return undefined;
      }

      let playFallbackTimer = null;
      let hasStartedPlayback = false;
      const startVideoAndReveal = () => {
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
          finishOnceRef.current?.();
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
        if (playFallbackTimer) clearTimeout(playFallbackTimer);
        gsap.ticker.remove(tickTexture);
        if (onCanPlay) video.removeEventListener("canplay", onCanPlay);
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
