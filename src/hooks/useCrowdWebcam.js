import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
const ZONES_STORAGE_KEY = "ebvi-voting-zones-v1";
const REFERENCE_STORAGE_KEY = "ebvi-crowd-reference-v1";
const DEFAULT_VISION_PRESET = "floor";
const CONFIG_VERSION = 7;
const SAMPLE_INTERVAL_MS = 75; // ~13.3 fps CPU sampling (lightweight alongside 60 fps WebGL)
const SETTLE_DELAY_MS = 350; // Wait for trackpad/laptop lid bounce to settle after clicking Capture
const ZERO_OCCUPANCY = { red: 0, green: 0, blue: 0 };
const REFERENCE_FRAME_COUNT = 5;
const IDLE_ADAPT_DELAY_MS = 3000;

const sanitizeConfig = (rawConfig, fallbackConfig) => {
  const src = rawConfig && typeof rawConfig === "object" ? rawConfig : {};
  const num = (key, min, max) => {
    const val = src[key];
    return typeof val === "number" && Number.isFinite(val)
      ? Math.min(max, Math.max(min, val))
      : fallbackConfig[key];
  };

  return {
    label: fallbackConfig.label,
    threshold: num("threshold", 6, 36),
    lumaWeight: num("lumaWeight", 0.2, 2),
    chromaWeight: num("chromaWeight", 0, 2.5),
    shadowResistance: num("shadowResistance", 0, 0.85),
    autoAdapt:
      typeof src.autoAdapt === "boolean"
        ? src.autoAdapt
        : fallbackConfig.autoAdapt,
    minBlobPixels: Math.round(num("minBlobPixels", 2, 60)),
    noiseDeadzone: num("noiseDeadzone", 0, 0.05),
    activationThreshold: num("activationThreshold", 0.001, 0.08),
    smoothingAlpha: num("smoothingAlpha", 0.05, 0.8),
    weightingMode:
      src.weightingMode === "count" || src.weightingMode === "area"
        ? src.weightingMode
        : fallbackConfig.weightingMode,
  };
};

const bytesToBase64 = (bytes) => {
  const CHUNK_SIZE = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE));
  }
  return btoa(binary);
};

const base64ToBytes = (base64) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const saveSavedReference = (reference) => {
  try {
    if (!reference) {
      localStorage.removeItem(REFERENCE_STORAGE_KEY);
      return;
    }
    const { width, height, r, g, b } = reference;
    const pixelCount = width * height;
    const rgb = new Uint8Array(pixelCount * 3);
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 3;
      rgb[o] = Math.min(255, Math.max(0, Math.round(r[i])));
      rgb[o + 1] = Math.min(255, Math.max(0, Math.round(g[i])));
      rgb[o + 2] = Math.min(255, Math.max(0, Math.round(b[i])));
    }
    localStorage.setItem(
      REFERENCE_STORAGE_KEY,
      JSON.stringify({
        width,
        height,
        rgbBase64: bytesToBase64(rgb),
      }),
    );
  } catch {
    // Ignore storage quota / private mode failures
  }
};

const loadSavedReference = () => {
  try {
    const raw = localStorage.getItem(REFERENCE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed?.width !== WORK_WIDTH ||
      parsed?.height !== WORK_HEIGHT ||
      typeof parsed?.rgbBase64 !== "string"
    ) {
      return null;
    }
    const rgb = base64ToBytes(parsed.rgbBase64);
    const pixelCount = WORK_WIDTH * WORK_HEIGHT;
    if (rgb.length !== pixelCount * 3) return null;

    const rPlane = new Float32Array(pixelCount);
    const gPlane = new Float32Array(pixelCount);
    const bPlane = new Float32Array(pixelCount);
    const yPlane = new Float32Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 3;
      const r = rgb[o];
      const g = rgb[o + 1];
      const b = rgb[o + 2];
      rPlane[i] = r;
      gPlane[i] = g;
      bPlane[i] = b;
      yPlane[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
    return {
      width: WORK_WIDTH,
      height: WORK_HEIGHT,
      r: rPlane,
      g: gPlane,
      b: bPlane,
      y: yPlane,
    };
  } catch {
    return null;
  }
};

const sanitizeZones = (rawZones) => {
  const result = {};
  for (const key of VOTE_ZONE_KEYS) {
    const candidate = rawZones?.[key];
    const fallback = DEFAULT_ZONES[key];
    if (
      Array.isArray(candidate) &&
      candidate.length >= 3 &&
      candidate.every(
        (pt) =>
          Array.isArray(pt) &&
          pt.length >= 2 &&
          Number.isFinite(pt[0]) &&
          Number.isFinite(pt[1]),
      )
    ) {
      result[key] = candidate.map(([x, y]) => [
        Math.min(1, Math.max(0, x)),
        Math.min(1, Math.max(0, y)),
      ]);
    } else {
      result[key] = fallback.map(([x, y]) => [x, y]);
    }
  }
  return result;
};

const loadSavedZones = (fallbackZones = null) => {
  try {
    const raw = localStorage.getItem(ZONES_STORAGE_KEY);
    if (raw) {
      return sanitizeZones(JSON.parse(raw));
    }
  } catch {
    // Fall back to main settings blob or defaults
  }
  return sanitizeZones(fallbackZones);
};

const buildDefaultPresetConfigs = () => ({
  desk: { ...VISION_PRESETS.desk },
  floor: { ...VISION_PRESETS.floor },
});

const buildDefaultSettings = () => {
  const presetConfigs = buildDefaultPresetConfigs();
  return {
    configVersion: CONFIG_VERSION,
    zones: loadSavedZones(),
    preset: DEFAULT_VISION_PRESET,
    config: { ...presetConfigs[DEFAULT_VISION_PRESET] },
    presetConfigs,
    flipH: false,
    flipV: false,
    deviceId: "",
    trackingEnabled: false,
  };
};

const loadSavedSettings = () => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return buildDefaultSettings();
    }
    const parsed = JSON.parse(raw);
    const hasCurrentVersion = parsed.configVersion === CONFIG_VERSION;
    const presetKey = hasCurrentVersion
      ? parsed.preset === "desk"
        ? "desk"
        : DEFAULT_VISION_PRESET
      : DEFAULT_VISION_PRESET;
    const presetConfigs = {
      desk: sanitizeConfig(parsed.presetConfigs?.desk, VISION_PRESETS.desk),
      floor: sanitizeConfig(parsed.presetConfigs?.floor, VISION_PRESETS.floor),
    };
    const activeConfig = sanitizeConfig(
      hasCurrentVersion ? parsed.config : presetConfigs[presetKey],
      presetConfigs[presetKey],
    );
    presetConfigs[presetKey] = activeConfig;
    return {
      configVersion: CONFIG_VERSION,
      zones: loadSavedZones(parsed.zones),
      preset: presetKey,
      config: activeConfig,
      presetConfigs,
      flipH: Boolean(parsed.flipH),
      flipV: Boolean(parsed.flipV),
      deviceId: typeof parsed.deviceId === "string" ? parsed.deviceId : "",
      trackingEnabled: Boolean(parsed.trackingEnabled),
    };
  } catch {
    return buildDefaultSettings();
  }
};

export const useCrowdWebcam = ({
  isCalibrationOpen,
  isHudOpen = false,
  canVote = false,
}) => {
  const [initialReference] = useState(() => loadSavedReference());
  const [settings, setSettings] = useState(loadSavedSettings);
  const [hasReference, setHasReference] = useState(() =>
    Boolean(initialReference),
  );
  const isTracking = hasReference && settings.trackingEnabled;
  const setIsTracking = useCallback((nextOrUpdater) => {
    setSettings((prev) => {
      const nextVal =
        typeof nextOrUpdater === "function"
          ? nextOrUpdater(Boolean(prev.trackingEnabled))
          : nextOrUpdater;
      return { ...prev, trackingEnabled: Boolean(nextVal) };
    });
  }, []);
  const [captureCountdown, setCaptureCountdown] = useState(0);
  const [cameraError, setCameraError] = useState("");
  const [cameraStatus, setCameraStatus] = useState("idle");
  const [devices, setDevices] = useState([]);

  const liveOccupancyRef = useRef(ZERO_OCCUPANCY);
  const [occupancyListeners] = useState(() => new Set());

  const subscribeOccupancy = useCallback(
    (listener) => {
      occupancyListeners.add(listener);
      return () => {
        occupancyListeners.delete(listener);
      };
    },
    [occupancyListeners],
  );

  const getLiveOccupancy = useCallback(() => liveOccupancyRef.current, []);

  const publishLiveOccupancy = useCallback(
    (next) => {
      const prev = liveOccupancyRef.current;
      if (
        Math.abs(next.red - prev.red) < 0.002 &&
        Math.abs(next.green - prev.green) < 0.002 &&
        Math.abs(next.blue - prev.blue) < 0.002 &&
        (next.red !== 0 || prev.red === 0) &&
        (next.green !== 0 || prev.green === 0) &&
        (next.blue !== 0 || prev.blue === 0)
      ) {
        return;
      }
      liveOccupancyRef.current = next;
      for (const listener of occupancyListeners) {
        listener();
      }
    },
    [occupancyListeners],
  );

  const previewCanvasRef = useRef(null);
  const hudCanvasRef = useRef(null);
  const videoRef = useRef(null);
  const workCanvasRef = useRef(null);
  const workCtxRef = useRef(null);
  const debugImageDataRef = useRef(null);
  const referenceRef = useRef(initialReference);
  const pendingCaptureRef = useRef(null);
  const idleSinceRef = useRef(0);
  const zoneMasksRef = useRef(buildZonePixelMasks(settings.zones));
  const smoothedRef = useRef({ red: 0, green: 0, blue: 0 });
  const settingsRef = useRef(settings);
  const isTrackingRef = useRef(isTracking);
  const isCalibrationOpenRef = useRef(isCalibrationOpen);
  const isHudOpenRef = useRef(isHudOpen);
  const canVoteRef = useRef(canVote);
  const delayTimerRef = useRef(null);

  useEffect(() => {
    settingsRef.current = settings;
    zoneMasksRef.current = buildZonePixelMasks(settings.zones);
    try {
      localStorage.setItem(ZONES_STORAGE_KEY, JSON.stringify(settings.zones));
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

  useEffect(() => {
    canVoteRef.current = canVote;
  }, [canVote]);

  const drawVideoToWorkCanvas = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.readyState < 2) return null;

    if (!workCanvasRef.current) {
      const canvas = document.createElement("canvas");
      canvas.width = WORK_WIDTH;
      canvas.height = WORK_HEIGHT;
      workCanvasRef.current = canvas;
      workCtxRef.current = canvas.getContext("2d", { willReadFrequently: true });
    }

    const ctx = workCtxRef.current;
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

  const beginPostSettleCapture = useCallback(
    (settleMs) => {
      referenceRef.current = null;
      smoothedRef.current = ZERO_OCCUPANCY;
      setHasReference(false);
      publishLiveOccupancy(ZERO_OCCUPANCY);
      useStoryStore.getState().setCrowdVotes(ZERO_OCCUPANCY);
      pendingCaptureRef.current = {
        readyAt: performance.now() + settleMs,
        frames: [],
      };
    },
    [publishLiveOccupancy],
  );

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
              width: { ideal: WORK_WIDTH },
              height: { ideal: WORK_HEIGHT },
            }
          : {
              width: { ideal: WORK_WIDTH },
              height: { ideal: WORK_HEIGHT },
            };

        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraint,
            audio: false,
          });
        } catch (firstErr) {
          if (
            settings.deviceId &&
            (firstErr?.name === "OverconstrainedError" ||
              firstErr?.name === "NotFoundError")
          ) {
            stream = await navigator.mediaDevices.getUserMedia({
              video: { width: { ideal: WORK_WIDTH }, height: { ideal: WORK_HEIGHT } },
              audio: false,
            });
          } else {
            throw firstErr;
          }
        }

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

      const previewCanvas = previewCanvasRef.current;
      const hudCanvas = hudCanvasRef.current;
      const showPreview = Boolean(
        (isCalibrationOpenRef.current && previewCanvas) ||
          (isHudOpenRef.current && hudCanvas),
      );
      const pending = pendingCaptureRef.current;
      const needsCv = Boolean(isTrackingRef.current && canVoteRef.current);

      // Skip expensive webcam readback & CV during non-voting animated sequences
      // unless the preview/calibration UI is visible or capturing a baseline.
      if (!showPreview && !pending && !needsCv) return;

      lastSampleTime = now;

      const imageData = drawVideoToWorkCanvas();
      if (!imageData) return;

      if (pending && now >= pending.readyAt) {
        pending.frames.push(imageData);
        if (pending.frames.length >= REFERENCE_FRAME_COUNT) {
          const captured = captureReferenceFrame(pending.frames);
          referenceRef.current = captured;
          saveSavedReference(captured);
          pendingCaptureRef.current = null;
          smoothedRef.current = ZERO_OCCUPANCY;
          setHasReference(true);
          setIsTracking(true);
          publishLiveOccupancy(ZERO_OCCUPANCY);
        }
      }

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

      let debugImageData = null;
      if (showPreview) {
        if (!debugImageDataRef.current) {
          debugImageDataRef.current = new ImageData(WORK_WIDTH, WORK_HEIGHT);
        }
        debugImageData = debugImageDataRef.current;
        debugImageData.data.set(imageData.data);
      }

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

      if (needsCv) {
        useStoryStore.getState().setCrowdVotes(nextSmoothed, config);
      }

      if (showPreview && debugImageData) {
        paintCanvases(debugImageData);
        publishLiveOccupancy(nextSmoothed);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    cameraNeeded,
    drawVideoToWorkCanvas,
    publishLiveOccupancy,
    setIsTracking,
  ]);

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
    setSettings((prev) => ({
      ...prev,
      zones: sanitizeZones(DEFAULT_ZONES),
    }));
  }, []);

  const applyPreset = useCallback((presetKey) => {
    const preset = VISION_PRESETS[presetKey];
    if (!preset) return;
    setSettings((prev) => {
      const savedForPreset = prev.presetConfigs?.[presetKey] ?? preset;
      return {
        ...prev,
        preset: presetKey,
        config: { ...savedForPreset },
      };
    });
  }, []);

  const resetPresetConfig = useCallback(() => {
    setSettings((prev) => {
      const defaults =
        VISION_PRESETS[prev.preset] ?? VISION_PRESETS[DEFAULT_VISION_PRESET];
      return {
        ...prev,
        config: { ...defaults },
        presetConfigs: {
          ...prev.presetConfigs,
          [prev.preset]: { ...defaults },
        },
      };
    });
  }, []);

  const updateConfig = useCallback((patch) => {
    setSettings((prev) => {
      const nextConfig = { ...prev.config, ...patch };
      return {
        ...prev,
        config: nextConfig,
        presetConfigs: {
          ...prev.presetConfigs,
          [prev.preset]: nextConfig,
        },
      };
    });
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
    saveSavedReference(null);
    pendingCaptureRef.current = null;
    smoothedRef.current = ZERO_OCCUPANCY;
    setHasReference(false);
    setIsTracking(false);
    publishLiveOccupancy(ZERO_OCCUPANCY);
    useStoryStore.getState().setCrowdVotes(ZERO_OCCUPANCY);
  }, [publishLiveOccupancy, setIsTracking]);

  return useMemo(
    () => ({
      settings,
      devices,
      cameraStatus,
      cameraError,
      isTracking,
      setIsTracking,
      hasReference,
      captureCountdown,
      subscribeOccupancy,
      getLiveOccupancy,
      previewCanvasRef,
      hudCanvasRef,
      captureEmptyReference,
      clearReference,
      updateZonePoint,
      resetZones,
      applyPreset,
      resetPresetConfig,
      updateConfig,
      setDeviceId,
      toggleFlipH,
      toggleFlipV,
    }),
    [
      settings,
      devices,
      cameraStatus,
      cameraError,
      isTracking,
      setIsTracking,
      hasReference,
      captureCountdown,
      subscribeOccupancy,
      getLiveOccupancy,
      captureEmptyReference,
      clearReference,
      updateZonePoint,
      resetZones,
      applyPreset,
      resetPresetConfig,
      updateConfig,
      setDeviceId,
      toggleFlipH,
      toggleFlipV,
    ],
  );
};
