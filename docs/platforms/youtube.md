# YouTube: setting up a Google project

PostHub uploads to YouTube through the YouTube Data API v3, with one Google Cloud project for the
whole server and one sign-in per channel ("Continue with Google"). You need your own Google
project. Until Google verifies it, its sign-in screen warns that the app isn't verified. That is
enough to upload to your own channels.

## What you need first

- A Google account that owns (or manages) the YouTube channel. For a Brand Account channel, you
  pick the channel on Google's account chooser during sign-in.
- For videos over 15 minutes and for custom thumbnails, the channel must be **verified** with a
  phone number (YouTube Studio → Settings → Channel → Feature eligibility). PostHub still uploads
  without it; it adds a note when YouTube refuses the thumbnail.

## 1. Create the project and turn on the API

1. Go to <https://console.cloud.google.com/> → project picker → **New project**. Any name.
2. **APIs & Services → Library** → search **YouTube Data API v3** → **Enable**.

## 2. OAuth consent screen (Google Auth Platform)

1. **APIs & Services → OAuth consent screen** (now called **Google Auth Platform**) → **Get started**.
2. App name `PostHub` (or yours), a support email, audience **External**, your contact email.
3. **Data access → Add or remove scopes**, and add exactly these three. PostHub asks for them in one sign-in:

   | Scope | Why |
   | --- | --- |
   | `https://www.googleapis.com/auth/youtube.upload` | upload videos and set thumbnails |
   | `https://www.googleapis.com/auth/youtube.readonly` | read the channel's name and picture, and the upload's processing status |
   | `https://www.googleapis.com/auth/youtube.force-ssl` | add caption files and playlist items (optional: without it, those are skipped with a note) |

4. **Audience**: while the app is in **Testing**, add your own Google account (and anyone else who
   will connect a channel) under **Test users**. Only test users can sign in.

### Testing or In production?

| | Testing | In production, unverified |
| --- | --- | --- |
| Who can sign in | listed test users only (up to 100) | anyone, after clicking past the warning (up to 100 users in total) |
| How long a sign-in lasts | **7 days**, then the channel shows "Reconnect" | until the person removes access |
| Warning screen | yes | yes: "Google hasn't verified this app" → **Advanced → Go to PostHub (unsafe)** |

For your own channels, **In production, unverified** is the practical setting: you click past the
warning once per channel and the sign-in lasts. Use **Publish app** on the Audience page. Google
verification (brand check, privacy policy, and a video showing how each scope is used) is only
needed to connect channels of people outside your team.

## 3. Create the OAuth client

1. **Clients → Create client** → type **Web application**.
2. **Authorized redirect URIs**: `<APP_URL>/api/oauth/google/callback`, exactly as PostHub's
   `APP_URL` says, for example `http://localhost:3000/api/oauth/google/callback`. Google allows
   `http://localhost` for development; anything else must be https.
3. Copy the **Client ID** and **Client secret** into `.env`:

   ```
   GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=GOCSPX-...
   ```

4. Restart: `docker compose up -d web worker`.

## 4. Connect a channel

Accounts → **Connect account** → **YouTube** → **Continue with Google**. Pick the account (or the
Brand Account channel), click past the warning if shown, keep every box ticked, and you land on the
channel's page in PostHub.

The refresh token is stored encrypted. PostHub renews the one-hour access token itself before each
upload, and checks the connection daily. If Google refuses the renewal (access removed, password
changed, or the 7-day Testing limit), the channel shows **Reconnect**.

## Quota

Every Google project gets **10,000 units a day**, plus **about 100 uploads a day** in a separate
bucket. Both reset at **midnight Pacific Time**. PostHub counts what it uses (the account page
shows today's totals) and holds posts that would go over until the reset, instead of failing them.

| What | Units |
| --- | --- |
| Upload (videos.insert) | 1 (and 1 of the ~100 daily uploads) |
| Checking processing, reading the channel | 1 per check |
| Custom thumbnail | 50 |
| Caption file | 400 each |
| Add to a playlist | 50 each |

If your Google project has a different allowance, set `YOUTUBE_DAILY_UNITS` and
`YOUTUBE_DAILY_UPLOADS`. To ask for more, fill in the **YouTube API Services audit and quota
extension form** (linked from the quota page of the API in the Cloud console). The audit checks the
app against YouTube's API Terms of Service.

## How publishing works

- **Visibility**: private (the default), unlisted or public, chosen per post.
- **Scheduled public videos** are uploaded up to 2 hours early as **private** with
  `status.publishAt`, and YouTube makes them public at the scheduled time, already processed.
  Private and unlisted videos are uploaded at the scheduled time.
- **Uploads resume**: the video is sent in 8 MB chunks over a resumable session. If the connection
  drops or the worker restarts, the next try asks YouTube how much arrived and carries on, so a
  video is never uploaded twice. Long uploads hand the worker back every 10 minutes and continue.
- **Processing**: PostHub waits for YouTube to finish processing (checking every minute without
  using up retries). A rejected video (duplicate, copyright, length) fails with YouTube's reason.
- **After processing**: the custom thumbnail, caption files and playlists are added. The video is
  already up, so if one of these fails, the post is published with a note saying what to fix in
  YouTube Studio.
- **Made for kids** and **altered or synthetic content** come from the post's disclosure settings.

## Trying it without Google

`scripts/fake-youtube.mjs` stands in for Google's sign-in and the YouTube API. It runs on your
machine and nothing reaches Google:

```
HOST=0.0.0.0 node scripts/fake-youtube.mjs   # http://localhost:11800
```

```
GOOGLE_CLIENT_ID=1234-fake.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-fake-secret-0000
GOOGLE_AUTH_BASE=http://localhost:11800              # the browser goes here
GOOGLE_TOKEN_BASE=http://host.docker.internal:11800  # the containers go here
YOUTUBE_API_BASE=http://host.docker.internal:11800
```

Its account chooser lists channels that each behave differently (slow processing, a dropped
connection, a duplicate rejection, no custom thumbnails, quota used up, a revoked sign-in); the
script's header explains each. `GET /sent` shows what was uploaded.
