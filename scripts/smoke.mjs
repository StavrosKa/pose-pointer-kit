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

/** The stage's box in the recording, which is at the viewport's size. */
async function cropFor(box) {
  const r = (n) => Math.round(n / 2) * 2;
  return `${r(box.width)}:${r(box.height)}:${r(box.x)}:${r(box.y)}`;
}
