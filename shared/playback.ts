import type { ControllerCommand, PlaybackState } from './protocol';

/**
 * Expected playback position at a given server time.
 *
 *   expected(t) = anchorPosition + (playing ? (t - anchorServerTime) * rate : 0)
 *
 * clamped to [0, duration]. Because the position is derived from an anchor
 * and the server clock, the server never has to "tick" the position: every
 * client computes the same expected position for the same server time.
 */
export function expectedPosition(state: PlaybackState, serverTimeMs: number): number {
  let pos = state.anchorPositionMs;
  if (state.playing) {
    pos += Math.max(0, serverTimeMs - state.anchorServerTimeMs) * state.rate;
  }
  if (state.durationMs != null) pos = Math.min(pos, state.durationMs);
  return Math.max(0, pos);
}

/** True when a playing session has reached the end of the media. */
export function reachedEnd(state: PlaybackState, serverTimeMs: number): boolean {
  return (
    state.playing &&
    state.durationMs != null &&
    expectedPosition(state, serverTimeMs) >= state.durationMs
  );
}

function clampPosition(pos: number, durationMs: number | null): number {
  if (!Number.isFinite(pos)) return 0;
  pos = Math.max(0, pos);
  return durationMs != null ? Math.min(pos, durationMs) : pos;
}

/**
 * Pure reducer for controller commands. Every command re-anchors the timeline
 * at `now` (server time) and bumps the version, so the anchor is always
 * consistent with the latest command.
 */
export function applyCommand(
  state: PlaybackState,
  command: ControllerCommand,
  now: number,
): PlaybackState {
  const current = expectedPosition(state, now);
  const next: PlaybackState = {
    ...state,
    version: state.version + 1,
    anchorPositionMs: current,
    anchorServerTimeMs: now,
  };

  switch (command.type) {
    case 'select':
      return {
        ...next,
        videoId: command.videoId,
        playing: false,
        anchorPositionMs: 0,
        durationMs: null,
      };
    case 'play': {
      // Pressing play at the end restarts from the beginning.
      const atEnd = state.durationMs != null && current >= state.durationMs;
      return { ...next, playing: true, anchorPositionMs: atEnd ? 0 : current };
    }
    case 'pause':
      return { ...next, playing: false };
    case 'seek':
      return { ...next, anchorPositionMs: clampPosition(command.positionMs, state.durationMs) };
    case 'restart':
      return { ...next, anchorPositionMs: 0 };
  }
}

/** Pause automatically when playback runs past the end of the media. */
export function pauseAtEnd(state: PlaybackState, now: number): PlaybackState {
  if (!reachedEnd(state, now)) return state;
  return {
    ...state,
    version: state.version + 1,
    playing: false,
    anchorPositionMs: state.durationMs ?? state.anchorPositionMs,
    anchorServerTimeMs: now,
  };
}

/**
 * Accept an incoming state only if it is newer than what we already have.
 * Protects against late or out-of-order deliveries (e.g. simulated jitter
 * reordering two messages).
 */
export function isNewerState(incoming: PlaybackState, current: PlaybackState | null): boolean {
  return current == null || incoming.version > current.version;
}

/**
 * Merge an incoming state into the current one.
 *
 * - Newer version: take it.
 * - Same version: the server may have learned the media duration after the
 *   last command (duration is reported by displays and does not bump the
 *   version). Take the duration from the incoming copy, otherwise a client
 *   that already has this version would never learn the duration, and the
 *   controller's seek slider would stay disabled after a video change.
 * - Older version: ignore (late / out-of-order delivery).
 *
 * Returns the state to use, or null if nothing changed.
 */
export function mergeIncomingState(
  incoming: PlaybackState,
  current: PlaybackState | null,
): PlaybackState | null {
  if (current == null || incoming.version > current.version) return incoming;
  if (
    incoming.version === current.version &&
    incoming.videoId === current.videoId &&
    current.durationMs == null &&
    incoming.durationMs != null
  ) {
    return { ...current, durationMs: incoming.durationMs };
  }
  return null;
}
