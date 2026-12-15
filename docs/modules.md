# Modules

Everything in `src/core` is pure: no DOM, no MediaPipe, no clock of its own. Each reducer takes its state, this step's input and a time delta, and returns a new state and its events. Time reaches the core only as deltas from the clocks, so the same input always gives the same output, and every module is tested with fast-check properties as well as examples.

All numbers come from `TUNING` (`src/core/tuning.ts`). Pass a copy to change them, and check it with `validateTuning`.

The demo page (`demo/main.ts`) wires the input sources, the clocks, the pointer filter, the mapping, dwell, tracking, calibration with its aura, and placement in one step per animation frame, in the order its header comment gives. Head view is in the kit and tested but not yet in the demo.

## Input (`src/input`)

| Module | What it does | Main exports |
|---|---|---|
| `poseSource.ts` | The one interface every source implements: `start()`, `latest()`, `dispose()`. `start()` resolves with exactly one of `ready`, `denied`, `no-camera`, `model-failed`. | `PoseSource`, `StartOutcome` |
| `cameraSource.ts` | MediaPipe Pose Landmarker (lite) on the user-facing camera. One time budget for video, `play()` and model; at most `maxInferenceHz` inferences, never overlapping, never queued; frames with no new picture skipped; an ended track releases everything and publishes one all-invalid frame. Each wrist is averaged with its valid pinky and index knuckles, which is steadier than the wrist alone. The default landmarker tries the GPU delegate first and falls back to CPU. | `createCameraSource` |
| `staleFrame.ts` | The stale-frame guard: after `staleFrameMs` without a result, one new frame with every landmark invalid, so a stalled model never leaves a frozen "valid" pose. | used by the camera source |
| `pointerSource.ts` | Mouse, pen or first touch drives the right wrist, through the inverse of the mapping, with a fixed synthetic head and shoulders. One new frame per animation frame. | `createPointerSource` |
| `traceSource.ts` | Replays a recorded array of frames on its own timestamps, for tests and replays. | `createTraceSource`, `validateTrace` |
| `poseLandmarker.ts` | The only module that imports MediaPipe; loaded with a dynamic `import()` when the camera starts. CPU or GPU delegate. | `createPoseLandmarker` |

## Pointer

| Module | What it does | Main exports |
|---|---|---|
| `frame.ts` | The frame every source emits: five landmarks (both wrists, nose, both shoulders) in camera space, each valid or not, and the frame's aspect. | `PoseFrame`, `isLandmarkValid` |
| `clocks.ts` | The presence delta (clamped to `maxClockStepMs`, 0 while paused or hidden) and the session delta (also 0 during a tracking hold). Every reducer steps on these. | `presenceDelta`, `sessionDelta`, `stepClocks` |
| `pointerFilter.ts` + `oneEuro.ts` | One One Euro filter per axis of each wrist: smooths jitter at rest and stays responsive when the hand moves fast. A gap in tracking drops the filter, so nothing from before the gap leaks after it. | `createPointerFilter`, `stepPointerFilter`, `resetPointerFilter` |
| `mapping.ts` | Camera space to screen space and back, in closed form: mirror once, cover the play area like `object-fit: cover`, then a reach gain about a centre. | `makeMapping` |

## Calibration and reach

| Module | What it does | Main exports |
|---|---|---|
| `comfortGrid.ts` | For each wrist, a 16 × 12 grid over camera space counting where the hand has been. A cell with `cellValidSamples` samples is part of the player's reach. | `createGrid`, `addSample`, `isCellValid`, `markAllValid` |
| `calibration.ts` | The painting phase: the player moves each hand around for 12–30 s to fill the grids. It ends early once the demand is met and the grid stops growing, then holds still with face and shoulders in view to record the neutral head. Hand hint, retry, "skip head view" and, in mouse mode, "use the whole screen". | `createCalibration`, `stepCalibration`, `retryCalibration`, `skipHeadView`, `chooseWholeScreen` |
| `reachGain.ts` | From the grids, the comfort centre and a reach gain (1.0–1.6), so a player with a small reach still covers the play area. | `computeComfortTransform` |
| `placement.ts` | Which target slots a wrist can reach (every point of the target's disc inside the frame and inside that wrist's valid cells), and a placement of N targets that fits: simultaneous, sequential, or none. | `isSlotUsable`, `placeTargets` |
| `aura.ts` | How brightly the calibration screen glows at a point: 0 outside the valid region, brighter where more neighbouring cells are valid. | `auraIntensity` |

## Selection, tracking, head

| Module | What it does | Main exports |
|---|---|---|
| `dwell.ts` | Dwell selection: hold a wrist on a target for `dwellMs`. Short slips outside (`outsideWindowMs`) or lost tracking (`invalidWindowMs`) are forgiven; each activation selects once; a pointer that stays after a selection is latched until it leaves. | `createDwell`, `stepDwell`, `dwellView` |
| `tracking.ts` | The tracking lifecycle: lost for `trackingHoldAfterMs` starts a hold (game time stops, targets stay), lost for `trackingOverlayAfterMs` shows "step back into view", back for `trackingResumeMs` ends the hold. Also the one-wrist hint when only one of two active hands is seen. | `createTracking`, `stepTracking` |
| `headView.ts` | A head-view signal in −1..1 on two axes, from the nose's offset to the neutral head recorded in calibration, scaled by shoulder width, with a dead zone, a clamp and smoothing. Eases back to centre when the head is lost. Meant for parallax or a gently moving camera; it never moves pointers or targets. | `createHeadView`, `stepHeadView` |

## Not included

The Marrow game also has a help policy (adapting target size and count after repeated difficulty) and a settings store. They are game-specific and stay in the game.
