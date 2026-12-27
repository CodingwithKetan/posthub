# LinkedIn: setting up a LinkedIn app

PostHub posts to LinkedIn through LinkedIn's Posts API (the versioned `/rest` endpoints), with
one LinkedIn app for the whole server and one sign-in per person ("Continue with LinkedIn"). A
sign-in can add:

- **the person's own profile.** This works on any app that has the self-serve **Share on
  LinkedIn** product. You can set it up today.
- **the Company Pages the person administers.** This needs LinkedIn's **Community Management
  API**, which LinkedIn must approve and which has to live on a separate app (see step 4).

## What you need first

- A LinkedIn account. Profile posts go out as that account.
- A LinkedIn **Company Page** to attach the app to. LinkedIn requires one for every app, even
  for profile posting. A Page admin has to confirm the link (step 1).
- For Page posting: a role on each Page of **Super admin** or **Content admin**. Analysts and
  other roles can't post. The picker shows those Pages greyed out and says why.

## 1. Create the app

1. Go to <https://www.linkedin.com/developers/apps> → **Create app**.
2. Name it `PostHub` (or yours), pick the Company Page, add a logo and accept the terms.
3. **Settings → Verify**: send the link to a Super admin of that Page. Until they approve it,
   some products stay locked.

## 2. Profiles: add the self-serve products

**Products** tab → **Request access** on both:

| Product | Scopes it gives | Why |
| --- | --- | --- |
| Share on LinkedIn | `w_member_social` | post as the person who signed in |
| Sign In with LinkedIn using OpenID Connect | `openid`, `profile` | find out who signed in (name, picture, member id) |

Both are granted straight away. PostHub asks for exactly `openid profile w_member_social`.

## 3. Redirect URL and keys

1. **Auth** tab → **Authorized redirect URLs for your app** → add
   `<APP_URL>/api/oauth/linkedin/callback`, exactly as PostHub's `APP_URL` says, for example
   `http://localhost:3000/api/oauth/linkedin/callback`.
2. Copy the **Client ID** and the **Primary Client Secret** into `.env`:

   ```
   LINKEDIN_CLIENT_ID=86abc123xyz
   LINKEDIN_CLIENT_SECRET=WPL_AP1....
   ```

3. Restart: `docker compose up -d web worker`.

That is enough for profile posting. Accounts → **Connect account** → **LinkedIn** → **Continue
with LinkedIn**, approve, tick your profile, **Add account**.

## 4. Company Pages: the Community Management API

LinkedIn only grants the Community Management API to an app that has **no other products**. So
Page posting needs a **second app**, used *instead of* the first one:

1. Create a new app (step 1 again) and **don't** add Share on LinkedIn or OpenID Connect.
2. **Products → Community Management API → Request access**, and fill in LinkedIn's form about
   your company and how you'll use it. LinkedIn reviews it by hand, which can take days to
   weeks. You start on the **Development tier**, which is enough for your own Pages. The
   **Standard tier** (higher limits) needs a second review with a screen recording.
3. Once approved, the app's **Auth** tab lists the scopes. PostHub asks for:

   | Scope | Why |
   | --- | --- |
   | `r_basicprofile` | who signed in (this app can't have OpenID Connect) |
   | `w_member_social` | post on the person's own profile too |
   | `w_organization_social` | post as a Page |
   | `r_organization_social` | read the Page's posts (checking a post went up) |
   | `rw_organization_admin` | list the Pages the person administers, and their role; Analytics reads each Page post's numbers and the Page's followers with it |
   | `r_member_postAnalytics` | Analytics: views, reactions, comments and reshares of the person's own posts |
   | `r_member_profileAnalytics` | Analytics: the person's follower count |

   A Page's numbers need the person who signed in to be an **admin** of it (content admins can
   post but not read them). Accounts added before PostHub asked for the two analytics scopes keep
   posting and show **Reconnect** on their numbers. Details: [analytics.md](analytics.md).

4. Add the same redirect URL (step 3), then put **this** app's keys in `.env`, with Pages on:

   ```
   LINKEDIN_CLIENT_ID=78def456uvw
   LINKEDIN_CLIENT_SECRET=WPL_AP1....
   LINKEDIN_PAGES=true
   ```

5. Restart, then **Continue with LinkedIn** again. The picker now lists your profile and every
   Page you have a role on. Tick the ones to add.

Accounts that were added through the first app keep working until their 60 days are up. Signing
in through the new app replaces their access.

## Sign-ins last 60 days

LinkedIn's access tokens last **60 days**. Most apps get no refresh token, so nothing can extend
them automatically:

- the account page shows when access ends, and PostHub marks the account **Expiring** a week
  before;
- **signing in once renews every account from that sign-in**: the profile and all its Pages
  share it;
- after the 60 days, posts to those accounts fail with "Reconnect" until someone signs in again.

Apps that LinkedIn has approved for programmatic refresh also get a refresh token that lasts a
year. PostHub then renews the access token itself a week before it ends, and you only sign in
again once a year.

Access also ends early if the person changes their password, removes the app under **Settings →
Data privacy → Permitted services**, or loses their Page role. The daily check spots it, and
**Check now** on the account page does too.

## Limits

| Limit | Value |
| --- | --- |
| Post text | 3,000 characters, counted *after* PostHub escapes LinkedIn's reserved characters `\| { } @ [ ] ( ) < > # \ * _ ~` with a backslash. The checks count it the same way. |
| Shown before "…more" | about 210 characters (PostHub's preview cuts there) |
| Images | JPG, PNG or GIF, under 36 megapixels; 2–20 for a multi-image post; alt text up to 4,086 characters |
| Video | one per post: MP4, 3 seconds to 30 minutes, 75 KB to 500 MB |
| Calls (Share on LinkedIn) | 150 posts a day per member |
| Calls (Community Management, Development tier) | 500 a day per app, 100 a day per member |

When LinkedIn says the limit is reached (HTTP 429), PostHub waits as long as LinkedIn asks (or an
hour) and tries again **without** using up one of the post's retries.

## How publishing works

- **Formats**: text, a link with a card, one image, 2–20 images, or one video. If a post has
  both images and a video, only the video goes (the checks warn about this first). Document (PDF)
  posts aren't supported.
- **Link cards**: LinkedIn doesn't read the linked page itself. PostHub reads its title,
  description and image when it posts, and uploads the image as the card's thumbnail. If the page
  can't be read, the card uses the post's title and the job gets a note.
- **Uploads are saved as they go**: each image, and each part of a video (LinkedIn says how to
  split it), is recorded on the job when it arrives. A retry carries on instead of uploading
  again. Long video uploads hand the worker back every 8 minutes and continue.
- **Processing**: PostHub waits until LinkedIn says the image or video is ready (checking every
  minute for videos, without using retries, for up to 2 hours) before posting.
- **Only the last call is visible.** Uploads create nothing anyone can see. LinkedIn has no
  idempotency key, so if the final call gets no answer, the post may or may not be up. It is
  marked **Needs verification** and a person checks, instead of risking a double post.
- **Duplicates**: LinkedIn refuses the same text twice from the same author. The job fails with a
  link to the post already there.
- **Visibility**: posts are public, on the main feed. LinkedIn has no scheduling of its own:
  PostHub posts at the scheduled time.
- **Version**: requests carry `LinkedIn-Version: 202611`. LinkedIn supports each monthly version
  for about a year. Move `LINKEDIN_VERSION` forward when LinkedIn announces the old one's end.

## Trying it without LinkedIn

`scripts/fake-linkedin.mjs` stands in for LinkedIn's sign-in and API. It runs on your machine and
nothing reaches LinkedIn:

```
HOST=0.0.0.0 node scripts/fake-linkedin.mjs   # http://localhost:12100
```

```
LINKEDIN_CLIENT_ID=fakeli0000client
LINKEDIN_CLIENT_SECRET=fake-linkedin-secret
LINKEDIN_PAGES=true
LINKEDIN_AUTH_BASE=http://localhost:12100              # the browser goes here
LINKEDIN_TOKEN_BASE=http://host.docker.internal:12100  # the containers go here
LINKEDIN_API_BASE=http://host.docker.internal:12100
```

Its consent screen offers two members. One administers five Pages that each behave differently:
slow processing, a used-up daily limit, a connection cut after posting, and a role that can't
post. The script's header explains each. `GET /sent` shows every post as members would see it,
with the escapes removed. `FAKE_LI_REFRESH=1` makes it hand out refresh tokens like an approved
app.
