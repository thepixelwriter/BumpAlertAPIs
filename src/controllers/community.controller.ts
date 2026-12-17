import type { Response } from 'express';
import { z } from 'zod';
import { pool } from '../db/sqlite';
import { ApiError } from '../middleware/error-handler';
import type { AuthenticatedRequest } from '../middleware/auth';

const feedQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(50).default(20),
});

const createPostSchema = z.object({
  caption: z.string().trim().max(280).default(''),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  timestamp: z.number().int().positive(),
  severity: z.enum(['moderate', 'severe', 'alarming']),
  gForce: z.number().min(0).max(20),
});

interface CommunityPostRow {
  id: string;
  author_username: string;
  caption: string;
  latitude: number;
  longitude: number;
  timestamp: number;
  severity: 'moderate' | 'severe' | 'alarming';
  g_force: number;
  created_at: string;
}

interface CommunityPostInsertRow extends Omit<CommunityPostRow, 'author_username'> {}

export function approximateCommunityCoordinates(latitude: number, longitude: number): {
  latitude: number;
  longitude: number;
} {
  return {
    latitude: Math.round(latitude * 1000) / 1000,
    longitude: Math.round(longitude * 1000) / 1000,
  };
}

export function roundCommunityEventTimestamp(timestamp: number): number {
  const fifteenMinutes = 15 * 60 * 1000;
  return Math.floor(timestamp / fifteenMinutes) * fifteenMinutes;
}

function serializePost(row: CommunityPostRow) {
  return {
    id: row.id,
    authorUsername: row.author_username,
    caption: row.caption,
    latitude: row.latitude,
    longitude: row.longitude,
    timestamp: row.timestamp,
    severity: row.severity,
    gForce: row.g_force,
    createdAt: row.created_at,
  };
}

export async function listCommunityPosts(req: AuthenticatedRequest, res: Response): Promise<void> {
  const query = feedQuerySchema.parse(req.query);
  const offset = (query.page - 1) * query.limit;
  const [postsResult, countResult] = await Promise.all([
    pool.query<CommunityPostRow>(
      `SELECT p.id, u.username AS author_username, p.caption, p.latitude, p.longitude,
              p.timestamp, p.severity, p.g_force, p.created_at
       FROM community_posts p
       JOIN users u ON u.id = p.user_id
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT $1 OFFSET $2`,
      [query.limit, offset],
    ),
    pool.query<{ total: number }>('SELECT CAST(COUNT(*) AS INTEGER) AS total FROM community_posts'),
  ]);

  const count = countResult.rows[0];
  if (!count) {
    throw new Error('Community feed count was not returned.');
  }

  res.json({
    page: query.page,
    limit: query.limit,
    total: count.total,
    posts: postsResult.rows.map(serializePost),
  });
}

export async function createCommunityPost(req: AuthenticatedRequest, res: Response): Promise<void> {
  const payload = createPostSchema.parse(req.body);
  const user = req.user;
  if (!user) {
    throw new ApiError(401, 'Authentication required');
  }

  const recentPosts = await pool.query<{ total: number }>(
    `SELECT CAST(COUNT(*) AS INTEGER) AS total FROM community_posts
     WHERE user_id = $1 AND created_at >= datetime('now', '-1 hour')`,
    [user.id],
  );
  const recentPostCount = recentPosts.rows[0];
  if (!recentPostCount) {
    throw new Error('Community posting limit count was not returned.');
  }
  if (recentPostCount.total >= 25) {
    throw new ApiError(429, 'You have reached the hourly community posting limit.');
  }

  const coordinates = approximateCommunityCoordinates(payload.latitude, payload.longitude);
  const result = await pool.query<CommunityPostInsertRow>(
    `INSERT INTO community_posts (user_id, caption, latitude, longitude, timestamp, severity, g_force)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, caption, latitude, longitude, timestamp, severity, g_force, created_at`,
    [
      user.id,
      payload.caption,
      coordinates.latitude,
      coordinates.longitude,
      roundCommunityEventTimestamp(payload.timestamp),
      payload.severity,
      payload.gForce,
    ],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error('Community post was not returned after insert.');
  }

  res.status(201).json({
    post: serializePost({ ...row, author_username: user.username }),
  });
}
