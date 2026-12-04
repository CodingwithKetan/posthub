# One Dockerfile, two targets:
#   web    – Next.js standalone server
#   worker – background worker, with ffmpeg for video
# Build from the repo root:  docker compose --profile app build

FROM node:26-bookworm-slim AS base
RUN npm install -g pnpm@10.34.9 && npm cache clean --force
WORKDIR /app

# ---------- dependencies (cached until a package.json or the lockfile changes) ----------
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/ai/package.json packages/ai/
COPY packages/core/package.json packages/core/
COPY packages/crypto/package.json packages/crypto/
COPY packages/db/package.json packages/db/
COPY packages/env/package.json packages/env/
COPY packages/log/package.json packages/log/
COPY packages/media/package.json packages/media/
COPY packages/publishing/package.json packages/publishing/
RUN pnpm install --frozen-lockfile

FROM deps AS source
COPY . .

# ---------- web ----------
FROM source AS web-build
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @posthub/web build

FROM node:26-bookworm-slim AS web
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=web-build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
# Media volume mount point; a fresh named volume inherits this ownership.
RUN mkdir -p /data/media && chown node:node /data/media
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]

# ---------- worker ----------
FROM source AS worker
ENV NODE_ENV=production
# Debian's ffmpeg (ffmpeg + ffprobe, with libx264 and AAC). Only the worker processes video.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/* \
  && ffmpeg -hide_banner -encoders 2>/dev/null | grep -q libx264
RUN mkdir -p /data/media && chown node:node /data/media
USER node
CMD ["./node_modules/.bin/tsx", "apps/worker/src/index.ts"]
