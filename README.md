# PostHub

One dashboard to write (or AI-draft) a post once, check it against each platform's rules, and publish it to chosen accounts on Telegram, Facebook Pages, Instagram, LinkedIn, YouTube, WhatsApp and Medium.

**Status: Phase 10 (member lists of your own Telegram groups).**
- Phase 1: sign-in, workspaces with roles, encrypted accounts, groups, Docker Compose.
- Phase 2: AI connections, prompt templates, brand voices, the composer with review.
- Phase 3: per-platform checks, post previews, and the media pipeline.
- Phase 4: publishing to Telegram channels and groups: now or scheduled, to many accounts, with approval, retries and a per-account status page.
- Phase 5: Facebook Pages and Instagram (feed, carousels, Reels, Stories), connected with one Facebook sign-in.
- Phase 6: YouTube: resumable uploads, scheduled premieres by YouTube itself, custom thumbnails, caption files, playlists, and the daily quota.
- Phase 7: WhatsApp templates to opted-in contact lists, and Medium (API or copy-and-paste).
- Phase 8: the dashboard, a calendar with drag-to-move, the approvals queue with comments, the audit log, and UTM tags on your own links.
- Phase 9: LinkedIn profiles and Company Pages: text, link cards, one or many images, and video, from one LinkedIn sign-in.
- Phase 10: member lists of the workspace's own Telegram groups, read by the group's own admin bot, for owners to view and search.

All seven platforms publish. WhatsApp sends approved templates to opted-in contacts (no Channels or Status: there is no official API). Medium posts through the API for profiles that still have a token, and otherwise hands you the story to paste.

## Screenshots

Sample data for a café; the accounts and the group are test doubles.

**Dashboard:** what needs you, what goes out next, and AI spend.

![Dashboard](docs/screenshots/dashboard.png)

**Composer:** one post, edited per platform, with a live preview and the checks it must pass.

![Composer with the Instagram preview](docs/screenshots/composer.png)

**Calendar:** everything planned and sent; drag a post to move it.

![Calendar](docs/screenshots/calendar.png)

<table>
  <tr>
    <td width="50%"><b>Approvals</b>: read the preview, approve or send back.<br><img src="docs/screenshots/approvals.png" alt="Approvals queue"></td>
    <td width="50%"><b>A post</b>: each account's status, the spread, approval and comments.<br><img src="docs/screenshots/post.png" alt="Scheduled post page"></td>
  </tr>
  <tr>
    <td width="50%"><b>Accounts</b> on every platform, with their health and labels.<br><img src="docs/screenshots/accounts.png" alt="Accounts"></td>
    <td width="50%"><b>Group members</b> of your own Telegram groups, for owners.<br><img src="docs/screenshots/group-members.png" alt="Telegram group members"></td>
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
| `pnpm test` | Encryption (tamper, wrong owner, key rotation), password hashing, log redaction, env validation, content-package schema (emoji/Devanagari lengths), input validation, roles, secret-free DTOs | nothing |
| `pnpm test:int` | Real Mongo: sign-up transaction, tokens encrypted at rest, ciphertext moved between accounts is refused, workspace isolation, groups, last-owner guard | `pnpm infra:up` |
| `pnpm test:smoke` | 444 HTTP checks against a running app (AI and publishing sections run when their fake servers are up): auth, cross-site write blocking, validation errors, roles across two users, no tokens in API or HTML, rate limiting | running app + `pnpm seed:dev` |
| `pnpm test` (Phase 3) | Platform limits with emoji, Devanagari and UTF-8 byte edge cases; YouTube tag counting; hashtag placement; alt-text policy; crop and transcode plans; Markdown to Telegram HTML and WhatsApp; signed media links; storage keys; EXIF/GPS stripping; the link-preview SSRF block-list | nothing (ffmpeg tests skip without ffmpeg) |
| `docker compose run --rm --no-deps -u root worker ./node_modules/.bin/vitest run --project unit packages/media` | The ffmpeg tests: probe, location stripping that keeps rotation, poster frames, transcoding under a size limit | the worker image |
| `pnpm test` (Phase 4) | Time zones and DST gaps, spread offsets, backoff, post status roll-up, Telegram error classification (retry / give up / ask a person), the Telegram adapter against a stubbed API, the publish planner | nothing |
| `pnpm test:int` (Phase 4) | The outbox against real Mongo: idempotent create, draft claim, two workers claiming the same job, 429 then success, giving up after 5 attempts, a 403 marking the account broken, an ambiguous send and its resolution, cancel while queued, per-account throttle, stuck-job sweeper, approval, back to drafts, retry and retry with edits | `pnpm infra:up` |
| `pnpm test:smoke` (Phase 4 section) | Connect a channel, publish now, double-click safety, 429/403/dropped connection end to end, schedule and take back, approval and send-back, no bot token in responses or logs | `node scripts/fake-telegram.mjs` and the app started with `TELEGRAM_API_BASE=http://host.docker.internal:11600` |
| `pnpm test` (Phase 5) | Graph API error classification (retry / give up / ask a person / wait for the daily limit), `appsecret_proof`, the sign-in URL and Pages list, the Facebook adapter (text, link, photo with alt text, album resumed after a failure, video) and the Instagram adapter (feed, carousel, Reel, Story; waiting for processing; a lost publish answer settled by the container's status; quota; first comment) against a stubbed API; the public media address; empty env values | nothing |
| `pnpm test:int` (Phase 5) | Steps saved on a job survive a retry, a wait doesn't use an attempt, notes reach the job | `pnpm infra:up` |
| `pnpm test:smoke` (Phase 5 section) | Continue with Facebook end to end (state cookie, forged state, canceled dialog, picker, one-time use, reconnect without duplicates), Check now, Facebook text and photo posts, a dropped connection, a rejected Page token, Instagram downloading from a signed link with alt text and first-comment hashtags, a lost publish answer not posted twice, slow processing; no Meta token in responses, pages or logs | `node scripts/fake-meta.mjs` and the app started as in [docs/platforms/meta.md](docs/platforms/meta.md#trying-it-without-meta) |
| `pnpm typecheck` | Every package | nothing |
| `pnpm test` (Phase 6) | YouTube error classification (quota waits until midnight Pacific, rate limits, dead sign-in, refused metadata), the Google sign-in URL, code exchange (needs a refresh token and the upload scope) and refresh (`invalid_grant` → Reconnect); transform (privacy, `publishAt` only for public videos still ahead, chapters, thumbnail, captions, localizations); publishing against a stubbed API: chunked resumable upload, resuming a saved session, a session that already finished, a connection dropped on the last chunk, a 503 mid-upload, an expired session (before and after the last chunk), 10-minute slices, processing waits and rejections, failed extras as notes, the quota check; caption file parsing; the Pacific quota day; thumbnail, caption, chapter and Shorts checks; the 2-hour lead for scheduled public videos | nothing |
| `pnpm test:int` (Phase 6) | Renewed tokens saved sealed and only in their workspace; the quota counter under concurrent use | `pnpm infra:up` |
| `pnpm test:smoke` (Phase 6 section) | Continue with Google end to end (state cookie, canceled sign-in, account without a channel, reconnect without duplicates), caption upload, a scheduled public video uploaded early with `publishAt`, thumbnail, captions and playlists on the fake channel, a dropped last chunk not uploaded twice, a duplicate rejection, a channel without custom thumbnails, a revoked sign-in marking the account; no Google token in responses, pages or logs | `node scripts/fake-youtube.mjs` and the app started as in [docs/platforms/youtube.md](docs/platforms/youtube.md#trying-it-without-google) |
| `pnpm test` (Phase 7) | WhatsApp: template variables (positional and named, header, URL buttons), parameter cleaning, phone numbers, the template checks (unmapped, empty, too long, paused or missing template, header media), error classification (per-person, slow down, account, template), sending against a stubbed API (one record per person before sending, a retry skipping who already got it, an unanswered request never resent, slices with a cursor, header media uploaded once), the webhook (signature, verification, forward-only statuses, STOP, marketing switch); contacts CSV parsing; Medium: API posting with image upload, the 3-tag note, a lost answer not posted twice, the hand-off, connect (token must match the profile) | nothing |
| `pnpm test:int` (Phase 7) | Contacts against real Mongo: list names unique per workspace, imports never undo an opt-out, audience across lists counted once, paging recipients, one message record per person per job, release and interrupted sends, forward-only delivery statuses, STOP across workspaces, resume only for WhatsApp's own switch | `pnpm infra:up` |
| `pnpm test:smoke` (Phase 7 section) | Connect a WhatsApp number (refused token, number from another account, no duplicates), templates in the composer, contact list, CSV preview and import, opt-out by hand, unmapped variables and missing lists blocking, a post sent once to each opted-in person with the template filled, a throttle pause resumed without an attempt, per-person refusals, 131050 opting out, signed webhooks (forged refused, verification), delivery and read receipts, a STOP reply; Medium copy-and-paste (Your turn, export, link pasted back once) and API posting on the fake (draft, license, canonical link, 3 tags noted); no tokens in responses, pages or logs | `node scripts/fake-whatsapp.mjs` and `node scripts/fake-medium.mjs`, the app started as in [docs/platforms/whatsapp.md](docs/platforms/whatsapp.md#trying-it-without-meta) and [docs/platforms/medium.md](docs/platforms/medium.md#trying-it-without-medium) |
| `pnpm test` (Phase 8) | UTM: only own domains and their subdomains, look-alikes refused, links already tagged left alone, Markdown images and the canonical link never tagged, `&amp;` in Telegram HTML, WhatsApp URL buttons; the planner keeping each account's spacing when a post moves, the AI review switch, limits counted on the tagged text | nothing |
| `pnpm test:int` (Phase 8) | Moving a post (all or nothing, sent accounts stay, history and audit), daily limits not counting the post being moved, comments surviving send-back, the audit query (areas, people, dates, paging, a regex typed into a filter is plain text), calendar, needs-you and 30-day results, UTM tags reaching the platform and an account opting out | `pnpm infra:up` |
| `pnpm test:smoke` (Phase 8 section) | Dashboard, calendar, approvals and audit pages; a post moved (never into the past, spacing kept, by an editor too, audited); a sent post can't move; comments (escaped); an editor's post in the approvals queue and sidebar badge, moved while waiting, then approved; the AI review switch; UTM tags on own links only; CSV export for owners only | the fake Telegram server, as for Phase 4 |
| `pnpm test` (Phase 9) | LinkedIn's escaping (every reserved character, hashtags kept, UTM underscores), the format picked from media and link, the length counted as sent, video-only and 20-image limits; the adapter: sign-in scopes, member and Page listing with roles and paging, images saved as they upload, video parts resumed across attempts, a refused finalize restarting the upload, link cards from the page, 401/403/429/duplicate/5xx sorted, no answer on the final call needing a person, token renewal only for approved apps, no token in errors | nothing |
| `pnpm test:smoke` (Phase 9 section) | Continue with LinkedIn end to end (state cookie, forged state, canceled sign-in, picker with profile and Pages, a Page role that can't post refused, one-time use, one sign-in renewing every account from it), Check now after losing a Page role and after access ends, text with reserved characters shown exactly as written, a profile and a Page, a used-up daily limit waiting without an attempt, a cut connection not posted twice, a duplicate refused with a link, multi-image with alt text, slow processing, a video sent in parts, a link card; no LinkedIn token in responses, pages or logs | `FAKE_LI_PART_BYTES=100000 node scripts/fake-linkedin.mjs` and the app started as in [docs/platforms/linkedin.md](docs/platforms/linkedin.md#trying-it-without-linkedin) |
| `pnpm test` (Phase 10) | Participant kinds to roles, what's kept from Telegram's user (phone only when given, new-style usernames), Telegram's errors in words (flood wait with its time, not an admin, not in the group, dead token, bad app id), the bot-is-admin check before anything is read, the test double's paging | nothing |
| `pnpm test:int` (Phase 10) | Groups only and only the workspace's own, nothing read unless the bot is an admin, a missing app id explained, roles sorted and counted, the audit entry holding counts only, one read at a time (a stuck one replaceable after 15 minutes), a failed read keeping the previous list whole, a new read replacing it, Telegram's wait respected, the MTProto session stored sealed and reused, search (name, @username, ID, phone; regex characters as plain text), pages, the list deleted with the account | `pnpm infra:up` |
| `pnpm test:smoke` (Phase 10 section) | Owners only (editors and other workspaces refused), channels refused, a read end to end with roles, bots, deleted accounts and phones only where shown, search and filters, no token in the answer, the page and the account-page link, 451 members in pages of 200, a basic group, a bot that's only a member (Telegram never asked), a flood wait and the refusal until it's over, reading again without duplicates, counts-only audit, the list deleted on disconnect | `node scripts/fake-telegram.mjs` and the app started as in [docs/platforms/telegram-members.md](docs/platforms/telegram-members.md#trying-it-without-telegram) |

## Layout

```
apps/web        Next.js 16 App Router: pages + API route handlers
apps/worker     Background process: media queue, publish queue, dispatcher, sweepers, account health check
packages/core   Pure code, no I/O: Content Package schema, platform rules and checks, renderPost, media plans, roles, text length
packages/publishing  Adapter interface, platform adapters (Telegram, Facebook, Instagram, YouTube, WhatsApp, Medium), planner, publish processor, queue and throttle
packages/media  Storage, sharp, ffmpeg, signed media links, the media queue and its processors
packages/db     Mongoose models and repositories (every query scoped by workspaceId)
packages/crypto AES-256-GCM keyring, scrypt password hashing
packages/log    pino with secret scrubbing and per-request/per-job correlation ids
packages/env    Validated environment
docker/         app.Dockerfile (targets: web, worker)
scripts/        smoke.sh
```

## Decisions made in Phase 1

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
- **Mongo** runs as a replica set even in development, because sign-up and role changes use transactions, and the publishing outbox will too.

## How Phase 3 works

- **renderPost** (`packages/core/src/platform/render.ts`) turns the package into what one platform will receive in one language:
  - fallbacks from platform fields to main fields
  - Markdown converted to plain text, Telegram HTML or WhatsApp markup
  - hashtags in the caption or the first comment
  - where alt text goes
  - which media copy each item needs

  The checks, the previews and (from Phase 4) the adapters all use it, so what is checked and previewed is what gets sent.
- **Checks** (`validate.ts`) give an error, warning or note, e.g. "Instagram caption is 2,310/2,200 characters". Each platform counts the way it really does: graphemes for Instagram, UTF-16 for Telegram after HTML is stripped, UTF-8 bytes for YouTube descriptions, and YouTube's comma-and-quote rule for tags. Errors are what Phase 4 will refuse to schedule. Missing alt text is an error only where a chosen platform shows it (Facebook, the Instagram feed, Medium), and only when the workspace's alt-text policy is "block".
- **Media.**
  - **Uploads** stream to disk and are identified by their bytes, not their name.
  - **Photos** lose EXIF/GPS on upload, unless the workspace turns that off.
  - **Videos** are probed by the worker and remuxed without location data, without re-encoding; the rotation is kept.
  - **Platform copies.** Each platform gets its own copy, made by the worker from a plan in `media-specs.ts`: Instagram's 4:5–1.91:1 crop and JPEG, WhatsApp's 16 MB video limit by lowering the bitrate, and so on. Copies that already fit reuse the original.
  - **Database first.** The database records every copy's state, and a sweeper re-queues anything the queue lost.
- **Public media links** (`/m/<asset>/<variant>?e=…&s=…`) are HMAC-signed and expire after an hour. They are what Instagram and Medium will fetch. They only ever serve platform copies, never originals. On localhost, set `MEDIA_PUBLIC_BASE_URL` to a tunnel.
- **Link previews** are fetched server-side through an SSRF guard:
  - every DNS answer is checked against private, loopback and metadata ranges
  - the connection is pinned to the checked address
  - redirects are re-checked
  - 6 s and 512 KB limits

  Results are cached in Redis for 6 hours.

## How Phase 4 works

- **Draft → Post.** Publishing freezes the draft into a Post (a snapshot of the package) with one **PublishJob per account**. The draft is locked from then on. Before anything is sent, *Back to drafts* unlocks it. After a failure, *Retry with edits* makes a new draft for just the failed accounts.
- **Checked before it's queued.** The planner refuses the post if there are unreviewed AI fields, platform errors, a time already past, a banned phrase or invented link, a broken or sample account, or a platform that can't publish yet. Then it plans each account's time. The same checks run again just before sending.
- **The database is the source of truth.** Every 5 s the worker's dispatcher moves due jobs to `queued` and hands them to BullMQ. The queue only triggers work, so losing Redis loses nothing: the sweeper re-queues anything queued for over 2 minutes.
- **No double posts.** Each job has a unique idempotency key (post × account), and one (post, account) pair can only exist once. Every Publish click carries a request id, so a double click returns the same post. A job is claimed atomically before sending, so two workers can't send it twice.
- **Errors are sorted three ways.** *Retryable* (429, Telegram 5xx, couldn't connect) is retried up to 5 times, waiting about 1, 4, 16 then 60 minutes, or as long as Telegram's `retry_after` says. *Permanent* (token rejected, bot removed, content refused) is not retried; a dead token or removed bot also marks the account as needing reconnection. *Ambiguous* (timeout or connection cut after sending) goes to **Check needed**. It is never resent automatically: a person looks at the channel and marks it *It's there* or *Not there, send again*. A worker that dies mid-send leaves the same state.
- **Anti-spam.** When **Spread** is on (it is by default), the first account goes on time and each other one goes a random 1–10 minutes later (the workspace setting), at least 30 s apart. Each account publishes one post at a time, at least 3 s apart. A post that would go over an account's daily cap is held until the next day, at the start of its first posting window. Posting at a time outside the posting windows only gives a warning.
- **Approval.** If the workspace requires approval, an editor's post waits for an owner or approver. They can approve it, or send it back to drafts with a note. When an owner or approver schedules a post, that counts as approval.
- **Health check.** Every hour the worker checks the Telegram accounts that haven't been verified in a day: is the bot still an admin, can it still post? An account that fails shows **Reconnect**.

## How Phase 5 works

- **One sign-in, both platforms.** *Continue with Facebook* goes to Meta's consent dialog with a signed, 10-minute state cookie tied to the workspace. Back in PostHub, the code becomes a long-lived user token, then the list of Pages (each with its own Page token) and their linked Instagram accounts. That list is kept for 15 minutes (tokens encrypted) while you tick what to add. Only the Page tokens are stored: Instagram publishes through its Page's token.
- **Facebook** posts text and links to `/feed`, a photo as an upload to `/photos` (alt text as `alt_text_custom`), several photos as an album (each uploaded unpublished, then one post), and a video to the video host. Files are uploaded directly, so no public link is needed. Facebook takes no idempotency key, so a send whose answer is lost goes to **Check needed**, like Telegram. Album photos already uploaded are kept on the job, and a retry uploads only what's missing.
- **Instagram** is a container flow: create a container (Instagram downloads the file from a signed 2-hour link), wait until it's `FINISHED`, then `media_publish`. Photos are checked in place for up to 30 s; a video still processing hands the worker back and is checked again in 30 s without using an attempt (for up to 30 minutes). The container id is saved on the job.
- **Why Instagram can't double-post.** Before publishing again, and whenever a `media_publish` answer is lost, PostHub asks the container. `PUBLISHED` means it went out: the job finishes with the post's link and nothing is sent again. `FINISHED` means it didn't: safe to retry. An expired container is made again; a failed one is a media error.
- **Instagram details.** Hashtags go in the caption or, if the post says so, as the first comment (a failed comment adds a note but doesn't fail the post). Alt text goes on feed and carousel photos; Reels and Stories don't take it, and the checks say so. Stories post without a caption. Before each post PostHub reads the account's daily limit (100 posts in 24 hours through apps). If it's used up, the post waits for it, without using an attempt.
- **Errors.** Meta's error codes are sorted the same three ways. Rate limits wait as long as Meta's usage headers say (else 15 min). A dead token or missing permission is permanent and marks the account **Reconnect**. Content Meta refuses is permanent. Instagram failing to download the media is retried, in case the tunnel was briefly down.
- **Health check.** Facebook and Instagram accounts are checked like Telegram ones: token valid, permissions present, and when Meta's data access ends (about 90 days after sign-in). It shows as **Expiring** 7 days before.

## How Phase 6 works

- **Sign-in.** *Continue with Google* asks for offline access to three YouTube scopes (upload, read, manage captions/playlists) with a 10-minute state cookie, like Facebook's. One sign-in is one channel, connected straight away. Only the tokens are stored, encrypted. The refresh token lasts until it's revoked; the one-hour access token is renewed by the worker before an upload (and by the daily check) when it has less than 15 minutes left.
- **Upload.** A resumable session: the metadata first, then the file in 8 MB chunks. The session address is saved on the job. A retry, a dropped connection or a restarted worker asks YouTube how many bytes it has and continues from there. A video exists on YouTube only once the last byte has arrived, and asking the session then returns it, so **a video is never uploaded twice**. The one case that can't be settled (the session expired after the last chunk was sent, without an answer) goes to **Check needed**. Uploads run in 10-minute slices, handing the worker back in between without using an attempt.
- **Processing, then extras.** PostHub polls the video's status: briefly in place, then every minute without using attempts. Rejected (duplicate, copyright, too long) or failed processing is permanent, in YouTube's words. After processing come the custom thumbnail (a 16:9 copy of one of the post's images), each caption file (`.srt`/`.vtt`, one per language) and playlists. Each of these failing adds a note; the post still counts as published.
- **Scheduling.** A scheduled public video gets `publishAt` and is uploaded up to 2 hours early as private: YouTube makes it public on time, already processed. The publish dialog and post page show the public time. Private and unlisted videos are uploaded at the scheduled time.
- **Quota.** One Google project serves every channel: 10,000 units and about 100 uploads a day, reset at midnight Pacific. Each call's cost is counted in Mongo per Pacific day. The publish dialog warns when a post would go over; at publish time the job waits for the reset instead of failing. The account page shows today's use.
- **Checks.** Chapters (from the post's chapter list) go into the description as timestamps, with a warning when YouTube wouldn't show them (first not at 0:00, fewer than 3, under 10 s apart). Vertical videos up to 3 minutes are Shorts. Over 15 minutes needs a verified channel. *Made for kids* and *altered or synthetic content* come from the post's disclosure settings.

## How Phase 8 works

- **Dashboard** (the home page) is about operations, not engagement: what needs you (failed posts, accounts to reconnect, posts waiting for your approval, posts to check, hand-offs; at most 3 of each kind), the next 7 days, how publishing went in the last 30 days by platform and account, AI spend this month (owners) and today's YouTube quota. Likes and views stay on each platform.
- **Calendar.** Month and week, in the workspace's time zone. Drag a post to another day (it keeps its time) or another hour (week view). The whole post moves: every account that hasn't started keeps its spacing from the first, and accounts already sent stay put. The new time is checked on the server like a new schedule (not in the past, daily limits not counting the post itself, posting hours, platform rules), and the move is all or nothing: if any account started meanwhile, nothing moves. Each post has a **Move…** button for keyboards and phones, and phones get a day-by-day list. Only posts waiting for their time or for approval can move.
- **Approvals.** The queue lists posts waiting for approval, soonest first, with the preview and the accounts and times, and Approve / Send back. Approvers see a count in the sidebar and on the dashboard. Editors see the composer's button as **Submit for approval…**. Comments live on the post and its draft, so the conversation survives a send-back and the next submit. There is no email.
- **AI review switch.** Workspace settings → AI review. On (the default), every AI-written field must be marked as read before publishing. Off, AI text can go out unread; invented links and banned claims still block, and approval (if on) is the human check.
- **UTM tags.** Workspace settings → Link tracking. Only links to the domains you list (and their subdomains) are tagged: `utm_source` and `utm_medium` per platform, `utm_campaign` from the post (its campaign, else its URL slug, else its title) and `utm_content` from the account's handle. Each account can turn tagging off or use other values. Links that already have any `utm_` parameter, images, and Medium's original-link setting are never changed. Tags are added when the post is rendered, so the checks count the final length and every preview shows the final links.
- **Audit log** (Settings → Audit log, owners). Every change to accounts, members, settings and posts, newest first, filtered by area, person and dates, 50 per page, and as CSV (up to 10,000 rows; cells that would start a spreadsheet formula are prefixed with `'`).

## How Phase 9 works

- **One sign-in, many accounts.** *Continue with LinkedIn* asks for posting on the member's profile and, when the app has LinkedIn's Community Management API (`LINKEDIN_PAGES=true`), on the Company Pages they administer. The picker lists the profile and each Page with the person's role; a role that can't post (Analyst and the like) is shown but can't be ticked. Every account from one sign-in holds the same member token, encrypted, so signing in again renews all of them.
- **60 days.** LinkedIn's tokens last 60 days and most apps get no refresh token. The account shows when access ends, turns **Expiring** a week before, and the daily check catches a lost Page role or removed access early. Apps LinkedIn approved for refresh tokens are renewed automatically.
- **Text.** The post's LinkedIn text, or the body as plain text, plus the account's signature and hashtags. LinkedIn's "little text" format needs `| { } @ [ ] ( ) < > # \ * _ ~` escaped with a backslash (a `#word` stays a hashtag). PostHub escapes when it sends, and the 3,000-character check counts the escaped text, because that is what LinkedIn counts.
- **Media.** Images and video go through LinkedIn's Images and Videos APIs: upload first, wait until LinkedIn says it's ready, then post. Each upload is saved on the job as it lands, so a retry carries on. Video goes in the parts LinkedIn names, each part's ETag kept for the final step. One video per post; with a video, images are left out (the checks warn).
- **Links.** LinkedIn doesn't read linked pages, so PostHub does (title, description, image, through the same SSRF-safe reader as the composer's link preview), uploads the image and posts an article card. If the page can't be read, the card uses the post's title, with a note on the job.
- **Failures.** 401 and 403 mark the account for reconnecting. 429 waits as long as LinkedIn asks without using an attempt. A duplicate fails with a link to the post already there. The final call has no idempotency key, so no answer there goes to **Check needed**. Setup: [docs/platforms/linkedin.md](docs/platforms/linkedin.md).

## How Phase 10 works

- **Only your own groups.** The list is for a Telegram group the workspace connected, read by that group's own PostHub bot, and only while the bot is an admin of it (PostHub checks through the Bot API first; Telegram also refuses non-admins). There's nowhere to type another group's name. Channels have no member list. WhatsApp is not included: its official API has no member list.
- **How.** The Bot API can't list members, so the worker uses Telegram's client API (MTProto) through [teleproto](https://www.npmjs.com/package/teleproto), signed in as the same bot. That needs `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` from my.telegram.org. The bot's MTProto session is encrypted with its token.
- **What's shown.** What Telegram shows a group admin: name, @username, ID, role, join date, bot/Premium/deleted marks, and a phone number only when the member's own privacy settings show it. Search by name, @username, ID or phone; filter by role; 50 to a page.
- **Who and when.** Owners only. A read runs when an owner clicks **Read members** / **Read again**, never by itself; one at a time per group, 6 per person per 10 minutes. Telegram's waits up to a minute are waited out; a longer one fails the read and blocks the next until then.
- **Storage.** Each read is stored on its own and replaces the list only when it finishes, so a failed read leaves the previous list whole. The list stays until the next read or until the group is disconnected. The audit log records who read and how many, never who is in the group.

## Before running this on a server

Not done in this build; do these before it faces the internet:
- Mongo and Redis have no auth in `docker-compose.yml`. They bind to 127.0.0.1 only, but enable auth anyway.
- Put a TLS reverse proxy in front of web and set `APP_URL`/`NEXTAUTH_URL` to the https URL.
- Set `ALLOW_SIGNUP=false` once your accounts exist.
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

### Medium (live, with a fallback)

Medium no longer issues integration tokens. A profile with an existing token posts through the API; any other profile gets a **Your turn** task at the scheduled time, with the story to copy into Medium's editor, and you paste the link back. Details: [docs/platforms/medium.md](docs/platforms/medium.md).
