# Analytics: post numbers, followers and link clicks

After a post goes out, PostHub reads its numbers back from each platform on a schedule. It also
counts each account's followers once a day and counts clicks on links in posts. They show in four
places:

- **Analytics** (sidebar): headline numbers against the period before, a day-by-day chart (views,
  engagements, link clicks), top posts, a comparison by platform, and every account. Filter by
  period (7, 30 or 90 days, or a calendar month), client (an account group), platform or account.
- **Report** (button on Analytics): the same numbers laid out on A4 for a client. **Download PDF**
  opens the browser's print window: choose "Save as PDF".
- **A post's page:** a Results card, account by account, with a **Refresh** button.
- **An account's page:** its follower count, the change over 30 days and a small trend line.

Everyone in the workspace can see Analytics. Only owners can change the short-link settings.

## What each platform gives

| Platform | Post numbers | Followers | Needs |
| --- | --- | --- | --- |
| Facebook Page | views, reach, reactions, comments, shares, clicks on the post | Page followers | `read_insights` ([meta.md](meta.md)) |
| Instagram | views, reach, likes, comments, saves, shares (Stories: views, reach, shares, replies) | followers | `instagram_manage_insights` ([meta.md](meta.md)) |
| YouTube | views, likes, comments | subscribers (unless the channel hides them) | nothing new |
| LinkedIn Page | impressions, unique impressions, clicks, likes, comments, reshares | Page followers | Community Management app, the person an **admin** of the Page ([linkedin.md](linkedin.md)) |
| LinkedIn profile | impressions, reactions, comments, reshares | followers | Community Management app with `r_member_postAnalytics` and `r_member_profileAnalytics` |
| Telegram channel | views, forwards, reactions | subscribers | `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` for views; subscribers work without them |
| Telegram group | reactions | members | as above (Telegram counts views in channels only) |
| WhatsApp | reach = messages delivered or read, views = messages read | none | the delivery webhook ([whatsapp.md](whatsapp.md)) |
| Medium | none: Medium shares no numbers | none | |

**Engagements** add up likes, reactions, comments, shares, saves and forwards, whichever the
platform gives. Views and reach aren't added in. A dash (–) means the platform doesn't give that
number. It doesn't mean zero.

Clicks are counted for every platform that has short links on, Medium included.

**Accounts connected before Analytics** keep publishing. If they lack a permission above, their
rows say **Reconnect**. Sign in again from the account's page to add the permission.

**LinkedIn through the self-serve app** (profiles only, `LINKEDIN_PAGES` off) gets no post
numbers: LinkedIn shares them only with Community Management apps.

## When numbers are read

Each post is read 1 hour, 1 day, 3 days, 7 days and 30 days after it went out, then never again.
Instagram Stories are read at 1 and 20 hours, because they disappear after 24. **Refresh** on a
post's page reads it within a minute, up to 6 times an hour per person.

Followers are counted once a day per account, on the workspace's calendar day, checked every
hour.

The worker does both. Without it running, nothing is read. A post deleted on the platform keeps
its last numbers and is marked as deleted. A disconnected account's posts keep theirs too.

How much each round costs the platforms:

- **Facebook and Instagram:** one request per post.
- **YouTube:** one quota unit per 50 videos. Reads pause once today's quota use reaches 80%, so
  uploads always have room.
- **LinkedIn Pages:** one request per 20 posts. **LinkedIn profiles:** four requests per post (one
  per number).
- **Telegram:** one request per channel per round.
- Requests a platform rate-limits are tried again 30 minutes later.

### Day by day

Views and engagements count on the day the post went out. So a post that keeps getting views
for a week adds them all to its first day. Clicks count on the day of the click.

## Short links

Links in posts go out as `<base>/l/<code>` (seven letters and digits). A click is counted and the
reader is sent on to the original link with a 302 redirect, UTM tags included.

- **Settings → Workspace → Short links** turns them off for the workspace, or for one platform at a
  time. Instagram is off by default, because links in captions can't be tapped there. A change
  applies to posts sent from then on. Links already posted keep working.
- **Not counted:** link-preview bots (Telegram, WhatsApp, Facebook, LinkedIn, Slack and others),
  crawlers, browser prefetches, `HEAD` requests and command-line clients like `curl`.
- **Nothing about the reader is stored:** no IP address, browser or cookie. Only a count per link per
  day.
- **The link preview:** the card on the post still shows the original page's title and image. PostHub
  reads the original page for it, not the short link.
- **Links keep working after disconnecting:** a short link keeps redirecting after its account is
  disconnected, and its clicks stay in Analytics.
- **What gets shortened:** links in the text, the link of a link post, the first comment and
  WhatsApp template text. WhatsApp URL buttons keep their own link: they are fixed in the
  approved template.

### The short domain

By default the base is `APP_URL`, so links look like `https://app.example.com/l/Ab3dE9x`. A short
domain of your own reads better in a post:

1. Point a domain (say `go.example.com`) at the same server as the web app, behind the same TLS
   proxy.
2. Set `SHORT_LINK_BASE_URL=https://go.example.com` and restart web and worker.

Only `/l/…` needs to be reachable on that domain. Changing it later doesn't break links already
posted, as long as the old domain still reaches the app.

## Setting it up

1. Nothing to install: the web app and the worker do it all.
2. Optional: `SHORT_LINK_BASE_URL` (above).
3. Optional, for Telegram views: `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`, the same ones the
   group member lists use ([telegram-members.md](telegram-members.md)). Without them, Telegram
   posts say how to turn views on.
4. Reconnect Facebook, Instagram and LinkedIn accounts that show **Reconnect**.

## Trying it without the platforms

The test doubles in `scripts/` answer every read: post numbers that grow with a post's age, and
follower counts. `POST /legacy-scopes` on `fake-meta.mjs` makes new sign-ins lack the insights
permissions, to see **Reconnect**.

The smoke test's Analytics section checks the whole loop:

- It publishes a post with a link, clicks the short link (and checks that a preview bot, a
  prefetch, a `HEAD` and `curl` aren't counted), then presses Refresh.
- It restarts the worker once, so its hourly follower round runs straight away.
- It checks the numbers each platform's reader brought back, and the pages that show them.
- Start the app with `TELEGRAM_MTPROTO_FAKE_BASE=http://host.docker.internal:11600` for Telegram
  views.
