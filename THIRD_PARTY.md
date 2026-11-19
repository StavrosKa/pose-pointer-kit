# Third-party files

## Vendored runtime assets

Three MediaPipe files are copied into `public/mediapipe/` and served from the page's own origin, never from a third-party host. They are unmodified, and git never converts their line endings (`.gitattributes`).

| File | Source | Licence | SHA-256 |
|---|---|---|---|
| `public/mediapipe/wasm/vision_wasm_internal.js` | npm `@mediapipe/tasks-vision` 1.2.3, `wasm/` | Apache-2.0 | `2aa5fd3fdd3d8208cd7587df0bb19fb6925c4ea16a76dd025aedc1f64d6a6309` |
| `public/mediapipe/wasm/vision_wasm_internal.wasm` | npm `@mediapipe/tasks-vision` 1.2.3, `wasm/` | Apache-2.0 | `225bc06c0f51a9cf31fea0e9e0b0243e9e01fb5ef332cc1a7fa6656dbdfdaabf` |
| `public/mediapipe/models/pose_landmarker_lite.task` | https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task | Apache-2.0 (model card "BlazePose GHUM 3D") | `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a` |
| `public/mediapipe/LICENSE` | https://www.apache.org/licenses/LICENSE-2.0.txt | Apache-2.0 | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` |

`LICENSE` is the full Apache License 2.0 text, shipped beside the files because section 4(a) asks for a copy of the licence with every redistribution. `vite build` copies it to `dist/mediapipe/LICENSE`. The npm package has no NOTICE file and the model card names none, so there is no NOTICE to carry.

`FilesetResolver.forVisionTasks(folder)` loads exactly `vision_wasm_internal.js` and `vision_wasm_internal.wasm`; the `vision_wasm_module_internal` pair is used only with a second argument `true`, which this kit never passes, so it is not vendored.

## npm dependencies

| Package | Version | Licence | Use |
|---|---|---|---|
| @mediapipe/tasks-vision | 1.2.3 | Apache-2.0 | Pose Landmarker, imported only in `src/input/poseLandmarker.ts` |
| typescript | 6.0.3 | Apache-2.0 | dev: type checking |
| vite | 8.3.8 | MIT | dev: demo server and build |
| vitest | 5.1.0 | MIT | dev: tests |
| fast-check | 4.10.2 | MIT | dev: property tests |
| jsdom | 31.0.1 | MIT | dev: DOM for the source tests |
| @playwright/test | 1.65.1 | Apache-2.0 | dev: smoke test and README images |
