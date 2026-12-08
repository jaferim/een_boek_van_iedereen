# Een Boek Van Iedereen

An interactive 3D exhibition installation built for **Boektopia** (Group 15, Devine — Howest Kortrijk).

> Looking for the weekly development process and design decisions? Check out [blog.md](./blog.md).

---

## What It Is

_Een Boek Van Iedereen_ is the digital opening act of a collaborative storytelling installation designed for floor projection at a book fair.

When a session begins, an illustrated emblem lingers overhead before the camera dives down into a paper-cutout 3D room—the floor carpet, armchairs, plants, and table pop into place while a closed storybook drops onto the table and opens to reveal the story engine.

Together, visitors vote through **five consecutive rounds** (`who`, `where`, `what happened`, `with what`, and `ending`) by stepping into three colored floor zones (**Red**, **Blue**, and **Green**) tracked in real time by an overhead webcam. Once a full story is locked in, the winning sentence lingers briefly, transitions into a full-spread character animation across both pages, and then smoothly rewinds the entire 3D scene back to the start so the next group can play without interruption.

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

## How to Use the App

1. **Watch the opening transition:** After loading, the title centerpiece lingers for a few seconds, rotates slightly as the camera descends, and reveals the furnished room and dropping storybook.
2. **Vote through the five story rounds:**
   - **With a webcam (desk test or floor setup):** Press **`C`** to open camera calibration, align the Red, Blue, and Green zones over your desk cardboard or floor mats, capture an empty baseline snapshot, close calibration, and make sure **Crowd Tracking** is turned on. Whenever someone enters a zone, a 10-second countdown starts; the leading zone when the timer hits zero fills in that line of the story.
   - **Quick testing without a camera:** Open the **Book Controls** panel in the top-right corner, expand **Voting**, and click **Vote Random (Next)** to advance row by row.
3. **Automatic ending & reset loop:** After the fifth round completes, the finished line stays visible briefly, fades into the character's animated ending video spanning both open pages, and automatically reverses the camera and scene back to the beginning for the next group.

---

## Controls Overview

The app includes two control interfaces: a floating **Book Controls** panel in the top-right corner for tuning the 3D scene and testing story flow, and a full-screen **Crowd Camera Calibration** overlay (toggled with **`C`**) for setting up webcam voting.

### 1. Book Controls Panel

- **Book:** Scrub the book manually between closed and open, change the cover tint, or press **Replay Anim** to restart the opening sequence from the top.
- **Camera:** Toggle **Orbit Controls** on or off (off by default so the camera stays locked for projection mode; turning it on lets you freely drag, zoom, and inspect the 3D room).
- **Sketch Outline:** Toggle the hand-drawn ink outlines on the book cover and furniture, and adjust how thick, sketchy/wobbly, or dark those outlines appear.
- **Lighting:** Broadly tune the mood of the scene—adjust overall environment brightness, the surrounding background color, soft ambient light, and the main directional/fill/rim lights highlighting the book.
- **Radial Blur:** Turn the soft outer edge vignette on or off and control how strong it is and how wide the sharp clear center stays around the book.
- **Voting:** Simulate votes quickly (**Vote Random (Next)**), clear the story (**Reset Story**), show or hide the small live **Camera Preview** HUD, open **Camera Calibration (C)**, grab a quick **Capture Empty Floor** snapshot, or switch live **Crowd Tracking** on and off.

### 2. Camera Calibration Overlay (`C`)

Press **`C`** at any time to open or close the calibration window:

- **Polygon Zones:** Drag the four corner handles of the **Red**, **Blue**, and **Green** outlines onto your physical mats or miniature desk cardboard layout, or use **Reset Quads** to start fresh.
- **Camera Source & Orientation:** Pick a specific connected webcam and flip the feed horizontally or vertically so the preview matches your projector or overhead rig orientation.
- **Empty Baseline & Tracking:** Clear everything out of the zones and use **Capture Now** or **Capture in 3s** so the tracker learns what the empty background looks like. From here you can also pause/resume tracking or clear the stored baseline.
- **Presets & Weighting:** Switch quickly between **Desk Cardboard** (tuned for small objects and hands during desk testing) and **Floor Mats** (tuned for people standing at exhibition scale), and choose whether zones weigh votes by total **Crowd Area** or distinct **Object Count**.
- **Detection Tuning Sliders:** Broadly fine-tune how strict the detector is—adjusting overall contrast sensitivity, brightness vs. color weighting, shadow resistance (to ignore soft cast shadows), daylight auto-adaptation when zones are empty, minimum object size (to ignore speckle noise), trigger thresholds, and how smoothly the live vote bars respond.
