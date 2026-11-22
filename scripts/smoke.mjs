// Smoke test of the demo against a running server (npm run dev, or npm run build && npm run preview).
// The camera is Chromium's fake device: a test pattern, not a person, so no pose is found;
// the check is that the model loads, inference runs, and no request leaves 127.0.0.1.
//   node scripts/smoke.mjs [--delegate=gpu] [--shots]
// With --shots it also writes the README images to docs/.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ORIGIN = 'http://127.0.0.1:5199';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const delegate = args.find((a) => a.startsWith('--delegate='))?.split('=')[1] ?? 'cpu';
const shots = args.includes('--shots');
const docs = path.join(root, 'docs');
mkdirSync(docs, { recursive: true });
const failures = [];
const check = (ok, message) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) failures.push(message);
};

const browser = await chromium.launch({
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
const viewport = { width: 1440, height: 900 };
const videoDir = path.join(root, '.scratch', 'video');
const context = await browser.newContext({
  permissions: ['camera'],
  viewport,
  deviceScaleFactor: shots ? 2 : 1,
  colorScheme: 'dark',
  ...(shots ? { recordVideo: { dir: videoDir, size: viewport } } : {}),
});
const external = [];
const messages = [];
await context.route('**/*', (route) => {
  const url = route.request().url();
  if (url.startsWith(ORIGIN) || url.startsWith('blob:') || url.startsWith('data:')) return route.continue();
  external.push(`${route.request().method()} ${url}`);
  return route.abort();
});
const page = await context.newPage();
page.on('pageerror', (e) => messages.push(`[pageerror] ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error' && !/googleapis|Content Security Policy|connect-src|^INFO:/.test(m.text())) messages.push(`[console] ${m.text()}`);
});

await page.goto(`${ORIGIN}/?delegate=${delegate}`);

// --- Mouse: dwell on target A selects it once, and a second time only after leaving ---------
await page.click('#btn-mouse');
const stage = await page.locator('#stage').boundingBox();
const at = (fx, y) => ({ x: stage.x + fx * stage.width, y: stage.y + y * stage.height });
const a = at(0.16, 0.3);
const b = at(0.5, 0.15);
const c = at(0.84, 0.3);
const glide = async (to, steps = 25) => page.mouse.move(to.x, to.y, { steps });
const selections = () => page.locator('#log li.rw').count();
await glide(at(0.5, 0.7), 5);
await page.waitForTimeout(400);
await glide(a);
await page.waitForTimeout(900);
if (shots) await page.screenshot({ path: path.join(docs, 'mouse-dwell.png') });
await page.waitForTimeout(1000);
check((await selections()) === 1, 'mouse: holding on A for 1.9 s selects it once');
await page.waitForTimeout(2000);
check((await selections()) === 1, 'mouse: staying on A does not select it again (latch)');
await glide(at(0.5, 0.7));
await glide(b);
await page.waitForTimeout(1900);
await glide(c);
await page.waitForTimeout(1900);
await glide(at(0.5, 0.75));
await glide(a);
await page.waitForTimeout(1900);
check((await selections()) === 4, `mouse: B, C, then A again after leaving: four selections (${await selections()})`);
if (shots) await page.screenshot({ path: path.join(docs, 'mouse-selections.png') });
await glide(at(0.5, 0.7));
await page.waitForTimeout(600);

// --- Mouse: calibration places the rings only where the pointer has been ----------------------
const reachText = () => page.textContent('#reach-text');
const rings = async () =>
  ((await page.getAttribute('#stage', 'data-rings')) ?? '')
    .split(' ')
    .filter(Boolean)
    .map((s) => s.split(',').map(Number));
await page.click('#btn-calibrate');
check(/Move your hand/.test(await reachText()), 'calibration: painting starts');
check(await page.locator('#btn-whole').isVisible(), 'calibration: "Use the whole screen" is offered with the mouse');
check((await rings()).length === 0, 'calibration: no rings while painting');
// Paint the right half of the stage, row by row, until painting ends (12 to 30 s of painting).
const paintStart = Date.now();
let shotTaken = false;
paint: while (Date.now() - paintStart < 40000) {
  for (let y = 0.06; y <= 0.95; y += 0.06) {
    await glide(at(0.52, y), 4);
    await glide(at(0.97, y), 14);
    if (shots && !shotTaken && Date.now() - paintStart > 6000) {
      await page.screenshot({ path: path.join(docs, 'calibration.png') });
      shotTaken = true;
    }
    if (/placed|No ring/.test(await reachText())) break paint;
  }
}
const placedText = await reachText();
check(/3 rings placed/.test(placedText), `calibration: painting the right half places three rings (${placedText})`);
const placedRings = await rings();
check(
  placedRings.length === 3 && placedRings.every(([fx]) => fx > 0.5),
  `calibration: every ring lies in the painted right half (${placedRings.map(([fx, fy]) => `${fx.toFixed(2)},${fy.toFixed(2)}`).join(' ')})`,
);
const [first] = placedRings;
if (first !== undefined) {
  const before = await selections();
  await glide(at(first[0], first[1]));
  await page.waitForTimeout(1900);
  check((await selections()) === before + 1, 'calibration: a placed ring selects like the others');
}
if (shots) await page.screenshot({ path: path.join(docs, 'calibration-placed.png') });
await page.click('#btn-calibrate');
await page.click('#btn-whole');
check(/3 rings placed/.test(await reachText()), '"Use the whole screen": ends painting and places three rings');
await glide(at(0.5, 0.7));

// --- Camera ---------------------------------------------------------------------------------
const started = () =>
  page.waitForFunction(() => !/Starting/.test(document.getElementById('status').textContent), null, { timeout: 60000 });
await page.click('#btn-camera');
await started();
// The first inference warms the model up and can take longer than staleFrameMs, so read the status later.
await page.waitForTimeout(3000);
const status = await page.textContent('#status');
check(/Tracking|No one in view/.test(status), `camera: started (${status})`);
const hz = Number.parseInt(await page.textContent('#s-hz'), 10);
const fps = Number.parseInt(await page.textContent('#s-fps'), 10);
console.log(`     camera ${fps} fps, inference ${hz} Hz, ${await page.textContent('#s-ms')} per inference, video ${await page.textContent('#s-size')}`);
check(hz > 0 && hz <= 20, `camera: inference runs, at or under the 20 Hz cap (${hz} Hz)`);
if (shots) await page.screenshot({ path: path.join(docs, 'camera.png') });

// --- Delegate switch restarts the camera ----------------------------------------------------
await page.click(delegate === 'gpu' ? '#btn-cpu' : '#btn-gpu');
await started();
const after = await page.textContent('#status');
// Headless Chromium has no real GPU, so the GPU delegate may run slower than staleFrameMs there.
check(/Tracking|No one in view|Stale/.test(after), `delegate switch: camera restarted (${after})`);
await page.waitForTimeout(2000);
console.log(`     other delegate: inference ${await page.textContent('#s-hz')}, ${await page.textContent('#s-ms')} per inference`);
await page.click('#btn-stop');
check((await page.textContent('#status')) === 'Idle', 'stop: back to idle');

const video = page.video();
await context.close();

// --- Filter and tracking, with a scripted landmarker in place of MediaPipe -------------------
// The fake camera shows nobody, so this run swaps the landmarker module for one that reports a
// right wrist on target A with jitter, loses it from 3.5 s to 6.5 s, then finds it again.
const scripted = await browser.newContext({ permissions: ['camera'], viewport, deviceScaleFactor: shots ? 2 : 1, colorScheme: 'dark' });
await scripted.route('**/src/input/poseLandmarker.ts*', (route) =>
  route.fulfill({ contentType: 'text/javascript', body: scriptedLandmarker() }),
);
const p2 = await scripted.newPage();
p2.on('pageerror', (e) => messages.push(`[pageerror, scripted] ${e.message}`));
await p2.goto(`${ORIGIN}/`);
await p2.click('#btn-camera');
await p2.waitForFunction(() => /Tracking/.test(document.getElementById('status').textContent), null, { timeout: 30000 });
await p2.waitForTimeout(2500);
check((await p2.locator('#log li.rw').count()) === 1, 'filter: a jittering wrist on A still selects it once');
check((await p2.textContent('#t-state')) === 'tracking', 'tracking: running once a wrist was seen');
await p2.waitForFunction(() => document.getElementById('t-state').textContent === 'hold', null, { timeout: 3000 });
const heldAt = await p2.textContent('#s-session');
check(true, `tracking: hold began after the wrist was lost (session ${heldAt})`);
await p2.waitForFunction(() => !document.getElementById('lost').hidden, null, { timeout: 3000 });
check(true, 'tracking: "Step back into view" shows during the hold');
await p2.waitForTimeout(800);
check((await p2.textContent('#s-session')) === heldAt, 'tracking: session time stops during the hold');
await p2.waitForFunction(() => document.getElementById('t-state').textContent === 'tracking', null, { timeout: 6000 });
check(await p2.locator('#lost').isHidden(), 'tracking: hold ended and overlay hidden once the wrist is back');
check((await p2.textContent('#t-holds')) === '1', 'tracking: exactly one hold');
// Camera calibration: the scripted wrist never moves, so it paints one cell, which holds no
// whole ring. Painting runs to its cap, the calm hold records the head, and no ring is placed.
await p2.click('#btn-calibrate');
await p2.waitForFunction(() => /fits|placed/.test(document.getElementById('reach-text').textContent), null, { timeout: 45000 });
const camText = await p2.textContent('#reach-text');
check(/No ring fits/.test(camText), `camera calibration: a still wrist places no ring (${camText})`);
check((await p2.getAttribute('#stage', 'data-rings')) === '', 'camera calibration: no rings shown when none fits');
await scripted.close();
await browser.close();

check(external.length === 0, `no request to another host${external.length ? `: ${external.join(' | ')}` : ''}`);
check(messages.length === 0, `no page errors${messages.length ? `:\n  ${messages.join('\n  ')}` : ''}`);

if (shots && video) {
  // The mouse part of the recording as a small looping GIF: the stage only.
  const webm = await video.path();
  const palette = path.join(videoDir, 'palette.png');
  const gif = path.join(docs, 'demo.gif');
  const crop = await cropFor(stage);
  const filters = `fps=10,crop=${crop},scale=560:-1:flags=lanczos`;
  const span = ['-ss', '1.2', '-t', '12'];
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...span, '-i', webm, '-vf', `${filters},palettegen=stats_mode=diff`, palette]);
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...span, '-i', webm, '-i', palette, '-lavfi', `${filters}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4`, gif]);
  rmSync(videoDir, { recursive: true, force: true });
  console.log(`wrote ${gif}`);
}
process.exit(failures.length === 0 ? 0 : 1);

/**
 * Stands in for src/input/poseLandmarker.ts: 33 landmarks, nose and shoulders fixed, the right
 * wrist (index 16) on target A (camera x = 1 - 0.16, mirrored) with ±0.01 jitter, gone from
 * 3.5 s to 6.5 s after the first inference. The left wrist (15) is never visible.
 */
function scriptedLandmarker() {
  return `
export async function createPoseLandmarker() {
  let start = null;
  return {
    detectForVideo(_video, ts) {
      start ??= ts;
      const t = ts - start;
      const lms = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0 }));
      lms[0] = { x: 0.5, y: 0.32, visibility: 0.99 };
      lms[11] = { x: 0.62, y: 0.55, visibility: 0.99 };
      lms[12] = { x: 0.38, y: 0.55, visibility: 0.99 };
      const away = t > 3500 && t < 6500;
      const j = () => (Math.random() - 0.5) * 0.02;
      lms[16] = { x: 0.84 + j(), y: 0.3 + j(), visibility: away ? 0 : 0.95 };
      return { landmarks: [lms] };
    },
    close() {},
  };
}`;
}

/** The stage's box in the recording, which is at the viewport's size. */
async function cropFor(box) {
  const r = (n) => Math.round(n / 2) * 2;
  return `${r(box.width)}:${r(box.height)}:${r(box.x)}:${r(box.y)}`;
}
