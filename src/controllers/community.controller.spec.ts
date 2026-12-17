import { describe, expect, it } from 'vitest';
import { approximateCommunityCoordinates, roundCommunityEventTimestamp } from './community.controller';

describe('approximateCommunityCoordinates', () => {
  it('rounds coordinates to three decimal places before public storage', () => {
    expect(approximateCommunityCoordinates(28.613927, 77.209022)).toEqual({
      latitude: 28.614,
      longitude: 77.209,
    });
  });

  it('keeps rounded coordinates within valid geographic bounds', () => {
    expect(approximateCommunityCoordinates(89.9999, -179.9999)).toEqual({
      latitude: 90,
      longitude: -180,
    });
  });
});

describe('roundCommunityEventTimestamp', () => {
  it('rounds public event times down to a 15-minute interval', () => {
    const timestamp = new Date('2026-12-17T09:29:00Z').getTime();
    expect(roundCommunityEventTimestamp(timestamp)).toBe(new Date('2026-12-17T09:15:00Z').getTime());
  });
});
