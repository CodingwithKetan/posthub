# Facebook Pages and Instagram: setting up a Meta app

PostHub connects Facebook Pages and Instagram professional accounts through one Meta app and one
sign-in ("Continue with Facebook"). You need your own Meta app. Until Meta reviews it, the app is in
**development mode**: it works only for people who have a role on the app. That is enough to publish
to your own Pages and Instagram accounts.

## What you need first

- A Facebook **Page** you manage, with a role that can create content (Admin, or Content/"Create content" access).
- For Instagram: a **Business or Creator** account, linked to that Page
  (Instagram app → Settings → Account type and tools; then link it to the Page in Meta Business Suite).
  Personal Instagram accounts can't be published to through the API.
- A **Business portfolio** (business.facebook.com). Meta's Page use case requires one.

## 1. Create the app

1. Go to <https://developers.facebook.com/apps> → **Create app**.
2. Pick the use cases **Manage everything on your Page** and **Manage messaging & content on Instagram**.
   (Use cases can't be removed later. Don't add "Authenticate and request data from users with
   Facebook Login": Meta doesn't allow it alongside the Page use case.)
3. Connect it to your Business portfolio.

## 2. Permissions

In each use case, choose **Customize** and add these permissions. PostHub asks for exactly these, all in one sign-in:

| Permission | Why |
| --- | --- |
| `pages_show_list` | list the Pages you manage |
| `pages_read_engagement` | read Page details; required with `pages_manage_posts` and for Instagram publishing |
| `pages_manage_posts` | publish to the Page |
| `business_management` | Pages owned through a Business portfolio |
| `instagram_basic` | read the linked Instagram account |
| `instagram_content_publish` | publish to Instagram |
| `instagram_manage_comments` | post hashtags as the first comment (optional feature) |
| `read_insights` | Analytics: a Page post's views, reach and clicks, and the Page's followers |
| `instagram_manage_insights` | Analytics: an Instagram post's views, reach, saves and shares |

Pages and Instagram accounts connected before PostHub asked for the last two still publish; their
numbers show **Reconnect** until someone signs in with Facebook again. What Analytics reads, and
when: [analytics.md](analytics.md).

## 3. Facebook Login for Business

Under **Facebook Login for Business → Settings**:

- **Valid OAuth Redirect URIs**: `<APP_URL>/api/oauth/meta/callback`, for example
  `http://localhost:3000/api/oauth/meta/callback`. It must match `APP_URL` exactly.
- Keep **Client OAuth login** and **Web OAuth login** on. **Enforce HTTPS** can stay on; Meta allows
  `http://localhost` redirects in development mode.

## 4. Put the app's id and secret in `.env`

**App settings → Basic** shows the **App ID** and **App secret**:

```
META_APP_ID=1234567890123456
META_APP_SECRET=<32 hex characters>
```

Restart PostHub. The secret is also used to sign every API call (`appsecret_proof`), so a leaked Page
token can't be used from elsewhere against this app. Never commit `.env`.

## 5. Development mode: your own accounts

While the app is in development mode, only people with a role on it can sign in. Add yourself (and
anyone else whose Pages you publish to) under **App roles → Roles** as Administrator, Developer or
Tester. They must accept the invitation at developers.facebook.com.

Then in PostHub: **Accounts → Connect account → Facebook or Instagram → Continue with Facebook**.
Allow every permission and every Page Facebook asks about, then tick the Pages and Instagram accounts
to add. Signing in again later renews the same accounts; nothing is duplicated.

## 6. Other people's accounts: App Review

To connect Pages of people without a role on your app, the app needs **Advanced Access** for each
permission above, which means:

- **Business verification** of your Business portfolio.
- **App Review**: a screencast of the sign-in and publishing flow, and a short explanation of each
  permission (the table above is a good start).
- A privacy policy URL and a data-deletion instructions URL in **App settings → Basic**.
- Then switch the app to **Live**.

Some Pages need **Page Publishing Authorization** (an identity check by the Page admin) before
anything can be posted to them. Facebook says so in its error, and PostHub shows that error on the job.

## Instagram needs a public address for media

Instagram doesn't accept uploads: it downloads each photo or video from a public **https** link. PostHub
gives it short-lived signed links (2 hours) served by the worker on port 3100. That server serves
nothing else: no sign-in, no API.

- **On your machine:** start the Cloudflare quick tunnel. It needs no account and gives a random
  `https://….trycloudflare.com` address, which PostHub reads by itself:
  ```bash
  docker compose --profile app --profile tunnel up -d
  ```
  The address changes every time the tunnel restarts. That's fine: links are made just before sending.
- **On a server:** point a public https hostname at the worker's port 3100 (or at the web app, which
  serves the same signed links) and set `MEDIA_PUBLIC_BASE_URL=https://media.example.com`.

Without either, posts to Instagram are refused at scheduling time with a message saying this. Facebook
doesn't need it: PostHub uploads the files directly.

## How long access lasts

Page tokens from this sign-in don't expire on their own. Meta's **data access** does, about 90 days
after you last signed in. PostHub records that date and shows the account as **Expiring** 7 days
before. Signing in again renews it. Access also ends if you change your Facebook password, remove the
app, or lose your role on the Page. The daily health check notices, and the account shows **Reconnect**.

## Trying it without Meta

`scripts/fake-meta.mjs` is a stand-in for the Graph API (sign-in, Pages, Facebook posts, Instagram
containers). Its header lists Pages that simulate a dropped connection, slow processing and an expired token.

```bash
HOST=0.0.0.0 node scripts/fake-meta.mjs
META_APP_ID=1234567890 META_APP_SECRET=0123456789abcdef0123456789abcdef \
META_GRAPH_BASE=http://host.docker.internal:11700 META_GRAPH_VIDEO_BASE=http://host.docker.internal:11700 \
META_OAUTH_BASE=http://localhost:11700 MEDIA_PUBLIC_BASE_URL=http://localhost:3100 \
  docker compose --profile app up -d
```

To go back to the real Meta, run `docker compose --profile app up -d` again from a shell without those variables.
