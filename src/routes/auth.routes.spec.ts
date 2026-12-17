import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { configureDatabase, type D1DatabaseLike } from '../db/sqlite';
import { hashPassword, verifyToken } from '../utils/security';

const user = {
  id: 'user-1',
  name: 'Road Rider',
  username: 'road_rider',
  email: 'rider@example.test',
  provider: 'local',
  google_id: null,
  avatar_url: null,
  password_hash: hashPassword('correct-horse-battery'),
};

describe('persistent auth sessions', () => {
  let server: Server;
  let baseUrl: string;
  let sessionId: string | null;
  let sessionRevoked: boolean;
  let usernameChangesUsed: number;
  let currentUsername: string;

  beforeAll(async () => {
    server = createServer(createApp());
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string') {
          throw new Error('Could not determine test server address');
        }
        baseUrl = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    sessionId = null;
    sessionRevoked = false;
    usernameChangesUsed = 0;
    currentUsername = user.username;
    const database: D1DatabaseLike = {
      prepare(query) {
        let parameters: unknown[] = [];
        const statement = {
          bind(...values: unknown[]) {
            parameters = values;
            return statement;
          },
          async all<T>() {
            if (query.startsWith('INSERT INTO auth_sessions')) {
              sessionId = String(parameters[0]);
              return { results: [] };
            }
            if (query.startsWith('UPDATE auth_sessions')) {
              if (parameters[0] === sessionId) {
                sessionRevoked = true;
              }
              return { results: [] };
            }
            if (query.startsWith('SELECT username_changes_used FROM users')) {
              return { results: [{ username_changes_used: usernameChangesUsed } as T] };
            }
            if (query.startsWith('UPDATE users') && query.includes('username_changes_used = username_changes_used + 1')) {
              if (usernameChangesUsed >= Number(parameters[2])) {
                return { results: [] };
              }
              currentUsername = String(parameters[0]);
              usernameChangesUsed += 1;
              return {
                results: [{
                  username: currentUsername,
                  username_changes_used: usernameChangesUsed,
                } as T],
              };
            }
            if (query.includes('SELECT id FROM users WHERE username = $1 COLLATE NOCASE AND id != $2')) {
              return { results: [] };
            }
            if (query.includes('LEFT JOIN auth_sessions')) {
              const activeSession = !sessionRevoked && parameters[1] === sessionId ? sessionId : null;
              return {
                results: [{
                  password_hash: user.password_hash,
                  username: currentUsername,
                  session_id: activeSession,
                } as T],
              };
            }
            if (query.includes('FROM users WHERE username = $1 COLLATE NOCASE')) {
              return { results: [{ ...user, username: currentUsername } as T] };
            }
            return { results: [] };
          },
        };
        return statement;
      },
      async exec() {},
    };
    configureDatabase(database);
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  });

  it('keeps a login active until the user signs out, then revokes that device session', async () => {
    const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: user.username, password: 'correct-horse-battery' }),
    });
    expect(loginResponse.status).toBe(200);
    const auth = await loginResponse.json() as { token: string };
    const token = verifyToken(auth.token);

    expect(token.sessionId).toBeTruthy();
    expect(token).not.toHaveProperty('exp');

    const headers = { Authorization: `Bearer ${auth.token}` };
    const validSession = await fetch(`${baseUrl}/api/auth/session`, { headers });
    expect(validSession.status).toBe(200);

    const logoutResponse = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(logoutResponse.status).toBe(204);

    const revokedSession = await fetch(`${baseUrl}/api/auth/session`, { headers });
    expect(revokedSession.status).toBe(401);
  });

  it('checks username availability and enforces the two-change account limit', async () => {
    const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: user.username, password: 'correct-horse-battery' }),
    });
    const auth = await loginResponse.json() as { token: string };
    const headers = { Authorization: `Bearer ${auth.token}` };
    const availabilityUrl = (username: string) =>
      `${baseUrl}/api/auth/username-availability?${new URLSearchParams({ username })}`;

    const firstCheck = await fetch(availabilityUrl('road_rider_1'), { headers });
    expect(await firstCheck.json()).toEqual({ available: true, remainingChanges: 2 });

    const firstChange = await fetch(`${baseUrl}/api/auth/username`, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'road_rider_1' }),
    });
    expect(firstChange.status).toBe(200);
    expect(await firstChange.json()).toEqual({ username: 'road_rider_1', remainingChanges: 1 });

    const secondChange = await fetch(`${baseUrl}/api/auth/username`, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'road_rider_2' }),
    });
    expect(secondChange.status).toBe(200);
    expect(await secondChange.json()).toEqual({ username: 'road_rider_2', remainingChanges: 0 });

    const thirdChange = await fetch(`${baseUrl}/api/auth/username`, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'road_rider_3' }),
    });
    expect(thirdChange.status).toBe(409);
  });
});
