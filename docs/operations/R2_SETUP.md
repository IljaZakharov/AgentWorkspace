# Voice Hub — Cloudflare R2 setup

This project uses Cloudflare R2/S3-compatible storage for user blobs. The server (`hub.js`) should never receive file bytes. It only creates short-lived signed URLs; the browser uploads/downloads directly to R2.

## What to create in Cloudflare

### 1. Bucket

Recommended buckets:

- `voice-hub-dev` for development/staging
- `voice-hub-prod` for production

Bucket should stay **private**. Do not enable public bucket access for the normal app path.

### 2. R2 API token

Create an R2/S3 API token scoped as narrowly as Cloudflare allows:

- Permissions: object read + object write for the chosen bucket.
- Prefer bucket-specific scope, not account-wide, if available.
- Do not use a full Cloudflare account API key.

Save:

- Access Key ID
- Secret Access Key
- Account ID

Do not commit or paste these into chat logs. Put them in the deployment secret store or local `.env` only.

### 3. CORS policy

Because the browser uploads directly with a signed `PUT`, the bucket needs CORS for the app origins.

Development/devbox example:

```json
[
  {
    "AllowedOrigins": [
      "http://localhost:3456",
      "http://localhost:5173",
      "https://devbox-2.tail3d176b.ts.net"
    ],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

Production should replace/add the real production origin, for example:

```json
[
  {
    "AllowedOrigins": ["https://<production-host>"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

Keep origins explicit. Avoid `*` unless doing a temporary local experiment.

## Voice Hub env vars

Set these on the host/deployment:

```env
R2_BUCKET=voice-hub-dev
R2_ACCOUNT_ID=<cloudflare-account-id>
R2_ENDPOINT=https://<cloudflare-account-id>.r2.cloudflarestorage.com
R2_ACCESS_KEY_ID=<r2-access-key-id>
R2_SECRET_ACCESS_KEY=<r2-secret-access-key>
R2_REGION=auto
R2_KEY_PREFIX=agent-workspace
R2_UPLOAD_URL_TTL_SECONDS=900
R2_READ_URL_TTL_SECONDS=900
MAX_R2_UPLOAD_BYTES=52428800
```

Notes:

- `R2_ENDPOINT` is required by the deployment check even though `hub.js` can derive it from `R2_ACCOUNT_ID`.
- `R2_REGION=auto` is the normal Cloudflare R2 setting.
- `R2_KEY_PREFIX` can separate environments, e.g. `agent-workspace-dev` and `agent-workspace-prod`.
- Default upload max is 50 MiB.

## Local development substitute

MinIO is the local S3/R2-compatible substitute:

```bash
npm run r2:local:up
set -a; source .env.local-r2.example; set +a
npm run test:r2:local
```

The local example uses:

```env
R2_BUCKET=voice-hub-dev
R2_ENDPOINT=http://127.0.0.1:9000
R2_ACCESS_KEY_ID=minioadmin
R2_SECRET_ACCESS_KEY=<local-minio-secret>
R2_REGION=us-east-1
R2_KEY_PREFIX=agent-workspace-local
```

## Verification

After configuring real R2 secrets, run:

```bash
cd /home/dev/voice-hub
node check-deploy-config.js
npm run test:r2:local   # MinIO only
```

For real Cloudflare R2, use a dedicated smoke that:

1. Creates a room.
2. Calls `POST /api/rooms/:roomId/uploads`.
3. Uploads a tiny test file to the returned signed `PUT` URL.
4. Creates a workspace object with returned `content.r2Key`.
5. Calls `GET /api/rooms/:roomId/objects/:objectId/content-url`.
6. Downloads the content from the signed read URL.

## Expected app contract

- Browser asks `hub.js` for an upload intent.
- `hub.js` returns signed R2 `PUT` URL and object metadata.
- Browser uploads directly to R2.
- Browser creates/updates a room object with `content.storage = "r2"` and `content.r2Key`.
- Browser/agent gets short-lived signed read URL through the room API.
- File bytes never go through `hub.js`.
