# PostHub

One dashboard to write (or AI-draft) a post once, check it against each platform's rules, and publish it to chosen accounts on Telegram, Facebook Pages, Instagram, LinkedIn, YouTube, WhatsApp and Medium.

## Features

- **Seven platforms:** Telegram channels and groups, Facebook Pages, Instagram (feed, carousels, Reels, Stories), LinkedIn profiles and Company Pages, YouTube, WhatsApp templates to opted-in contacts, and Medium.
- **Composer:** write a post once (or draft it with AI from a brief, using your brand voice), then adjust it per platform with live previews and checks against each platform's rules.
- **Media:** images and video resized and converted for each platform, with alt text required by default.
- **Publishing:** now or scheduled, to many accounts at once, spread a few minutes apart, with retries, rate-limit handling and a status page per post.
- **Team:** workspaces with roles (owner, editor, approver), an approvals queue with comments, and an audit log.
- **Planning:** a dashboard of what needs you and what goes out next, and a calendar with drag-to-move.
- **Analytics:** each post's views, reach and engagements read back from every platform, daily follower counts, and clicks on PostHub's own short links. Filter by period, client, platform or account, and hand a client a PDF report.
- **Link tracking:** short links that count clicks (no IPs or cookies kept), and UTM tags on links to your own domains, per platform and account.
- **Telegram group members:** owners can view and search the member list of the workspace's own Telegram groups, read by the group's own admin bot.
- **Security:** platform tokens encrypted at rest (AES-256-GCM), never sent to the browser or written to logs.

WhatsApp sends approved templates to opted-in contacts only (there is no official API for Channels or Status). Medium posts through its API for profiles that still have a token, and otherwise hands you the story to paste.

## Screenshots

Sample data for a café; the accounts and the group are test doubles.

**Dashboard:** what needs you, what goes out next, and AI spend.

![Dashboard](docs/screenshots/dashboard.png)

**Composer:** one post, edited per platform, with a live preview and the checks it must pass.

![Composer with the Instagram preview](docs/screenshots/composer.png)

**Calendar:** everything planned and sent; drag a post to move it.

![Calendar](docs/screenshots/calendar.png)

**Analytics:** how posts did on every platform, with followers and link clicks, against the period before.

![Analytics](docs/screenshots/analytics.png)

<table>
  <tr>
    <td width="50%"><b>Approvals</b>: read the preview, approve or send back.<br><img src="docs/screenshots/approvals.png" alt="Approvals queue"></td>
    <td width="50%"><b>A post</b>: each account's status, the spread, approval and comments.<br><img src="docs/screenshots/post.png" alt="Scheduled post page"></td>
  </tr>
  <tr>
    <td width="50%"><b>Accounts</b> on every platform, with their health and labels.<br><img src="docs/screenshots/accounts.png" alt="Accounts"></td>
    <td width="50%"><b>Group members</b> of your own Telegram groups, for owners.<br><img src="docs/screenshots/group-members.png" alt="Telegram group members"></td>
  </tr>
  <tr>
    <td width="50%"><b>A client report</b>, laid out on A4 for "Save as PDF".<br><img src="docs/screenshots/report.png" alt="Analytics report"></td>
    <td width="50%"><b>A post's results</b>, account by account, with Refresh.<br><img src="docs/screenshots/post-results.png" alt="A post's results"></td>
  </tr>
</table>

## Run it locally

Needs Node 24+, Docker, and pnpm 10 (`npm i -g pnpm@10`; Node 25+ no longer ships corepack). Video processing needs ffmpeg on the machine running the worker (`brew install ffmpeg`); the Docker worker image includes it. Without it, photos still work and uploaded videos show a clear error.

```bash
pnpm install
cp .env.example .env
#   fill in NEXTAUTH_SECRET (openssl rand -base64 32)
#   and ENCRYPTION_KEYS=k1:<output of `pnpm gen:key`>
pnpm infra:up      # MongoDB (single-node replica set) + Redis
pnpm seed:dev      # optional: sample accounts in every state; prints the login
pnpm dev           # web on http://localhost:3000 + worker
```

Everything in containers instead: `docker compose --profile app up --build`.

## Tests

| Command | What it covers | Needs |
| --- | --- | --- |
| `pnpm test` | Unit tests: encryption, roles, platform rules and checks, previews, each platform adapter and stats reader against a stubbed API, error handling, retries, UTM tagging, short links | nothing |
| `pnpm test:int` | Against a real MongoDB: workspace isolation, encrypted tokens, the publishing outbox, scheduling, approvals, contacts, member lists, analytics totals and click counting | `pnpm infra:up` |
| `pnpm test:smoke` | 503 HTTP checks against a running app, end to end for every platform, including each platform's numbers read back | running app + `pnpm seed:dev` |
| `docker compose run --rm --no-deps -u root worker ./node_modules/.bin/vitest run --project unit packages/media` | The ffmpeg tests: probe, location stripping that keeps rotation, poster frames, transcoding under a size limit | the worker image |
| `pnpm typecheck` | Every package | nothing |

No real platform account is needed to run the tests. The smoke run talks to the test doubles in `scripts/` (`fake-telegram.mjs`, `fake-meta.mjs`, `fake-youtube.mjs`, `fake-whatsapp.mjs`, `fake-medium.mjs`, `fake-linkedin.mjs`, `fake-llm.mjs`); each guide in [docs/platforms](docs/platforms) says how to start the app against them. A section whose test double isn't running is skipped.

## Layout

```
apps/web        Next.js 16 App Router: pages + API route handlers
apps/worker     Background process: media queue, publish queue, dispatcher, sweepers, account health check, post numbers and follower counts
packages/core   Pure code, no I/O: Content Package schema, platform rules and checks, renderPost, media plans, roles, text length
packages/publishing  Adapter interface, platform adapters (Telegram, Facebook, Instagram, LinkedIn, YouTube, WhatsApp, Medium), planner, publish processor, queue and throttle
packages/media  Storage, sharp, ffmpeg, signed media links, the media queue and its processors
packages/db     Mongoose models and repositories (every query scoped by workspaceId)
packages/crypto AES-256-GCM keyring, scrypt password hashing
packages/log    pino with secret scrubbing and per-request/per-job correlation ids
packages/env    Validated environment
docker/         app.Dockerfile (targets: web, worker)
scripts/        smoke.sh
```

## Design

- **Tenancy.** Every tenant record carries `workspaceId` (the access boundary) and `createdBy`. Repositories take `workspaceId` as their first argument, so a query can't forget it.
- **Auth.** NextAuth v4 (stable; v5 is still beta), email and password, JWT sessions for 7 days. The user and their role are re-read from the database on every request, so removing someone takes effect immediately. Google sign-in can be added later.
- **Roles.** Owner: everything. Editor: writes, schedules, manages groups. Approver: reviews and approves. Connecting accounts, members, AI keys and the audit log are owner-only. See `packages/core/src/rbac.ts`.
- **Secrets.** Platform tokens are sealed with AES-256-GCM. The encryption is bound to the account id as additional authenticated data, so ciphertext copied onto another account fails to decrypt. Keys carry ids, which makes rotation possible. Tokens are `select: false`, stripped from `toJSON`, and DTOs are built from an allowlist. The only way to read a token is `unsealAccountTokens()`, meant for the worker.
- **Logging.** JSON lines. Keys that look secret are replaced, and token-shaped strings (Telegram bot tokens, `Bearer …`, Meta and Google tokens, `access_token=` in URLs) are masked wherever they appear.
- **API routes** all go through `apps/web/src/server/route.ts`, which applies, in order:
  - correlation id
  - same-origin check on writes
  - auth
  - permission check
  - Redis rate limit (fails open if Redis is down; this is logged)
  - Zod body validation
  - error mapping
- **Mongo** runs as a replica set even in development, because sign-up and role changes use transactions, and the publishing outbox does too.

## Before running this on a server

Not done in this build; do these before it faces the internet:
- Mongo and Redis have no auth in `docker-compose.yml`. They bind to 127.0.0.1 only, but enable auth anyway.
- Put a TLS reverse proxy in front of web and set `APP_URL`/`NEXTAUTH_URL` to the https URL.
- Set `ALLOW_SIGNUP=false` once your accounts exist.
- Short links use `APP_URL` unless `SHORT_LINK_BASE_URL` names a short domain of your own that reaches the web app (see [docs/platforms/analytics.md](docs/platforms/analytics.md)). Links already posted need that domain to keep working.
- Back up the Mongo volume and keep `ENCRYPTION_KEYS` somewhere safe. Without them every stored token must be reconnected.
- The worker image ships dev dependencies (about 1 GB, kept for now so the ffmpeg tests run inside it). Prune it with `pnpm deploy` before production.

## Platform setup

### Telegram (live)

1. In Telegram, message **@BotFather** and send `/newbot`. Copy the token it gives you.
2. Add the bot to your channel: **Administrators → Add admin**, pick the bot, and allow **Post messages**. For a group, adding the bot as a member is enough.
3. In PostHub, go to **Accounts → Connect account → Telegram**. Paste the token and the channel's `@username`, `t.me/…` link, or numeric id (`-100…` for private channels).
4. PostHub checks the token, finds the chat, checks the bot's rights, and sends a short test message. You can delete that message.

To try it without a real bot, run `node scripts/fake-telegram.mjs`. Then start the app with `TELEGRAM_API_BASE=http://localhost:11600`, or `http://host.docker.internal:11600` under Docker. The script's header lists channel names that simulate rate limits, a removed bot and a dropped connection.

### Facebook Pages and Instagram (live)

Needs your own Meta app. In development mode it publishes to Pages and Instagram accounts of people with a role on the app; App Review is needed for anyone else. Step-by-step: [docs/platforms/meta.md](docs/platforms/meta.md). In short:

1. Create a Meta app with the **Manage everything on your Page** and **Manage messaging & content on Instagram** use cases, and add the permissions listed in the guide.
2. Add `<APP_URL>/api/oauth/meta/callback` as a redirect URI under Facebook Login for Business.
3. Put `META_APP_ID` and `META_APP_SECRET` in `.env` and restart.
4. For Instagram on your machine, start the tunnel: `docker compose --profile app --profile tunnel up -d`.
5. **Accounts → Connect account → Facebook or Instagram → Continue with Facebook**, then tick what to add.

### YouTube (live)

Needs your own Google Cloud project with the YouTube Data API v3. Unverified, it uploads to your own channels after you click past Google's warning; verification is needed for other people's channels. Step-by-step: [docs/platforms/youtube.md](docs/platforms/youtube.md). In short:

1. Create a project, enable **YouTube Data API v3**, set up the OAuth consent screen (External) with the scopes `youtube.upload`, `youtube.readonly` and `youtube.force-ssl`.
2. In **Testing**, add yourself as a test user (sign-ins then last 7 days), or **Publish app** to keep them.
3. Create a **Web application** OAuth client with the redirect URI `<APP_URL>/api/oauth/google/callback`.
4. Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env` and restart.
5. **Accounts → Connect account → YouTube → Continue with Google**.

### LinkedIn (live)

Profiles work with a self-serve app; Company Pages need LinkedIn to approve the Community Management API on a separate app. Step-by-step: [docs/platforms/linkedin.md](docs/platforms/linkedin.md). In short:

1. Create an app at <https://www.linkedin.com/developers/apps>, attached to a Company Page, and have a Page admin verify it.
2. Profiles: add **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect**.
3. Add the redirect URL `<APP_URL>/api/oauth/linkedin/callback`, and put `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` in `.env`.
4. Pages: request the **Community Management API** on a new app with no other products; once approved, use that app's keys with `LINKEDIN_PAGES=true`.
5. **Accounts → Connect account → LinkedIn → Continue with LinkedIn**. Sign in again within 60 days.

### Telegram group members (live)

Needs one Telegram app id for the server. Step-by-step: [docs/platforms/telegram-members.md](docs/platforms/telegram-members.md).

1. At <https://my.telegram.org> → **API development tools**, create an app.
2. Put its `api_id` and `api_hash` in `.env` as `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`, and restart.
3. Make the group's PostHub bot an admin of the group.
4. **Accounts → (the group) → Group members → Read members**.

### WhatsApp (live)

Sends **approved template messages** through the WhatsApp Cloud API to **contacts who opted in**. WhatsApp has no official API for Channels or Status, so PostHub doesn't post there. Step-by-step: [docs/platforms/whatsapp.md](docs/platforms/whatsapp.md). In short:

1. A WhatsApp Business Account with a number on the Cloud API, and a payment method (Meta charges per delivered template message).
2. A **System User** token with `whatsapp_business_messaging` and `whatsapp_business_management`.
3. **Accounts → Connect account → WhatsApp**: paste the token, the phone number ID and the WABA ID.
4. **Contacts**: make a list, import a CSV or add people, each with where and when they opted in.
5. Optional, for delivery receipts and STOP replies: set `WHATSAPP_WEBHOOK_VERIFY_TOKEN` and `WHATSAPP_APP_SECRET`, and point Meta's webhook at `<public worker address>/webhooks/whatsapp`.

### Analytics

Works once the worker runs; nothing else to install. Step-by-step: [docs/platforms/analytics.md](docs/platforms/analytics.md).

1. Facebook, Instagram and LinkedIn accounts connected before Analytics show **Reconnect** on their numbers: sign in again from the account's page to grant the new permissions.
2. Telegram views need `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` (the same as group members). Subscriber counts work without them.
3. Optional: `SHORT_LINK_BASE_URL` for a short domain, and **Settings → Workspace → Short links** to choose the platforms.

### Medium (live, with a fallback)

Medium no longer issues integration tokens. A profile with an existing token posts through the API; any other profile gets a **Your turn** task at the scheduled time, with the story to copy into Medium's editor, and you paste the link back. Details: [docs/platforms/medium.md](docs/platforms/medium.md).
