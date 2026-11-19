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
//   4. stepDwell on the presence delta with the filtered pointers.
import {
  TUNING,
  createCameraSource,
  createDwell,
  createPointerFilter,
  createPointerSource,
  createTracking,
  dwellView,
  makeMapping,
  presenceDelta,
  resetPointerFilter,
  sessionDelta,
  stepDwell,
  stepPointerFilter,
  stepTracking,
  type DwellState,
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
  dwell = createDwell(TUNING);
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

function hitAreas(v: View): HitArea[] {
  return TARGET_LAYOUT.map((t) => ({
    targetId: t.id,
    activationId: `${t.id}-${activations.get(t.id) ?? 0}`,
    centre: { x: t.fx * v.aspect, y: t.y },
    radius: TARGET_RADIUS,
  }));
}

/** Screen space (0..A by 0..1, in play-area heights) to canvas pixels. */
const px = (p: Vec2, v: View): Vec2 => ({ x: p.x * v.h, y: p.y * v.h });

function screenMapping(frame: PoseFrame, v: View) {
  return makeMapping({ playAspect: v.aspect, frameAspect: frame.aspect, gain: 1, centre: { x: v.aspect / 2, y: 0.5 } });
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

  // 2. A new frame, detected by reference, goes through the pointer filter.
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
        calibrating: false,
      },
      dt,
    );
    tracking = tr.state;
    if (tr.events.some((e) => e.kind === 'holdBegan')) holds += 1;
    trackingNow = { hold: tr.holdActive, overlay: tr.overlayVisible, hint: tr.oneWristHint };
    sessionMs += sessionDelta(dt, tr.holdActive);
  }

  // 4. Dwell, with the filtered pointers in camera mode and the raw ones otherwise.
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

  for (const area of areas) drawTarget(area, v, now);
  if (frame !== null && project !== null) drawPose(frame, project, pointers, v);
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
