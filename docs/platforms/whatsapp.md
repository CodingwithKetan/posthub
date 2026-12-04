# WhatsApp: connecting a business number

PostHub sends posts as **approved template messages** through Meta's **WhatsApp Cloud API**, to
**contacts who opted in**. It uses only the official API.

## What it can't do

- **No Channels and no Status.** WhatsApp has no official API for posting to a Channel or to
  Status, so PostHub doesn't post there. Unofficial tools that drive WhatsApp Web break
  WhatsApp's terms and get numbers banned, so PostHub doesn't use them.
- **No messages to people who haven't opted in.** Every contact needs a recorded opt-in: where
  they agreed and when. A STOP reply or an opt-out marked by hand always wins, and imports never
  undo one.
- **Templates only.** Outside the 24-hour window after a person last wrote to you, WhatsApp only
  delivers pre-approved templates. A broadcast to a list is outside that window for almost
  everyone, so PostHub sends only templates, approved in WhatsApp Manager.
- **Not supported yet:** templates with a document or location header, and copy-code (OTP)
  buttons. They are listed but can't be picked.

## What you need first

- A **Meta Business portfolio**, and a **WhatsApp Business Account (WABA)** with a phone number
  registered for the Cloud API. A number in use in the WhatsApp or WhatsApp Business app can't
  also be on the Cloud API unless it is moved over.
- A **Meta app** of the Business type with the WhatsApp product added.
- A **payment method** on the WABA. Meta charges per template message delivered, by category
  (marketing, utility, authentication) and the recipient's country. See Meta's pricing page;
  PostHub doesn't estimate costs.

## 1. A permanent token

Tokens from the app's "API setup" page last 24 hours. Use a **System User** token instead:

1. Business Settings → Users → **System users** → Add, with the Admin role.
2. **Assign assets**: the app (full control) and the WhatsApp Business Account (full control).
3. **Generate token** for the app, with no expiry, and the permissions
   `whatsapp_business_messaging` and `whatsapp_business_management`.

Copy it once; Meta doesn't show it again. PostHub stores it encrypted and never shows it back.

## 2. The two IDs

In the app dashboard → WhatsApp → **API setup** (or WhatsApp Manager → Phone numbers):

- **Phone number ID**: a long number. It is not the phone number itself.
- **WhatsApp Business Account ID**.

## 3. Connect

Accounts → Connect → WhatsApp: paste the token and both IDs. PostHub checks that the token can
read the number and that the number belongs to that WABA, then reads its templates.

Templates are written and submitted in **WhatsApp Manager → Message templates**. Meta reviews
them, usually within a day. PostHub re-reads them when you connect, when you click
"Refresh from WhatsApp" (on the account page or in the composer), and once a day.

## 4. Contacts

**Contacts** in the sidebar: make lists, add people by hand, or import a CSV.

The CSV needs a `phone` column, with the full number with + and country code. It can also have
`name`, `opt-in source` and `opt-in date` columns. For rows without an opt-in, the import form asks
for one default (for example "Website form, 2026-11-01"). The preview shows what would happen
before anything is saved. Numbers already in your contacts are added to the list as they are:
their opt-in and any opt-out don't change.

## 5. Delivery receipts and STOP replies (webhook)

Without the webhook, posts still go out. Delivered and read counts stay at "sent", and you mark
opt-outs by hand. With it, PostHub records delivery, read and failure for each person, and opts out
anyone who replies STOP (or UNSUBSCRIBE, and similar) or turns off marketing messages in WhatsApp.

The webhook is served by the **worker's public server** (port 3100), the one the tunnel exposes.
It is never served by the web app. In `.env`:

```
WHATSAPP_WEBHOOK_VERIFY_TOKEN=<make up 16+ random characters>
WHATSAPP_APP_SECRET=<App settings → Basic → App secret>   # falls back to META_APP_SECRET
```

In the app dashboard → WhatsApp → **Configuration** → Webhook:

- Callback URL: `https://<your public worker address>/webhooks/whatsapp`
- Verify token: the same value as `WHATSAPP_WEBHOOK_VERIFY_TOKEN`
- Subscribe to the **messages** field.

Every POST must carry Meta's `X-Hub-Signature-256` signature made with the app secret. Unsigned
or wrongly signed calls are refused before anything is read. The account page shows whether the
webhook is set up.

## How sending works

- One job per number per post, as for other platforms. The job goes through the post's lists in
  order; someone on two lists gets it once.
- A record for each person is written **before** their message is sent. A retry skips anyone who
  already has one. If WhatsApp doesn't answer, that person is marked "unconfirmed" and never sent
  to again, since the message may have gone out.
- Per-person refusals are recorded and sending carries on. These include: not on WhatsApp
  (131026), they stopped marketing messages (131050, which also opts them out), Meta's per-person
  marketing limit (131049), and similar.
- "Slow down" answers (130429, 131056, and others) pause the job for a minute or more. The pause
  uses no attempt, and sending continues where it stopped.
- A refused token, a paused or deleted template, or a payment problem stops the job without
  retrying. The account is marked so the problem shows on the Accounts page.
- Large lists are sent in slices of a few minutes, so a deploy or restart doesn't lose track.

## Trying it without Meta

`scripts/fake-whatsapp.mjs` stands in for the Cloud API and nothing reaches Meta. It answers the
same calls, and some recipient numbers fail in set ways (see the script's header). It can also send
signed webhooks back to the worker:

```bash
WEBHOOK_URL=http://localhost:3100/webhooks/whatsapp APP_SECRET=abcdef0123456789abcdef0123456789 \
  HOST=0.0.0.0 node scripts/fake-whatsapp.mjs          # http://localhost:11900
WHATSAPP_API_BASE=http://host.docker.internal:11900 \
WHATSAPP_APP_SECRET=abcdef0123456789abcdef0123456789 \
WHATSAPP_WEBHOOK_VERIFY_TOKEN=smoke-verify-token-000000 \
  docker compose --profile app up -d
```

Connect with any token of 50+ letters, phone number ID `123456789012345` and any WABA ID. To go
back to the real API, run `docker compose --profile app up -d` again from a shell without those
variables.
