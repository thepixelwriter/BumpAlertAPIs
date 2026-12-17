# Ruttly API

This is the backend API for Ruttly. It handles user authentication, password reset, Google sign-in, user-scoped anomaly reports, and public community posts.

## Tech stack

- Node.js
- TypeScript
- Express
- Cloudflare Workers
- Cloudflare D1 with SQLite
- JWT for authentication
- bcrypt for password hashing
- Zod for validation

## Features

- User registration and login
- Unique public usernames with username-or-email sign-in
- Password reset flow
- Google sign-in support
- Secure JWT-based auth
- User-scoped road anomaly storage
- Public community anomaly feed with authenticated posting
- Report listing and status updates
- SQLite storage through Cloudflare D1

## Requirements

- Node.js 20+
- npm
- Cloudflare account
- Wrangler

## Setup

1. Open the server folder.
2. Copy the example environment file:

```bash
copy .env.example .env
```

3. Update the values in `.env` for local development.

Example:

```env
PORT=3000
JWT_SECRET=change_this_to_a_secure_secret
CORS_ORIGIN=http://localhost:4200
GOOGLE_CLIENT_ID=
```

## Run locally

```bash
npm install
npm run dev
```

Wrangler uses a local D1 database for development.

## Install dependencies

```bash
npm install
```

## Apply the remote D1 schema

```bash
npx wrangler d1 migrations apply bumpalert-db --remote
```

## Configure secrets

```bash
npx wrangler secret put JWT_SECRET
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put RESEND_API_KEY
```

Verify the sender domain in Resend before deploying. The sender address is configured as `noreply@bumpalert.thepixelwriter.com`.

## Deploy the API

```bash
npm run deploy
```

The API is deployed to `https://api.bumpalert.thepixelwriter.com`.

## API overview

Interactive API documentation is available at:

```text
https://api.bumpalert.thepixelwriter.com/api/swagger
```

The raw OpenAPI document is available at:

```text
https://api.bumpalert.thepixelwriter.com/api/swagger.json
```

### Auth

- `POST /api/auth/register`
- `POST /api/auth/login`
- `GET /api/auth/session` (authenticated)
- `POST /api/auth/logout` (authenticated)
- `GET /api/auth/username-availability?username=...` (authenticated)
- `PATCH /api/auth/username` (authenticated)
- `POST /api/auth/google`
- `POST /api/auth/forgot-password`
- `POST /api/auth/reset-password`

Each account can change its username twice. The username availability endpoint returns the remaining change allowance.

### Reports

All report routes require a bearer token.

- `POST /api/reports`
- `GET /api/reports`
- `GET /api/reports/nearby`
- `GET /api/reports/:id`
- `PATCH /api/reports/:id/status`

### Community

- `GET /api/community/feed` returns public community posts.
- `POST /api/community/posts` requires a bearer token. The account's unique username is public on the post; coordinates are rounded to three decimal places and event times to 15-minute intervals before storage. Each account is limited to 25 posts per hour.
- Community posts may include one JPEG, PNG, or WebP photo up to 768 KiB after compression. Photos are stored in the `bumpalert-community-images` R2 bucket; without a photo, the app displays a satellite map snapshot. Create that bucket before deploying the Worker.
- `GET /api/community/images/:photoKey` serves public post photos.

## Security notes

- Passwords are hashed before storage.
- Authenticated sessions are stored per device and remain valid until logout or a password change. Password reset revokes every active session; existing 365-day JWTs remain accepted during the client upgrade.
- CORS allows the hosted web app during the transition, local development, and the default Capacitor origins (`https://localhost` on Android and `capacitor://localhost` on iOS). Capacitor preflight requests do not consume the stricter authentication rate limit.
- The planned distribution is native-only: Android and iOS apps will call the API, while `bumpalert.thepixelwriter.com` will become a landing page linking to the app stores. Once that replaces the hosted PWA, remove its origin and the local web development origins from the production `CORS_ORIGIN` allowlist; retain only the origins required by native clients.
- User data is isolated by user ID.
- The Worker applies Cloudflare rate limits of 120 requests per minute per client IP overall and 10 per minute for sign-in and other authentication actions. The authenticated username-availability check uses the general limit so live editing is not blocked.
- API responses are marked `Cache-Control: no-store`; the API custom domain is served through Cloudflare's edge proxy/CDN without caching personalized responses.
- JSON request bodies are limited to 2 MiB, community photos are capped at 768 KiB after compression, report submissions are capped at 100 hazards, and outbound password-reset email requests time out after 8 seconds.
- Structured request/security events are available through Worker observability and Wrangler tail logs. Workers cannot run host-based Fail2ban; rate-limit bindings provide automated request mitigation.
- Configure Cloudflare zone WAF rules separately in the Cloudflare dashboard: enable the managed ruleset for `api.bumpalert.thepixelwriter.com`, then add a custom rule matching `http.host eq "api.bumpalert.thepixelwriter.com" and not http.request.method in {"GET" "HEAD" "POST" "PATCH" "OPTIONS"}` with the Block action. Zone-level WAF rules are not deployable from this Worker configuration.
- Worker execution and D1 operations are bounded by Cloudflare platform limits; Node HTTP server keep-alive/header timeout settings are not supported in the Workers runtime.

## Notes

This server keeps user-specific anomaly records separate in D1 and runs entirely on Cloudflare Workers.
