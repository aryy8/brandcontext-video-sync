// Headless-browser check: 1 controller + 2 displays.
// Verifies play/pause/seek/restart/select propagate and measures drift.
// Usage: node scripts/e2e.mjs [baseUrl]   (default http://localhost:5173)
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] ?? 'http://localhost:5173';
const CHROME = process.env.CHROME_PATH ??
  '/home/box/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});

async function open(path) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
  return page;
}

async function displayInfo(page) {
  return page.evaluate(() => {
    const v = document.querySelector('video');
    return {
      id: document.querySelector('[data-testid=client-id]')?.textContent,
      conn: document.querySelector('[data-testid=connection-state]')?.textContent,
      status: document.querySelector('[data-testid=display-status]')?.textContent,
      drift: document.querySelector('[data-testid=display-drift]')?.textContent,
      time: v.currentTime,
      paused: v.paused,
      rate: v.playbackRate,
      src: v.currentSrc.split('/').pop(),
    };
  });
}

async function controllerRows(page) {
  return page.$$eval('[data-testid=displays-table] tbody tr', (rows) =>
    rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent.trim())),
  );
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

try {
  const controller = await open('/controller');
  const d1 = await open('/display');
  const d2 = await open('/display');
  await sleep(2500);

  let rows = await controllerRows(controller);
  check('controller lists 2 displays', rows.length === 2, JSON.stringify(rows.map((r) => r[0])));

  // Play
  await controller.click('[data-testid=play]');
  await sleep(3000);
  let a = await displayInfo(d1);
  let b = await displayInfo(d2);
  check('both displays playing after Play', !a.paused && !b.paused, `d1=${a.time.toFixed(2)}s d2=${b.time.toFixed(2)}s`);
  check('both displays advanced', a.time > 2 && b.time > 2);

  // Sample drift over 5 s
  const drifts = [];
  for (let i = 0; i < 10; i++) {
    await sleep(500);
    rows = await controllerRows(controller);
    drifts.push(rows.filter((r) => r[0]?.startsWith('display')).map((r) => r[4]));
  }
  console.log('controller drift samples (ms):', JSON.stringify(drifts));
  const parse = (s) => (s && /ms/.test(s) ? Number(s.replace(/[^\d+-]/g, '')) : NaN);
  const maxAbs = Math.max(...drifts.flat().map((s) => Math.abs(parse(s))).filter(Number.isFinite));
  check('steady-state drift within 100 ms', maxAbs <= 100, `max |drift| = ${maxAbs} ms`);
  const delta = Math.abs((await displayInfo(d1)).time - (await displayInfo(d2)).time) * 1000;
  check('display-to-display difference within 100 ms', delta <= 100, `${delta.toFixed(0)} ms`);

  // Pause
  await controller.click('[data-testid=pause]');
  await sleep(800);
  a = await displayInfo(d1);
  b = await displayInfo(d2);
  const pa = a.time;
  await sleep(1000);
  a = await displayInfo(d1);
  check('both displays paused after Pause', a.paused && b.paused);
  check('paused position frozen', Math.abs(a.time - pa) < 0.01);

  // Seek via slider (keyboard)
  await controller.$eval('[data-testid=seek-slider]', (el) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, '30000');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(300);
  const seekBtn = await controller.$$('button');
  for (const btn of seekBtn) {
    const text = await btn.evaluate((b) => b.textContent);
    if (text.includes('Seek to')) { await btn.click(); break; }
  }
  await sleep(1500);
  a = await displayInfo(d1);
  b = await displayInfo(d2);
  check('seek moves both displays to ~30 s', Math.abs(a.time - 30) < 0.6 && Math.abs(b.time - 30) < 0.6, `d1=${a.time.toFixed(2)} d2=${b.time.toFixed(2)}`);
  check('seek keeps paused state', a.paused && b.paused);

  // Play again, then restart
  await controller.click('[data-testid=play]');
  await sleep(1500);
  await controller.click('[data-testid=restart]');
  await sleep(1000);
  a = await displayInfo(d1);
  b = await displayInfo(d2);
  check('restart sends both displays near 0', a.time < 2.5 && b.time < 2.5, `d1=${a.time.toFixed(2)} d2=${b.time.toFixed(2)}`);
  check('restart keeps playing', !a.paused && !b.paused);

  // Select another video
  await controller.select('[data-testid=video-select]', 'sintel');
  await sleep(2000);
  a = await displayInfo(d1);
  b = await displayInfo(d2);
  check('video change loads on both displays', a.src === 'sintel_60.mp4' && b.src === 'sintel_60.mp4', `${a.src}, ${b.src}`);
  check('video change pauses at start', a.paused && b.paused && a.time < 0.5);

  await controller.screenshot({ path: 'screenshots/controller.png', fullPage: true });
  await d1.screenshot({ path: 'screenshots/display.png' });
} catch (err) {
  console.error(err);
  results.push({ name: 'exception', ok: false });
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
