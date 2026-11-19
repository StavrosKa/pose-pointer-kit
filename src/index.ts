// pose-pointer-kit, the public entry. The pure core (frame, mapping, dwell, tuning) has no
// DOM and no MediaPipe. The input sources are the only IO, and MediaPipe is imported only by
// `poseLandmarker.ts`, which the camera source loads with a dynamic import() when the camera
// starts, so a session with the mouse never downloads it.
export * from './core';
export * from './input';
export { mediapipeUrls, type MediapipeUrls } from './input/mediapipeUrls';
export type { LandmarkerLike } from './input/cameraSource';
export type { PointerSourceOptions } from './input/pointerSource';
export type { TraceSource } from './input/traceSource';
