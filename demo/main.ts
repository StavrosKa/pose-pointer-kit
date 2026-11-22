// The demo page: the camera and the mouse behind the one PoseSource interface, the One Euro
// pointer filter, the tracking lifecycle, three dwell targets, and live indicators. Everything
// the page measures stays in the page.
//
// One step per animation frame, in this order:
//   1. presenceDelta: the frame delta, clamped, and 0 while the tab is hidden.
//   2. A new frame (by reference, never by its timestamp) goes through the pointer filter,
//      with the presence time since the last consumed frame. Camera mode only: the mouse
//      needs no smoothing.
//   3. stepTracking on the presence delta, then sessionDelta with this step's hold.
//   4. While calibrating, stepCalibration with the filtered pointers; otherwise stepDwell on
//      the presence delta with the filtered pointers, mapped with the comfort transform once
//      calibration has set one.
//
// Calibrate paints a comfort grid per wrist while an aura shows the reach found so far, then
// places the three rings with placeTargets, only where a hand can reach the whole ring.
import {
  TUNING,
  auraIntensity,
  chooseWholeScreen,
  createCalibration,
  createCameraSource,
  createDwell,
  createPointerFilter,
  createPointerSource,
  createTracking,
  dwellView,
  makeMapping,
  placeTargets,
  presenceDelta,
  resetPointerFilter,
  sessionDelta,
  skipHeadView,
  stepCalibration,
  stepDwell,
  stepPointerFilter,
  stepTracking,
  type CalibrationResult,
  type CalibrationState,
  type CalibrationStep,
  type Demand,
  type DwellState,
  type Mapping,
  type PlacementResult,
  type PointerFilterState,
  type TrackingState,
  type HitArea,
  type Landmark,
  type LandmarkerLike,
  type PointerInput,
  type PoseFrame,
  type PoseSource,
  type StartOutcome,
  type Vec2,
  type WristId,
} from '../src';

type Mode = 'none' | 'camera' | 'mouse';
type Delegate = 'CPU' | 'GPU';

const WINDOW_MS = 5000;
const RATE_WINDOW_MS = 1000;
const FLASH_MS = 700;
const LOG_MAX = 8;
/** The demo uses the largest allowed hit radius, so the targets are easy to reach. */
const TARGET_RADIUS = TUNING.hitRadiusMax;
/** Target centres as fractions of the play area's width, and their height in play-area heights. */
const TARGET_LAYOUT = [
  { id: 'A', fx: 0.16, y: 0.3 },
  { id: 'B', fx: 0.5, y: 0.15 },
  { id: 'C', fx: 0.84, y: 0.3 },
] as const;
const COLORS = { left: '#4d8dff', right: '#ff5a4e', nose: '#3ccf7a', bone: 'rgba(232,235,241,0.55)' };

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`#${id} is missing`);
  return el as T;
};

const stage = $('stage');
const video = $<HTMLVideoElement>('video');
const canvas = $<HTMLCanvasElement>('overlay');
const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
const statusEl = $('status');
const stopBtn = $<HTMLButtonElement>('btn-stop');
const sourceBtns = { camera: $<HTMLButtonElement>('btn-camera'), mouse: $<HTMLButtonElement>('btn-mouse') };
const delegateBtns = { CPU: $<HTMLButtonElement>('btn-cpu'), GPU: $<HTMLButtonElement>('btn-gpu') };
const chips = [...document.querySelectorAll<HTMLLIElement>('#chips li')];
const logEl = $('log');
const calibrateBtn = $<HTMLButtonElement>('btn-calibrate');
const wholeBtn = $<HTMLButtonElement>('btn-whole');
const skipHeadBtn = $<HTMLButtonElement>('btn-skip-head');

let delegate: Delegate = new URLSearchParams(location.search).get('delegate')?.toLowerCase() === 'gpu' ? 'GPU' : 'CPU';
let mode: Mode = 'none';
let source: PoseSource | null = null;
let outcome: StartOutcome | 'starting' | null = null;
/** Bumped on every start and stop, so a late outcome of an old start is ignored. */
let generation = 0;

// --- Measurements ---------------------------------------------------------------------------
const videoFrames: number[] = [];
const inferences: number[] = [];
const published: { at: number; left: boolean; right: boolean }[] = [];
let lastInferenceMs = 0;
let lastResultTs = -Infinity;
let lastFrame: PoseFrame | null = null;
let lastFrameAt = 0;
let staleTrips = 0;
let staleNow = false;

// --- Dwell ----------------------------------------------------------------------------------
let dwell: DwellState = createDwell(TUNING);
const activations = new Map<string, number>(TARGET_LAYOUT.map((t) => [t.id, 0]));
const flashes = new Map<string, { at: number; wrist: WristId }>();
const counts = new Map<string, number>(TARGET_LAYOUT.map((t) => [t.id, 0]));
let lastTick = performance.now();

// --- Pointer filter and tracking ------------------------------------------------------------
let smoothing = new URLSearchParams(location.search).get('smooth') !== '0';
let filter: PointerFilterState = createPointerFilter(TUNING);
/** The filtered camera-space position of each wrist from the last consumed frame, or none while invalid. */
let filtered: Partial<Record<WristId, Vec2>> = {};
/** Presence time since the last consumed frame: the filter's time step. */
let sinceFrameMs = 0;
let tracking: TrackingState = freshTracking();
let trackingNow = { hold: false, overlay: false, hint: false };
/** Session time: presence time that stops during a tracking hold. */
let sessionMs = 0;
let holds = 0;
/** Whether a wrist has been valid since the source started: tracking runs only from then. */
let wristSeen = false;

// --- Calibration and placement ----------------------------------------------------------------
/** Candidate ring centres: a grid over the play area, every ring wholly inside it. */
const SLOT_COLS = 7;
const SLOT_ROWS = 4;
/** Screen pixels per aura sample: the aura is drawn from a coarse image, scaled up smoothly. */
const AURA_STEP_PX = 10;
const AURA_RGB = [120, 200, 255] as const;
/** The running calibration, or null. */
let calibration: CalibrationState | null = null;
/** Set once calibration completes: the mapping it gives, and the play aspect it was made for. */
let calibrated: { result: CalibrationResult; mapping: Mapping; playAspect: number } | null = null;
/** The ring centres placement chose, or null for the fixed layout. */
let placed: readonly Vec2[] | null = null;
let placement: PlacementResult['kind'] | null = null;
const auraCanvas = document.createElement('canvas');
const auraCtx = auraCanvas.getContext('2d') as CanvasRenderingContext2D;
let auraKey = '';
/** Set when a stage resize dropped the calibration result, until the next calibration. */
let resized = false;

/** The slots in order of distance from the play-area centre, farthest first, so the rings test the edge of the reach. */
function candidateSlots(aspect: number): Vec2[] {
  const r = TARGET_RADIUS;
  const slots: Vec2[] = [];
  for (let row = 0; row < SLOT_ROWS; row++) {
    for (let col = 0; col < SLOT_COLS; col++) {
      slots.push({ x: r + ((aspect - 2 * r) * col) / (SLOT_COLS - 1), y: r + ((1 - 2 * r) * row) / (SLOT_ROWS - 1) });
    }
  }
  const centre = { x: aspect / 2, y: 0.5 };
  const far = (p: Vec2): number => Math.hypot(p.x - centre.x, p.y - centre.y);
  return slots.sort((a, b) => far(b) - far(a));
}

function startCalibration(): void {
  if (outcome !== 'ready' || lastFrame === null) return;
  const v = view();
  const demand: Demand = { slots: candidateSlots(v.aspect), n: TARGET_LAYOUT.length, r: TARGET_RADIUS, m: 0 };
  calibration = createCalibration({
    activeWrists: mode === 'camera' ? ['left', 'right'] : ['right'],
    mode: mode === 'camera' ? 'camera' : 'simulated',
    demand,
    frameAspect: lastFrame.aspect,
    playAspect: v.aspect,
    tuning: TUNING,
  });
  clearReach(false);
  resized = false;
  render();
}

/** Forgets the calibration result and the placed rings; with `all`, also a calibration in progress. */
function clearReach(all: boolean): void {
  if (all) calibration = null;
  calibrated = null;
  placed = null;
  placement = null;
  auraKey = '';
  dwell = createDwell(TUNING);
  // New rings start with no selections; the log keeps the earlier ones.
  for (const t of TARGET_LAYOUT) counts.set(t.id, 0);
}

function applyCalibration(step: CalibrationStep): void {
  const cal = step.state;
  calibration = cal;
  for (const event of step.events) {
    if (event.kind !== 'completed') continue;
    const { playAspect, frameAspect, demand } = cal.cfg;
    const mapping = makeMapping({ playAspect, frameAspect, ...event.result.transform });
    const result = placeTargets(demand, event.result.grids, mapping, TUNING);
    calibrated = { result: event.result, mapping, playAspect };
    placement = result.kind;
    placed = result.kind === 'none' ? null : result.slots.slice(0, TARGET_LAYOUT.length);
    calibration = null;
    dwell = createDwell(TUNING);
  }
}

function freshTracking(): TrackingState {
  return createTracking({ activeWrists: ['left', 'right'], mode: mode === 'camera' ? 'camera' : 'simulated', tuning: TUNING });
}

document.addEventListener('visibilitychange', () => {
  // Resuming after a hidden tab: the next valid sample of each wrist is taken as it is.
  if (!document.hidden) filter = resetPointerFilter(filter);
});

function resetMeasurements(): void {
  filter = createPointerFilter(TUNING);
  filtered = {};
  sinceFrameMs = 0;
  tracking = freshTracking();
  trackingNow = { hold: false, overlay: false, hint: false };
  sessionMs = 0;
  holds = 0;
  wristSeen = false;
  videoFrames.length = 0;
  inferences.length = 0;
  published.length = 0;
  lastInferenceMs = 0;
  lastResultTs = -Infinity;
  lastFrame = null;
  staleTrips = 0;
  staleNow = false;
  clearReach(true);
  for (const t of TARGET_LAYOUT) {
    activations.set(t.id, 0);
    counts.set(t.id, 0);
  }
  flashes.clear();
}

/** Wraps the real landmarker to time each inference and note when the last result came. */
async function measuredLandmarker(basePath: string): Promise<LandmarkerLike> {
  const { createPoseLandmarker } = await import('../src/input/poseLandmarker');
  const real = await createPoseLandmarker(basePath, { delegate });
  return {
    detectForVideo(frame, timestampMs) {
      const began = performance.now();
      const done = <T>(result: T): T => {
        lastInferenceMs = performance.now() - began;
        lastResultTs = timestampMs;
        inferences.push(began);
        return result;
      };
      const result = real.detectForVideo(frame, timestampMs);
      return result instanceof Promise ? result.then(done) : done(result);
    },
    close: () => real.close(),
  };
}

function trackVideoFrames(): void {
  if (typeof video.requestVideoFrameCallback !== 'function') return;
  const onFrame = (): void => {
    videoFrames.push(performance.now());
    video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);
}
trackVideoFrames();

// --- Start and stop -------------------------------------------------------------------------
function stop(): void {
  generation += 1;
  source?.dispose();
  source = null;
  outcome = null;
  mode = 'none';
  resetMeasurements();
  render();
}

function startCamera(): void {
  stop();
  const mine = generation;
  mode = 'camera';
  tracking = freshTracking();
  outcome = 'starting';
  // start() runs inside the click, with nothing awaited before it, so the permission prompt is allowed.
  source = createCameraSource({ basePath: import.meta.env.BASE_URL, video, createLandmarker: measuredLandmarker });
  void source.start().then((result) => {
    if (mine === generation) outcome = result;
    render();
  });
  render();
}

function startMouse(): void {
  stop();
  const mine = generation;
  mode = 'mouse';
  tracking = freshTracking();
  outcome = 'starting';
  source = createPointerSource({
    playArea: stage,
    requestFrame: (cb) => requestAnimationFrame(cb),
    cancelFrame: (h) => cancelAnimationFrame(h),
  });
  void source.start().then((result) => {
    if (mine === generation) outcome = result;
    render();
  });
  render();
}

sourceBtns.camera.addEventListener('click', startCamera);
sourceBtns.mouse.addEventListener('click', startMouse);
stopBtn.addEventListener('click', stop);
calibrateBtn.addEventListener('click', startCalibration);
wholeBtn.addEventListener('click', () => {
  if (calibration !== null) applyCalibration(chooseWholeScreen(calibration));
  render();
});
skipHeadBtn.addEventListener('click', () => {
  if (calibration !== null) applyCalibration(skipHeadView(calibration));
  render();
});
for (const [name, btn] of Object.entries(delegateBtns) as [Delegate, HTMLButtonElement][]) {
  btn.addEventListener('click', () => {
    if (delegate === name) return;
    delegate = name;
    const url = new URL(location.href);
    url.searchParams.set('delegate', name.toLowerCase());
    history.replaceState(null, '', url);
    if (mode === 'camera') startCamera();
    else render();
  });
}
window.addEventListener('pagehide', () => source?.dispose());

// --- Geometry -------------------------------------------------------------------------------
interface View {
  readonly w: number;
  readonly h: number;
  readonly aspect: number;
}

function view(): View {
  const box = stage.getBoundingClientRect();
  return { w: box.width, h: box.height, aspect: box.width / Math.max(1, box.height) };
}

/** The rings: none while calibrating, the placed ones after calibration, the fixed layout otherwise. */
function hitAreas(v: View): HitArea[] {
  if (calibration !== null || (calibrated !== null && placed === null)) return [];
  return TARGET_LAYOUT.flatMap((t, i) => {
    const centre = placed === null ? { x: t.fx * v.aspect, y: t.y } : placed[i];
    if (centre === undefined) return [];
    return [{ targetId: t.id, activationId: `${t.id}-${activations.get(t.id) ?? 0}`, centre, radius: TARGET_RADIUS }];
  });
}

/** Screen space (0..A by 0..1, in play-area heights) to canvas pixels. */
const px = (p: Vec2, v: View): Vec2 => ({ x: p.x * v.h, y: p.y * v.h });

/** The base mapping at gain 1, which calibration paints through and the aura is drawn with. */
function baseMapping(frame: PoseFrame, v: View): Mapping {
  return makeMapping({ playAspect: v.aspect, frameAspect: frame.aspect, gain: 1, centre: { x: v.aspect / 2, y: 0.5 } });
}

/** The pointers' mapping: the comfort transform once calibration has set one, else the base mapping. */
function screenMapping(frame: PoseFrame, v: View): Mapping {
  return calibrated?.mapping ?? baseMapping(frame, v);
}

// --- The frame loop -------------------------------------------------------------------------
const WRIST_LANDMARK = { left: 'leftWrist', right: 'rightWrist' } as const;
const filterOn = (): boolean => smoothing && mode === 'camera';

function tick(now: number): void {
  // 1. The presence delta: clamped, and 0 while the tab is hidden.
  const dt = presenceDelta(now - lastTick, { paused: false, hidden: document.hidden }, TUNING);
  lastTick = now;
  const v = view();
  const frame = source?.latest() ?? null;
  sinceFrameMs += dt;
  // The placed rings and the comfort mapping belong to the stage size they were made for.
  if (calibrated !== null && Math.abs(calibrated.playAspect - v.aspect) > 1e-3) {
    clearReach(false);
    resized = true;
  }

  // 2. A new frame, detected by reference, goes through the pointer filter.
  const consumed = frame !== null && frame !== lastFrame;
  if (frame !== null && frame !== lastFrame) {
    lastFrame = frame;
    lastFrameAt = now;
    published.push({ at: now, left: frame.landmarks.leftWrist.valid, right: frame.landmarks.rightWrist.valid });
    const allInvalid = Object.values(frame.landmarks).every((lm) => !lm.valid);
    staleNow = mode === 'camera' && allInvalid && frame.t > lastResultTs + TUNING.staleFrameMs;
    if (staleNow) staleTrips += 1;
    const step = stepPointerFilter(filter, { left: frame.landmarks.leftWrist, right: frame.landmarks.rightWrist }, sinceFrameMs);
    filter = step.state;
    filtered = {};
    for (const wrist of ['left', 'right'] as const) {
      const p = step.pointers[wrist];
      if (p?.valid === true) filtered[wrist] = p.pos;
    }
    sinceFrameMs = 0;
  }
  prune(videoFrames, now, RATE_WINDOW_MS);
  prune(inferences, now, RATE_WINDOW_MS);
  while (published.length > 0 && now - (published[0]?.at ?? now) > WINDOW_MS) published.shift();

  // 3. Tracking, from the first frame with a valid wrist on (as a game starts it after
  // calibration), then the session clock with this step's hold.
  if (frame !== null && (frame.landmarks.leftWrist.valid || frame.landmarks.rightWrist.valid)) wristSeen = true;
  if (outcome === 'ready' && frame !== null && wristSeen) {
    const tr = stepTracking(
      tracking,
      {
        wristValid: { left: frame.landmarks.leftWrist.valid, right: frame.landmarks.rightWrist.valid },
        noseValid: frame.landmarks.nose.valid,
        calibrating: calibration !== null,
      },
      dt,
    );
    tracking = tr.state;
    if (tr.events.some((e) => e.kind === 'holdBegan')) holds += 1;
    trackingNow = { hold: tr.holdActive, overlay: tr.overlayVisible, hint: tr.oneWristHint };
    sessionMs += sessionDelta(dt, tr.holdActive);
  }

  // 4. Calibration, while it runs, with the pointers the dwell would get, still in camera space.
  if (calibration !== null && frame !== null) {
    const pointers: Partial<Record<WristId, { valid: true; pos: Vec2 } | { valid: false }>> = {};
    for (const wrist of calibration.cfg.activeWrists) {
      const lm = frame.landmarks[WRIST_LANDMARK[wrist]];
      const cam = !lm.valid ? undefined : filterOn() ? filtered[wrist] : lm.pos;
      pointers[wrist] = cam === undefined ? { valid: false } : { valid: true, pos: cam };
    }
    applyCalibration(stepCalibration(calibration, { pointers, frameConsumed: consumed, head: frame.landmarks }, dt));
  }

  // 5. Dwell, with the filtered pointers in camera mode and the raw ones otherwise.
  const areas = hitAreas(v);
  const mapping = frame === null ? null : screenMapping(frame, v);
  const pointerAt = (wrist: WristId): Vec2 | null => {
    const lm = frame?.landmarks[WRIST_LANDMARK[wrist]];
    if (mapping === null || lm?.valid !== true) return null;
    const cam = filterOn() ? filtered[wrist] : lm.pos;
    return cam === undefined ? null : mapping.toScreen(cam);
  };
  const pointers: PointerInput[] = (['left', 'right'] as const).map((wrist) => {
    const pos = pointerAt(wrist);
    return pos === null ? { wrist, valid: false } : { wrist, valid: true, pos };
  });
  const project = mapping === null ? null : (lm: Landmark) => (lm.valid ? mapping.toScreen(lm.pos) : null);
  const step = stepDwell(dwell, { dt: source === null ? 0 : dt, pointers, hitAreas: areas });
  dwell = step.state;
  for (const event of step.events) {
    activations.set(event.targetId, (activations.get(event.targetId) ?? 0) + 1);
    counts.set(event.targetId, (counts.get(event.targetId) ?? 0) + 1);
    flashes.set(event.targetId, { at: now, wrist: event.wrist });
    logSelection(event.targetId, event.wrist);
  }

  draw(v, now, frame, project, areas, { left: pointerAt('left'), right: pointerAt('right') });
  render();
  requestAnimationFrame(tick);
}

function prune(list: number[], now: number, windowMs: number): void {
  while (list.length > 0 && now - (list[0] ?? now) > windowMs) list.shift();
}

// --- Drawing --------------------------------------------------------------------------------
type Pointers = Record<WristId, Vec2 | null>;

function draw(
  v: View,
  now: number,
  frame: PoseFrame | null,
  project: ((lm: Landmark) => Vec2 | null) | null,
  areas: HitArea[],
  pointers: Pointers,
): void {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(v.w * dpr);
  const h = Math.round(v.h * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, v.w, v.h);
  if (mode === 'none') return;

  if (calibration !== null && frame !== null) {
    // The reach found so far, through the base mapping the painting uses.
    const key = `cal|${calibration.validCellCount}|${v.w}x${v.h}`;
    drawAura(calibration.grids, baseMapping(frame, v), v, 0.75, key);
  } else if (calibrated !== null) {
    // After calibration, faintly: the reach through the comfort mapping, which stretches it over the stage.
    drawAura(calibrated.result.grids, calibrated.mapping, v, 0.22, `done|${v.w}x${v.h}`);
  }
  for (const area of areas) drawTarget(area, v, now);
  if (frame !== null && project !== null) drawPose(frame, project, pointers, v);
}

/** The aura, sampled every AURA_STEP_PX on a small canvas that is redrawn only when `key` changes. */
function drawAura(grids: CalibrationResult['grids'], mapping: Mapping, v: View, alpha: number, key: string): void {
  const cols = Math.max(1, Math.ceil(v.w / AURA_STEP_PX));
  const rows = Math.max(1, Math.ceil(v.h / AURA_STEP_PX));
  if (key !== auraKey) {
    auraKey = key;
    auraCanvas.width = cols;
    auraCanvas.height = rows;
    const img = auraCtx.createImageData(cols, rows);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const pt = { x: ((x + 0.5) * AURA_STEP_PX) / v.h, y: ((y + 0.5) * AURA_STEP_PX) / v.h };
        const k = auraIntensity(pt, grids, mapping, TUNING);
        const i = (y * cols + x) * 4;
        img.data[i] = AURA_RGB[0];
        img.data[i + 1] = AURA_RGB[1];
        img.data[i + 2] = AURA_RGB[2];
        img.data[i + 3] = Math.round(k * 255);
      }
    }
    auraCtx.putImageData(img, 0, 0);
  }
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(auraCanvas, 0, 0, cols * AURA_STEP_PX, rows * AURA_STEP_PX);
  ctx.restore();
}

function drawTarget(area: HitArea, v: View, now: number): void {
  const c = px(area.centre, v);
  const r = area.radius * v.h;
  const state = dwellView(dwell, area.targetId);
  const flash = flashes.get(area.targetId);
  const flashAge = flash === undefined ? Infinity : now - flash.at;

  ctx.save();
  ctx.beginPath();
  ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(12,14,18,0.45)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(232,235,241,0.5)';
  ctx.setLineDash([6, 6]);
  ctx.stroke();
  ctx.setLineDash([]);

  if (state.owner !== null && state.progress > 0) {
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, state.progress));
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.strokeStyle = COLORS[state.owner];
    ctx.stroke();
  }
  if (flash !== undefined && flashAge < FLASH_MS) {
    const k = flashAge / FLASH_MS;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r * (1 + k * 0.6), 0, Math.PI * 2);
    ctx.lineWidth = 4 * (1 - k);
    ctx.strokeStyle = COLORS[flash.wrist];
    ctx.globalAlpha = 1 - k;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = '#e8ebf1';
  ctx.font = `600 ${Math.max(14, r * 0.42)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(area.targetId, c.x, c.y - r * 0.12);
  ctx.font = `500 ${Math.max(11, r * 0.22)}px ui-monospace, Consolas, monospace`;
  ctx.fillStyle = 'rgba(232,235,241,0.65)';
  ctx.fillText(`×${counts.get(area.targetId) ?? 0}`, c.x, c.y + r * 0.36);
  ctx.restore();
}

function drawPose(frame: PoseFrame, project: (lm: Landmark) => Vec2 | null, pointers: Pointers, v: View): void {
  const lm = frame.landmarks;
  const p = (l: Landmark): Vec2 | null => {
    const s = project(l);
    return s === null ? null : px(s, v);
  };
  const ls = p(lm.leftShoulder);
  const rs = p(lm.rightShoulder);
  // The wrists are drawn where the pointers are: filtered in camera mode, raw otherwise.
  const lw = pointers.left === null ? null : px(pointers.left, v);
  const rw = pointers.right === null ? null : px(pointers.right, v);
  const rawL = p(lm.leftWrist);
  const rawR = p(lm.rightWrist);
  const nose = p(lm.nose);

  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = COLORS.bone;
  ctx.lineWidth = 3;
  line(ls, rs);
  ctx.setLineDash([2, 8]);
  line(ls, lw);
  line(rs, rw);
  ctx.setLineDash([]);
  for (const s of [ls, rs]) if (s !== null) dot(s, 5, 'rgba(232,235,241,0.85)');
  if (nose !== null) dot(nose, 7, COLORS.nose);
  if (filterOn()) {
    // The raw landmark as a thin ring, so the smoothing can be seen.
    if (rawL !== null) ring(rawL, COLORS.left);
    if (rawR !== null) ring(rawR, COLORS.right);
  }
  if (lw !== null) wrist(lw, COLORS.left, 'L');
  if (rw !== null) wrist(rw, COLORS.right, 'R');
  ctx.restore();
}

function line(a: Vec2 | null, b: Vec2 | null): void {
  if (a === null || b === null) return;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

function ring(at: Vec2, color: string): void {
  ctx.beginPath();
  ctx.arc(at.x, at.y, 9, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = color;
  ctx.stroke();
}

function dot(at: Vec2, r: number, color: string): void {
  ctx.beginPath();
  ctx.arc(at.x, at.y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

function wrist(at: Vec2, color: string, label: string): void {
  ctx.beginPath();
  ctx.arc(at.x, at.y, 22, 0, Math.PI * 2);
  ctx.fillStyle = `${color}33`;
  ctx.fill();
  dot(at, 13, color);
  ctx.fillStyle = '#fff';
  ctx.font = '700 13px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, at.x, at.y + 0.5);
}

// --- Panel ----------------------------------------------------------------------------------
const OUTCOME_TEXT: Record<Exclude<StartOutcome, 'ready'>, string> = {
  denied: 'Camera permission denied',
  'no-camera': 'No camera found',
  'model-failed': 'Model failed to load',
};

function logSelection(targetId: string, wrist: WristId): void {
  logEl.querySelector('.empty')?.remove();
  const li = document.createElement('li');
  li.className = wrist === 'left' ? 'lw' : 'rw';
  const label = document.createElement('b');
  label.textContent = `Target ${targetId}`;
  const time = document.createElement('span');
  time.textContent = `${wrist} · ${new Date().toLocaleTimeString()}`;
  li.append(label, time);
  logEl.prepend(li);
  while (logEl.children.length > LOG_MAX) logEl.lastElementChild?.remove();
}

function setText(id: string, text: string): void {
  const el = $(id);
  if (el.textContent !== text) el.textContent = text;
}

function share(pick: (e: (typeof published)[number]) => boolean): number | null {
  if (published.length === 0) return null;
  return published.filter(pick).length / published.length;
}

function status(): { state: string; text: string } {
  if (mode === 'none') return { state: 'idle', text: 'Idle' };
  if (outcome === 'starting' || outcome === null) {
    return { state: 'starting', text: mode === 'camera' ? `Starting camera (${delegate})…` : 'Starting…' };
  }
  if (outcome !== 'ready') return { state: 'error', text: OUTCOME_TEXT[outcome] };
  if (mode === 'mouse') return { state: 'live', text: 'Mouse · move over the stage' };
  if (staleNow) return { state: 'stale', text: 'Stale frame · model stalled' };
  if (trackingNow.hold) return { state: 'stale', text: 'Hold · step back into view' };
  const anyValid = lastFrame !== null && Object.values(lastFrame.landmarks).some((lm) => lm.valid);
  return anyValid ? { state: 'live', text: `Tracking · ${delegate}` } : { state: 'stale', text: 'No one in view' };
}

function render(): void {
  const now = performance.now();
  stage.dataset.mode = mode;
  const s = status();
  statusEl.dataset.state = s.state;
  setText('status', s.text);
  stopBtn.disabled = mode === 'none';
  sourceBtns.camera.setAttribute('aria-checked', String(mode === 'camera'));
  sourceBtns.mouse.setAttribute('aria-checked', String(mode === 'mouse'));
  delegateBtns.CPU.setAttribute('aria-checked', String(delegate === 'CPU'));
  delegateBtns.GPU.setAttribute('aria-checked', String(delegate === 'GPU'));

  for (const chip of chips) {
    const name = chip.dataset.lm as keyof PoseFrame['landmarks'];
    chip.classList.toggle('on', lastFrame?.landmarks[name].valid === true);
  }

  const cam = mode === 'camera';
  setText('s-fps', cam && videoFrames.length > 0 ? `${videoFrames.length} fps` : '–');
  setText('s-hz', cam && outcome === 'ready' ? `${inferences.length} Hz` : '–');
  setText('s-ms', cam && lastInferenceMs > 0 ? `${lastInferenceMs.toFixed(1)} ms` : '–');
  setText('s-size', cam && video.videoWidth > 0 ? `${video.videoWidth}×${video.videoHeight}` : '–');
  const perSecond = published.filter((e) => now - e.at <= RATE_WINDOW_MS).length;
  setText('s-frames', mode !== 'none' && lastFrame !== null ? `${perSecond} /s` : '–');
  setText('s-age', lastFrame !== null ? `${Math.round(now - lastFrameAt)} ms` : '–');

  for (const [side, pick] of [
    ['left', (e: (typeof published)[number]) => e.left],
    ['right', (e: (typeof published)[number]) => e.right],
  ] as const) {
    const value = share(pick);
    $(`m-${side}`).style.width = `${Math.round((value ?? 0) * 100)}%`;
    setText(`m-${side}-v`, value === null ? '–' : `${Math.round(value * 100)}%`);
  }
  setText('s-stale', String(staleTrips));

  smoothBtns.on.setAttribute('aria-checked', String(smoothing));
  smoothBtns.off.setAttribute('aria-checked', String(!smoothing));
  const live = cam && outcome === 'ready';
  stage.classList.toggle('held', live && trackingNow.hold);
  lostEl.hidden = !(live && trackingNow.overlay);
  oneWristEl.hidden = !(live && trackingNow.hint);
  setText('t-state', !live ? (mode === 'mouse' ? 'off (mouse)' : '–') : trackingNow.hold ? 'hold' : 'tracking');
  setText('t-holds', String(holds));
  setText('s-session', mode === 'none' ? '–' : `${(sessionMs / 1000).toFixed(1)} s`);

  // The ring centres as fractions of the stage, for scripts/smoke.mjs.
  const v = view();
  stage.dataset.rings = hitAreas(v)
    .map((a) => `${(a.centre.x / v.aspect).toFixed(4)},${a.centre.y.toFixed(4)}`)
    .join(' ');
  const ready = outcome === 'ready' && lastFrame !== null;
  calibrateBtn.disabled = !ready;
  setText('btn-calibrate', calibration !== null ? 'Restart calibration' : calibrated !== null ? 'Calibrate again' : 'Calibrate');
  wholeBtn.hidden = !(calibration?.phase === 'painting' && calibration.cfg.mode === 'simulated');
  skipHeadBtn.hidden = !(calibration?.phase === 'calm' && calibration.skipOffered);
  setText('reach-text', reachText(ready));
}

function reachText(ready: boolean): string {
  if (calibration !== null) {
    const cal = calibration;
    if (cal.phase === 'calm') {
      return cal.keepInView ? 'Keep your face and shoulders in view.' : 'Sit still and look at the screen: recording your neutral head.';
    }
    const hands = cal.cfg.activeWrists.length > 1 ? 'hands' : 'hand';
    const lead = cal.handHint ? `No ${hands} seen. ` : '';
    const met = cal.demandMet ? ' The rings already fit.' : '';
    return `${lead}Move your ${hands} over everything you can reach comfortably. ${(cal.paintingMs / 1000).toFixed(1)} s, ${cal.validCellCount} cells.${met}`;
  }
  if (calibrated !== null) {
    const gain = calibrated.result.transform.gain.toFixed(2);
    if (placement === 'none') return `Reach gain ${gain}. No ring fits wholly inside your reach: calibrate again and reach further.`;
    const n = placed?.length ?? 0;
    const how = placement === 'sequential' ? ', overlapping, so the game would show them one at a time' : '';
    return `Reach gain ${gain}. ${n} ring${n === 1 ? '' : 's'} placed where you can reach${how}.`;
  }
  if (resized) return 'The stage changed size, so the rings went back to the fixed layout. Calibrate again.';
  return ready ? 'Calibrate to place the rings where you can reach.' : 'Start an input, then calibrate to place the rings where you can reach.';
}

const smoothBtns = { on: $<HTMLButtonElement>('btn-smooth-on'), off: $<HTMLButtonElement>('btn-smooth-off') };
const lostEl = $('lost');
const oneWristEl = $('one-wrist');
for (const [value, btn] of [
  [true, smoothBtns.on],
  [false, smoothBtns.off],
] as const) {
  btn.addEventListener('click', () => {
    smoothing = value;
    const url = new URL(location.href);
    if (value) url.searchParams.delete('smooth');
    else url.searchParams.set('smooth', '0');
    history.replaceState(null, '', url);
    render();
  });
}

render();
requestAnimationFrame(tick);
