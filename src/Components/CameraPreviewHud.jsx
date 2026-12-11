import { useSyncExternalStore } from "react";
import { WORK_HEIGHT, WORK_WIDTH } from "../utils/crowdVision";

const ZONE_META = [
  { key: "red", label: "R", stroke: "#e64c4c" },
  { key: "blue", label: "B", stroke: "#4772e4" },
  { key: "green", label: "G", stroke: "#379e62" },
];

const LiveHudOccupancy = ({ subscribeOccupancy, getLiveOccupancy }) => {
  const liveOccupancy = useSyncExternalStore(
    subscribeOccupancy,
    getLiveOccupancy,
  );
  return (
    <div className="flex items-center gap-2 font-mono">
      {ZONE_META.map(({ key, label, stroke }) => (
        <span key={key} className="flex items-center gap-1 text-neutral-300">
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{ backgroundColor: stroke }}
          />
          {label}:{((liveOccupancy[key] ?? 0) * 100).toFixed(0)}%
        </span>
      ))}
    </div>
  );
};

export const CameraPreviewHud = ({
  crowdWebcam,
  onOpenCalibration,
  onClose,
}) => {
  const {
    settings,
    cameraStatus,
    cameraError,
    isTracking,
    setIsTracking,
    hasReference,
    subscribeOccupancy,
    getLiveOccupancy,
    hudCanvasRef,
    captureEmptyReference,
  } = crowdWebcam;

  return (
    <div className="fixed bottom-4 right-4 z-40 w-72 bg-neutral-950/90 border border-white/15 rounded-xl shadow-2xl overflow-hidden font-sans text-white pointer-events-auto select-none backdrop-blur-sm">
      {/* Header */}
      <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-white/10 text-[11px]">
        <div className="flex items-center gap-1.5 font-semibold">
          <span
            className={`w-2 h-2 rounded-full ${
              cameraStatus === "error"
                ? "bg-rose-500"
                : isTracking
                  ? "bg-emerald-400 animate-pulse"
                  : cameraStatus === "ready"
                    ? "bg-amber-400"
                    : "bg-neutral-500"
            }`}
          />
          <span>
            {cameraStatus === "error"
              ? "Cam Error"
              : isTracking
                ? "Tracking"
                : hasReference
                  ? "Paused"
                  : "No Baseline"}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenCalibration}
            className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] font-medium cursor-pointer"
          >
            Calibrate (C)
          </button>
          <button
            type="button"
            aria-label="Hide camera preview"
            onClick={onClose}
            className="px-1.5 py-0.5 rounded hover:bg-white/15 text-neutral-400 hover:text-white text-[11px] leading-none cursor-pointer"
          >
            ×
          </button>
        </div>
      </div>

      {/* Live Video + Zone Outlines */}
      <div className="relative w-full aspect-video bg-black">
        <canvas
          ref={hudCanvasRef}
          width={WORK_WIDTH}
          height={WORK_HEIGHT}
          className="w-full h-full block object-fill"
        />

        {cameraStatus !== "ready" && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/75 text-[11px] text-neutral-300 px-3 text-center">
            {cameraError || "Starting webcam..."}
          </div>
        )}

        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 w-full h-full pointer-events-none"
        >
          {ZONE_META.map(({ key, stroke }) => {
            const poly = settings.zones[key] ?? [];
            const pointsAttr = poly
              .map(([x, y]) => `${(x * 100).toFixed(2)},${(y * 100).toFixed(2)}`)
              .join(" ");
            return (
              <polygon
                key={key}
                points={pointsAttr}
                fill="none"
                stroke={stroke}
                strokeWidth="0.9"
                strokeDasharray="2 1.2"
              />
            );
          })}
        </svg>
      </div>

      {/* Bottom Readouts & Quick Actions */}
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 border-t border-white/10 text-[10px]">
        <LiveHudOccupancy
          subscribeOccupancy={subscribeOccupancy}
          getLiveOccupancy={getLiveOccupancy}
        />

        <div className="flex items-center gap-1 shrink-0">
          {hasReference && (
            <button
              type="button"
              onClick={() => setIsTracking((prev) => !prev)}
              className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] cursor-pointer"
            >
              {isTracking ? "Pause" : "Resume"}
            </button>
          )}
          <button
            type="button"
            disabled={cameraStatus !== "ready"}
            onClick={() => captureEmptyReference(0)}
            className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 font-semibold text-[10px] cursor-pointer"
          >
            Capture
          </button>
        </div>
      </div>
    </div>
  );
};
