import { useRef, useState, useSyncExternalStore } from "react";
import { WORK_HEIGHT, WORK_WIDTH } from "../utils/crowdVision";
import useStoryStore from "../store/useStoryStore";

const ZONE_META = [
  { key: "red", label: "Red Zone", stroke: "#e64c4c", fill: "rgba(230,76,76,0.14)" },
  { key: "blue", label: "Blue Zone", stroke: "#4772e4", fill: "rgba(71,114,228,0.14)" },
  { key: "green", label: "Green Zone", stroke: "#379e62", fill: "rgba(55,158,98,0.14)" },
];

const LiveTelemetryGrid = ({
  subscribeOccupancy,
  getLiveOccupancy,
  isCount,
  storeVotes,
  crowdOccupancy,
}) => {
  const liveOccupancy = useSyncExternalStore(
    subscribeOccupancy,
    getLiveOccupancy,
  );
  const hasActiveVoters =
    crowdOccupancy.red + crowdOccupancy.green + crowdOccupancy.blue > 0;

  return (
    <div className="grid grid-cols-3 gap-3">
      {ZONE_META.map(({ key, label, stroke }) => {
        const rawVal = liveOccupancy[key] ?? 0;
        const rawLabel = isCount
          ? `${(rawVal * 10).toFixed(1)} obj`
          : `Area ${(rawVal * 100).toFixed(1)}%`;
        const barPct = hasActiveVoters ? (storeVotes[key] ?? 0).toFixed(0) : "0";
        return (
          <div
            key={key}
            className="bg-white/5 border border-white/10 rounded-xl p-3"
          >
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="font-semibold flex items-center gap-1.5">
                <span
                  className="inline-block w-2.5 h-2.5 rounded-full"
                  style={{ backgroundColor: stroke }}
                />
                {label}
              </span>
              <span className="text-neutral-400">
                {rawLabel} → Bar {barPct}%
              </span>
            </div>
            <div className="h-1.5 w-full bg-white/10 rounded-full overflow-hidden">
              <div
                className="h-full transition-all duration-75"
                style={{
                  width: `${Math.min(100, rawVal * 100)}%`,
                  backgroundColor: stroke,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};

export const CalibrationOverlay = ({ crowdWebcam, onClose }) => {
  const {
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
  } = crowdWebcam;

  const storeVotes = useStoryStore((s) => s.votes);
  const crowdOccupancy = useStoryStore((s) => s.crowdOccupancy);
  const countdown = useStoryStore((s) => s.countdown);
  const isCountingDown = useStoryStore((s) => s.isCountingDown);
  const isVotingEnabled = useStoryStore((s) => s.isVotingEnabled);

  const stageRef = useRef(null);
  const [draggingHandle, setDraggingHandle] = useState(null);

  const getNormalizedCoords = (event) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    return {
      nx: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      ny: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  };

  const handlePointerDown = (zoneKey, pointIndex, event) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraggingHandle({ zoneKey, pointIndex });
  };

  const handlePointerMove = (event) => {
    if (!draggingHandle) return;
    const coords = getNormalizedCoords(event);
    if (!coords) return;
    updateZonePoint(
      draggingHandle.zoneKey,
      draggingHandle.pointIndex,
      coords.nx,
      coords.ny,
    );
  };

  const handlePointerUp = () => {
    setDraggingHandle(null);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 font-sans text-white pointer-events-auto">
      <div className="w-full max-w-6xl bg-neutral-900 border border-white/15 rounded-2xl shadow-2xl overflow-hidden flex flex-col lg:flex-row max-h-[94vh]">
        {/* Left: Live Camera Preview & Polygon Zone Editor */}
        <div className="flex-1 p-5 flex flex-col gap-4 overflow-y-auto">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold tracking-tight">
                Crowd Camera Calibration
              </h2>
              <p className="text-xs text-neutral-400">
                Drag the 4 corner handles of each zone over your desk cardboard
                or floor mats (saved automatically), clear the zones, then
                capture an empty baseline.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span
                className={`px-2.5 py-1 rounded-full text-xs font-medium ${
                  hasReference
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                    : "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                }`}
              >
                {hasReference ? "Reference Captured" : "Needs Empty Capture"}
              </span>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold cursor-pointer"
              >
                Close (C)
              </button>
            </div>
          </div>

          <div
            ref={stageRef}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="relative w-full aspect-video bg-black rounded-xl overflow-hidden border border-white/10 select-none touch-none"
          >
            <canvas
              ref={previewCanvasRef}
              width={WORK_WIDTH}
              height={WORK_HEIGHT}
              className="w-full h-full block object-fill"
            />

            {cameraStatus !== "ready" && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/70 text-sm text-neutral-300 px-6 text-center">
                {cameraError
                  ? `Camera Error: ${cameraError}`
                  : "Starting webcam stream..."}
              </div>
            )}

            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="absolute inset-0 w-full h-full"
            >
              {ZONE_META.map(({ key, stroke, fill }) => {
                const poly = settings.zones[key] ?? [];
                const pointsAttr = poly
                  .map(([x, y]) => `${(x * 100).toFixed(2)},${(y * 100).toFixed(2)}`)
                  .join(" ");
                const cx =
                  poly.reduce((sum, [x]) => sum + x, 0) / (poly.length || 1);
                const cy =
                  poly.reduce((sum, [, y]) => sum + y, 0) / (poly.length || 1);

                return (
                  <g key={key}>
                    <polygon
                      points={pointsAttr}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth="0.45"
                      strokeDasharray="1.4 0.9"
                    />
                    <text
                      x={cx * 100}
                      y={cy * 100}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="white"
                      fontSize="3.4"
                      fontWeight="700"
                      style={{
                        textShadow: "0 1px 2px rgba(0,0,0,0.95)",
                        pointerEvents: "none",
                      }}
                    >
                      {key.toUpperCase()}
                    </text>
                  </g>
                );
              })}
            </svg>

            {/* HTML corner handles keep crisp circles regardless of aspect ratio */}
            {ZONE_META.map(({ key, stroke }) =>
              (settings.zones[key] ?? []).map(([x, y], idx) => (
                <button
                  key={`${key}-${idx}`}
                  type="button"
                  aria-label={`${key} corner ${idx + 1}`}
                  onPointerDown={(e) => handlePointerDown(key, idx, e)}
                  style={{
                    left: `${x * 100}%`,
                    top: `${y * 100}%`,
                    borderColor: stroke,
                  }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-white border-[3px] shadow-md cursor-grab active:cursor-grabbing hover:scale-125 transition-transform"
                />
              )),
            )}

            {captureCountdown > 0 && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/55 pointer-events-none">
                <div className="text-center">
                  <div className="text-5xl font-black text-white">
                    {captureCountdown}
                  </div>
                  <div className="text-xs uppercase tracking-widest text-neutral-300 mt-1">
                    Clear the zones
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Live Telemetry Readouts */}
          <LiveTelemetryGrid
            subscribeOccupancy={subscribeOccupancy}
            getLiveOccupancy={getLiveOccupancy}
            isCount={settings.config.weightingMode === "count"}
            storeVotes={storeVotes}
            crowdOccupancy={crowdOccupancy}
          />
        </div>

        {/* Right: Controls Sidebar */}
        <aside className="w-full lg:w-84 bg-neutral-950/70 border-t lg:border-t-0 lg:border-l border-white/10 p-5 flex flex-col gap-4 overflow-y-auto text-xs">
          <div className="flex flex-col gap-2">
            <label className="font-semibold text-neutral-300" htmlFor="cam-select">
              Camera Source
            </label>
            <select
              id="cam-select"
              value={settings.deviceId}
              onChange={(e) => setDeviceId(e.target.value)}
              className="bg-neutral-800 border border-white/15 rounded-lg px-2.5 py-2 text-xs text-white"
            >
              <option value="">Default Webcam</option>
              {devices.map((device, index) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label || `Camera ${index + 1}`}
                </option>
              ))}
            </select>

            <div className="flex gap-2 mt-1">
              <button
                type="button"
                onClick={toggleFlipH}
                className={`flex-1 py-1.5 rounded-lg border cursor-pointer ${
                  settings.flipH
                    ? "bg-white/20 border-white/40 text-white"
                    : "bg-white/5 border-white/10 text-neutral-400"
                }`}
              >
                Flip H
              </button>
              <button
                type="button"
                onClick={toggleFlipV}
                className={`flex-1 py-1.5 rounded-lg border cursor-pointer ${
                  settings.flipV
                    ? "bg-white/20 border-white/40 text-white"
                    : "bg-white/5 border-white/10 text-neutral-400"
                }`}
              >
                Flip V
              </button>
              <button
                type="button"
                onClick={resetZones}
                className="flex-1 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-neutral-300 cursor-pointer"
              >
                Reset Quads
              </button>
            </div>
          </div>

          <div className="border-t border-white/10 pt-3 flex flex-col gap-2">
            <div className="font-semibold text-neutral-300">
              Empty Floor Reference
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={cameraStatus !== "ready"}
                onClick={() => captureEmptyReference(0)}
                className="flex-1 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 font-semibold cursor-pointer"
              >
                Capture Now
              </button>
              <button
                type="button"
                disabled={cameraStatus !== "ready"}
                onClick={() => captureEmptyReference(3)}
                className="flex-1 py-2 px-3 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-40 font-semibold cursor-pointer"
              >
                Capture in 3s
              </button>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={!hasReference}
                onClick={() => setIsTracking((prev) => !prev)}
                className={`flex-1 py-2 rounded-lg font-semibold border cursor-pointer disabled:opacity-40 ${
                  isTracking
                    ? "bg-rose-500/20 border-rose-400/50 text-rose-200"
                    : "bg-white/10 border-white/20 text-white"
                }`}
              >
                {isTracking ? "Pause Tracking" : "Resume Tracking"}
              </button>
              <button
                type="button"
                disabled={!hasReference}
                onClick={clearReference}
                className="px-3 py-2 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-neutral-300 disabled:opacity-40 cursor-pointer"
              >
                Clear
              </button>
            </div>
            <div className="text-[11px] text-neutral-400">
              Round Countdown:{" "}
              <span className="text-white font-semibold">
                {!isVotingEnabled
                  ? "Waiting for book to open"
                  : isCountingDown
                    ? `${countdown}s active`
                    : "Waiting for crowd"}
              </span>
            </div>
          </div>

          <div className="border-t border-white/10 pt-3 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-neutral-300">
                Detection Preset
              </span>
              <button
                type="button"
                onClick={resetPresetConfig}
                className="px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] text-neutral-300 cursor-pointer"
              >
                Reset Sliders
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => applyPreset("desk")}
                className={`py-2 px-2 rounded-lg border text-center cursor-pointer ${
                  settings.preset === "desk"
                    ? "bg-white text-black font-semibold border-white"
                    : "bg-white/5 border-white/10 text-neutral-300"
                }`}
              >
                Desk Cardboard
              </button>
              <button
                type="button"
                onClick={() => applyPreset("floor")}
                className={`py-2 px-2 rounded-lg border text-center cursor-pointer ${
                  settings.preset === "floor"
                    ? "bg-white text-black font-semibold border-white"
                    : "bg-white/5 border-white/10 text-neutral-300"
                }`}
              >
                Floor Mats
              </button>
            </div>
          </div>

          <div className="border-t border-white/10 pt-3 flex flex-col gap-2">
            <div className="font-semibold text-neutral-300">
              Vote Weighting
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => updateConfig({ weightingMode: "area" })}
                className={`py-2 px-2 rounded-lg border text-center cursor-pointer ${
                  (settings.config.weightingMode ?? "area") === "area"
                    ? "bg-white text-black font-semibold border-white"
                    : "bg-white/5 border-white/10 text-neutral-300"
                }`}
              >
                Crowd Area
              </button>
              <button
                type="button"
                onClick={() => updateConfig({ weightingMode: "count" })}
                className={`py-2 px-2 rounded-lg border text-center cursor-pointer ${
                  settings.config.weightingMode === "count"
                    ? "bg-white text-black font-semibold border-white"
                    : "bg-white/5 border-white/10 text-neutral-300"
                }`}
              >
                Object Count
              </button>
            </div>
            <span className="text-[10px] text-neutral-500">
              Crowd Area scales by occupied pixels (good for huddles); Object
              Count gives every separated object equal weight.
            </span>
          </div>

          <div className="border-t border-white/10 pt-3 flex flex-col gap-3">
            <SliderField
              label="Sensitivity Threshold"
              hint="Lower = more sensitive to subtle objects"
              value={settings.config.threshold}
              min={6}
              max={36}
              step={1}
              onChange={(v) => updateConfig({ threshold: v })}
            />
            <SliderField
              label="Brightness (Luma) Weight"
              hint="Detects light & dark contrast regardless of color"
              value={settings.config.lumaWeight}
              min={0.2}
              max={2}
              step={0.05}
              onChange={(v) => updateConfig({ lumaWeight: v })}
            />
            <SliderField
              label="Shadow Resistance"
              hint="Rejects soft/open cast shadows while filling solid dark objects"
              value={settings.config.shadowResistance ?? 0.65}
              min={0}
              max={0.85}
              step={0.05}
              onChange={(v) => updateConfig({ shadowResistance: v })}
            />
            <SliderField
              label="Color (Chroma) Weight"
              hint="Boosts isoluminant colored clothing/object contrast"
              value={settings.config.chromaWeight}
              min={0}
              max={2.5}
              step={0.05}
              onChange={(v) => updateConfig({ chromaWeight: v })}
            />
            <button
              type="button"
              onClick={() =>
                updateConfig({ autoAdapt: !(settings.config.autoAdapt ?? true) })
              }
              className={`py-2 px-3 rounded-lg border text-left flex items-center justify-between cursor-pointer ${
                (settings.config.autoAdapt ?? true)
                  ? "bg-emerald-500/15 border-emerald-400/40 text-emerald-200"
                  : "bg-white/5 border-white/10 text-neutral-400"
              }`}
            >
              <span>Daylight Auto-Adapt (when empty)</span>
              <span className="font-semibold">
                {(settings.config.autoAdapt ?? true) ? "ON" : "OFF"}
              </span>
            </button>
            <SliderField
              label="Min Blob Size (px)"
              hint="Filters small noise specks cleanly"
              value={settings.config.minBlobPixels ?? 10}
              min={2}
              max={60}
              step={1}
              onChange={(v) => updateConfig({ minBlobPixels: v })}
            />
            <SliderField
              label="Noise Deadzone"
              value={settings.config.noiseDeadzone}
              min={0}
              max={0.05}
              step={0.001}
              onChange={(v) => updateConfig({ noiseDeadzone: v })}
            />
            <SliderField
              label="Entry Trigger Threshold"
              value={settings.config.activationThreshold}
              min={0.001}
              max={0.08}
              step={0.001}
              onChange={(v) => updateConfig({ activationThreshold: v })}
            />
            <SliderField
              label="Bar Smoothing"
              value={settings.config.smoothingAlpha}
              min={0.05}
              max={0.8}
              step={0.05}
              onChange={(v) => updateConfig({ smoothingAlpha: v })}
            />
          </div>
        </aside>
      </div>
    </div>
  );
};

const SliderField = ({ label, hint, value, min, max, step, onChange }) => (
  <label className="flex flex-col gap-1">
    <div className="flex justify-between text-neutral-300">
      <span>{label}</span>
      <span className="font-mono text-neutral-400">
        {Number(value).toFixed(step < 0.05 ? 3 : step < 1 ? 2 : 0)}
      </span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="w-full accent-emerald-400 cursor-pointer"
    />
    {hint && <span className="text-[10px] text-neutral-500">{hint}</span>}
  </label>
);
