import { z } from 'zod';

export const usernameSchema = z.string()
  .trim()
  .min(3, 'Username must be at least 3 characters.')
  .max(30, 'Username must be 30 characters or fewer.')
  .regex(/^[A-Za-z0-9._]+$/, 'Use only letters, numbers, periods, and underscores.')
  .transform((value) => value.toLowerCase());

export function usernameStem(value: string): string {
  const stem = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._]/g, '')
    .replace(/[._]{2,}/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 21);
  return stem.length >= 3 ? stem : 'roaduser';
}
