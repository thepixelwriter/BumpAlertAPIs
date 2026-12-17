import type { Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configureDatabase, type D1DatabaseLike } from '../db/sqlite';
import { getPasswordVersion, signToken } from '../utils/security';
import { requireAuth, type AuthenticatedRequest } from './auth';

const currentPasswordHash = 'current-password-hash';
const sessionId = 'session-1';

function makeRequest(passwordVersion: string, tokenSessionId?: string): AuthenticatedRequest {
  return {
    headers: {
      authorization: `Bearer ${signToken({
        userId: 'user-1',
        email: 'rider@example.test',
        name: 'Rider',
        passwordVersion,
        ...(tokenSessionId ? { sessionId: tokenSessionId } : {}),
      })}`,
    },
  } as AuthenticatedRequest;
}

describe('requireAuth', () => {
  let sessionActive: boolean;

  beforeEach(() => {
    sessionActive = true;
    const database: D1DatabaseLike = {
      prepare() {
        let parameters: unknown[] = [];
        const statement = {
          bind(...values: unknown[]) {
            parameters = values;
            return statement;
          },
          async all<T>() {
            const activeSessionId = sessionActive && parameters[1] === sessionId ? sessionId : null;
            return {
              results: [{
                password_hash: currentPasswordHash,
                username: 'roaduser1',
                session_id: activeSessionId,
              } as T],
            };
          },
        };
        return statement;
      },
      async exec() {},
    };
    configureDatabase(database);
  });

  it('allows a token that matches the account password version', async () => {
    const request = makeRequest(getPasswordVersion(currentPasswordHash), sessionId);
    const next = vi.fn();

    await new Promise<void>((resolve) => {
      requireAuth(request, {} as Response, (error?: unknown) => {
        if (error) {
          next(error);
        } else {
          next();
        }
        resolve();
      });
    });

    expect(next).toHaveBeenCalledWith();
    expect(request.user?.id).toBe('user-1');
    expect(request.user?.username).toBe('roaduser1');
    expect(request.user?.sessionId).toBe(sessionId);
  });

  it('rejects a token issued before the account password changed', async () => {
    const request = makeRequest(getPasswordVersion('previous-password-hash'), sessionId);
    const next = vi.fn();

    await new Promise<void>((resolve) => {
      requireAuth(request, {} as Response, (error?: unknown) => {
        next(error);
        resolve();
      });
    });

    expect(next).toHaveBeenCalledWith(expect.objectContaining({
      statusCode: 401,
      message: 'Your session is no longer valid. Sign in again.',
    }));
  });

  it('rejects a revoked persistent session', async () => {
    sessionActive = false;
    const request = makeRequest(getPasswordVersion(currentPasswordHash), sessionId);
    const next = vi.fn();

    await new Promise<void>((resolve) => {
      requireAuth(request, {} as Response, (error?: unknown) => {
        next(error);
        resolve();
      });
    });

    expect(next).toHaveBeenCalledWith(expect.objectContaining({
      statusCode: 401,
      message: 'Your session is no longer valid. Sign in again.',
    }));
  });

  it('continues accepting unexpired legacy tokens during client upgrades', async () => {
    const request = makeRequest(getPasswordVersion(currentPasswordHash));
    const next = vi.fn();

    await new Promise<void>((resolve) => {
      requireAuth(request, {} as Response, (error?: unknown) => {
        if (error) {
          next(error);
        } else {
          next();
        }
        resolve();
      });
    });

    expect(next).toHaveBeenCalledWith();
  });
});
