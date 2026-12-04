import { describe, expect, it } from 'vitest';
import {
  applyCommand,
  expectedPosition,
  isNewerState,
  mergeIncomingState,
  pauseAtEnd,
  reachedEnd,
} from '../shared/playback';
import type { PlaybackState } from '../shared/protocol';

const base: PlaybackState = {
  version: 1,
  videoId: 'bbb',
  playing: false,
  anchorPositionMs: 0,
  anchorServerTimeMs: 1000,
  rate: 1,
  durationMs: 60000,
};

describe('expectedPosition', () => {
  it('stays fixed while paused', () => {
    const s = { ...base, anchorPositionMs: 5000 };
    expect(expectedPosition(s, 1000)).toBe(5000);
    expect(expectedPosition(s, 99999)).toBe(5000);
  });

  it('advances with server time while playing', () => {
    const s = { ...base, playing: true, anchorPositionMs: 5000 };
    expect(expectedPosition(s, 1000)).toBe(5000);
    expect(expectedPosition(s, 3500)).toBe(7500);
  });

  it('respects the session rate', () => {
    const s = { ...base, playing: true, rate: 2 };
    expect(expectedPosition(s, 2000)).toBe(2000);
  });

  it('clamps to the media duration and never goes negative', () => {
    const s = { ...base, playing: true, anchorPositionMs: 59000 };
    expect(expectedPosition(s, 11000)).toBe(60000);
    expect(expectedPosition({ ...base, anchorPositionMs: -10 }, 1000)).toBe(0);
  });
});

describe('applyCommand', () => {
  it('play anchors at the current expected position and bumps the version', () => {
    const s = applyCommand({ ...base, anchorPositionMs: 2000 }, { type: 'play' }, 1500);
    expect(s.playing).toBe(true);
    expect(s.anchorPositionMs).toBe(2000);
    expect(s.anchorServerTimeMs).toBe(1500);
    expect(s.version).toBe(2);
  });

  it('pause freezes the position where playback was', () => {
    const playing = { ...base, playing: true, anchorPositionMs: 1000 };
    const paused = applyCommand(playing, { type: 'pause' }, 4000);
    expect(paused.playing).toBe(false);
    expect(paused.anchorPositionMs).toBe(4000);
    expect(expectedPosition(paused, 20000)).toBe(4000);
  });

  it('seek keeps the playing/paused state', () => {
    const playing = { ...base, playing: true };
    const s = applyCommand(playing, { type: 'seek', positionMs: 30000 }, 2000);
    expect(s.playing).toBe(true);
    expect(expectedPosition(s, 3000)).toBe(31000);
  });

  it('seek clamps into [0, duration]', () => {
    expect(applyCommand(base, { type: 'seek', positionMs: -5 }, 2000).anchorPositionMs).toBe(0);
    expect(applyCommand(base, { type: 'seek', positionMs: 999999 }, 2000).anchorPositionMs).toBe(60000);
  });

  it('restart goes to 0 and keeps playing', () => {
    const playing = { ...base, playing: true, anchorPositionMs: 20000 };
    const s = applyCommand(playing, { type: 'restart' }, 5000);
    expect(s.anchorPositionMs).toBe(0);
    expect(s.playing).toBe(true);
  });

  it('select switches video, resets to 0 paused and clears duration', () => {
    const playing = { ...base, playing: true, anchorPositionMs: 20000 };
    const s = applyCommand(playing, { type: 'select', videoId: 'sintel' }, 5000);
    expect(s).toMatchObject({ videoId: 'sintel', playing: false, anchorPositionMs: 0, durationMs: null });
  });

  it('play at the end restarts from the beginning', () => {
    const ended = { ...base, anchorPositionMs: 60000 };
    const s = applyCommand(ended, { type: 'play' }, 5000);
    expect(s.playing).toBe(true);
    expect(s.anchorPositionMs).toBe(0);
  });
});

describe('end of media', () => {
  it('auto-pauses at the end', () => {
    const playing = { ...base, playing: true, anchorPositionMs: 59000 };
    expect(reachedEnd(playing, 1500)).toBe(false);
    expect(reachedEnd(playing, 2000)).toBe(true);
    const s = pauseAtEnd(playing, 3000);
    expect(s.playing).toBe(false);
    expect(s.anchorPositionMs).toBe(60000);
    expect(s.version).toBe(2);
  });

  it('does nothing when the duration is unknown', () => {
    const playing = { ...base, playing: true, durationMs: null };
    expect(pauseAtEnd(playing, 1e9)).toBe(playing);
  });
});

describe('isNewerState', () => {
  it('rejects stale and duplicate versions (late/out-of-order messages)', () => {
    const current = { ...base, version: 5 };
    expect(isNewerState({ ...base, version: 6 }, current)).toBe(true);
    expect(isNewerState({ ...base, version: 5 }, current)).toBe(false);
    expect(isNewerState({ ...base, version: 4 }, current)).toBe(false);
    expect(isNewerState({ ...base, version: 1 }, null)).toBe(true);
  });
});


describe('mergeIncomingState', () => {
  it('takes a newer version and ignores an older one', () => {
    const current = { ...base, version: 5 };
    expect(mergeIncomingState({ ...base, version: 6 }, current)).toMatchObject({ version: 6 });
    expect(mergeIncomingState({ ...base, version: 4 }, current)).toBeNull();
    expect(mergeIncomingState({ ...base, version: 1 }, null)).toMatchObject({ version: 1 });
  });

  it('fills in the duration from a same-version update', () => {
    const current = { ...base, version: 5, durationMs: null };
    const merged = mergeIncomingState({ ...base, version: 5, durationMs: 60000 }, current);
    expect(merged?.durationMs).toBe(60000);
  });

  it('does not overwrite a known duration or mix videos', () => {
    const known = { ...base, version: 5, durationMs: 30000 };
    expect(mergeIncomingState({ ...base, version: 5, durationMs: 60000 }, known)).toBeNull();
    const other = { ...base, version: 5, durationMs: null, videoId: 'bbb' };
    expect(mergeIncomingState({ ...base, version: 5, durationMs: 60000, videoId: 'sintel' }, other)).toBeNull();
  });
});
