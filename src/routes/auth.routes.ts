import { Router } from 'express';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { pool } from '../db/sqlite';
import { ApiError } from '../middleware/error-handler';
import { asyncHandler } from '../middleware/async-handler';
import { requireAuth, type AuthenticatedRequest } from '../middleware/auth';
import { hashPassword, createResetToken, hashToken, signToken, comparePassword, getPasswordVersion } from '../utils/security';
import { usernameSchema, usernameStem } from '../utils/username';
import { env } from '../config/env';

const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  username: usernameSchema.optional(),
  email: z.string().trim().email(),
  password: z.string().min(8).max(128),
});

const loginSchema = z.object({
  identifier: z.string().trim().min(3).max(320).optional(),
  email: z.string().trim().email().optional(),
  password: z.string().min(8).max(128),
}).refine((value) => !!value.identifier || !!value.email, {
  path: ['identifier'],
  message: 'Enter your username or email.',
});

const usernameUpdateSchema = z.object({ username: usernameSchema });
const usernameAvailabilitySchema = z.object({ username: usernameSchema });
const MAX_USERNAME_CHANGES = 2;

const forgotPasswordSchema = z.object({
  email: z.string().trim().email(),
});

const resetPasswordSchema = z.object({
  token: z.string().min(10),
  password: z.string().min(8).max(128),
});

const googleSchema = z.object({
  credential: z.string().min(20),
  name: z.string().trim().min(2).max(100).optional(),
  email: z.string().trim().email().optional(),
  avatarUrl: z.string().url().optional(),
});

const router = Router();

router.get('/session', requireAuth, (_req, res) => {
  res.json({ valid: true });
});

interface AuthUserRow {
  id: string;
  name: string;
  username: string;
  email: string;
  provider: string;
  google_id: string | null;
  avatar_url: string | null;
  password_hash: string | null;
}

async function createAvailableUsername(seed: string): Promise<string> {
  const stem = usernameStem(seed);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 8);
    const username = `${stem.slice(0, 21)}_${suffix}`;
    const existing = await pool.query<{ id: string }>(
      'SELECT id FROM users WHERE username = $1 COLLATE NOCASE',
      [username],
    );
    if (existing.rows.length === 0) {
      return username;
    }
  }
  throw new Error('Unable to allocate a unique username.');
}

function toUserResponse(user: AuthUserRow) {
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    email: user.email,
    provider: user.provider,
    googleId: user.google_id ?? null,
    avatarUrl: user.avatar_url ?? null,
  };
}

async function createAuthResponse(user: AuthUserRow) {
  const sessionId = randomUUID();
  await pool.query('INSERT INTO auth_sessions (id, user_id) VALUES ($1, $2)', [sessionId, user.id]);
  const token = signToken({
    userId: user.id,
    email: user.email,
    name: user.name,
    passwordVersion: getPasswordVersion(user.password_hash),
    sessionId,
  });
  return { token, user: toUserResponse(user) };
}

router.post('/register', asyncHandler(async (req, res) => {
  const payload = registerSchema.parse(req.body);
  const username = payload.username ?? await createAvailableUsername(payload.name);

  const existingEmail = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE email = $1',
    [payload.email.toLowerCase()],
  );
  if (existingEmail.rows.length > 0) {
    throw new ApiError(409, 'An account already exists for this email');
  }
  const existingUsername = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE username = $1 COLLATE NOCASE',
    [username],
  );
  if (existingUsername.rows.length > 0) {
    throw new ApiError(409, 'That username is already taken.');
  }

  const passwordHash = hashPassword(payload.password);
  const userResult = await pool.query<AuthUserRow>(
    `INSERT INTO users (name, username, email, password_hash, provider)
     VALUES ($1, $2, $3, $4, 'local')
     RETURNING id, name, username, email, provider, google_id, avatar_url, password_hash`,
    [payload.name.trim(), username, payload.email.toLowerCase(), passwordHash],
  );

  const user = userResult.rows[0];
  if (!user) {
    throw new Error('The new account was not returned after registration.');
  }
  res.status(201).json(await createAuthResponse(user));
}));

router.post('/login', asyncHandler(async (req, res) => {
  const payload = loginSchema.parse(req.body);
  const identifier = payload.identifier ?? payload.email ?? '';
  const isEmail = !identifier.startsWith('@') && identifier.includes('@');
  const loginValue = isEmail
    ? identifier.toLowerCase()
    : usernameSchema.parse(identifier.replace(/^@/, ''));

  const userResult = await pool.query<AuthUserRow>(
    `SELECT id, name, username, email, password_hash, provider, google_id, avatar_url
     FROM users WHERE ${isEmail ? 'email = $1' : 'username = $1 COLLATE NOCASE'}`,
    [loginValue],
  );

  const user = userResult.rows[0];
  if (!user || !user.password_hash || !comparePassword(payload.password, user.password_hash)) {
    throw new ApiError(401, 'Invalid username/email or password');
  }

  res.json(await createAuthResponse(user));
}));

router.post('/google', asyncHandler(async (req, res) => {
  const payload = googleSchema.parse(req.body);
  if (!env.googleClientId) {
    throw new ApiError(500, 'Google sign in is not configured on the server');
  }

  const client = new OAuth2Client(env.googleClientId);
  const ticket = await client.verifyIdToken({
    idToken: payload.credential,
    audience: env.googleClientId,
  });

  const googleUser = ticket.getPayload();
  if (!googleUser?.email) {
    throw new ApiError(401, 'Google authentication failed');
  }

  const email = googleUser.email.toLowerCase();
  const name = payload.name ?? googleUser.name ?? 'Google User';
  const avatarUrl = payload.avatarUrl ?? googleUser.picture ?? null;

  let userResult = await pool.query<AuthUserRow>(
    `SELECT id, name, username, email, provider, google_id, avatar_url, password_hash FROM users WHERE email = $1`,
    [email],
  );

  if (userResult.rows.length === 0) {
    const username = await createAvailableUsername(name);
    userResult = await pool.query(
      `INSERT INTO users (name, username, email, provider, google_id, avatar_url)
       VALUES ($1, $2, $3, 'google', $4, $5)
       RETURNING id, name, username, email, provider, google_id, avatar_url, password_hash`,
      [name, username, email, googleUser.sub, avatarUrl],
    );
  } else {
    userResult = await pool.query(
       `UPDATE users
         SET name = $1, google_id = COALESCE(google_id, $2), avatar_url = COALESCE($3, avatar_url), updated_at = CURRENT_TIMESTAMP
       WHERE email = $4
       RETURNING id, name, username, email, provider, google_id, avatar_url, password_hash`,
      [name, googleUser.sub, avatarUrl, email],
    );
  }

  const user = userResult.rows[0];
  if (!user) {
    throw new Error('The Google account was not returned after authentication.');
  }
  res.json(await createAuthResponse(user));
}));

router.post('/logout', requireAuth, asyncHandler(async (req, res) => {
  const user = (req as AuthenticatedRequest).user;
  if (user?.sessionId) {
    await pool.query(
      `UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [user.sessionId, user.id],
    );
  }
  res.status(204).end();
}));

router.get('/username-availability', requireAuth, asyncHandler(async (req, res) => {
  const { username } = usernameAvailabilitySchema.parse(req.query);
  const user = (req as AuthenticatedRequest).user;
  if (!user) {
    throw new ApiError(401, 'Authentication required');
  }

  const [accountResult, existing] = await Promise.all([
    pool.query<{ username_changes_used: number }>(
      'SELECT username_changes_used FROM users WHERE id = $1',
      [user.id],
    ),
    pool.query<{ id: string }>(
      'SELECT id FROM users WHERE username = $1 COLLATE NOCASE AND id != $2',
      [username, user.id],
    ),
  ]);
  const account = accountResult.rows[0];
  if (!account) {
    throw new ApiError(404, 'Account not found.');
  }

  res.json({
    available: existing.rows.length === 0,
    remainingChanges: Math.max(0, MAX_USERNAME_CHANGES - account.username_changes_used),
  });
}));

router.patch('/username', requireAuth, asyncHandler(async (req, res) => {
  const payload = usernameUpdateSchema.parse(req.body);
  const authenticatedRequest = req as AuthenticatedRequest;
  const user = authenticatedRequest.user;
  if (!user) {
    throw new ApiError(401, 'Authentication required');
  }

  if (payload.username === user.username) {
    const account = await pool.query<{ username_changes_used: number }>(
      'SELECT username_changes_used FROM users WHERE id = $1',
      [user.id],
    );
    const row = account.rows[0];
    if (!row) {
      throw new ApiError(404, 'Account not found.');
    }
    res.json({
      username: user.username,
      remainingChanges: Math.max(0, MAX_USERNAME_CHANGES - row.username_changes_used),
    });
    return;
  }

  const existing = await pool.query<{ id: string }>(
    'SELECT id FROM users WHERE username = $1 COLLATE NOCASE AND id != $2',
    [payload.username, user.id],
  );
  if (existing.rows.length > 0) {
    throw new ApiError(409, 'That username is already taken.');
  }

  const result = await pool.query<{ username: string; username_changes_used: number }>(
    `UPDATE users
     SET username = $1, username_changes_used = username_changes_used + 1, updated_at = CURRENT_TIMESTAMP
     WHERE id = $2 AND username_changes_used < $3
     RETURNING username, username_changes_used`,
    [payload.username, user.id, MAX_USERNAME_CHANGES],
  );
  const updatedUser = result.rows[0];
  if (!updatedUser) {
    const account = await pool.query<{ username_changes_used: number }>(
      'SELECT username_changes_used FROM users WHERE id = $1',
      [user.id],
    );
    if (!account.rows[0]) {
      throw new ApiError(404, 'Account not found.');
    }
    throw new ApiError(409, 'You can change your username only two times.');
  }
  res.json({
    username: updatedUser.username,
    remainingChanges: Math.max(0, MAX_USERNAME_CHANGES - updatedUser.username_changes_used),
  });
}));

router.post('/forgot-password', asyncHandler(async (req, res) => {
  const payload = forgotPasswordSchema.parse(req.body);
  const resendApiKey = (req.app.locals as { resendApiKey?: string }).resendApiKey;
  const resetUrl = (req.app.locals as { resetUrl?: string }).resetUrl;
  const emailFrom = (req.app.locals as { emailFrom?: string }).emailFrom;
  const emailFromName = (req.app.locals as { emailFromName?: string }).emailFromName;
  if (!resendApiKey || !resetUrl || !emailFrom || !emailFromName) {
    throw new ApiError(503, 'Password reset email is not configured');
  }

  let resetLink: URL;
  try {
    resetLink = new URL(resetUrl);
  } catch {
    throw new ApiError(503, 'Password reset email is not configured correctly');
  }
  if (resetLink.protocol !== 'https:' && resetLink.protocol !== 'http:') {
    throw new ApiError(503, 'Password reset email is not configured correctly');
  }

  const userResult = await pool.query(
    `SELECT id FROM users WHERE email = $1`,
    [payload.email.toLowerCase()],
  );

  if (userResult.rows.length === 0) {
    res.json({ message: 'If an account exists for that email, a reset link has been prepared.' });
    return;
  }

  const userId = userResult.rows[0].id;
  const token = createResetToken();
  const tokenHash = hashToken(token);

  await pool.query(
    'UPDATE password_resets SET used_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND used_at IS NULL',
    [userId],
  );
  await pool.query(
    `INSERT INTO password_resets (user_id, token_hash, expires_at)
     VALUES ($1, $2, datetime('now', '+1 hour'))`,
    [userId, tokenHash],
  );

  resetLink.searchParams.set('token', token);
  const resetLinkValue = resetLink.toString();

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        from: `${emailFromName} <${emailFrom}>`,
        to: [payload.email.toLowerCase()],
        subject: 'Reset your BumpAlert password',
        text: `Use this link to reset your BumpAlert password: ${resetLinkValue}\n\nThis link expires in one hour. If you did not request this, you can ignore this email.`,
        html: `<p>We received a request to reset your BumpAlert password.</p><p><a href="${resetLinkValue}">Reset your password</a></p><p>This link expires in one hour. If you did not request this, you can ignore this email.</p>`,
      }),
    });
    if (!response.ok) {
      const details = await response.text();
      console.error('BumpAlert server: Resend rejected password reset email', response.status, details.slice(0, 500));
      throw new Error(`Resend request failed with status ${response.status}`);
    }
  } catch (error) {
    console.error('BumpAlert server: failed to send password reset email', error);
    throw new ApiError(503, 'Password reset email could not be sent');
  }

  res.json({
    message: 'If an account exists for that email, a reset link has been prepared.',
  });
}));

router.post('/reset-password', asyncHandler(async (req, res) => {
  const payload = resetPasswordSchema.parse(req.body);

  const tokenHash = hashToken(payload.token);
  const resetResult = await pool.query(
    `SELECT user_id FROM password_resets
    WHERE token_hash = $1 AND expires_at > CURRENT_TIMESTAMP AND used_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [tokenHash],
  );

  if (resetResult.rows.length === 0) {
    throw new ApiError(400, 'Password reset token is invalid or expired');
  }

  const userId = resetResult.rows[0].user_id;
  const passwordHash = hashPassword(payload.password);

  await pool.query('UPDATE users SET password_hash = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [passwordHash, userId]);
  await pool.query(
    'UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND revoked_at IS NULL',
    [userId],
  );
  await pool.query('UPDATE password_resets SET used_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND used_at IS NULL', [userId]);

  res.json({ message: 'Password updated successfully' });
}));

export const authRouter = router;
