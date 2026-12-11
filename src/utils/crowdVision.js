export const WORK_WIDTH = 320;
export const WORK_HEIGHT = 180;
export const VOTE_ZONE_KEYS = ["red", "green", "blue"];

export const DEFAULT_ZONES = {
  red: [
    [0.06, 0.18],
    [0.32, 0.18],
    [0.32, 0.82],
    [0.06, 0.82],
  ],
  blue: [
    [0.37, 0.18],
    [0.63, 0.18],
    [0.63, 0.82],
    [0.37, 0.82],
  ],
  green: [
    [0.68, 0.18],
    [0.94, 0.18],
    [0.94, 0.82],
    [0.68, 0.82],
  ],
};

export const VISION_PRESETS = {
  desk: {
    label: "Desk Cardboard",
    threshold: 14,
    lumaWeight: 1.0,
    chromaWeight: 1.1,
    shadowResistance: 0.65,
    autoAdapt: true,
    minBlobPixels: 14,
    noiseDeadzone: 0.003,
    activationThreshold: 0.008,
    smoothingAlpha: 0.25,
    weightingMode: "area",
  },
  floor: {
    label: "Exhibition Floor",
    threshold: 15,
    lumaWeight: 1.0,
    chromaWeight: 1.1,
    shadowResistance: 0.7,
    autoAdapt: true,
    minBlobPixels: 24,
    noiseDeadzone: 0.004,
    activationThreshold: 0.01,
    smoothingAlpha: 0.2,
    weightingMode: "area",
  },
};

const ZONE_DEBUG_COLORS = {
  red: [255, 72, 92],
  blue: [56, 200, 255],
  green: [168, 255, 62],
};

/**
 * Ray-casting point-in-polygon check in normalized [0..1] coordinates.
 */
const pointInPolygon = (px, py, polygon) => {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];

    const intersects =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi || 1e-9) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
};

/**
 * Precomputes flat pixel index lookup tables for the 3 floor/cardboard zones
 * so each frame checks only pixels inside the calibrated polygons.
 */
export const buildZonePixelMasks = (
  zones,
  width = WORK_WIDTH,
  height = WORK_HEIGHT,
) => {
  const masks = {};
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let totalZonePixels = 0;
  let activeZoneCount = 0;

  for (const key of VOTE_ZONE_KEYS) {
    const polygon = zones[key] ?? DEFAULT_ZONES[key];
    const indices = [];

    for (let y = 0; y < height; y++) {
      const ny = (y + 0.5) / height;
      for (let x = 0; x < width; x++) {
        const nx = (x + 0.5) / width;
        if (pointInPolygon(nx, ny, polygon)) {
          indices.push(y * width + x);
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    const maskArr = new Uint32Array(indices);
    masks[key] = maskArr;
    if (maskArr.length > 0) {
      totalZonePixels += maskArr.length;
      activeZoneCount++;
    }
  }

  const pad = 14;
  masks._bounds =
    maxX >= minX && maxY >= minY
      ? {
          minX: Math.max(2, minX - pad),
          maxX: Math.min(width - 3, maxX + pad),
          minY: Math.max(2, minY - pad),
          maxY: Math.min(height - 3, maxY + pad),
        }
      : { minX: 2, maxX: 1, minY: 2, maxY: 1 };
  masks._meanZonePixels =
    activeZoneCount > 0 ? totalZonePixels / activeZoneCount : 1;

  return masks;
};

const LUMA_ANCHOR = 16;
const MAX_FILL_SPAN = 140;
const ILLUM_HIST_BINS = 56;
const illumHistScratch = new Uint32Array(ILLUM_HIST_BINS);
const illumGainScratch = [1, 1, 1];

let visionScratch = null;
const getVisionScratch = (pixelCount) => {
  if (!visionScratch || visionScratch.pixelCount !== pixelCount) {
    visionScratch = {
      pixelCount,
      rnPlane: new Float32Array(pixelCount),
      gnPlane: new Float32Array(pixelCount),
      bnPlane: new Float32Array(pixelCount),
      ynPlane: new Float32Array(pixelCount),
      ratioPlane: new Float32Array(pixelCount),
      state: new Uint8Array(pixelCount),
      enclosure: new Uint8Array(pixelCount),
      hitMask: new Uint8Array(pixelCount),
      bfsQueue: new Int32Array(pixelCount),
    };
  }
  return visionScratch;
};

/**
 * Extracts averaged floating-point RGB and luminance (Y) reference planes
 * from one ImageData or an array of ImageData frames.
 */
export const captureReferenceFrame = (imageDataOrFrames) => {
  const frames = Array.isArray(imageDataOrFrames)
    ? imageDataOrFrames.filter(Boolean)
    : [imageDataOrFrames];
  const first = frames[0];
  if (!first) return null;

  const { width, height } = first;
  const pixelCount = width * height;
  const frameCount = frames.length;
  const rPlane = new Float32Array(pixelCount);
  const gPlane = new Float32Array(pixelCount);
  const bPlane = new Float32Array(pixelCount);
  const yPlane = new Float32Array(pixelCount);

  for (let i = 0; i < pixelCount; i++) {
    const offset = i * 4;
    let rAcc = 0;
    let gAcc = 0;
    let bAcc = 0;
    for (let f = 0; f < frameCount; f++) {
      const data = frames[f].data;
      rAcc += data[offset];
      gAcc += data[offset + 1];
      bAcc += data[offset + 2];
    }
    const r = rAcc / frameCount;
    const g = gAcc / frameCount;
    const b = bAcc / frameCount;

    rPlane[i] = r;
    gPlane[i] = g;
    bPlane[i] = b;
    yPlane[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  return { width, height, r: rPlane, g: gPlane, b: bPlane, y: yPlane };
};

/**
 * Slowly blends the stored empty reference toward the live frame while all zones are idle,
 * keeping the baseline locked onto gradual time-of-day daylight shifts.
 */
export const adaptReferenceFrame = (reference, liveImageData, rate = 0.008) => {
  if (!reference || !liveImageData) return;
  const { data, width, height } = liveImageData;
  if (width !== reference.width || height !== reference.height) return;

  const keep = 1 - rate;
  const pixelCount = width * height;
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    const r = reference.r[i] * keep + data[o] * rate;
    const g = reference.g[i] * keep + data[o + 1] * rate;
    const b = reference.b[i] * keep + data[o + 2] * rate;
    reference.r[i] = r;
    reference.g[i] = g;
    reference.b[i] = b;
    reference.y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
};

/**
 * Estimates global camera Auto-Exposure and Auto-White-Balance / daylight multipliers
 * from the dominant histogram mode of background pixel ratios so foreground objects
 * (like a bright hand dimming webcam AE) never corrupt the empty background level.
 */
const estimateGlobalIlluminationInvGain = (data, reference, pixelCount) => {
  const MIN_RATIO = 0.52;
  const BIN_WIDTH = 0.02; // covers [0.52 .. 1.64]
  const hist = illumHistScratch;
  hist.fill(0);
  let validSamples = 0;

  for (let i = 0; i < pixelCount; i += 4) {
    const refY = reference.y[i];
    if (refY < 20 || refY > 235) continue;

    const o = i * 4;
    const liveY = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
    if (liveY < 12 || liveY > 246) continue;

    const ratio = (liveY + LUMA_ANCHOR) / (refY + LUMA_ANCHOR);
    const bin = Math.floor((ratio - MIN_RATIO) / BIN_WIDTH);
    if (bin >= 0 && bin < ILLUM_HIST_BINS) {
      hist[bin]++;
      validSamples++;
    }
  }

  if (validSamples < 120) {
    illumGainScratch[0] = 1;
    illumGainScratch[1] = 1;
    illumGainScratch[2] = 1;
    return illumGainScratch;
  }

  let bestBin = -1;
  let bestScore = 0;
  for (let b = 1; b < ILLUM_HIST_BINS - 1; b++) {
    const score = hist[b - 1] + hist[b] * 2 + hist[b + 1];
    if (score > bestScore) {
      bestScore = score;
      bestBin = b;
    }
  }

  const clusterCount =
    bestBin > 0 ? hist[bestBin - 1] + hist[bestBin] + hist[bestBin + 1] : 0;
  if (bestBin === -1 || clusterCount < validSamples * 0.12) {
    illumGainScratch[0] = 1;
    illumGainScratch[1] = 1;
    illumGainScratch[2] = 1;
    return illumGainScratch;
  }

  const peakRatio = MIN_RATIO + (bestBin + 0.5) * BIN_WIDTH;
  let sumLiveR = 0;
  let sumLiveG = 0;
  let sumLiveB = 0;
  let sumRefR = 0;
  let sumRefG = 0;
  let sumRefB = 0;

  for (let i = 0; i < pixelCount; i += 4) {
    const refY = reference.y[i];
    if (refY < 20 || refY > 235) continue;

    const o = i * 4;
    const lr = data[o];
    const lg = data[o + 1];
    const lb = data[o + 2];
    const liveY = 0.299 * lr + 0.587 * lg + 0.114 * lb;
    if (liveY < 12 || liveY > 246) continue;

    const ratio = (liveY + LUMA_ANCHOR) / (refY + LUMA_ANCHOR);
    if (Math.abs(ratio - peakRatio) <= 0.05) {
      sumLiveR += lr;
      sumLiveG += lg;
      sumLiveB += lb;
      sumRefR += reference.r[i];
      sumRefG += reference.g[i];
      sumRefB += reference.b[i];
    }
  }

  if (sumLiveR < 50 || sumLiveG < 50 || sumLiveB < 50) {
    illumGainScratch[0] = 1;
    illumGainScratch[1] = 1;
    illumGainScratch[2] = 1;
    return illumGainScratch;
  }

  const clampInv = (v) => Math.min(1.75, Math.max(0.6, v));
  illumGainScratch[0] = clampInv(sumRefR / sumLiveR);
  illumGainScratch[1] = clampInv(sumRefG / sumLiveG);
  illumGainScratch[2] = clampInv(sumRefB / sumLiveB);
  return illumGainScratch;
};

/**
 * Color-agnostic, cast-shadow-resistant foreground occupancy detector:
 * 1. Normalizes global Auto-Exposure & daylight white-balance shifts via histogram mode.
 * 2. Detects definite object seeds from positive brightness (light hands/clothes),
 *    orthogonal color residual, deep occlusion, and sharp physical silhouette edges.
 * 3. Fills enclosed dark/neutral object interiors (3+ of 4 cardinal sides bounded by seeds)
 *    so dark matte objects track at 100% area while open-ended/soft cast shadows stay at 0%.
 * 4. Applies connected-component + interior-core filtering per zone.
 */
export const measureZoneOccupancy = (
  liveImageData,
  reference,
  zoneMasks,
  config,
  debugRgba = null,
) => {
  if (!reference || !liveImageData) {
    return { red: 0, green: 0, blue: 0 };
  }

  const { data, width, height } = liveImageData;
  const pixelCount = width * height;
  const T = config.threshold ?? 14;
  const lw = config.lumaWeight ?? 1.0;
  const cw = config.chromaWeight ?? 1.1;
  const shadowResistance = Math.min(
    0.85,
    Math.max(0, config.shadowResistance ?? 0.65),
  );
  const shadowMinRatio = Math.max(0.18, 0.72 - 0.58 * shadowResistance);
  const edgeStepThresh = 0.23 + 0.09 * shadowResistance;
  const edgeStepThreshSq = edgeStepThresh * edgeStepThresh;
  const minBlobPixels = Math.max(2, config.minBlobPixels ?? 14);
  const isCountMode = config.weightingMode === "count";

  const [invR, invG, invB] = estimateGlobalIlluminationInvGain(
    data,
    reference,
    pixelCount,
  );

  const scratch = getVisionScratch(pixelCount);
  const {
    rnPlane,
    gnPlane,
    bnPlane,
    ynPlane,
    ratioPlane,
    state,
    enclosure,
    hitMask,
    bfsQueue,
  } = scratch;

  const bounds = zoneMasks?._bounds ?? {
    minX: 2,
    maxX: width - 3,
    minY: 2,
    maxY: height - 3,
  };
  const { minX, maxX, minY, maxY } = bounds;
  if (maxX < minX || maxY < minY) {
    return { red: 0, green: 0, blue: 0 };
  }

  const rMinX = Math.max(0, minX - 2);
  const rMaxX = Math.min(width - 1, maxX + 2);
  const rMinY = Math.max(0, minY - 2);
  const rMaxY = Math.min(height - 1, maxY + 2);

  for (let y = rMinY; y <= rMaxY; y++) {
    const rowStart = y * width + rMinX;
    const rowEnd = y * width + rMaxX;
    for (let i = rowStart; i <= rowEnd; i++) {
      const o = i * 4;
      const rn = data[o] * invR;
      const gn = data[o + 1] * invG;
      const bn = data[o + 2] * invB;
      const yn = 0.299 * rn + 0.587 * gn + 0.114 * bn;
      rnPlane[i] = rn;
      gnPlane[i] = gn;
      bnPlane[i] = bn;
      ynPlane[i] = yn;
      ratioPlane[i] = (yn + LUMA_ANCHOR) / (reference.y[i] + LUMA_ANCHOR);
    }
  }

  // state: 0 = background, 1 = darkened/interior candidate, 2 = definite foreground seed
  state.fill(0);
  enclosure.fill(0);
  hitMask.fill(0);

  const width2 = width * 2;
  for (let y = minY; y <= maxY; y++) {
    const rowOffset = y * width;
    for (let x = minX; x <= maxX; x++) {
      const idx = rowOffset + x;
      const refY = reference.y[idx];
      const yn = ynPlane[idx];
      const dY = (yn - refY) * lw;

      // Orthogonal chromaticity distortion (linear pixel units, invariant to brightness scale)
      const r0 = reference.r[idx];
      const g0 = reference.g[idx];
      const b0 = reference.b[idx];
      const rn = rnPlane[idx];
      const gn = gnPlane[idx];
      const bn = bnPlane[idx];
      const refNormSq = r0 * r0 + g0 * g0 + b0 * b0 + 144;
      const alpha = Math.max(0, (rn * r0 + gn * g0 + bn * b0) / refNormSq);
      const er = rn - alpha * r0;
      const eg = gn - alpha * g0;
      const eb = bn - alpha * b0;
      const cdRaw = Math.sqrt((er * er + eg * eg + eb * eb) / 3);
      const cd =
        yn < refY - 5 && shadowResistance > 0
          ? Math.max(0, cdRaw - 4.5 * shadowResistance)
          : cdRaw;

      // 1) Brighter than background (never a cast shadow), 2) color shift, or 3) deep black
      if (
        dY > T * 0.85 ||
        cd * cw > T ||
        (ratioPlane[idx] < shadowMinRatio && -dY > T * 1.2)
      ) {
        state[idx] = 2;
        continue;
      }

      const meaningfullyChanged =
        Math.abs(dY) > T * 0.65 || cd * cw > T * 0.65;
      if (!meaningfullyChanged) continue;

      // 4) Sharp physical step occlusion edge (separates crisp object rims from soft shadow penumbras)
      const gx1 = ratioPlane[idx + 1] - ratioPlane[idx - 1];
      const gy1 = ratioPlane[idx + width] - ratioPlane[idx - width];
      const gx2 = ratioPlane[idx + 2] - ratioPlane[idx - 2];
      const gy2 = ratioPlane[idx + width2] - ratioPlane[idx - width2];

      if (
        gx1 * gx1 + gy1 * gy1 > edgeStepThreshSq ||
        (gx2 * gx2 + gy2 * gy2) * 0.5184 > edgeStepThreshSq
      ) {
        state[idx] = 2;
      } else {
        state[idx] = 1;
      }
    }
  }

  // Promote darkened/neutral object interiors bounded by definite seeds in >= 3 of 4 cardinal directions
  for (let y = minY; y <= maxY; y++) {
    const rowOffset = y * width;
    let seen2 = false;
    let span = 0;
    for (let x = minX; x <= maxX; x++) {
      const idx = rowOffset + x;
      const s = state[idx];
      if (s === 0 || span > MAX_FILL_SPAN) {
        seen2 = false;
        span = 0;
      } else if (s === 2) {
        seen2 = true;
        span = 0;
      } else {
        span++;
        if (seen2) enclosure[idx]++;
      }
    }

    seen2 = false;
    span = 0;
    for (let x = maxX; x >= minX; x--) {
      const idx = rowOffset + x;
      const s = state[idx];
      if (s === 0 || span > MAX_FILL_SPAN) {
        seen2 = false;
        span = 0;
      } else if (s === 2) {
        seen2 = true;
        span = 0;
      } else {
        span++;
        if (seen2) enclosure[idx]++;
      }
    }
  }

  for (let x = minX; x <= maxX; x++) {
    let seen2 = false;
    let span = 0;
    for (let y = minY; y <= maxY; y++) {
      const idx = y * width + x;
      const s = state[idx];
      if (s === 0 || span > MAX_FILL_SPAN) {
        seen2 = false;
        span = 0;
      } else if (s === 2) {
        seen2 = true;
        span = 0;
      } else {
        span++;
        if (seen2) enclosure[idx]++;
      }
    }

    seen2 = false;
    span = 0;
    for (let y = maxY; y >= minY; y--) {
      const idx = y * width + x;
      const s = state[idx];
      if (s === 0 || span > MAX_FILL_SPAN) {
        seen2 = false;
        span = 0;
      } else if (s === 2) {
        seen2 = true;
        span = 0;
      } else {
        span++;
        if (seen2 && enclosure[idx] + 1 >= 3) {
          state[idx] = 2;
        }
      }
    }
  }

  // Also promote pixels that already reached >= 3 before the final upward pass
  for (let y = minY; y <= maxY; y++) {
    const rowStart = y * width + minX;
    const rowEnd = y * width + maxX;
    for (let i = rowStart; i <= rowEnd; i++) {
      if (state[i] === 1 && enclosure[i] >= 3) {
        state[i] = 2;
      }
    }
  }

  // Per-zone connected-component & interior-core filtering
  const occupancies = { red: 0, green: 0, blue: 0 };
  const meanZonePixels = zoneMasks?._meanZonePixels ?? 1;

  for (const key of VOTE_ZONE_KEYS) {
    const indices = zoneMasks[key];
    if (!indices || indices.length === 0) {
      occupancies[key] = 0;
      continue;
    }

    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      if (state[idx] === 2) {
        hitMask[idx] = 1;
      }
    }

    let validHits = 0;
    let blobCount = 0;
    const tint = ZONE_DEBUG_COLORS[key];

    for (let i = 0; i < indices.length; i++) {
      const startIdx = indices[i];
      if (hitMask[startIdx] !== 1) continue;

      let head = 0;
      let tail = 0;
      hitMask[startIdx] = 2;
      bfsQueue[tail++] = startIdx;

      while (head < tail) {
        const cur = bfsQueue[head++];
        const cx = cur % width;
        const cy = (cur - cx) / width;

        for (let oy = -1; oy <= 1; oy++) {
          const ny = cy + oy;
          if (ny < 0 || ny >= height) continue;
          const rowBase = ny * width;
          for (let ox = -1; ox <= 1; ox++) {
            if (ox === 0 && oy === 0) continue;
            const nx = cx + ox;
            if (nx < 0 || nx >= width) continue;
            const nIdx = rowBase + nx;
            if (hitMask[nIdx] === 1) {
              hitMask[nIdx] = 2;
              bfsQueue[tail++] = nIdx;
            }
          }
        }
      }

      if (tail >= minBlobPixels) {
        const minCorePixels = Math.min(
          3,
          Math.max(1, Math.floor(minBlobPixels / 5)),
        );
        let corePixels = 0;
        for (let k = 0; k < tail; k++) {
          const p = bfsQueue[k];
          const px = p % width;
          const py = (p - px) / width;
          let neighbors = 0;
          for (let oy = -1; oy <= 1; oy++) {
            const ny = py + oy;
            if (ny < 0 || ny >= height) continue;
            const rowBase = ny * width;
            for (let ox = -1; ox <= 1; ox++) {
              if (ox === 0 && oy === 0) continue;
              const nx = px + ox;
              if (nx < 0 || nx >= width) continue;
              if (hitMask[rowBase + nx] === 2) neighbors++;
            }
          }
          if (neighbors >= 6 && ++corePixels >= minCorePixels) {
            break;
          }
        }

        if (corePixels >= minCorePixels) {
          blobCount++;
          validHits += tail;
          if (debugRgba) {
            for (let k = 0; k < tail; k++) {
              const offset = bfsQueue[k] * 4;
              debugRgba[offset] = Math.round(
                debugRgba[offset] * 0.3 + tint[0] * 0.7,
              );
              debugRgba[offset + 1] = Math.round(
                debugRgba[offset + 1] * 0.3 + tint[1] * 0.7,
              );
              debugRgba[offset + 2] = Math.round(
                debugRgba[offset + 2] * 0.3 + tint[2] * 0.7,
              );
            }
          }
        } else {
          for (let k = 0; k < tail; k++) {
            hitMask[bfsQueue[k]] = 3;
          }
        }
      } else {
        for (let k = 0; k < tail; k++) {
          hitMask[bfsQueue[k]] = 3;
        }
      }
    }

    for (let i = 0; i < indices.length; i++) {
      hitMask[indices[i]] = 0;
    }

    occupancies[key] = isCountMode
      ? Math.min(1, blobCount * 0.1)
      : Math.min(1, validHits / meanZonePixels);
  }

  return occupancies;
};
