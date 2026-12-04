import type { WebSocket } from 'ws';
import { applyCommand, expectedPosition, pauseAtEnd } from '../../shared/playback';
import type {
  ClientMessage,
  ControllerCommand,
  DisplayInfo,
  DisplayReport,
  NetworkSim,
  PlaybackState,
  ServerMessage,
} from '../../shared/protocol';
import { VIDEOS, findVideo } from '../../shared/videos';
import { NO_SIM, sanitizeSim, simulateNetwork } from './networkSim';

type Role = 'controller' | 'display';

interface Client {
  id: string;
  role: Role;
  ws: WebSocket;
  connectedAtMs: number;
  /** Simulated impairment on the link between this client and the server. */
  sim: NetworkSim;
  report: DisplayReport | null;
  reportReceivedAtMs: number | null;
  alive: boolean;
  /** Recently applied command ids, so a retried command is applied once. */
  seenCommandIds: string[];
}

export interface HubOptions {
  now?: () => number;
  staleAfterMs?: number;
}

let idCounter = 0;
function makeId(role: Role): string {
  idCounter += 1;
  const prefix = role === 'display' ? 'display' : 'controller';
  return `${prefix}-${idCounter.toString().padStart(2, '0')}`;
}

/**
 * In-memory authoritative session. One server process = one session, which is
 * all the assignment needs.
 */
export class Hub {
  private clients = new Map<WebSocket, Client>();
  private usedIds = new Set<string>();
  private readonly now: () => number;
  private readonly staleAfterMs: number;

  state: PlaybackState = {
    version: 1,
    videoId: VIDEOS[0].id,
    playing: false,
    anchorPositionMs: 0,
    anchorServerTimeMs: 0,
    rate: 1,
    durationMs: null,
  };

  constructor(opts: HubOptions = {}) {
    this.now = opts.now ?? (() => Date.now());
    this.staleAfterMs = opts.staleAfterMs ?? 3000;
    this.state.anchorServerTimeMs = this.now();
  }

  addClient(ws: WebSocket, role: Role, requestedId?: string): Client {
    let id = requestedId && !this.usedIds.has(requestedId) ? requestedId : makeId(role);
    this.usedIds.add(id);
    const client: Client = {
      id,
      role,
      ws,
      connectedAtMs: this.now(),
      sim: { ...NO_SIM },
      report: null,
      reportReceivedAtMs: null,
      alive: true,
      seenCommandIds: [],
    };
    this.clients.set(ws, client);
    this.send(client, {
      type: 'welcome',
      clientId: id,
      role,
      state: this.state,
      serverTime: this.now(),
      videos: VIDEOS,
      sim: client.sim,
    });
    this.broadcastDisplays();
    return client;
  }

  removeClient(ws: WebSocket): void {
    const client = this.clients.get(ws);
    if (!client) return;
    this.clients.delete(ws);
    this.usedIds.delete(client.id);
    this.broadcastDisplays();
  }

  getClient(ws: WebSocket): Client | undefined {
    return this.clients.get(ws);
  }

  handleMessage(ws: WebSocket, raw: string): void {
    const client = this.clients.get(ws);
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      return;
    }
    if (!client) {
      // First message must be hello.
      if (msg.type === 'hello' && (msg.role === 'controller' || msg.role === 'display')) {
        this.addClient(ws, msg.role, msg.clientId);
      }
      return;
    }

    // Simulate the inbound (client -> server) half of an impaired link.
    simulateNetwork(client.sim, () => {
      if (this.clients.get(ws) !== client) return;
      this.dispatch(client, msg);
    });
  }

  private dispatch(client: Client, msg: ClientMessage): void {
    switch (msg.type) {
      case 'hello':
        // A client re-sends hello when it thinks its socket is gone. Reply
        // with the full snapshot so it converges even if it missed updates.
        this.send(client, {
          type: 'welcome',
          clientId: client.id,
          role: client.role,
          state: this.state,
          serverTime: this.now(),
          videos: VIDEOS,
          sim: client.sim,
        });
        break;
      case 'time_sync':
        this.send(client, { type: 'time_sync_reply', t0: msg.t0, serverTime: this.now() });
        break;
      case 'command': {
        if (client.role !== 'controller') return;
        // Commands are retried by the controller until acknowledged, so the
        // same id can arrive more than once. Apply it only the first time.
        if (typeof msg.id === 'string' && !client.seenCommandIds.includes(msg.id)) {
          client.seenCommandIds.push(msg.id);
          if (client.seenCommandIds.length > 100) client.seenCommandIds.shift();
          this.applyControllerCommand(msg.command);
        }
        this.send(client, { type: 'command_ack', id: msg.id, version: this.state.version });
        break;
      }
      case 'report':
        if (client.role !== 'display') return;
        this.handleReport(client, msg.report);
        break;
      case 'set_sim': {
        if (client.role !== 'controller') return;
        const sim = sanitizeSim(msg.sim);
        for (const c of this.clients.values()) {
          if (msg.target === 'all' || c.id === msg.target) c.sim = { ...sim };
        }
        for (const c of this.clients.values()) {
          if (msg.target === 'all' || c.id === msg.target) this.send(c, { type: 'sim', sim: c.sim });
        }
        this.broadcastDisplays();
        break;
      }
    }
  }

  private applyControllerCommand(command: ControllerCommand): void {
    if (command.type === 'select' && !findVideo(command.videoId)) return;
    if (command.type === 'seek' && !Number.isFinite(command.positionMs)) return;
    this.state = applyCommand(this.state, command, this.now());
    this.broadcastState();
    this.broadcastDisplays();
  }

  private handleReport(client: Client, report: DisplayReport): void {
    const now = this.now();
    client.report = report;
    client.reportReceivedAtMs = now;

    // Learn the media duration from the first display that knows it.
    if (
      this.state.durationMs == null &&
      report.appliedVersion === this.state.version &&
      typeof report.durationMs === 'number' &&
      Number.isFinite(report.durationMs) &&
      report.durationMs > 0
    ) {
      this.state = { ...this.state, durationMs: report.durationMs };
      this.broadcastState();
    }
    this.tick();
    this.broadcastDisplays();
  }

  /**
   * Periodic maintenance: auto-pause at end of media, re-send the
   * authoritative state (so a client that missed or lost an update
   * converges), refresh controller views.
   */
  heartbeat(): void {
    this.tick();
    this.broadcastState();
    this.broadcastDisplays();
  }

  /** Periodic maintenance: auto-pause at end of media, refresh controller views. */
  tick(): void {
    const next = pauseAtEnd(this.state, this.now());
    if (next !== this.state) {
      this.state = next;
      this.broadcastState();
    }
  }

  displayInfos(): DisplayInfo[] {
    const now = this.now();
    const infos: DisplayInfo[] = [];
    for (const c of this.clients.values()) {
      if (c.role !== 'display') continue;
      let driftMs: number | null = null;
      if (c.report && c.report.appliedVersion === this.state.version) {
        // Compare the reported position with the expected position at the
        // moment the display sampled it (in server time), so network delay
        // between display and server does not show up as drift.
        const expected = expectedPosition(this.state, c.report.sampledAtServerMs);
        driftMs = c.report.positionMs - expected;
      }
      const stale =
        c.reportReceivedAtMs == null ? now - c.connectedAtMs > this.staleAfterMs
          : now - c.reportReceivedAtMs > this.staleAfterMs;
      infos.push({
        clientId: c.id,
        connectedAtMs: c.connectedAtMs,
        report: c.report,
        reportReceivedAtMs: c.reportReceivedAtMs,
        driftMs,
        stale,
        sim: c.sim,
      });
    }
    return infos.sort((a, b) => a.clientId.localeCompare(b.clientId));
  }

  private broadcastState(): void {
    for (const c of this.clients.values()) {
      this.send(c, { type: 'state', state: this.state, serverTime: this.now() });
    }
  }

  broadcastDisplays(): void {
    const now = this.now();
    const msg: ServerMessage = {
      type: 'displays',
      displays: this.displayInfos(),
      expectedPositionMs: expectedPosition(this.state, now),
      serverTime: now,
    };
    for (const c of this.clients.values()) {
      if (c.role === 'controller') this.send(c, msg);
    }
  }

  /** Server -> client send, through the outbound half of the simulated link. */
  private send(client: Client, msg: ServerMessage): void {
    const payload = JSON.stringify(msg);
    simulateNetwork(client.sim, () => {
      if (client.ws.readyState === client.ws.OPEN) client.ws.send(payload);
    });
  }

  /** Drop sockets that did not answer the last ping (half-open connections). */
  checkHeartbeats(): void {
    for (const c of this.allClients()) {
      if (!c.alive) {
        c.ws.terminate();
        this.removeClient(c.ws);
        continue;
      }
      c.alive = false;
      try {
        c.ws.ping();
      } catch {
        // ignore
      }
    }
  }

  allClients(): Client[] {
    return [...this.clients.values()];
  }
}
