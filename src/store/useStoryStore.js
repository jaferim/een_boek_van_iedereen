import { create } from "zustand";
import storyData from "../utils/data";

const COUNTDOWN_SECONDS = 10;
const INITIAL_IDLE_VOTE_PERCENT = 8.5;
const VOTE_KEYS = ["red", "green", "blue"];

export const VOTE_COLOR_MAP = {
  red: "var(--color-red)",
  green: "var(--color-green)",
  blue: "var(--color-blue)",
};

const createInitialRowStates = () =>
  storyData.map((_, index) => (index === 0 ? "active" : "incomplete"));

const createInitialSelectedOptions = () => storyData.map(() => 0);

const createInitialVotes = () => ({
  red: INITIAL_IDLE_VOTE_PERCENT,
  green: INITIAL_IDLE_VOTE_PERCENT,
  blue: INITIAL_IDLE_VOTE_PERCENT,
});

const getNextRowStates = (rowStates, activeIdx) =>
  rowStates.map((status, index) => {
    if (index === activeIdx) return "filled-in";
    if (index === activeIdx + 1) return "active";
    return status;
  });

const pickRandomMatchingOptionIndex = (options, color) => {
  const matchingIndices = [];
  options.forEach((option, index) => {
    if (option.color === color) matchingIndices.push(index);
  });

  if (matchingIndices.length === 0) return 0;

  return matchingIndices[Math.floor(Math.random() * matchingIndices.length)];
};

const createRowColumnOptionIndices = (rowIndex) => {
  const options = storyData[rowIndex]?.options ?? [];
  return {
    red: pickRandomMatchingOptionIndex(options, VOTE_COLOR_MAP.red),
    green: pickRandomMatchingOptionIndex(options, VOTE_COLOR_MAP.green),
    blue: pickRandomMatchingOptionIndex(options, VOTE_COLOR_MAP.blue),
  };
};

const getLeadingColorKeys = (votes) => {
  const maxVotes = Math.max(votes.red, votes.green, votes.blue);
  return VOTE_KEYS.filter((key) => Math.abs(votes[key] - maxVotes) < 1e-6);
};

const EMPTY_OCCUPANCY = { red: 0, green: 0, blue: 0 };

let countdownTimerId = null;

const stopCountdownTimer = () => {
  if (countdownTimerId) {
    clearInterval(countdownTimerId);
    countdownTimerId = null;
  }
};

const ensureCountdownRunning = (set, get) => {
  if (get().isCountingDown) return;

  stopCountdownTimer();
  set({
    countdown: COUNTDOWN_SECONDS,
    isCountingDown: true,
  });

  countdownTimerId = setInterval(() => {
    const current = get();
    if (!current.isVotingEnabled || current.rowStates.indexOf("active") === -1) {
      stopCountdownTimer();
      set({
        countdown: COUNTDOWN_SECONDS,
        isCountingDown: false,
      });
      return;
    }
    if (current.countdown > 1) {
      set({ countdown: current.countdown - 1 });
    } else {
      stopCountdownTimer();
      const finalLeaders = getLeadingColorKeys(current.votes);
      const winnerKey =
        finalLeaders[Math.floor(Math.random() * finalLeaders.length)];
      get().voteColor(VOTE_COLOR_MAP[winnerKey]);
    }
  }, 1000);
};

export const useStoryStore = create((set, get) => ({
  rowStates: createInitialRowStates(),
  selectedOptions: createInitialSelectedOptions(),
  columnOptionIndices: createRowColumnOptionIndices(0),
  countdown: COUNTDOWN_SECONDS,
  hoveredColor: null,
  isCountingDown: false,
  isVotingEnabled: false,
  votes: createInitialVotes(),
  crowdOccupancy: { ...EMPTY_OCCUPANCY },

  setVotingEnabled: (enabled) => {
    const nextEnabled = Boolean(enabled);
    if (nextEnabled === get().isVotingEnabled) return;
    if (!nextEnabled) {
      stopCountdownTimer();
      set({
        isVotingEnabled: false,
        countdown: COUNTDOWN_SECONDS,
        hoveredColor: null,
        isCountingDown: false,
        votes: createInitialVotes(),
        crowdOccupancy: { ...EMPTY_OCCUPANCY },
      });
      return;
    }
    set({ isVotingEnabled: true });
  },

  setCrowdVotes: (occupancy, options = {}) => {
    const state = get();
    if (!state.isVotingEnabled) return;
    const activeIdx = state.rowStates.indexOf("active");
    if (activeIdx === -1) return;

    const isCountMode = options.weightingMode === "count";
    const noiseDeadzone = isCountMode ? 0 : (options.noiseDeadzone ?? 0.003);
    const activationThreshold = isCountMode
      ? 0.01
      : (options.activationThreshold ?? 0.008);
    const active = {
      red: Math.max(0, (occupancy?.red ?? 0) - noiseDeadzone),
      green: Math.max(0, (occupancy?.green ?? 0) - noiseDeadzone),
      blue: Math.max(0, (occupancy?.blue ?? 0) - noiseDeadzone),
    };
    const totalActive = active.red + active.green + active.blue;

    if (totalActive <= activationThreshold) {
      if (
        state.crowdOccupancy.red === 0 &&
        state.crowdOccupancy.green === 0 &&
        state.crowdOccupancy.blue === 0 &&
        state.hoveredColor === null
      ) {
        return;
      }
      set({
        votes: createInitialVotes(),
        crowdOccupancy: { ...EMPTY_OCCUPANCY },
        hoveredColor: null,
      });
      return;
    }

    const nextVotes = {
      red: (active.red / totalActive) * 100,
      green: (active.green / totalActive) * 100,
      blue: (active.blue / totalActive) * 100,
    };

    const leaders = getLeadingColorKeys(nextVotes);
    set({
      votes: nextVotes,
      crowdOccupancy: active,
      hoveredColor: VOTE_COLOR_MAP[leaders[0]],
    });

    ensureCountdownRunning(set, get);
  },

  voteColor: (color) => {
    stopCountdownTimer();
    set((state) => {
      if (!state.isVotingEnabled) {
        return {
          countdown: COUNTDOWN_SECONDS,
          hoveredColor: null,
          isCountingDown: false,
          votes: createInitialVotes(),
          crowdOccupancy: { ...EMPTY_OCCUPANCY },
        };
      }
      const activeIdx = state.rowStates.indexOf("active");
      if (activeIdx === -1) {
        return {
          countdown: COUNTDOWN_SECONDS,
          hoveredColor: null,
          isCountingDown: false,
          votes: createInitialVotes(),
          crowdOccupancy: { ...EMPTY_OCCUPANCY },
        };
      }

      const options = storyData[activeIdx]?.options ?? [];
      const matchingKey = VOTE_KEYS.find((k) => VOTE_COLOR_MAP[k] === color);
      const chosenOptionIndex = matchingKey
        ? state.columnOptionIndices[matchingKey]
        : pickRandomMatchingOptionIndex(options, color);
      const nextRowStates = getNextRowStates(state.rowStates, activeIdx);
      const nextActiveIdx = nextRowStates.indexOf("active");

      return {
        rowStates: nextRowStates,
        selectedOptions: state.selectedOptions.map((selected, index) =>
          index === activeIdx ? chosenOptionIndex : selected,
        ),
        columnOptionIndices:
          nextActiveIdx !== -1
            ? createRowColumnOptionIndices(nextActiveIdx)
            : state.columnOptionIndices,
        countdown: COUNTDOWN_SECONDS,
        hoveredColor: null,
        isCountingDown: false,
        votes: createInitialVotes(),
        crowdOccupancy: { ...EMPTY_OCCUPANCY },
      };
    });
  },

  voteRandom: () => {
    const state = get();
    if (!state.isVotingEnabled) return;
    const activeIdx = state.rowStates.indexOf("active");
    if (activeIdx === -1) return;
    const randomKey = VOTE_KEYS[Math.floor(Math.random() * VOTE_KEYS.length)];
    get().voteColor(VOTE_COLOR_MAP[randomKey]);
  },

  advanceRow: () => {
    stopCountdownTimer();
    set((state) => {
      const activeIdx = state.rowStates.indexOf("active");
      if (activeIdx === -1) {
        return {
          rowStates: createInitialRowStates(),
          selectedOptions: createInitialSelectedOptions(),
          columnOptionIndices: createRowColumnOptionIndices(0),
          countdown: COUNTDOWN_SECONDS,
          hoveredColor: null,
          isCountingDown: false,
          votes: createInitialVotes(),
          crowdOccupancy: { ...EMPTY_OCCUPANCY },
        };
      }

      const nextRowStates = getNextRowStates(state.rowStates, activeIdx);
      const nextActiveIdx = nextRowStates.indexOf("active");

      return {
        rowStates: nextRowStates,
        columnOptionIndices:
          nextActiveIdx !== -1
            ? createRowColumnOptionIndices(nextActiveIdx)
            : state.columnOptionIndices,
        countdown: COUNTDOWN_SECONDS,
        hoveredColor: null,
        isCountingDown: false,
        votes: createInitialVotes(),
        crowdOccupancy: { ...EMPTY_OCCUPANCY },
      };
    });
  },

  resetRows: () => {
    stopCountdownTimer();
    set({
      rowStates: createInitialRowStates(),
      selectedOptions: createInitialSelectedOptions(),
      columnOptionIndices: createRowColumnOptionIndices(0),
      countdown: COUNTDOWN_SECONDS,
      hoveredColor: null,
      isCountingDown: false,
      votes: createInitialVotes(),
      crowdOccupancy: { ...EMPTY_OCCUPANCY },
    });
  },
}));

export default useStoryStore;
