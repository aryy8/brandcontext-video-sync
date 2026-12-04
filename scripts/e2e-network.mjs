// Headless-browser check for imperfect networks:
//  1. a display joins while the session is already playing (late joiner)
//  2. server-side latency + jitter + packet loss on one display
//  3. a display's WebSocket is dropped and reconnects
//  4. a display that fell behind is corrected by rate nudging, then hard seek
// Usage: node scripts/e2e-network.mjs [baseUrl]
import puppeteer from 'puppeteer-core';
import { execSync } from 'node:child_process';

const BASE = process.argv[2] ?? 'http://localhost:5173';
const CHROME =
  process.env.CHROME_PATH ??
  '/home/box/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});

async function open(path) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
  await sleep(800); // stagger tab creation (see README: headless full-Chrome quirk)
  return page;
}
const click = async (page, sel) => {
  await page.waitForSelector(sel, { timeout: 10000 });
  await page.$eval(sel, (el) => el.click());
};
const videoTime = (page) => page.evaluate(() => document.querySelector('video').currentTime);
const videoPaused = (page) => page.evaluate(() => document.querySelector('video').paused);
const displayDrift = (page) =>
  page.$eval('[data-testid=display-drift]', (el) => Number(el.textContent.replace(/[^\d+-]/g, '')));
async function rows(controller) {
  return controller.$$eval('[data-testid=displays-table] tbody tr', (rs) =>
    rs.map((r) => {
      const td = [...r.querySelectorAll('td')].map((c) => c.textContent.trim());
      return { id: td[0], conn: td[1], playback: td[2], drift: td[4], rate: td[5], correction: td[6] };
    }),
  );
}
const fmt = (rs) => rs.map((r) => `${r.id}:${r.conn}/${r.playback} drift=${r.drift} ${r.correction}`).join(' | ');

try {
  execSync('node scripts/reset.mjs', { stdio: 'ignore' });
  const controller = await open('/controller');
  const d1 = await open('/display');
  await click(controller, '[data-testid=play]');
  await sleep(3000);

  // 1. Late joiner
  const d2 = await open('/display');
  await sleep(3000);
  let t1 = await videoTime(d1);
  let t2 = await videoTime(d2);
  check('late joiner starts playing', !(await videoPaused(d2)));
  check('late joiner catches up to within 150 ms', Math.abs(t1 - t2) * 1000 <= 150, `${(Math.abs(t1 - t2) * 1000).toFixed(0)} ms apart`);

  // 2. Network impairment on all clients: 150 ms latency, 0-300 ms jitter, 20% drop
  await controller.evaluate(() => {
    const set = (id, v) => {
      const el = document.getElementById(id);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('sim-latency', 150);
    set('sim-jitter', 300);
    set('sim-drop', 20);
  });
  await click(controller, '[data-testid=sim-apply]');
  await sleep(5000);
  let r = await rows(controller);
  console.log('   impaired:', fmt(r));
  const impaired = r.map((x) => Math.abs(Number(x.drift.replace(/[^\d+-]/g, '')))).filter(Number.isFinite);
  check('drift stays small under 150ms latency + jitter + 20% loss', Math.max(...impaired) <= 150, `max |drift| = ${Math.max(...impaired)} ms`);

  // Commands still work under impairment
  await click(controller, '[data-testid=pause]');
  await sleep(2500);
  check('pause reaches displays despite impairment', (await videoPaused(d1)) && (await videoPaused(d2)));
  await click(controller, '[data-testid=play]');
  await sleep(2500);
  check('play reaches displays despite impairment', !(await videoPaused(d1)) && !(await videoPaused(d2)));

  // turn impairment off
  for (const btn of await controller.$$('button')) {
    if ((await btn.evaluate((b) => b.textContent)) === 'Off') { await btn.evaluate((b) => b.click()); break; }
  }
  await sleep(2000);

  // 3. Drop one display's WebSocket from the browser side and let it reconnect
  const idBefore = await d2.$eval('[data-testid=client-id]', (el) => el.textContent);
  // Simulate a dropped WebSocket on one display (e.g. Wi-Fi blip) by closing
  // its socket from inside the page, and record when the page notices.
  const cutAt = Date.now();
  // Record connection-state changes inside the page so a very short
  // "disconnected" window (reconnect backoff starts at 500 ms) is not missed.
  await d2.evaluate(() => {
    window.__connLog = [];
    const read = () => document.querySelector('[data-testid=connection-state]')?.textContent ?? '';
    window.__connLog.push(read());
    new MutationObserver(() => {
      const s = read();
      if (window.__connLog.at(-1) !== s) window.__connLog.push(s);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await d2.evaluate(() => window.__syncConnection.simulateDrop());
  let noticedAfterMs = null;
  let offlineState = '';
  let connLog = [];
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    connLog = await d2.evaluate(() => window.__connLog);
    offlineState = await d2.$eval('[data-testid=connection-state]', (el) => el.textContent);
    if (connLog.some((s) => s.includes('disconnected'))) {
      noticedAfterMs = Date.now() - cutAt;
      break;
    }
  }
  console.log('   connection states seen by display:', JSON.stringify(connLog));
  let onlineState = '';
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    onlineState = await d2.$eval('[data-testid=connection-state]', (el) => el.textContent);
    if (onlineState === 'connected') break;
  }
  await sleep(2000);
  const idAfter = await d2.$eval('[data-testid=client-id]', (el) => el.textContent);
  r = await rows(controller);
  console.log('   after reconnect:', fmt(r));
  check('display notices lost connection', noticedAfterMs != null, noticedAfterMs != null ? `within ${(noticedAfterMs / 1000).toFixed(1)} s` : `state=${offlineState}`);
  check('display reconnects', onlineState.includes('connected') && !onlineState.includes('disconnected'), `state=${onlineState}`);
  check('display keeps its client id after reconnect', idBefore === idAfter, `${idBefore} -> ${idAfter}`);
  t1 = await videoTime(d1);
  t2 = await videoTime(d2);
  check('reconnected display resyncs to within 150 ms', Math.abs(t1 - t2) * 1000 <= 150, `${(Math.abs(t1 - t2) * 1000).toFixed(0)} ms apart`);
  check('controller lists exactly 2 displays after reconnect', r.length === 2, `${r.length}`);

  // 4a. Small disturbance: d2 stalls for 150 ms
  await d2.evaluate(() => window.__displayEngine.simulateStall(150));
  const small = [];
  for (let i = 0; i < 12; i++) { await sleep(500); small.push(await displayDrift(d2)); }
  console.log('   after 150 ms stall, drift over 6 s:', JSON.stringify(small));
  check('small lag corrected by rate nudging (within 6 s)', Math.abs(small.at(-1)) <= 30, `final drift ${small.at(-1)} ms`);

  // 4b. Large disturbance: stall d2 for 1.5 s
  await d2.evaluate(() => window.__displayEngine.simulateStall(1500));
  const large = [];
  for (let i = 0; i < 8; i++) { await sleep(500); large.push(await displayDrift(d2)); }
  console.log('   after 1.5 s stall, drift over 4 s:', JSON.stringify(large));
  check('large lag corrected by hard seek', Math.abs(large.at(-1)) <= 60, `final drift ${large.at(-1)} ms`);

  t1 = await videoTime(d1);
  t2 = await videoTime(d2);
  check('displays together at the end', Math.abs(t1 - t2) * 1000 <= 100, `${(Math.abs(t1 - t2) * 1000).toFixed(0)} ms apart`);
  await controller.screenshot({ path: 'screenshots/controller-network.png', fullPage: true });
} catch (err) {
  console.error(err);
  results.push({ name: 'exception', ok: false });
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
