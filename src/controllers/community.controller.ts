import type { Response } from 'express';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { pool } from '../db/sqlite';
import { ApiError } from '../middleware/error-handler';
import type { AuthenticatedRequest } from '../middleware/auth';

const MAX_COMMUNITY_PHOTO_BYTES = 768 * 1024;
const MAX_COMMUNITY_PHOTO_DATA_URL_LENGTH = 1_100_000;
const communityCategories = ['pothole', 'rough-road', 'speed-bump', 'debris', 'flooding', 'other'] as const;

const feedQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(50).default(20),
});

const createPostSchema = z.object({
  caption: z.string().trim().max(280).default(''),
  category: z.enum(communityCategories).default('other'),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  timestamp: z.number().int().positive(),
  severity: z.enum(['moderate', 'severe', 'alarming']),
  gForce: z.number().min(0).max(20),
  photoDataUrl: z.string().optional(),
});

interface CommunityPostRow {
  id: string;
  author_username: string;
  caption: string;
  category: (typeof communityCategories)[number];
  latitude: number;
  longitude: number;
  timestamp: number;
  severity: 'moderate' | 'severe' | 'alarming';
  g_force: number;
  photo_key: string | null;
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
    category: row.category,
    latitude: row.latitude,
    longitude: row.longitude,
    timestamp: row.timestamp,
    severity: row.severity,
    gForce: row.g_force,
    photoKey: row.photo_key,
    createdAt: row.created_at,
  };
}

interface DecodedCommunityPhoto {
  bytes: Uint8Array;
  contentType: string;
  extension: string;
}

export function decodeCommunityPhoto(dataUrl: string): DecodedCommunityPhoto {
  if (dataUrl.length > MAX_COMMUNITY_PHOTO_DATA_URL_LENGTH) {
    throw new ApiError(413, 'Photos must be smaller than 768 KiB after compression.');
  }

  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match || match[2].length % 4 !== 0) {
    throw new ApiError(400, 'Upload a valid JPEG, PNG, or WebP photo.');
  }

  let binary: string;
  try {
    binary = atob(match[2]);
  } catch {
    throw new ApiError(400, 'Upload a valid JPEG, PNG, or WebP photo.');
  }
  if (binary.length === 0) {
    throw new ApiError(400, 'The selected photo is empty.');
  }
  if (binary.length > MAX_COMMUNITY_PHOTO_BYTES) {
    throw new ApiError(413, 'Photos must be smaller than 768 KiB after compression.');
  }

  const format = match[1];
  return {
    bytes: Uint8Array.from(binary, (character) => character.charCodeAt(0)),
    contentType: `image/${format}`,
    extension: format === 'jpeg' ? 'jpg' : format,
  };
}

async function removeUploadedPhoto(bucket: R2Bucket, photoKey: string): Promise<void> {
  try {
    await bucket.delete(`community/${photoKey}`);
  } catch (error) {
    console.error('BumpAlert: failed to remove an orphaned community photo', error);
  }
}

export async function listCommunityPosts(req: AuthenticatedRequest, res: Response): Promise<void> {
  const query = feedQuerySchema.parse(req.query);
  const offset = (query.page - 1) * query.limit;
  const [postsResult, countResult] = await Promise.all([
    pool.query<CommunityPostRow>(
      `SELECT p.id, u.username AS author_username, p.caption, p.category, p.latitude, p.longitude,
              p.timestamp, p.severity, p.g_force, p.photo_key, p.created_at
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

export async function readCommunityPhoto(req: AuthenticatedRequest, res: Response): Promise<void> {
  const photoKey = z.string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/i)
    .parse(req.params.photoKey);
  const bucket = req.app.locals.communityImages as R2Bucket | undefined;
  if (!bucket) {
    throw new ApiError(503, 'Community photo storage is not configured.');
  }

  const image = await bucket.get(`community/${photoKey}`);
  if (!image) {
    throw new ApiError(404, 'Photo not found.');
  }

  res.setHeader('Content-Type', image.httpMetadata?.contentType ?? 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(200).send(Buffer.from(await image.arrayBuffer()));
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

  const photo = payload.photoDataUrl ? decodeCommunityPhoto(payload.photoDataUrl) : null;
  const photoKey = photo ? `${randomUUID()}.${photo.extension}` : null;
  const bucket = req.app.locals.communityImages as R2Bucket | undefined;
  if (photo && !bucket) {
    throw new ApiError(503, 'Community photo storage is not configured.');
  }
  if (photo && bucket && photoKey) {
    await bucket.put(`community/${photoKey}`, photo.bytes, {
      httpMetadata: {
        contentType: photo.contentType,
        cacheControl: 'public, max-age=31536000, immutable',
      },
    });
  }

  const coordinates = approximateCommunityCoordinates(payload.latitude, payload.longitude);
  let result: { rows: CommunityPostInsertRow[] };
  try {
    result = await pool.query<CommunityPostInsertRow>(
      `INSERT INTO community_posts (user_id, caption, latitude, longitude, timestamp, severity, g_force, photo_key, category)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, caption, latitude, longitude, timestamp, severity, g_force, photo_key, category, created_at`,
      [
        user.id,
        payload.caption,
        coordinates.latitude,
        coordinates.longitude,
        roundCommunityEventTimestamp(payload.timestamp),
        payload.severity,
        payload.gForce,
        photoKey,
        payload.category,
      ],
    );
  } catch (error) {
    if (bucket && photoKey) {
      await removeUploadedPhoto(bucket, photoKey);
    }
    throw error;
  }

  const row = result.rows[0];
  if (!row) {
    if (bucket && photoKey) {
      await removeUploadedPhoto(bucket, photoKey);
    }
    throw new Error('Community post was not returned after insert.');
  }

  res.status(201).json({
    post: serializePost({ ...row, author_username: user.username }),
  });
}
