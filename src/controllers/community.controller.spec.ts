import { describe, expect, it } from 'vitest';
import { approximateCommunityCoordinates, decodeCommunityPhoto, roundCommunityEventTimestamp } from './community.controller';

describe('decodeCommunityPhoto', () => {
  it('decodes supported compressed photo data URLs', () => {
    const photo = decodeCommunityPhoto('data:image/jpeg;base64,ZmFrZQ==');

    expect(photo.contentType).toBe('image/jpeg');
    expect(photo.extension).toBe('jpg');
    expect(Array.from(photo.bytes)).toEqual([102, 97, 107, 101]);
  });

  it('rejects unsupported image formats', () => {
    expect(() => decodeCommunityPhoto('data:image/svg+xml;base64,PHN2Zz4=')).toThrow('valid JPEG, PNG, or WebP');
  });

  it('rejects data URLs that exceed the compressed photo limit', () => {
    expect(() => decodeCommunityPhoto(`data:image/jpeg;base64,${'A'.repeat(1_100_000)}`))
      .toThrow('smaller than 768 KiB');
  });
});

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
