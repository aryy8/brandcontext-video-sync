import { ClockSync, computeSample } from '../../../shared/clock';
import { mergeIncomingState } from '../../../shared/playback';
import type {
  ClientMessage,
  ControllerCommand,
  NetworkSim,
  PlaybackState,
  ServerMessage,
} from '../../../shared/protocol';
import type { VideoInfo } from '../../../shared/videos';

export type ConnectionState = 'connecting' | 'connected' | 'disconnected';

export interface ConnectionSnapshot {
  connection: ConnectionState;
  clientId: string | null;
  state: PlaybackState | null;
  videos: VideoInfo[];
  sim: NetworkSim | null;
  clockOffsetMs: number;
  clockUncertaintyMs: number;
}

type Listener = () => void;

const COMMAND_RETRY_MS = 400;
const HELLO_RETRY_MS = 2500;
const STALE_SOCKET_MS = 6000;
const CONNECT_TIMEOUT_MS = 8000;

function wsUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws`;
}

/**
 * WebSocket connection shared by the controller and display pages.
 * Handles hello, reconnection with backoff, NTP-style clock sync and
 * stale/out-of-order state rejection (by state version).
 */
export class SyncConnection {
  readonly role: 'controller' | 'display';
  readonly clock = new ClockSync();
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private messageHandlers = new Set<(msg: ServerMessage) => void>();
  private reconnectDelay = 500;
  private syncTimer: number | null = null;
  private burstLeft = 0;
  private lastInboundAt = Date.now();
  private watchdogTimer: number | null = null;
  private pendingCommands = new Map<string, { command: ControllerCommand; sentAt: number; attempts: number }>();
  private commandCounter = 0;
  private requestedId: string | null;

  snapshot: ConnectionSnapshot = {
    connection: 'connecting',
    clientId: null,
    state: null,
    videos: [],
    sim: null,
    clockOffsetMs: 0,
    clockUncertaintyMs: 0,
  };

  constructor(role: 'controller' | 'display', requestedId?: string | null) {
    this.role = role;
    this.requestedId = requestedId ?? null;
    this.connect();
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ConnectionSnapshot => this.snapshot;

  onMessage(handler: (msg: ServerMessage) => void): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  /**
   * Send a controller command reliably: it is re-sent every
   * COMMAND_RETRY_MS until the server acknowledges it. The server
   * de-duplicates by command id, so retries never apply twice.
   */
  sendCommand(command: ControllerCommand): void {
    this.commandCounter += 1;
    const id = `${this.snapshot.clientId ?? 'c'}-${Date.now().toString(36)}-${this.commandCounter}`;
    this.pendingCommands.set(id, { command, sentAt: 0, attempts: 0 });
    this.flushCommands(true);
  }

  private flushCommands(force = false): void {
    const now = Date.now();
    for (const [id, pending] of this.pendingCommands) {
      if (force || now - pending.sentAt >= COMMAND_RETRY_MS) {
        pending.sentAt = now;
        pending.attempts += 1;
        this.send({ type: 'command', id, command: pending.command });
      }
    }
  }

  /** Debug helper: close the socket as if the network dropped it. */
  simulateDrop(): void {
    this.ws?.close();
  }

  /** Estimated current server time. */
  serverNow(): number {
    return this.clock.toServerTime(Date.now());
  }

  send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private update(patch: Partial<ConnectionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const l of this.listeners) l();
  }

  private connect(): void {
    // Mark any previous socket as superseded so its close handler cannot
    // schedule a second, parallel reconnect loop.
    const previous = this.ws;
    this.ws = null;
    previous?.close();
    const ws = new WebSocket(wsUrl());
    this.ws = ws;
    this.lastInboundAt = Date.now();
    this.clock.reset();
    this.startWatchdog();

    ws.onopen = () => {
      this.reconnectDelay = 500;
      this.send({ type: 'hello', role: this.role, clientId: this.requestedId ?? undefined });
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      this.lastInboundAt = Date.now();
      let msg: ServerMessage;
      try {
        msg = JSON.parse(event.data as string) as ServerMessage;
      } catch {
        return;
      }
      this.handle(msg);
      for (const h of this.messageHandlers) h(msg);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.stopClockSync();
      this.ws = null;
      this.update({ connection: 'disconnected' });
      setTimeout(() => this.connect(), this.reconnectDelay);
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, 5000);
    };
  }

  private handle(msg: ServerMessage): void {
    switch (msg.type) {
      case 'welcome': {
        // Remember the assigned id so a reconnect keeps the same identity.
        this.requestedId = msg.clientId;
        this.acceptState(msg.state);
        this.update({
          connection: 'connected',
          clientId: msg.clientId,
          videos: msg.videos,
          sim: msg.sim,
        });
        this.startClockSync();
        this.flushCommands(true);
        break;
      }
      case 'time_sync_reply': {
        const t3 = Date.now();
        this.clock.addSample(computeSample(msg.t0, msg.serverTime, t3));
        this.update({
          clockOffsetMs: this.clock.offsetMs,
          clockUncertaintyMs: this.clock.uncertaintyMs,
        });
        break;
      }
      case 'state':
        this.acceptState(msg.state);
        break;
      case 'sim':
        this.update({ sim: msg.sim });
        break;
      case 'command_ack':
        this.pendingCommands.delete(msg.id);
        break;
    }
  }

  private acceptState(state: PlaybackState): void {
    // A reconnecting client may receive an older welcome after a newer state
    // if messages were reordered by jitter; versions make this safe.
    const merged = mergeIncomingState(state, this.snapshot.state);
    if (merged) this.update({ state: merged });
  }

  /**
   * Half-open sockets: if the network drops silently (laptop sleep, Wi-Fi
   * change), the browser may not fire `close` for a long time. The server
   * sends a state heartbeat every second, so if nothing arrives for
   * STALE_SOCKET_MS we assume the socket is dead, close it and reconnect.
   * We also re-send hello on the same socket after HELLO_RETRY_MS without
   * traffic, which makes the server reply with a fresh snapshot.
   */
  private startWatchdog(): void {
    if (this.watchdogTimer != null) return;
    this.watchdogTimer = window.setInterval(() => {
      const ws = this.ws;
      if (!ws) return;
      this.flushCommands();
      const silent = Date.now() - this.lastInboundAt;
      if (ws.readyState === WebSocket.OPEN) {
        if (silent > STALE_SOCKET_MS) {
          ws.close();
        } else if (silent > HELLO_RETRY_MS) {
          this.send({ type: 'hello', role: this.role, clientId: this.requestedId ?? undefined });
        }
      } else if (ws.readyState === WebSocket.CONNECTING && silent > CONNECT_TIMEOUT_MS) {
        ws.close();
      }
    }, 1000);
  }

  private startClockSync(): void {
    this.stopClockSync();
    // Burst of probes right after connecting, then one every 2 s.
    this.burstLeft = 8;
    const probe = () => {
      this.send({ type: 'time_sync', t0: Date.now() });
      const delay = this.burstLeft > 0 ? 150 : 2000;
      this.burstLeft -= 1;
      this.syncTimer = window.setTimeout(probe, delay);
    };
    probe();
  }

  private stopClockSync(): void {
    if (this.syncTimer != null) window.clearTimeout(this.syncTimer);
    this.syncTimer = null;
  }
}
