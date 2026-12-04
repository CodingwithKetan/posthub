# Medium

**Medium no longer issues integration tokens.** Its API is archived and new tokens can't be made.
Tokens made before that still work. PostHub therefore supports Medium in two ways:

| The profile… | How it's posted |
| --- | --- |
| has an **existing integration token** | Through the API, like other platforms. |
| has **no token** (most people) | **Copy and paste.** At the scheduled time the post waits at "Your turn". You copy the story into Medium's editor, publish it there, and paste the story's link back. |

Both kinds are connected from Accounts → Connect → Medium, with the profile's `@username` or its
medium.com link. Adding a token later to a profile connected without one upgrades the same account.

## Copy and paste ("Your turn")

At the post's time, the job for that profile stops at **Your turn** instead of posting. The post
page shows a **Post it now** button that gives you:

- **Copy story**: rich text, so headings, links, quotes and images paste into Medium's editor
  intact. **Copy as Markdown** and **Download** (Markdown or HTML) are also there.
- The title, subtitle, topics (tags), license and original link to set in Medium's story settings.
- **Open Medium's editor** (medium.com/new-story). If the post has an original link (canonical
  URL), there is also **Import from the original link**: Medium's importer copies the page and
  sets the canonical link itself.
- Images: when this server has a public address (the tunnel or `MEDIA_PUBLIC_BASE_URL`), they come
  along when you paste. Otherwise you can download each one to add in Medium.

Then paste the story's link and click **It's posted**. The post is marked published with that link.
**I won't post it there** cancels just that profile's job.

## With an existing token

The token is in Medium → Settings → Security and apps → Integration tokens, if the account has one.
PostHub stores it encrypted and checks it against Medium's `/me` when you connect. The token must
belong to the profile you typed.

When posting through the API:

- Images are uploaded to Medium first, so the story doesn't depend on links to this server.
- The story is created as a **draft** unless the post says public or unlisted.
- **Topics**: Medium's API keeps only the **first 3 tags**, though the editor allows 5.
  PostHub warns about this and notes it on the post.
- The license, the canonical link and "notify followers" are sent with the story.
- Medium's API takes no idempotency key. If Medium doesn't answer, PostHub never creates the story
  again. The job waits at "check needed" so you can look in Medium and say what happened.

## Limits PostHub checks

- Title: at most 100 characters.
- Topics: at most 5, each at most 25 characters.

## Trying it without Medium

`scripts/fake-medium.mjs` stands in for Medium's API and nothing reaches Medium:

```bash
HOST=0.0.0.0 node scripts/fake-medium.mjs     # http://localhost:12000/v1
MEDIUM_API_BASE=http://host.docker.internal:12000/v1 docker compose --profile app up -d
```

Connect `@fakewriter` with any token of 20+ letters and digits. `GET /stories` shows what was
created. The copy-and-paste path needs no fake: connect any profile without a token.
