const VOTE_SUCCESS_SOUND_PATH = "/mp3/magic-bells-up-short.mp3";
const CLOCK_SOUND_PATH = "/mp3/clock.mp3";

let voteSuccessAudio = null;

/**
 * Plays the short celebratory chimes when a vote round commits.
 */
export const playVoteSuccessSound = () => {
  if (typeof Audio === "undefined") return;
  if (!voteSuccessAudio) {
    voteSuccessAudio = new Audio(VOTE_SUCCESS_SOUND_PATH);
    voteSuccessAudio.preload = "auto";
  }
  voteSuccessAudio.currentTime = 0;
  voteSuccessAudio.play().catch(() => {
    // Ignore autoplay policy rejections before the first user gesture
  });
};

let audioCtx = null;
let unlockListenerBound = false;
let clockRawArrayBufferPromise = null;
let clockLoopSpecPromise = null;
let clockLoopSpec = null;
let activeClockPlayback = null;
let fallbackClockAudio = null;
let isClockWanted = false;
let clockSessionId = 0;

const getAudioContext = () => {
  if (typeof window === "undefined") return null;
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    audioCtx = new Ctx();
  }
  if (!unlockListenerBound) {
    unlockListenerBound = true;
    const unlock = () => {
      if (audioCtx && audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
      if (isClockWanted && fallbackClockAudio?.paused) {
        fallbackClockAudio.play().catch(() => {});
      }
    };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock, { passive: true });
  }
  return audioCtx;
};

/**
 * Analyzes tick transients in the decoded clock buffer and finds a zero-crossing
 * beat-aligned loop window so arbitrarily long or short timers never produce
 * double ticks, gaps, or boundary clicks.
 */
const computeSeamlessClockLoop = (buffer) => {
  const sr = buffer.sampleRate;
  const ch = buffer.getChannelData(0);
  const len = ch.length;
  const minGapSamples = Math.floor(sr * 0.25);
  const onsets = [];

  for (let i = 0; i < len; i++) {
    if (Math.abs(ch[i]) > 0.08) {
      onsets.push(i / sr);
      i += minGapSamples;
    }
  }

  if (onsets.length < 2) {
    return { buffer, loopStart: 0, loopEnd: buffer.duration };
  }

  const diffs = [];
  for (let i = 1; i < onsets.length; i++) {
    diffs.push(onsets[i] - onsets[i - 1]);
  }
  diffs.sort((a, b) => a - b);
  const beatSec = diffs[Math.floor(diffs.length / 2)] || 1.0;

  const leadIn = Math.min(0.018, beatSec * 0.04);
  const loopStart = Math.max(0, onsets[0] - leadIn);
  const preOnset = onsets[0] - loopStart;

  const lastOnset = onsets[onsets.length - 1];
  const tailSec = buffer.duration - lastOnset;

  if (tailSec >= beatSec * 0.85) {
    return { buffer, loopStart, loopEnd: buffer.duration };
  }

  // Trailing decay after the final tick is shorter than a full beat; wrap right
  // before the last complete tick at the quietest sample near targetEnd so tick #0
  // lands cleanly 1 beat after the preceding tick.
  const targetEnd = Math.max(loopStart + beatSec, lastOnset - preOnset);
  const searchMin = Math.max(0, Math.floor((targetEnd - 0.008) * sr));
  const searchMax = Math.min(len - 1, Math.floor((targetEnd + 0.004) * sr));
  let bestIdx = Math.floor(targetEnd * sr);
  let bestAbs = Infinity;
  for (let i = searchMin; i <= searchMax; i++) {
    const absVal = Math.abs(ch[i]);
    if (absVal < bestAbs) {
      bestAbs = absVal;
      bestIdx = i;
    }
  }

  return {
    buffer,
    loopStart,
    loopEnd: Math.min(buffer.duration, bestIdx / sr),
  };
};

const fetchClockBytes = () => {
  if (!clockRawArrayBufferPromise) {
    clockRawArrayBufferPromise = fetch(CLOCK_SOUND_PATH).then((res) => {
      if (!res.ok) throw new Error(`Failed to fetch ${CLOCK_SOUND_PATH}`);
      return res.arrayBuffer();
    });
  }
  return clockRawArrayBufferPromise;
};

const ensureClockLoopSpec = async (ctx) => {
  if (clockLoopSpec) return clockLoopSpec;
  if (!clockLoopSpecPromise) {
    clockLoopSpecPromise = fetchClockBytes()
      .then((raw) => ctx.decodeAudioData(raw.slice(0)))
      .then((decoded) => {
        clockLoopSpec = computeSeamlessClockLoop(decoded);
        return clockLoopSpec;
      })
      .catch(() => {
        clockLoopSpecPromise = null;
        return null;
      });
  }
  return clockLoopSpecPromise;
};

const fadeOutAndStopPlayback = (playback, fadeSec = 0.045) => {
  if (!playback) return;
  const { ctx, source, gainNode } = playback;
  const now = ctx.currentTime;
  try {
    gainNode.gain.cancelScheduledValues(now);
    const curGain = Math.max(0.0001, gainNode.gain.value);
    gainNode.gain.setValueAtTime(curGain, now);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, now + fadeSec);
    source.stop(now + fadeSec + 0.01);
  } catch {
    try {
      source.stop();
    } catch {
      // Ignore already-stopped source nodes
    }
  }
};

/**
 * Pre-fetches and decodes the timer & confirmation audio assets when voting opens
 * so the countdown starts with zero latency on first voter detection.
 */
export const preloadClockSound = () => {
  if (typeof Audio !== "undefined" && !voteSuccessAudio) {
    voteSuccessAudio = new Audio(VOTE_SUCCESS_SOUND_PATH);
    voteSuccessAudio.preload = "auto";
  }
  const ctx = getAudioContext();
  if (!ctx) return;
  ensureClockLoopSpec(ctx);
};

/**
 * Starts seamless beat-aligned looping playback of `/mp3/clock.mp3` while the countdown runs.
 */
export const startClockSound = () => {
  isClockWanted = true;
  const session = ++clockSessionId;

  const ctx = getAudioContext();
  if (!ctx) {
    if (typeof Audio !== "undefined") {
      if (!fallbackClockAudio) {
        fallbackClockAudio = new Audio(CLOCK_SOUND_PATH);
        fallbackClockAudio.loop = true;
        fallbackClockAudio.preload = "auto";
      }
      fallbackClockAudio.currentTime = 0;
      fallbackClockAudio.play().catch(() => {});
    }
    return;
  }

  if (ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }

  ensureClockLoopSpec(ctx).then((spec) => {
    if (!spec || !isClockWanted || session !== clockSessionId) return;

    if (activeClockPlayback) {
      fadeOutAndStopPlayback(activeClockPlayback, 0.02);
      activeClockPlayback = null;
    }

    const source = ctx.createBufferSource();
    source.buffer = spec.buffer;
    source.loop = true;
    source.loopStart = spec.loopStart;
    source.loopEnd = spec.loopEnd;

    const gainNode = ctx.createGain();
    const now = ctx.currentTime;
    gainNode.gain.setValueAtTime(0.0001, now);
    gainNode.gain.exponentialRampToValueAtTime(1.0, now + 0.018);

    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    source.onended = () => {
      source.disconnect();
      gainNode.disconnect();
    };

    source.start(0, spec.loopStart);
    activeClockPlayback = { ctx, source, gainNode };
  });
};

/**
 * Smoothly fades out and stops `/mp3/clock.mp3` when the countdown finishes or cancels.
 */
export const stopClockSound = () => {
  isClockWanted = false;
  clockSessionId++;

  if (activeClockPlayback) {
    fadeOutAndStopPlayback(activeClockPlayback, 0.045);
    activeClockPlayback = null;
  }
  if (fallbackClockAudio) {
    fallbackClockAudio.pause();
    fallbackClockAudio.currentTime = 0;
  }
};
