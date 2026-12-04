# Dual-App Video Sync

A Controller page drives video playback on two or more Display pages through a
real-time server that owns the authoritative playback state. Each Display
measures its own drift from the expected position and corrects itself; the
Controller shows every Display's reported state and drift.

- Repository: https://github.com/aryy8/brandcontext-video-sync
- Live app: https://brandcontext-video-sync-1007260632911.us-central1.run.app
- Controller: https://brandcontext-video-sync-1007260632911.us-central1.run.app/controller
- Display: https://brandcontext-video-sync-1007260632911.us-central1.run.app/display

![Controller](screenshots/controller.png)
![Display](screenshots/display.png)

## How to run

Requirements: Node.js 20+ (developed on Node 24).

```bash
npm install

# Development: sync server on :8080, Vite UI on :5173 (proxies /ws and /media)
npm run dev
```

Open <http://localhost:5173/controller> in one tab and
<http://localhost:5173/display> in two or more other tabs.

Single-port production mode:

```bash
npm run build
npm start          # serves the UI, WebSocket and media on http://localhost:8080
```

Tests:

```bash
npm test                 # Vitest unit tests (timeline math, clock sync, correction policy)
npm run e2e              # headless browser: controller + 2 displays, play/pause/seek/restart/select
npm run e2e:network      # headless browser: late joiner, latency/jitter/loss, reconnect, stalls
```

The e2e scripts need a Chromium binary. They default to Playwright's
`chrome-headless-shell` on this machine; set `CHROME_PATH` to use another
Chrome/Chromium. `node scripts/reset.mjs` puts the session back to
"paused at 0".

## Architecture

```
            +------------------------------+
            |  Node server (authoritative) |
            |  - PlaybackState + version   |
 Controller |  - display reports + drift   |  Displays
  (tab) <-->|  - 1 s state heartbeat       |<--> (tabs)
   ws/JSON  |  - network simulation        |  ws/JSON
            |  - serves UI + media files   |
            +------------------------------+
```

- One TypeScript codebase. A Node `ws` server keeps the session in memory.
  The React front end (Vite) has three routes: `/` (links), `/controller`,
  `/display`. In production the same Node process serves the built UI, so a
  deployment is a single service.
- Why not Next.js / Socket.IO: the problem needs one small stateful
  WebSocket hub. Plain `ws` keeps the protocol explicit and easy to reason
  about, and avoids framework features that are not needed here.
- Shared code (`shared/`) holds the protocol types, timeline math, clock
  sync and correction policy, so server, client and tests use the same logic.

### Authoritative state

```ts
PlaybackState {
  version            // +1 on every controller command
  videoId
  playing
  anchorPositionMs   // media position at anchorServerTimeMs
  anchorServerTimeMs // server clock time of the anchor
  rate               // session rate (1)
  durationMs         // learned from the first display that reports it
}
```

Expected position at server time `t`:

```
expected(t) = anchorPosition + (playing ? (t - anchorServerTime) * rate : 0)
```

clamped to `[0, duration]`. The server never ticks the position; it only
re-anchors on commands. Every client computes the same expected position for
the same server time, so the position advances while playing and stays fixed
while paused. When playback passes the end of the media the server pauses it
(new version).

Commands: `select` (new video, paused at 0), `play`, `pause`, `seek`,
`restart` (to 0, keeps playing/paused). Each bumps `version`.

### Messages

| Direction | Message | Purpose |
| --- | --- | --- |
| client -> server | `hello {role, clientId?}` | join / re-join; server replies with a full snapshot |
| client -> server | `time_sync {t0}` | clock probe |
| controller -> server | `command {id, command}` | select / play / pause / seek / restart |
| server -> controller | `command_ack {id, version}` | confirms the command was applied |
| display -> server | `report {...}` | status, position, sample time (server clock), rate, applied version |
| server -> all | `state {state}` | authoritative state (on change and every 1 s) |
| server -> controller | `displays [...]` | display list with server-computed drift (every 1 s and on change) |
| controller -> server | `set_sim {target, sim}` | debug: latency / jitter / drop for one or all links |

### Clock synchronisation

Each client runs NTP-style probes: it sends `t0` (client clock), the server
replies with its time `S`, the client receives at `t3`.

```
rtt    = t3 - t0
offset = S + rtt/2 - t3        (server time = client time + offset)
```

Eight probes are sent right after connecting, then one every 2 s. The client
keeps the last 12 samples and uses the one with the lowest RTT, because
queueing and jitter only ever add delay. Half of that RTT is reported as the
clock uncertainty ("Clock +/-" in the UI). Displays use this to stamp each
report with the server time at which they sampled their position.

### Drift measurement

```
drift = reported position - expected(sampledAtServer)
negative = display is behind, positive = display is ahead
```

- The **display** computes its drift locally every 100 ms and acts on it.
- The **server** recomputes drift from each report, using the sample time the
  display attached, so delay between display and server does not appear as
  drift. If the display has not yet applied the latest state version, the
  controller shows "syncing" instead of a misleading number.
- Position is read from `video.currentTime`. I also tried
  `requestVideoFrameCallback` (presented-frame time), but in headless Chrome
  it trailed `currentTime` by 20-55 ms and created phantom drift, so it was
  dropped.

### Drift correction (on each display)

Tiered, with defaults in `shared/correction.ts`:

| Smoothed abs(drift) | Action |
| --- | --- |
| <= 20 ms | nothing (dead zone) |
| 20-200 ms | playback-rate nudge: `1 +/- 0.0005 * (abs(drift) - 20)`, capped at +/-15% |
| > 200 ms | hard seek to the expected position |

- Behind -> speed up slightly; ahead -> slow down slightly. Small rate
  changes are much less noticeable than seeks.
- Drift is smoothed with an EMA (factor 0.5) before deciding, to ignore
  single noisy samples.
- After a hard seek there is a 2 s cooldown; during cooldown a still-large
  drift is handled by max-strength nudging. This prevents seek loops.
- After a new state version (play/seek/video change) corrections pause for
  500 ms (`settleMs`) while the element starts or seeks.
- While the session is paused, rate nudging is not used; a large drift still
  triggers a seek.
- **Seek latency compensation:** a seek takes time to finish while the
  session keeps advancing. The display measures how long its seeks take
  (EMA) and aims the seek ahead by that amount (80-250 ms). Without this,
  every hard seek landed ~70-100 ms behind.

Reasoning for the thresholds: 20 ms is below what a viewer notices between
screens, and small enough that the loop does not chase noise. 200 ms is where
a visible jump from a seek becomes acceptable compared with waiting for a
rate nudge to close the gap (at 15% a 200 ms gap takes about 1.3 s).

### Handling imperfect networks

- **Late / out-of-order state:** clients keep the state with the highest
  `version` and ignore older ones.
- **Lost commands:** the controller attaches an id to each command and
  re-sends it every 400 ms until the server acknowledges it. The server
  remembers recent ids per controller, so a retry is applied only once.
- **Lost state updates:** the server re-sends the authoritative state to all
  clients every 1 s, so a client that missed an update converges within ~1 s.
- **Reconnects:** clients reconnect with exponential backoff (0.5 s to 5 s)
  and reuse their client id. On `welcome` they receive the full snapshot.
- **Half-open sockets:** the server pings every 5 s and terminates sockets
  that did not pong. A client that hears nothing for 6 s closes and
  reconnects (the server sends a state heartbeat every second, so silence
  means a dead link).
- **Late joiners:** a display that connects mid-playback gets the current
  state, seeks to the expected position and starts playing.
- **Network simulation (debug):** the Controller can add latency, jitter and
  random message drops to the link of one client or all clients, in both
  directions. Jitter can reorder messages, which exercises the version check.

## Verification

Unit tests (`npm test`, 27 tests): expected-position math, command reducer
(play/pause/seek/restart/select, end of media), version ordering, clock-offset
formula and lowest-RTT selection, correction tiers, cooldown and settling.

Headless browser checks with 1 controller + 2 displays (production build,
`chrome-headless-shell`). Latest run:

| Check | Result |
| --- | --- |
| Controller lists both displays | pass |
| Play starts both displays; both advance together | pass (1 ms apart) |
| Steady-state drift over 5 s | pass, max abs(drift) 11 ms |
| Pause freezes both displays | pass |
| Seek to 30 s on both, stays paused | pass (30.00 s / 30.00 s) |
| Restart returns to start and keeps playing | pass |
| Video change loads on both, paused at 0 | pass |
| Late joiner while playing catches up | pass (7 ms apart after 3 s) |
| 150 ms latency + 0-300 ms jitter + 20% loss | pass, max abs(drift) 17 ms |
| Pause/play still reach displays under that impairment | pass |
| Dropped display socket: detected, reconnects, same id, resyncs | pass |
| 150 ms stall on one display -> rate nudging | pass (-27 ms after 6 s) |
| 1.5 s stall on one display -> hard seek | pass (0 ms) |

These numbers come from one machine with all tabs in one browser, so real
networks and devices will be noisier.

## Failure modes and limitations

- **Headless full Chrome stalls media loads:** in `/usr/bin/google-chrome
  --headless=new`, when two display tabs were created at the same moment, one
  `<video>` stayed in `NETWORK_LOADING` with `readyState 0` forever; even a
  new `<video>` element in that tab did not load. `chrome-headless-shell`
  did not show this. I could not find the root cause; worth checking on real
  browsers with several displays.
- **Autoplay:** displays start muted so autoplay is allowed. The display
  shows an "Unmute" button; if a browser blocks playback, the status shows it.
- **Clock sync assumes roughly symmetric delay.** Strongly asymmetric latency
  biases the offset by up to half the asymmetry.
- **Single process, in memory:** one session, no persistence, no auth for
  controllers. A restart resets the session.
- **currentTime granularity:** browsers update `currentTime` at frame or
  timer granularity, which puts a floor of a few ms to a few tens of ms on
  drift accuracy.

## What is missing and next steps

- Deploy it (one Node service) and test across real devices and networks.
- Multiple independent sessions/rooms.
- Server-side drift history / sparkline per display.
- Audio sync checks between displays (currently muted by default).
- Auth so only authorised users can control the session.

## AI tools

I used an AI coding assistant to draft code, tests and docs. I verified the
result by running the TypeScript type check, the unit tests and the two
headless end-to-end scripts, and by reading screenshots of the Controller and
Display. Debugging findings that changed the design: the phantom drift from
`requestVideoFrameCallback`, duplicate WebSocket connections from React's
double mount in development, controller commands lost under simulated packet
loss (fixed with retry + ack + de-duplication), and the ~70-100 ms lag after
hard seeks (fixed with seek-latency compensation).

## Media

- Big Buck Bunny and Sintel: (c) Blender Foundation, CC BY 3.0. 60 s clips
  re-encoded to 360p.
- Flower: MDN interactive examples sample, CC0, looped to 60 s.
