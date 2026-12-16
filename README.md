# Een Boek Van Iedereen

An interactive 3D exhibition installation built for **Boektopia** (Group 15, Devine — Howest Kortrijk).

---

## What It Is

_Een Boek Van Iedereen_ is the digital opening act of a collaborative storytelling installation designed for floor projection at a book fair.

When a session begins, the camera frames a floating cloud island beneath a custom procedural sky while the **Een Boek Voor Iedereen.** title animates in at the bottom-left corner. After the opening hold, the camera swoops down to the tabletop while the furniture and closed storybook pop into place and the book opens to reveal the story engine.

Visitors vote together through **five consecutive rounds** (`who`, `where`, `what happened`, `with what`, and `ending`) by stepping onto three colored and shape-marked floor zones (**Red Square**, **Blue Triangle**, and **Green Circle**) tracked in real time by an overhead webcam. Once all five rounds are completed, the winning character triggers a matching animated ending across the open pages, followed by an interactive booklet and etched CTA reveal on the tabletop before the entire 3D scene smoothly rewinds and drops the book back onto the table for the next group.

---

## Getting Started

### Prerequisites

- **Node.js** and **npm**
- A modern desktop browser with WebGL support
- A **webcam** (optional—only needed for live camera voting; you can also test everything manually with the built-in controls)

### Install & Launch

```bash
npm install
npm run dev
```

Open the local URL printed in your terminal (typically `http://localhost:5173`).

### Other Useful Commands

- `npm run build` — creates an optimized production bundle
- `npm run preview` — serves the production build locally for testing
- `npm run lint` — checks code style with ESLint

---

## How the Exhibition Loop Works

1. **Opening & Camera Descent:** Launches directly in fullscreen mode (or enters fullscreen on first click/key press; press **`F`** anytime to toggle). The scene holds on the elevated wide view while the title letters animate in, then glides down onto the open storybook.
2. **Shape- & Color-Coded Crowd Voting (5 Rounds):**
   - **With a webcam (desk test or floor setup):** Press **`C`** to open camera calibration, align the Red, Blue, and Green zones over your floor mats or desk setup, capture an empty baseline snapshot, and turn on **Crowd Tracking**. Whenever someone enters a zone, a 10-second countdown starts with a synchronized ticking clock (`clock.mp3`) that adapts cleanly to any timer duration.
   - **Accessible column indicators:** Each voting column displays its matching outline symbol (**Square** for Red, **Triangle** for Blue, **Circle** for Green) near the bottom edge, revealing a cream cutout as the progress bar descends over it.
   - **Vote transition overlay:** When the timer finishes, celebratory chimes (`magic-bells-up-short.mp3`) play, the winning color expands over the right page with the active sentence starter graphic (`Er was eens`, `...`, `Op een dag,`, `Gelukkig, was er`, `En toen kwam jij,`), the chosen option illustration, and the column's shape symbol. Meanwhile, the matching story slot on the left page briefly flashes the winning color before settling to gray and incrementing the page counter.
   - **Quick testing without a camera:** Open **Book Controls** → **Voting** and click **Vote Random (Next)** to step through rounds manually, or **Skip to End** to preview the ending sequence immediately.
3. **Character-Matched Ending Video:** Depending on the character chosen in Round 1 (`een draak`, `een robot`, `een ridder`, `een heks`, `een piraat`, or `een konijn`), the corresponding animated MP4 plays across both open pages while tinting the table to that character's color.
4. **Booklet & Tabletop CTA Loop:** Partway through ending playback, the scene darkens slightly to a purple table palette as a closed passport-size booklet slides across the tabletop, wiping a table CTA graphic into view. The booklet springs open to reveal its interior spread (while the camera pulls back slightly to frame it), folds shut again, and lifts upward cleanly as the main book drops back onto the table for the next cycle.

---

## Controls & Shortcuts

- **`C`** — Toggle the full-screen **Crowd Camera Calibration** overlay
- **`F`** — Toggle browser **Fullscreen** mode
- **`H`** — Toggle the **Book Controls** panel (hidden by default)

The app includes two control panels: the **Book Controls** drawer in the top-right corner for tuning the 3D scene and testing story flow, and the **Crowd Camera Calibration** overlay for setting up webcam voting.

### 1. Book Controls Panel

- **Book:** Scrub the book manually between closed and open, adjust **Cover Color**, or click **Replay Anim** to restart from the beginning.
- **Camera:** Toggle **Orbit Controls** on or off (off by default for locked projection view) and **Copy Camera Pose** to copy `{ position, target, fov }` JSON to the clipboard.
- **Sketch Outline:** Toggle hand-drawn ink outlines on the book, booklet, clouds, and furniture, and adjust **Thickness**, **Sketchiness**, and **Ink Color**.
- **Lighting:** Tune the **Background** color along with **Area Light 1**, **Area Light 2**, and **Center Spot** intensities.
- **Object Colors:** Customize **Purple Furniture** (including the table base color), **Green Chair**, **Blue Chair**, **Yellow Chair**, **Red Props**, **Rug** color, and **Rug Width**.
- **Radial Blur:** Enable or disable the outer vignette blur and adjust **Max Blur (px)**, **Clear Center %**, and **Outer Edge %**.
- **Sky:** Adjust procedural atmosphere and cloud parameters (**Turbidity**, **Rayleigh**, **Mie Coeff**, **Mie Dir G**, **Sun Elevation**, **Sun Azimuth**, **Cloud Coverage**, **Cloud Density**, **Cloud Elevation**, **Sun Disc**, **Tint Color**, and **Tint Strength**).
- **Voting:** Run **Vote Random (Next)**, **Skip to End**, or **Reset Story**; toggle the small **Camera Preview** HUD; open **Camera Calibration (C)**; grab a **Capture Empty Floor** snapshot; or switch **Crowd Tracking** on and off.

### 2. Camera Calibration Overlay (`C`)

- **Polygon Zones:** Drag the four corner handles of the **Red**, **Blue**, and **Green** outlines onto your physical floor mats or miniature desk cardboard layout, or use **Reset Quads** to start fresh.
- **Camera Source & Orientation:** Pick a specific connected webcam and flip the feed horizontally or vertically to match your projector or overhead rig orientation.
- **Empty Baseline & Tracking:** Clear everything out of the zones and use **Capture Now** or **Capture in 3s** so the tracker learns what the empty background looks like, pause/resume tracking, or clear the stored baseline.
- **Presets & Weighting:** Switch between **Desk Cardboard** and **Floor Mats**, and choose whether zones weigh votes by total **Crowd Area** or distinct **Object Count**.
- **Detection Tuning Sliders:** Fine-tune contrast sensitivity, brightness vs. color weighting, shadow resistance, daylight auto-adaptation when zones are empty, minimum object size, trigger thresholds, and live vote bar smoothing.
