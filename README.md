# CloudProctor

AI proctoring boilerplate built with React, Vite, Cloudflare Workers, D1, Vectorize, R2, Workers AI, and RealtimeKit.

## Project Structure

```text
frontend/              React client
worker/                Cloudflare Worker API
migrations/            D1 migrations
wrangler.jsonc         Cloudflare infrastructure config
vite.config.ts         Vite dev server config
```

## Included Features

- Browser webcam capture with `navigator.mediaDevices`
- Client-side face monitoring with `@mediapipe/tasks-vision`
- Center-gaze warning after 5 seconds away from screen center
- RealtimeKit initialization for live streaming setup
- Face enrollment endpoint: `POST /api/enroll`
- Face authentication endpoint: `POST /api/authenticate`
- Proctoring event logging endpoint: `POST /api/log`
- D1 migration for `logs` table
- Enrollment and verification capture history UI with modal preview

## Prerequisites

- Node.js 20+
- npm 10+
- Cloudflare account with:
  - Workers AI enabled
  - D1 database
  - Vectorize index
  - R2 bucket
  - RealtimeKit token flow configured

## Install

```bash
npm install
```

Copy the example environment files:

```bash
cp .env.example .env
cp .dev.vars.example .dev.vars
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
Copy-Item .dev.vars.example .dev.vars
```

## Local Development

Run frontend and Worker together:

```bash
npm run dev
```

Local URLs:

- Frontend: `http://localhost:5173`
- Worker API: `http://localhost:8788`

Vite proxies `/api/*` to the Worker during development.

## RealtimeKit Flow

The streaming section in the frontend now supports three inputs:

- `Student ID` - used as the participant name/id seed
- `Meeting ID` - sent to `POST /api/realtimekit/token`
- `Preset` - passed to the RealtimeKit Add Participant API as `preset_name`

When you click `Enable Streaming`, the client does one of the following:

1. Uses `VITE_REALTIMEKIT_AUTH_TOKEN` directly if you set one for quick local testing.
2. Otherwise calls `POST /api/realtimekit/token` on the Worker.
3. The Worker exchanges your Cloudflare credentials for a participant auth token.
4. The frontend initializes RealtimeKit with that participant token.

`Meeting ID` and `Preset` are persisted in localStorage, so the form is restored on reload.

## Required Configuration

Update `wrangler.jsonc` with your real resource identifiers:

- `d1_databases[0].database_id`
- `vectorize[0].index_name`
- `r2_buckets[0].bucket_name`
- `vars.CLOUDFLARE_ACCOUNT_ID`
- `vars.REALTIMEKIT_APP_ID`

You can optionally set a direct frontend token in `.env` for testing, but the preferred flow is issuing participant tokens from the Worker API:

```bash
VITE_REALTIMEKIT_AUTH_TOKEN=your-token
```

Set Worker-local values in `.dev.vars`:

```bash
AUTH_MATCH_THRESHOLD=0.9
VISION_MODEL=@cf/meta/llama-3.2-11b-vision-instruct
CLOUDFLARE_ACCOUNT_ID=your-account-id
REALTIMEKIT_APP_ID=your-realtimekit-app-id
REALTIMEKIT_API_TOKEN=your-cloudflare-api-token
REALTIMEKIT_PRESET_NAME=default
REALTIMEKIT_DEFAULT_MEETING_ID=cloudproctor-demo-room
```

For production, store `REALTIMEKIT_API_TOKEN` as a Wrangler secret instead of committing it anywhere:

```bash
npx wrangler secret put REALTIMEKIT_API_TOKEN
```

## D1 Migration

Apply the included migration locally:

```bash
npx wrangler d1 migrations apply cloud-proctor-db --local
```

Apply remotely:

```bash
npx wrangler d1 migrations apply cloud-proctor-db --remote
```

## API Overview

### `POST /api/enroll`

Registers a student's face embedding in Vectorize.

```json
{
  "userId": "student-001",
  "imageBase64": "data:image/jpeg;base64,...",
  "examSessionId": "midterm-2026-1"
}
```

### `POST /api/authenticate`

Checks the submitted face against Vectorize.

```json
{
  "userId": "student-001",
  "imageBase64": "data:image/jpeg;base64,..."
}
```

### `POST /api/log`

Stores a proctoring event in D1 and optionally uploads a snapshot to R2.

```json
{
  "userId": "student-001",
  "eventType": "gaze_warning",
  "message": "User looked away from center.",
  "metadata": {
    "source": "frontend"
  }
}
```

### `POST /api/realtimekit/token`

Issues a participant auth token by calling Cloudflare's RealtimeKit Add Participant API.

```json
{
  "meetingId": "cloudproctor-demo-room",
  "customParticipantId": "student-001",
  "name": "Student 001",
  "presetName": "default"
}
```

## Build

```bash
npm run build
```

## Type Check

```bash
npm run typecheck
```

## Deploy

Deploy the Worker:

```bash
npm run deploy
```

Build output for the frontend is written to `dist/`.

## Notes

- The authentication flow currently uses a practical boilerplate approach: image -> vision description -> text embedding -> Vectorize similarity.
- For production-grade face identity verification, replace this with a dedicated facial embedding pipeline.
- The Worker assumes the `logs` table exists after applying the included migration.
