import { memo, useId, useMemo, useRef } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import LineDivider from "./svgs/misc/LineDivider";
import {
  ColumnCircleIcon,
  ColumnSquareIcon,
  ColumnTriangleIcon,
} from "./svgs/misc/VoteColumnShapes";
import storyData, { badgeShapes } from "../utils/data";
import useStoryStore from "../store/useStoryStore";

const capitalize = (str) =>
  str ? str.charAt(0).toUpperCase() + str.slice(1) : "";

const formatWhereTitlePart = (option) => {
  if (!option) return "?? ???";
  const slot = option.slotText.replace(/\.$/, "");
  if (/^(op|in|bij|aan|naar|te|onder|boven)\b/i.test(slot)) {
    return slot;
  }
  const prep = option.text ? option.text.toLowerCase() : "";
  return prep ? `${prep} ${slot}` : slot;
};

const getStoryTitle = (isWhoFilled, whoIndex, isWhereFilled, whereIndex) => {
  const whoOption = isWhoFilled ? storyData[0]?.options?.[whoIndex] : null;
  const whereOption = isWhereFilled
    ? storyData[1]?.options?.[whereIndex]
    : null;

  const whoPart = whoOption ? capitalize(whoOption.slotText) : "???";
  const wherePart = formatWhereTitlePart(whereOption);
  return `${whoPart} ${wherePart}`;
};

const SHAPE_PROGRESS_TOP_CLASS = {
  circle: "vote-progress-top-circle",
  diamond: "vote-progress-top-diamond",
  hexagon: "vote-progress-top-hexagon",
};

const SLOT_WORD_SVG_SCALE = 0.3;

const SLOT_WORD_SVG_BY_TYPE = {
  who: {
    src: "/svg/eens.svg",
    alt: "Er was eens",
    width: 1130,
    height: 152,
  },
  where: {
    src: "/svg/dots.svg",
    alt: "...",
    width: 120,
    height: 29,
    topPx: 124,
  },
  what: {
    src: "/svg/op_een_dag.svg",
    alt: "Op een dag,",
    width: 1130,
    height: 199,
  },
  with: {
    src: "/svg/gelukkig.svg",
    alt: "Gelukkig, was er",
    width: 1486,
    height: 195,
  },
  ending: {
    src: "/svg/kwam_jij.svg",
    alt: "En toen kwam jij,",
    width: 1503,
    height: 200,
  },
};

// The top ~26% of each 1136px column is occupied by the badge icon + ribbon V-notch,
// so 0..100% vote share maps linearly onto 26..100% total element height.
const MIN_VISIBLE_BAR_PERCENT = 26;
const BOOK_SPREAD_WIDTH_PX = 790;
const BOOK_SPREAD_HEIGHT_PX = 1118;
// Mirrors top/bottom margins for the overlay word and column shape symbols.
const COLUMN_SYMBOL_TOP_STYLE = { top: "102px" };
const COLUMN_SYMBOL_BOTTOM_STYLE = { bottom: "102px" };

const VOTE_COLUMNS = [
  {
    key: "red",
    strokeClass: "stroke-red",
    bgClass: "bg-red",
    textClass: "text-red",
    borderClass: "border-red",
    symbolColor: "var(--color-red)",
    SymbolIcon: ColumnSquareIcon,
    label: "Vote Red",
  },
  {
    key: "blue",
    strokeClass: "stroke-blue",
    bgClass: "bg-blue",
    textClass: "text-blue",
    borderClass: "border-blue",
    symbolColor: "var(--color-blue)",
    SymbolIcon: ColumnTriangleIcon,
    label: "Vote Blue",
  },
  {
    key: "green",
    strokeClass: "stroke-green",
    bgClass: "bg-green",
    textClass: "text-green",
    borderClass: "border-green",
    symbolColor: "var(--color-green)",
    SymbolIcon: ColumnCircleIcon,
    label: "Vote Green",
  },
];

const VOTE_COLUMN_BY_KEY = Object.fromEntries(
  VOTE_COLUMNS.map((col) => [col.key, col]),
);

const VoteChoiceFeedback = ({
  feedback,
  onCommitSelected,
  onPrepareRight,
  onComplete,
}) => {
  const containerRef = useRef(null);
  const bgRef = useRef(null);
  const labelRef = useRef(null);
  const iconRef = useRef(null);
  const symbolRef = useRef(null);
  const hoverRef = useRef(null);
  const row = storyData[feedback.rowIndex];
  const option = row?.options?.[feedback.optionIndex];
  const ChosenIcon = option?.progressIcon;
  const slotWordSvg = SLOT_WORD_SVG_BY_TYPE[row?.type] ?? null;
  const { bgClass, SymbolIcon } =
    VOTE_COLUMN_BY_KEY[feedback.colorKey] ?? VOTE_COLUMNS[0];

  useGSAP(
    () => {
      const tl = gsap.timeline({
        onComplete: () => {
          if (!feedback.isLastRound) {
            onComplete(feedback.id);
          }
        },
      });

      gsap.set(hoverRef.current, {
        y: 0,
        rotation: 0,
        transformOrigin: "center center",
      });

      tl.call(() => onCommitSelected(feedback.id), null, 0);

      tl.fromTo(
        bgRef.current,
        { clipPath: "circle(0% at 50% 100%)" },
        {
          clipPath: "circle(135% at 50% 100%)",
          duration: 0.9,
          ease: "power3.out",
        },
        0,
      );

      tl.call(
        () => {
          if (!hoverRef.current) return;
          gsap.to(hoverRef.current, {
            y: -8,
            rotation: -3.5,
            duration: 1.1,
            ease: "sine.out",
            transformOrigin: "center center",
            onComplete: () => {
              if (!hoverRef.current) return;
              gsap.fromTo(
                hoverRef.current,
                { y: -8, rotation: -3.5, transformOrigin: "center center" },
                {
                  y: 8,
                  rotation: 3.5,
                  duration: 2.2,
                  ease: "sine.inOut",
                  repeat: -1,
                  yoyo: true,
                  transformOrigin: "center center",
                },
              );
            },
          });
        },
        null,
        0.35,
      );

      const overlayItems = [
        { el: iconRef.current, y: 950, rotation: -18, at: 0.35 },
        { el: labelRef.current, y: -220, rotation: -12, at: 0.38 },
        { el: symbolRef.current, y: 240, rotation: -18, at: 0.4 },
      ].filter((item) => Boolean(item.el));

      for (const { el, y, rotation, at } of overlayItems) {
        tl.fromTo(
          el,
          { y, scale: 0.25, rotation, transformOrigin: "center center" },
          { y: 0, scale: 1, rotation: 0, duration: 0.85, ease: "power3.out" },
          at,
        );
      }

      if (feedback.isLastRound) {
        return;
      }

      tl.call(() => onPrepareRight(feedback.id), null, "+=3.6");

      tl.to(
        overlayItems.map((item) => item.el),
        {
          y: 0,
          scale: 0,
          opacity: 0,
          rotation: 18,
          duration: 1,
          ease: "power4.in",
        },
      );

      tl.set(bgRef.current, { clipPath: "circle(80% at 50% 50%)" }, "<0.05");

      tl.to(
        bgRef.current,
        {
          clipPath: "circle(0% at 50% 50%)",
          duration: 1,
          ease: "power4.in",
        },
        "<",
      );
    },
    {
      scope: containerRef,
      dependencies: [
        feedback.id,
        feedback.isLastRound,
        onCommitSelected,
        onPrepareRight,
        onComplete,
      ],
      revertOnUpdate: true,
    },
  );

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 z-10 overflow-hidden pointer-events-none"
    >
      <div
        ref={bgRef}
        className={`absolute inset-0 ${bgClass}`}
        style={{ clipPath: "circle(0% at 50% 100%)" }}
      />
      {slotWordSvg && (
        <div
          className="absolute inset-x-0 flex justify-center"
          style={
            slotWordSvg.topPx != null
              ? { top: `${slotWordSvg.topPx}px` }
              : COLUMN_SYMBOL_TOP_STYLE
          }
        >
          <img
            ref={labelRef}
            src={slotWordSvg.src}
            alt={slotWordSvg.alt}
            width={slotWordSvg.width}
            height={slotWordSvg.height}
            draggable={false}
            style={{
              width: `${Math.round(slotWordSvg.width * SLOT_WORD_SVG_SCALE)}px`,
            }}
            className="h-auto max-w-[88%] object-contain block select-none"
          />
        </div>
      )}
      <div className="absolute inset-0 flex items-center justify-center">
        <div ref={iconRef} className="w-[540px]">
          <div ref={hoverRef} className="w-full">
            {ChosenIcon && <ChosenIcon />}
          </div>
        </div>
      </div>
      <div
        className="absolute inset-x-0 flex justify-center"
        style={COLUMN_SYMBOL_BOTTOM_STYLE}
      >
        <div ref={symbolRef} className="w-12">
          <SymbolIcon
            className="w-full h-auto block"
            strokeColor="var(--color-bg)"
          />
        </div>
      </div>
    </div>
  );
};

const LeftBookSpread = memo(({ sharedStyle, isFadingOut }) => {
  const pageNumber = useStoryStore((state) => state.pageNumber);
  const isWhoFilled = useStoryStore(
    (state) => state.rowStates[0] === "filled-in",
  );
  const isWhereFilled = useStoryStore(
    (state) => state.rowStates[1] === "filled-in",
  );
  const whoOptionIndex = useStoryStore(
    (state) => state.selectedOptions[0] ?? 0,
  );
  const whereOptionIndex = useStoryStore(
    (state) => state.selectedOptions[1] ?? 0,
  );
  const storyTitle = getStoryTitle(
    isWhoFilled,
    whoOptionIndex,
    isWhereFilled,
    whereOptionIndex,
  );

  return (
    <article
      style={sharedStyle}
      className={`left-page-container ${isFadingOut ? "book-spread-fade-out" : "book-spread-fade-in"}`}
    >
      <header className="annotation-wrapper">
        <LineDivider strokeColor={"stroke-gray"} />
        <h1 className="book-annotation capitalize">{storyTitle}</h1>
        <LineDivider strokeColor={"stroke-gray"} />
      </header>
      <article className="w-full min-w-0 h-3/4 flex flex-col gap-6">
        {storyData.map(({ type, shape, chosenIconSize, options }, index) => (
          <PageRow
            key={type}
            index={index}
            options={options}
            type={type}
            shape={shape}
            iconSize={chosenIconSize}
          />
        ))}
      </article>
      <footer className="annotation-wrapper">
        <h2 className="book-annotation">Een Boek voor iedereen</h2>
        <LineDivider strokeColor={"stroke-gray"} />
        <h2 className="book-annotation">{pageNumber}</h2>
      </footer>
    </article>
  );
});

const RightBookSpread = memo(({ sharedStyle, isFadingOut }) => {
  const voteFeedback = useStoryStore((state) => state.voteFeedback);
  const commitSelectedOption = useStoryStore(
    (state) => state.commitSelectedOption,
  );
  const prepareNextRightRound = useStoryStore(
    (state) => state.prepareNextRightRound,
  );
  const completeVoteTransition = useStoryStore(
    (state) => state.completeVoteTransition,
  );
  const rightRowIndex = useStoryStore((state) => state.rightRowIndex);
  const hasRightRow = rightRowIndex >= 0 && rightRowIndex < storyData.length;
  const activeShape = hasRightRow ? storyData[rightRowIndex]?.shape : null;
  const progressShapeClass = SHAPE_PROGRESS_TOP_CLASS[activeShape] ?? "";
  const columnOptionIndices = useStoryStore(
    (state) => state.columnOptionIndices,
  );
  const votes = useStoryStore((state) => state.votes);

  if (!hasRightRow && !voteFeedback) {
    return null;
  }

  return (
    <div
      className={`flex justify-between gap-4 relative overflow-hidden ${isFadingOut ? "book-spread-fade-out" : "book-spread-fade-in"}`}
      style={sharedStyle}
    >
      {hasRightRow &&
        VOTE_COLUMNS.map(
          ({
            key,
            strokeClass,
            bgClass,
            textClass,
            borderClass,
            symbolColor,
            SymbolIcon,
            label,
          }) => {
            const voteShare = Math.min(100, Math.max(0, votes[key] ?? 0));
            const heightPercent =
              MIN_VISIBLE_BAR_PERCENT +
              (voteShare / 100) * (100 - MIN_VISIBLE_BAR_PERCENT);
            const activeOption =
              hasRightRow && storyData[rightRowIndex]?.options
                ? storyData[rightRowIndex].options[columnOptionIndices[key]]
                : null;
            const ColumnIcon = activeOption?.progressIcon;
            const iconLabel = activeOption?.label;

            return (
              <div
                key={key}
                aria-label={label}
                className={`vote-column ${strokeClass} p-2`}
              >
                <div className="z-2 relative w-full flex flex-col items-center">
                  {ColumnIcon && <ColumnIcon />}
                  {iconLabel && (
                    <div className="flex w-4/5 items-center justify-center">
                      <p
                        className={`text-xs w-full text-center rounded-xl font-black uppercase px-3 py-2 border-5 -mt-2 ${textClass} bg-bg ${borderClass}`}
                      >
                        {iconLabel}
                      </p>
                    </div>
                  )}
                </div>
                <div className="vote-progress-track">
                  <div
                    className="absolute inset-x-0 flex justify-center pointer-events-none"
                    style={COLUMN_SYMBOL_BOTTOM_STYLE}
                  >
                    <SymbolIcon
                      className="w-12 h-auto block"
                      strokeColor={symbolColor}
                    />
                  </div>
                  <div
                    className={`vote-progress ${progressShapeClass}`}
                    style={{ height: `${heightPercent}%` }}
                  >
                    <div className={`vote-progress-body ${bgClass}`}>
                      <div
                        className="absolute top-0 inset-x-0 pointer-events-none"
                        style={{ height: `${BOOK_SPREAD_HEIGHT_PX}px` }}
                      >
                        <div
                          className="absolute inset-x-0 flex justify-center"
                          style={COLUMN_SYMBOL_BOTTOM_STYLE}
                        >
                          <SymbolIcon
                            className="w-12 h-auto block"
                            strokeColor="var(--color-bg)"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          },
        )}
      {voteFeedback && (
        <VoteChoiceFeedback
          key={voteFeedback.id}
          feedback={voteFeedback}
          onCommitSelected={commitSelectedOption}
          onPrepareRight={prepareNextRightRound}
          onComplete={completeVoteTransition}
        />
      )}
    </div>
  );
});

export const BookSpreadHtml = ({ side, opacity = 1, isFadingOut = false }) => {
  const sharedStyle = useMemo(
    () => ({
      width: `${BOOK_SPREAD_WIDTH_PX}px`,
      height: `${BOOK_SPREAD_HEIGHT_PX}px`,
      opacity,
      pointerEvents: "none",
      // Pure white acts as the multiplicative identity under mix-blend-multiply,
      // letting lit paper color & grain show through bg-bg / fill-bg cutouts identically.
      "--color-bg": "#ffffff",
    }),
    [opacity],
  );

  if (side === "left") {
    return (
      <LeftBookSpread sharedStyle={sharedStyle} isFadingOut={isFadingOut} />
    );
  }

  return (
    <RightBookSpread sharedStyle={sharedStyle} isFadingOut={isFadingOut} />
  );
};

const FLASH_COLOR_CLASSES = {
  red: {
    fill: "fill-red",
    stroke: "stroke-red",
    text: "!text-red",
    slotBorder: "slot-border-red",
  },
  blue: {
    fill: "fill-blue",
    stroke: "stroke-blue",
    text: "!text-blue",
    slotBorder: "slot-border-blue",
  },
  green: {
    fill: "fill-green",
    stroke: "stroke-green",
    text: "!text-green",
    slotBorder: "slot-border-green",
  },
};

const OPTION_COLOR_KEY_BY_VAR = {
  "var(--color-red)": "red",
  "var(--color-blue)": "blue",
  "var(--color-green)": "green",
};

if (typeof Image !== "undefined") {
  const preloadUrls = [
    ...["red", "blue", "green"].map((key) => `/svg/slot-border-${key}.svg`),
    ...Object.values(SLOT_WORD_SVG_BY_TYPE).map((item) => item.src),
  ];
  for (const src of preloadUrls) {
    const img = new Image();
    img.src = src;
  }
}

const PageRow = ({ index, options, iconSize, type, shape }) => {
  const status = useStoryStore(
    (state) => state.rowStates[index] ?? "incomplete",
  );
  const isAfterActive = useStoryStore(
    (state) => index > 0 && state.rowStates[index - 1] === "active",
  );
  const selectedIndex = useStoryStore(
    (state) => state.selectedOptions[index] ?? 0,
  );
  const voteFeedback = useStoryStore((state) => state.voteFeedback);
  const slotRef = useRef(null);

  const isLatestAddition = Boolean(
    voteFeedback && voteFeedback.rowIndex === index && status === "filled-in",
  );

  useGSAP(
    () => {
      if (status !== "filled-in" || !slotRef.current) {
        return;
      }
      gsap.fromTo(
        slotRef.current,
        { scale: 0, opacity: 0 },
        {
          scale: 1,
          opacity: 1,
          duration: 1.2,
          ease: "elastic.out(1, 0.65)",
          transformOrigin: "left center",
        },
      );
    },
    {
      scope: slotRef,
      dependencies: [status],
    },
  );

  const {
    icon: Icon,
    color,
    slotText,
    text,
  } = options[selectedIndex] ?? options[0];

  if (status === "active") {
    return (
      <ActiveSlot
        text={text}
        type={type}
        shape={shape}
        defaultColor={color}
        animateIn={index > 0}
      />
    );
  }

  const isIncomplete = status === "incomplete";
  if (isIncomplete && isAfterActive) {
    return (
      <div className="w-full min-w-0 pt-9">
        <LineDivider strokeColor={"stroke-gray-dark"} />
      </div>
    );
  }
  const rowColorKey = OPTION_COLOR_KEY_BY_VAR[color] ?? "red";
  const flashPalette =
    FLASH_COLOR_CLASSES[
      isLatestAddition && voteFeedback?.colorKey
        ? voteFeedback.colorKey
        : rowColorKey
    ] ?? FLASH_COLOR_CLASSES.red;
  const innerColorClass = isLatestAddition
    ? flashPalette.fill
    : "fill-gray-dark";
  const strokeColorClass = isLatestAddition
    ? flashPalette.stroke
    : "stroke-gray-dark";
  const textColorClass = isLatestAddition ? flashPalette.text : "";
  const slotBorderClass = flashPalette.slotBorder;

  return (
    <div className="flex flex-col gap-y-6 w-full min-w-0">
      <div
        aria-hidden={isIncomplete || undefined}
        className={`flex gap-3 items-center flex-wrap ${isIncomplete ? "invisible" : ""}`}
      >
        {text && (
          <p
            className={`filled-row-p shrink-0 transition-colors duration-700 ease-in-out ${textColorClass}`}
          >
            {text}
          </p>
        )}
        <div ref={slotRef} className="min-w-0 max-w-full">
          <Slot
            icon={
              Icon && (
                <Icon
                  fillColor={"fill-bg"}
                  innerColor={innerColorClass}
                  strokeColor={strokeColorClass}
                />
              )
            }
            type={type}
            slotText={slotText}
            iconSize={iconSize}
            textColorClass={textColorClass}
            slotBorderClass={slotBorderClass}
            isHighlighted={isLatestAddition}
          />
        </div>
      </div>
      <LineDivider strokeColor={"stroke-gray-dark"} />
    </div>
  );
};

const Slot = ({
  icon,
  slotText,
  iconSize,
  type,
  textColorClass = "",
  slotBorderClass = "",
  isHighlighted = false,
}) => {
  return (
    <div className="flex gap-2 items-center min-w-0 max-w-full">
      <div
        className={`${iconSize} aspect-square shrink-0 ${type === "ending" ? "flex items-center" : ""} relative z-1 filled-row-icon`}
      >
        {icon}
      </div>
      <div className="inline-block -ml-12 pl-6.5 relative z-0 min-w-0 max-w-full border-solid border-y-[6px] border-x-[20px] border-transparent">
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute -inset-y-[6px] -inset-x-[20px] slot-border transition-opacity duration-700 ease-in-out ${
            isHighlighted ? "opacity-0" : "opacity-100"
          }`}
        />
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute -inset-y-[6px] -inset-x-[20px] slot-border ${slotBorderClass} transition-opacity duration-700 ease-in-out ${
            isHighlighted ? "opacity-100" : "opacity-0"
          }`}
        />
        <p
          className={`filled-row-p relative transition-colors duration-700 ease-in-out ${textColorClass}`}
        >
          {slotText}
        </p>
      </div>
    </div>
  );
};

const renderSvgShape = (
  { tag: SvgElement, props: shapeProps },
  additionalProps = {},
) => <SvgElement {...shapeProps} {...additionalProps} />;

const ActiveSlot = ({
  text,
  type,
  shape = "square",
  defaultColor = "var(--color-red)",
  animateIn = false,
}) => {
  const containerRef = useRef(null);
  const textRef = useRef(null);
  const timerRef = useRef(null);
  const bannerRef = useRef(null);
  const bannerClipId = useId();
  const badgeClipId = useId();
  const badgeShape =
    badgeShapes.find((item) => item.shape === shape) ?? badgeShapes[0];

  const countdown = useStoryStore((state) => state.countdown);
  const hoveredColor = useStoryStore((state) => state.hoveredColor);
  const color = hoveredColor ?? defaultColor;

  useGSAP(
    () => {
      if (!animateIn || !timerRef.current || !bannerRef.current) {
        return;
      }
      const tl = gsap.timeline();
      if (textRef.current) {
        tl.fromTo(
          textRef.current,
          { scale: 0, opacity: 0, transformOrigin: "left center" },
          {
            scale: 1,
            opacity: 1,
            duration: 0.9,
            ease: "elastic.out(1, 0.72)",
            transformOrigin: "left center",
          },
          0,
        );
      }
      tl.fromTo(
        timerRef.current,
        { scale: 0, opacity: 0, transformOrigin: "left center" },
        {
          scale: 1,
          opacity: 1,
          duration: 0.95,
          ease: "elastic.out(1, 0.72)",
          transformOrigin: "left center",
        },
        0.25,
      );
      tl.fromTo(
        bannerRef.current,
        { scaleX: 0, opacity: 0, transformOrigin: "left center" },
        {
          scaleX: 1,
          opacity: 1,
          duration: 1.0,
          ease: "elastic.out(1, 0.72)",
          transformOrigin: "left center",
        },
        0.3,
      );
    },
    { scope: containerRef, dependencies: [animateIn] },
  );

  return (
    <div ref={containerRef} className="flex flex-col gap-5">
      <svg width="0" height="0" aria-hidden="true" className="absolute">
        <defs>
          <clipPath id={bannerClipId} clipPathUnits="objectBoundingBox">
            <path d="M 0.00343 0.83026 C 0.00308 0.74795 0.00335 0.66565 0.00425 0.58335 C 0.00516 0.50104 0.00519 0.41874 0.00436 0.33643 C 0.00353 0.25413 0.00490 0.18180 0.00847 0.11945 C 0.01203 0.05711 0.01929 0.02844 0.03024 0.03344 C 0.04119 0.03845 0.05213 0.04106 0.06308 0.04128 C 0.07403 0.04151 0.08497 0.03931 0.09592 0.03468 C 0.10687 0.03006 0.11781 0.02866 0.12876 0.03047 C 0.13971 0.03229 0.15066 0.03700 0.16160 0.04462 C 0.17255 0.05224 0.18350 0.05076 0.19444 0.04018 C 0.20539 0.02960 0.21634 0.02601 0.22728 0.02942 C 0.23823 0.03283 0.24918 0.03243 0.26012 0.02822 C 0.27107 0.02401 0.28202 0.02583 0.29297 0.03369 C 0.30391 0.04155 0.31486 0.04442 0.32581 0.04231 C 0.33675 0.04020 0.34770 0.03810 0.35865 0.03603 C 0.36959 0.03395 0.38054 0.03092 0.39149 0.02692 C 0.40244 0.02292 0.41338 0.02661 0.42433 0.03800 C 0.43528 0.04939 0.44622 0.04943 0.45717 0.03813 C 0.46812 0.02683 0.47906 0.02421 0.49001 0.03028 C 0.50096 0.03635 0.51190 0.03764 0.52285 0.03417 C 0.53380 0.03069 0.54474 0.03356 0.55569 0.04278 C 0.56664 0.05199 0.57758 0.05063 0.58853 0.03868 C 0.59948 0.02673 0.61043 0.02244 0.62137 0.02580 C 0.63232 0.02916 0.64327 0.03153 0.65421 0.03292 C 0.66516 0.03430 0.67611 0.03446 0.68705 0.03339 C 0.69800 0.03232 0.70895 0.03578 0.71989 0.04378 C 0.73084 0.05178 0.74179 0.05284 0.75274 0.04696 C 0.76368 0.04107 0.77463 0.03788 0.78558 0.03739 C 0.79652 0.03690 0.80747 0.04030 0.81842 0.04759 C 0.82936 0.05488 0.84031 0.05368 0.85126 0.04401 C 0.86221 0.03433 0.87315 0.03107 0.88410 0.03422 C 0.89505 0.03738 0.90599 0.04079 0.91694 0.04447 C 0.92789 0.04814 0.93883 0.04738 0.94978 0.04217 C 0.96073 0.03697 0.97167 0.03415 0.98262 0.03372 C 0.99357 0.03328 0.99446 0.05245 0.98531 0.09123 C 0.97615 0.13000 0.96732 0.17592 0.95881 0.22899 C 0.95030 0.28205 0.94101 0.32564 0.93095 0.35976 C 0.92089 0.39388 0.91543 0.43570 0.91457 0.48521 C 0.91371 0.53473 0.91838 0.57520 0.92858 0.60664 C 0.93878 0.63807 0.94866 0.67390 0.95821 0.71411 C 0.96776 0.75433 0.97701 0.79856 0.98597 0.84679 C 0.99493 0.89503 0.99778 0.92498 0.99453 0.93664 C 0.99128 0.94830 0.98418 0.95430 0.97323 0.95464 C 0.96228 0.95499 0.95134 0.95428 0.94039 0.95253 C 0.92944 0.95077 0.91850 0.94922 0.90755 0.94787 C 0.89660 0.94652 0.88566 0.94476 0.87471 0.94259 C 0.86376 0.94041 0.85282 0.94362 0.84187 0.95220 C 0.83092 0.96079 0.81998 0.96350 0.80903 0.96034 C 0.79808 0.95719 0.78713 0.95821 0.77619 0.96342 C 0.76524 0.96863 0.75429 0.96754 0.74335 0.96015 C 0.73240 0.95276 0.72145 0.94998 0.71051 0.95181 C 0.69956 0.95365 0.68861 0.95462 0.67767 0.95474 C 0.66672 0.95486 0.65577 0.95650 0.64482 0.95967 C 0.63388 0.96283 0.62293 0.96378 0.61198 0.96253 C 0.60104 0.96127 0.59009 0.95998 0.57914 0.95865 C 0.56820 0.95732 0.55725 0.95628 0.54630 0.95552 C 0.53535 0.95475 0.52441 0.95549 0.51346 0.95772 C 0.50251 0.95996 0.49157 0.96213 0.48062 0.96424 C 0.46967 0.96634 0.45873 0.96718 0.44778 0.96675 C 0.43683 0.96632 0.42589 0.96551 0.41494 0.96432 C 0.40399 0.96312 0.39305 0.95882 0.38210 0.95140 C 0.37115 0.94398 0.36021 0.94105 0.34926 0.94260 C 0.33831 0.94416 0.32736 0.94826 0.31642 0.95491 C 0.30547 0.96156 0.29452 0.96493 0.28358 0.96504 C 0.27263 0.96515 0.26168 0.96292 0.25074 0.95836 C 0.23979 0.95380 0.22884 0.95054 0.21789 0.94860 C 0.20695 0.94665 0.19600 0.94512 0.18505 0.94402 C 0.17411 0.94291 0.16316 0.94175 0.15221 0.94055 C 0.14127 0.93935 0.13032 0.93987 0.11937 0.94211 C 0.10843 0.94436 0.09748 0.94505 0.08653 0.94420 C 0.07559 0.94334 0.06464 0.94152 0.05369 0.93874 C 0.04274 0.93595 0.03180 0.93834 0.02085 0.94590 C 0.00990 0.95347 0.00435 0.95666 0.00420 0.95548 C 0.00404 0.95430 0.00379 0.91256 0.00343 0.83026 Z" />
          </clipPath>
          <clipPath id={badgeClipId} clipPathUnits="objectBoundingBox">
            {renderSvgShape(badgeShape.clip)}
          </clipPath>
        </defs>
      </svg>
      {(type === "where" || text) && (
        <p ref={textRef} className="active-row-p">
          {type === "where" ? "..." : `${text}...`}
        </p>
      )}
      <div className="flex items-center">
        <div
          ref={timerRef}
          className={`shrink-0 ${badgeShape.width} ${badgeShape.aspectClass} bg-bg relative flex items-center justify-center z-1`}
          style={{ clipPath: `url(#${badgeClipId})` }}
        >
          <svg
            viewBox={badgeShape.viewBox}
            fill="none"
            aria-hidden="true"
            className="absolute inset-0 w-full h-full pointer-events-none"
          >
            {renderSvgShape(badgeShape.stroke, {
              stroke: color,
              strokeWidth: "6",
              vectorEffect: "non-scaling-stroke",
            })}
          </svg>
          <p className="text-lg font-bold relative z-1" style={{ color }}>
            {countdown}
          </p>
        </div>
        <div
          ref={bannerRef}
          className="w-full -ml-12 flex items-center justify-center relative z-0"
          style={{
            backgroundColor: color,
            clipPath: `url(#${bannerClipId})`,
          }}
        >
          <p className="text-bg text-lg">...</p>
        </div>
      </div>
    </div>
  );
};
