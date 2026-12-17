import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { configureDatabase, type D1DatabaseLike } from '../db/sqlite';
import { getPasswordVersion, signToken } from '../utils/security';

const user = {
  id: 'photo-user',
  username: 'road_rider',
  email: 'rider@example.test',
  name: 'Road Rider',
  password_hash: 'test-password-hash',
};

describe('community photo storage', () => {
  let server: Server;
  let baseUrl: string;
  let uploadedKey: string | null;
  let uploadedBytes: Uint8Array | null;

  beforeAll(async () => {
    const app = createApp();
    app.locals.communityImages = {
      async put(key: string, value: Uint8Array) {
        uploadedKey = key;
        uploadedBytes = new Uint8Array(value);
        return {};
      },
      async get(key: string) {
        if (key !== uploadedKey || !uploadedBytes) {
          return null;
        }
        const bytes = new Uint8Array(uploadedBytes);
        return {
          httpMetadata: { contentType: 'image/jpeg' },
          async arrayBuffer() {
            return bytes.buffer;
          },
        };
      },
      async delete(key: string) {
        if (key === uploadedKey) {
          uploadedKey = null;
          uploadedBytes = null;
        }
      },
    };
    server = createServer(app);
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
    uploadedKey = null;
    uploadedBytes = null;
    const database: D1DatabaseLike = {
      prepare(query) {
        let parameters: unknown[] = [];
        const statement = {
          bind(...values: unknown[]) {
            parameters = values;
            return statement;
          },
          async all<T>() {
            if (query.includes('LEFT JOIN auth_sessions')) {
              return {
                results: [{
                  password_hash: user.password_hash,
                  username: user.username,
                  session_id: null,
                } as T],
              };
            }
            if (query.startsWith('SELECT CAST(COUNT(*) AS INTEGER) AS total FROM community_posts')) {
              return { results: [{ total: 0 } as T] };
            }
            if (query.startsWith('INSERT INTO community_posts')) {
              return {
                results: [{
                  id: 'post-id',
                  caption: parameters[1],
                  latitude: parameters[2],
                  longitude: parameters[3],
                  timestamp: parameters[4],
                  severity: parameters[5],
                  g_force: parameters[6],
                  photo_key: parameters[7],
                  category: parameters[8],
                  created_at: '2026-12-17 10:00:00',
                } as T],
              };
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

  it('stores the photo in R2 and serves it from the public photo endpoint', async () => {
    const token = signToken({
      userId: user.id,
      email: user.email,
      name: user.name,
      passwordVersion: getPasswordVersion(user.password_hash),
    });
    const response = await fetch(`${baseUrl}/api/community/posts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        caption: 'Road alert',
        latitude: 28.613927,
        longitude: 77.209022,
        timestamp: Date.now(),
        severity: 'moderate',
        gForce: 2.1,
        category: 'pothole',
        photoDataUrl: 'data:image/jpeg;base64,ZmFrZQ==',
      }),
    });
    expect(response.status).toBe(201);
    const body = await response.json() as { post: { photoKey: string; category: string } };
    expect(body.post.category).toBe('pothole');
    expect(uploadedKey).toBe(`community/${body.post.photoKey}`);

    const imageResponse = await fetch(`${baseUrl}/api/community/images/${body.post.photoKey}`);
    expect(imageResponse.status).toBe(200);
    expect(imageResponse.headers.get('content-type')).toBe('image/jpeg');
    expect(imageResponse.headers.get('cache-control')).toContain('immutable');
    expect(new TextDecoder().decode(await imageResponse.arrayBuffer())).toBe('fake');
  });

  it('defaults legacy community posts to the other hazard category', async () => {
    const token = signToken({
      userId: user.id,
      email: user.email,
      name: user.name,
      passwordVersion: getPasswordVersion(user.password_hash),
    });
    const response = await fetch(`${baseUrl}/api/community/posts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        caption: 'Legacy road update',
        latitude: 28.613927,
        longitude: 77.209022,
        timestamp: Date.now(),
        severity: 'moderate',
        gForce: 0,
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json() as { post: { category: string } };
    expect(body.post.category).toBe('other');
  });
});
