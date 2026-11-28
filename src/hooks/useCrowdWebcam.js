import { useCallback, useEffect, useRef, useState } from "react";
import useStoryStore from "../store/useStoryStore";
import {
  WORK_HEIGHT,
  WORK_WIDTH,
  DEFAULT_ZONES,
  VISION_PRESETS,
  VOTE_ZONE_KEYS,
  adaptReferenceFrame,
  buildZonePixelMasks,
  captureReferenceFrame,
  measureZoneOccupancy,
} from "../utils/crowdVision";

const STORAGE_KEY = "ebvi-crowd-vision-v1";
const CONFIG_VERSION = 5;
const SAMPLE_INTERVAL_MS = 55; // ~18 fps CPU sampling
const SETTLE_DELAY_MS = 350; // Wait for trackpad/laptop lid bounce to settle after clicking Capture
const REFERENCE_FRAME_COUNT = 5;
const IDLE_ADAPT_DELAY_MS = 3000;

const loadSavedSettings = () => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        configVersion: CONFIG_VERSION,
        zones: DEFAULT_ZONES,
        preset: "desk",
        config: { ...VISION_PRESETS.desk },
        flipH: false,
        flipV: false,
        deviceId: "",
      };
    }
    const parsed = JSON.parse(raw);
    const presetKey = parsed.preset === "floor" ? "floor" : "desk";
    const migratedConfig =
      parsed.configVersion === CONFIG_VERSION
        ? { ...VISION_PRESETS[presetKey], ...(parsed.config ?? {}) }
        : { ...VISION_PRESETS[presetKey] };
    return {
      configVersion: CONFIG_VERSION,
      zones: parsed.zones ?? DEFAULT_ZONES,
      preset: presetKey,
      config: migratedConfig,
      flipH: Boolean(parsed.flipH),
      flipV: Boolean(parsed.flipV),
      deviceId: typeof parsed.deviceId === "string" ? parsed.deviceId : "",
    };
  } catch {
    return {
      configVersion: CONFIG_VERSION,
      zones: DEFAULT_ZONES,
      preset: "desk",
      config: { ...VISION_PRESETS.desk },
      flipH: false,
      flipV: false,
      deviceId: "",
    };
  }
};

export const useCrowdWebcam = ({ isCalibrationOpen, isHudOpen = false }) => {
  const [settings, setSettings] = useState(loadSavedSettings);
  const [isTracking, setIsTracking] = useState(false);
  const [hasReference, setHasReference] = useState(false);
  const [captureCountdown, setCaptureCountdown] = useState(0);
  const [cameraError, setCameraError] = useState("");
  const [cameraStatus, setCameraStatus] = useState("idle");
  const [devices, setDevices] = useState([]);
  const [liveOccupancy, setLiveOccupancy] = useState({
    red: 0,
    green: 0,
    blue: 0,
  });

  const previewCanvasRef = useRef(null);
  const hudCanvasRef = useRef(null);
  const videoRef = useRef(null);
  const workCanvasRef = useRef(null);
  const referenceRef = useRef(null);
  const pendingCaptureRef = useRef(null);
  const idleSinceRef = useRef(0);
  const zoneMasksRef = useRef(buildZonePixelMasks(settings.zones));
  const smoothedRef = useRef({ red: 0, green: 0, blue: 0 });
  const settingsRef = useRef(settings);
  const isTrackingRef = useRef(isTracking);
  const isCalibrationOpenRef = useRef(isCalibrationOpen);
  const isHudOpenRef = useRef(isHudOpen);
  const delayTimerRef = useRef(null);

  useEffect(() => {
    settingsRef.current = settings;
    zoneMasksRef.current = buildZonePixelMasks(settings.zones);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // Ignore storage quota / private mode failures
    }
  }, [settings]);

  useEffect(() => {
    isTrackingRef.current = isTracking;
  }, [isTracking]);

  useEffect(() => {
    isCalibrationOpenRef.current = isCalibrationOpen;
  }, [isCalibrationOpen]);

  useEffect(() => {
    isHudOpenRef.current = isHudOpen;
  }, [isHudOpen]);

  const drawVideoToWorkCanvas = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.readyState < 2) return null;

    if (!workCanvasRef.current) {
      const canvas = document.createElement("canvas");
      canvas.width = WORK_WIDTH;
      canvas.height = WORK_HEIGHT;
      workCanvasRef.current = canvas;
    }

    const canvas = workCanvasRef.current;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;

    const { flipH, flipV } = settingsRef.current;
    ctx.save();
    ctx.setTransform(
      flipH ? -1 : 1,
      0,
      0,
      flipV ? -1 : 1,
      flipH ? WORK_WIDTH : 0,
      flipV ? WORK_HEIGHT : 0,
    );
    ctx.drawImage(video, 0, 0, WORK_WIDTH, WORK_HEIGHT);
    ctx.restore();

    return ctx.getImageData(0, 0, WORK_WIDTH, WORK_HEIGHT);
  }, []);

  const beginPostSettleCapture = useCallback((settleMs) => {
    referenceRef.current = null;
    smoothedRef.current = { red: 0, green: 0, blue: 0 };
    setHasReference(false);
    setLiveOccupancy({ red: 0, green: 0, blue: 0 });
    useStoryStore.getState().setCrowdVotes({ red: 0, green: 0, blue: 0 });
    pendingCaptureRef.current = {
      readyAt: performance.now() + settleMs,
      frames: [],
    };
  }, []);

  const captureEmptyReference = useCallback(
    (delaySeconds = 0) => {
      if (delayTimerRef.current) {
        clearInterval(delayTimerRef.current);
        delayTimerRef.current = null;
      }

      if (delaySeconds <= 0) {
        setCaptureCountdown(0);
        beginPostSettleCapture(SETTLE_DELAY_MS);
        return;
      }

      let remaining = delaySeconds;
      setCaptureCountdown(remaining);
      delayTimerRef.current = setInterval(() => {
        remaining -= 1;
        if (remaining > 0) {
          setCaptureCountdown(remaining);
        } else {
          clearInterval(delayTimerRef.current);
          delayTimerRef.current = null;
          setCaptureCountdown(0);
          beginPostSettleCapture(0);
        }
      }, 1000);
    },
    [beginPostSettleCapture],
  );

  useEffect(() => {
    return () => {
      if (delayTimerRef.current) {
        clearInterval(delayTimerRef.current);
      }
    };
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices(list.filter((d) => d.kind === "videoinput"));
    } catch {
      // Ignore enumerate failure
    }
  }, []);

  const cameraNeeded = isTracking || isCalibrationOpen || isHudOpen;

  useEffect(() => {
    if (!cameraNeeded) {
      if (videoRef.current?.srcObject) {
        const tracks = videoRef.current.srcObject.getTracks();
        tracks.forEach((t) => t.stop());
        videoRef.current.srcObject = null;
      }
      return undefined;
    }

    let cancelled = false;
    let stream = null;

    const startCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError("Webcam API unavailable in this browser.");
        setCameraStatus("error");
        return;
      }

      setCameraError("");
      setCameraStatus("starting");

      try {
        const videoConstraint = settings.deviceId
          ? {
              deviceId: { exact: settings.deviceId },
              width: { ideal: 640 },
              height: { ideal: 360 },
            }
          : {
              width: { ideal: 640 },
              height: { ideal: 360 },
            };

        stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraint,
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        if (!videoRef.current) {
          const video = document.createElement("video");
          video.playsInline = true;
          video.muted = true;
          videoRef.current = video;
        }

        videoRef.current.srcObject = stream;
        await videoRef.current.play();

        if (!cancelled) {
          setCameraStatus("ready");
          refreshDevices();
        }
      } catch (err) {
        if (!cancelled) {
          setCameraError(err?.message || "Could not access webcam.");
          setCameraStatus("error");
        }
      }
    };

    startCamera();

    return () => {
      cancelled = true;
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
  }, [cameraNeeded, settings.deviceId, refreshDevices]);

  useEffect(() => {
    if (!cameraNeeded) return undefined;

    let rafId = 0;
    let lastSampleTime = 0;

    const tick = (now) => {
      rafId = requestAnimationFrame(tick);
      if (now - lastSampleTime < SAMPLE_INTERVAL_MS) return;
      lastSampleTime = now;

      const imageData = drawVideoToWorkCanvas();
      if (!imageData) return;

      const pending = pendingCaptureRef.current;
      if (pending && now >= pending.readyAt) {
        pending.frames.push(imageData);
        if (pending.frames.length >= REFERENCE_FRAME_COUNT) {
          referenceRef.current = captureReferenceFrame(pending.frames);
          pendingCaptureRef.current = null;
          smoothedRef.current = { red: 0, green: 0, blue: 0 };
          setHasReference(true);
          setIsTracking(true);
          setLiveOccupancy({ red: 0, green: 0, blue: 0 });
        }
      }

      const previewCanvas = previewCanvasRef.current;
      const hudCanvas = hudCanvasRef.current;
      const showPreview =
        (isCalibrationOpenRef.current && previewCanvas) ||
        (isHudOpenRef.current && hudCanvas);

      const paintCanvases = (img) => {
        if (isCalibrationOpenRef.current && previewCanvas) {
          previewCanvas.getContext("2d")?.putImageData(img, 0, 0);
        }
        if (isHudOpenRef.current && hudCanvas) {
          hudCanvas.getContext("2d")?.putImageData(img, 0, 0);
        }
      };

      if (!referenceRef.current) {
        if (showPreview) {
          paintCanvases(imageData);
        }
        return;
      }

      const debugImageData = showPreview
        ? new ImageData(
            new Uint8ClampedArray(imageData.data),
            WORK_WIDTH,
            WORK_HEIGHT,
          )
        : null;

      const { config } = settingsRef.current;
      const raw = measureZoneOccupancy(
        imageData,
        referenceRef.current,
        zoneMasksRef.current,
        config,
        debugImageData?.data ?? null,
      );

      // Slowly adapt baseline to time-of-day daylight drift when all zones are completely empty
      const rawTotal = raw.red + raw.green + raw.blue;
      if (rawTotal === 0) {
        if (idleSinceRef.current === 0) {
          idleSinceRef.current = now;
        } else if (
          config.autoAdapt !== false &&
          now - idleSinceRef.current >= IDLE_ADAPT_DELAY_MS
        ) {
          adaptReferenceFrame(referenceRef.current, imageData, 0.008);
        }
      } else {
        idleSinceRef.current = 0;
      }

      const alpha = config.smoothingAlpha ?? 0.2;
      const nextSmoothed = { ...smoothedRef.current };
      for (const key of VOTE_ZONE_KEYS) {
        nextSmoothed[key] =
          raw[key] * alpha + smoothedRef.current[key] * (1 - alpha);
      }
      smoothedRef.current = nextSmoothed;

      if (isTrackingRef.current) {
        useStoryStore.getState().setCrowdVotes(nextSmoothed, config);
      }

      if (showPreview && debugImageData) {
        paintCanvases(debugImageData);
        setLiveOccupancy(nextSmoothed);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [cameraNeeded, drawVideoToWorkCanvas]);

  const updateZonePoint = useCallback((zoneKey, pointIndex, nx, ny) => {
    const clampedX = Math.min(1, Math.max(0, nx));
    const clampedY = Math.min(1, Math.max(0, ny));
    setSettings((prev) => ({
      ...prev,
      zones: {
        ...prev.zones,
        [zoneKey]: prev.zones[zoneKey].map((pt, idx) =>
          idx === pointIndex ? [clampedX, clampedY] : pt,
        ),
      },
    }));
  }, []);

  const resetZones = useCallback(() => {
    setSettings((prev) => ({ ...prev, zones: DEFAULT_ZONES }));
  }, []);

  const applyPreset = useCallback((presetKey) => {
    const preset = VISION_PRESETS[presetKey];
    if (!preset) return;
    setSettings((prev) => ({
      ...prev,
      preset: presetKey,
      config: { ...preset },
    }));
  }, []);

  const updateConfig = useCallback((patch) => {
    setSettings((prev) => ({
      ...prev,
      config: { ...prev.config, ...patch },
    }));
  }, []);

  const setDeviceId = useCallback((deviceId) => {
    pendingCaptureRef.current = null;
    setSettings((prev) => ({ ...prev, deviceId }));
  }, []);

  const toggleFlipH = useCallback(() => {
    pendingCaptureRef.current = null;
    setSettings((prev) => ({ ...prev, flipH: !prev.flipH }));
  }, []);

  const toggleFlipV = useCallback(() => {
    pendingCaptureRef.current = null;
    setSettings((prev) => ({ ...prev, flipV: !prev.flipV }));
  }, []);

  const clearReference = useCallback(() => {
    referenceRef.current = null;
    pendingCaptureRef.current = null;
    smoothedRef.current = { red: 0, green: 0, blue: 0 };
    setHasReference(false);
    setIsTracking(false);
    setLiveOccupancy({ red: 0, green: 0, blue: 0 });
    useStoryStore.getState().setCrowdVotes({ red: 0, green: 0, blue: 0 });
  }, []);

  return {
    settings,
    devices,
    cameraStatus,
    cameraError,
    isTracking,
    setIsTracking,
    hasReference,
    captureCountdown,
    liveOccupancy,
    previewCanvasRef,
    hudCanvasRef,
    captureEmptyReference,
    clearReference,
    updateZonePoint,
    resetZones,
    applyPreset,
    updateConfig,
    setDeviceId,
    toggleFlipH,
    toggleFlipV,
  };
};
