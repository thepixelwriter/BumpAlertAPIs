import { describe, expect, it } from 'vitest';
import { usernameSchema, usernameStem } from './username';

describe('usernameSchema', () => {
  it('trims and normalizes usernames for case-insensitive uniqueness', () => {
    expect(usernameSchema.parse('  Road.Alert_7  ')).toBe('road.alert_7');
  });

  it('rejects handles outside the supported character and length rules', () => {
    expect(usernameSchema.safeParse('two words').success).toBe(false);
    expect(usernameSchema.safeParse('ab').success).toBe(false);
    expect(usernameSchema.safeParse('a'.repeat(31)).success).toBe(false);
  });
});

describe('usernameStem', () => {
  it('creates a safe fallback stem for imported identity names', () => {
    expect(usernameStem('Road User!')).toBe('roaduser');
    expect(usernameStem('🙂')).toBe('roaduser');
  });
});
