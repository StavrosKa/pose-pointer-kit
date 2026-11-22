<p align="center">
  <img src="docs/logo.svg" width="96" height="96" alt="pose-pointer-kit logo" />
</p>

<h1 align="center">pose-pointer-kit</h1>

<p align="center">
  Browser pose tracking as game input: MediaPipe camera and mouse behind one interface,
  dwell selection, stale-frame guard, privacy by CSP. Runs fully on-device.
</p>

<p align="center">
  <img src="docs/demo.gif" width="560" alt="The demo with the mouse: the right wrist holds each ring until it fills and selects it" />
</p>

> **Live demo:** [127.0.0.1:5199](http://127.0.0.1:5199) — this is the local dev server, so the link only works on your own machine after `npm run dev`. There is no public deployment while the repository is private.

## What it is

A small TypeScript kit that turns a person in front of a webcam into pointer input for a browser game, and the pieces around it that make that usable:

- **One input interface.** `PoseSource` has three members: `start()`, `latest()` and `dispose()`. The MediaPipe camera, the mouse and a recorded trace all implement it, so game code cannot tell them apart. Build and test with the mouse, play with your hands.
- **Dwell selection.** A pure reducer: hold a wrist on a target for 1.5 s to select it. Short slips outside (150 ms) or lost tracking (300 ms) are forgiven, each selection is used once, and a pointer that stays on a target after selecting it does not select it again until it leaves.
- **Stale-frame guard.** If the model stalls while the camera is still open, the last pose would stay on screen with every landmark "valid". After 500 ms without a result the camera source publishes one frame with every landmark invalid, so the pointer drops instead of freezing.
- **Privacy by CSP.** The model and WASM files are vendored and served from your own origin. The demo page carries `Content-Security-Policy: connect-src 'self'`, so no frame, pose or log request can leave the page, and the sources never store or send anything.
- **Bounded cost.** At most 20 inferences per second, one at a time, never queued, and frames with no new picture are skipped. MediaPipe is loaded with a dynamic `import()` only when the camera starts.

## What's inside

Beyond the input sources, the pure core carries the rest of the pipeline from webcam to game. Every module is a small reducer with no DOM and no clock of its own, tested with examples and fast-check properties.

| Area | Modules | In short |
|---|---|---|
| Input | camera, mouse, trace sources, stale-frame guard | One `PoseSource` interface for all of them |
| Pointer | One Euro pointer filter, clocks, mapping | Smooth wrists, safe time steps, mirrored camera-to-screen mapping |
| Calibration | comfort grid, calibration, reach gain, placement, aura | Learn where each hand reaches, then place targets only there |
| Selection | dwell | Hold to select, with forgiving windows and a latch |
| Tracking | tracking lifecycle | Pause the game when the player steps out of view, resume when they return |
| Head | head view | A smoothed −1..1 head offset for parallax, kept apart from the pointers |

The demo page uses the input, the clocks, the One Euro filter (with an on/off switch, the raw wrist drawn as a thin ring), the mapping, dwell, the tracking lifecycle ("Step back into view", session time that stops during a hold), and calibration with placement: **Calibrate** paints where your hands reach, shows it as an aura, and then puts the rings only where a hand can reach the whole ring. Head view is not in the demo yet. See **[docs/modules.md](docs/modules.md)** for what each module does and its main functions.

## Screenshots

| Mouse: dwell in progress | Mouse: four selections |
|---|---|
| ![Target A filling while the mouse-driven right wrist holds it](docs/mouse-dwell.png) | ![The selection log after selecting A, B, C and A again](docs/mouse-selections.png) |

| Calibration: painting the right half | The rings placed inside it |
|---|---|
| ![The aura growing over the cells the mouse has painted](docs/calibration.png) | ![Three rings placed in the painted right half, a faint aura behind them](docs/calibration-placed.png) |

<p align="center"><img src="docs/camera-real.png" width="702" alt="Camera mode with a real webcam: the three dwell rings over the room, and the indicators panel" /></p>

*Camera mode with a real webcam on the CPU delegate: 640×480 video at 15 fps, 15 inferences per second, about 40 ms each, and the stale guard never tripped. Nobody is in the frame yet, so the status reads "No one in view" and every landmark is off.*

## Quick start

Requires Node 22.22+ or 24.15+.

```sh
npm install
npm run dev        # demo at http://127.0.0.1:5199
```

In the demo:

1. Pick **Camera** (allow the permission prompt) or **Mouse**.
2. Pick the MediaPipe delegate, **CPU** or **GPU**. Changing it while the camera runs restarts the camera. `?delegate=gpu` in the URL picks it on load.
3. Raise a hand into one of the rings A, B, C and hold it there until the ring fills.
4. Press **Calibrate** and move your hands over everything you can reach comfortably for 12 to 30 s, then sit still with your face and shoulders in view. The rings move to where you can reach. With the mouse, **Use the whole screen** skips the painting.
5. Step out of view: after 0.3 s the game time holds, after 1 s "Step back into view" shows, and it ends once a hand is seen for 1 s.

The panel shows which landmarks are valid, camera frame rate, inference rate and time, video size, how often each wrist was tracked in the last 5 s, and how often the stale guard tripped.

Other scripts:

```sh
npm test           # 513 unit and property tests (Vitest, fast-check, jsdom)
npm run typecheck
npm run build      # static site in dist/, MediaPipe files and their licence included
npm run preview    # serves dist/ on 127.0.0.1:5199
npm run smoke      # Playwright run against a running server; add -- --shots to refresh docs/
```

The camera needs a secure context: `localhost`/`127.0.0.1` in development, HTTPS anywhere else.

## Using it in a game

```ts
import {
  TUNING,
  createCameraSource,
  createPointerSource,
  createDwell,
  stepDwell,
  makeMapping,
  type PoseSource,
} from 'pose-pointer-kit';

const stage = document.querySelector<HTMLElement>('#stage')!;
const video = document.querySelector<HTMLVideoElement>('#video')!;

// Camera or mouse: the rest of the game does not care which.
const source: PoseSource = useCamera
  ? createCameraSource({ basePath: import.meta.env.BASE_URL, video })
  : createPointerSource({
      playArea: stage,
      requestFrame: (cb) => requestAnimationFrame(cb),
      cancelFrame: (h) => cancelAnimationFrame(h),
    });

// Call start() straight from a click handler, with nothing awaited before it,
// so the browser allows the camera prompt.
button.onclick = async () => {
  const outcome = await source.start(); // 'ready' | 'denied' | 'no-camera' | 'model-failed'
};

let dwell = createDwell(TUNING);
let last = performance.now();

function frame(now: number) {
  const dt = Math.min(now - last, TUNING.maxClockStepMs);
  last = now;
  const pose = source.latest(); // newest frame or null; never a queue
  const A = stage.clientWidth / stage.clientHeight;
  const pointers = (['left', 'right'] as const).map((wrist) => {
    const lm = pose?.landmarks[wrist === 'left' ? 'leftWrist' : 'rightWrist'];
    if (!pose || !lm?.valid) return { wrist, valid: false as const };
    const map = makeMapping({ playAspect: A, frameAspect: pose.aspect, gain: 1, centre: { x: A / 2, y: 0.5 } });
    return { wrist, valid: true as const, pos: map.toScreen(lm.pos) }; // mirrored, in play-area heights
  });
  const step = stepDwell(dwell, {
    dt,
    pointers,
    hitAreas: [{ targetId: 'play', activationId: 'play-1', centre: { x: A / 2, y: 0.3 }, radius: TUNING.hitRadius }],
  });
  dwell = step.state;
  for (const event of step.events) console.log('selected', event.targetId, 'with', event.wrist);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

Copy `public/mediapipe/` into your app's public folder, so the files are served under `basePath`. `dwellView(state, targetId)` gives the owner and progress (0..1) of a target, for drawing its ring.

### Coordinates

- **Camera space:** what every `PoseFrame` carries. `x`, `y` in 0..1, origin top-left, **not** mirrored. MediaPipe "left" is the player's left.
- **Screen space:** `0..A` by `0..1`, where `A` is the play area's width over its height. `makeMapping` mirrors once, scales the camera image to cover the play area (like `object-fit: cover`), and applies an optional reach gain about a centre. `toCamera` is its exact inverse.
- A landmark is **valid** when its visibility is at least 0.5 and it lies inside the frame.

### Tuning

All numbers live in one frozen `TUNING` object: visibility threshold, dwell time and windows, hit radius range, inference cap, stale-frame time, camera resolution, model-load timeout. Pass a copy to change them, and check it with `validateTuning`:

```ts
const tuning = { ...TUNING, dwellMs: 1200 };
const problems = validateTuning(tuning); // [] when valid
createCameraSource({ basePath: '/', video, tuning });
createDwell(tuning);
```

### Testing without a camera

`createTraceSource(trace)` replays a recorded array of `PoseFrame`s on its own timestamps (`advanceTo(tMs)`, `ended()`), and `validateTrace` checks a parsed JSON trace. The camera source takes fakes for `getUserMedia`, the landmarker, the frame scheduler and the clock, which is how its 1,000-line test suite runs under jsdom.

## Layout

```
src/core/     pure logic: frame, clocks, filter, mapping, calibration, dwell, tracking, head view, tuning
src/input/    the sources: camera, pointer, trace, stale-frame guard, MediaPipe loader
demo/         the demo page (index.html, main.ts, style.css)
public/       vendored MediaPipe WASM and model, with the Apache licence
docs/         module guide, logo, screenshots and GIF
scripts/      Playwright smoke test that also renders the README images
```

## Licence

The code in this repository is MIT licensed, see [LICENSE](LICENSE). The MediaPipe WASM files and the Pose Landmarker model in `public/mediapipe/` are Apache-2.0 and keep their own licence; see [THIRD_PARTY.md](THIRD_PARTY.md).
