# Telegram: member lists of your own groups

An owner can open **Accounts → (a Telegram group) → Group members** to see who is in the group:
name, @username, Telegram ID, role (owner, admin, member, restricted) and join date. Search by
name, @username, ID or phone number, and filter by role.

It works only for groups your workspace has connected, and only while the group's PostHub bot is
an **admin** of it. There's no field to type in some other group's name: the list is always the
one for the connected group, read by that group's own bot. Channels have subscribers, not
members, so they have no list.

## What Telegram shows, and what it doesn't

The list is what Telegram shows a group admin, nothing more:

- **Names, @usernames, IDs, roles, join dates, bot and Premium marks, deleted accounts.**
- **Phone numbers only when the member's own privacy settings show them** (Settings → Privacy →
  Phone number). For most members there's no phone number, and nothing in PostHub can change
  that.
- **Very large supergroups:** Telegram may list fewer members than the group has. The page then
  says "N of M members (Telegram listed N)" so you can see the gap.

## Setting it up

The Bot API (what PostHub uses to post) can't list members. Telegram only lists them through its
client API, MTProto. PostHub uses it signed in as **the same bot**, through the open-source
[teleproto](https://www.npmjs.com/package/teleproto) library. That needs one Telegram "app id"
for the server:

1. Sign in at <https://my.telegram.org> with any phone number (yours is fine). One app per phone
   number; it isn't tied to the bots it's used with.
2. **API development tools** → fill in an app title (e.g. `PostHub`) and a short name → **Create
   application**.
3. Copy **App api_id** and **App api_hash** into `.env`:

   ```
   TELEGRAM_API_ID=1234567
   TELEGRAM_API_HASH=0123456789abcdef0123456789abcdef
   ```

4. Restart (`docker compose --profile app up -d`). The worker does the reading.

The api_hash is a secret: keep it in `.env` only. PostHub never logs it or shows it.

Then, for each group:

1. Make the group's PostHub bot an **admin** of the group (any admin right, or none, is enough).
2. Open the group in PostHub → **Group members** → **Read members**.

A group with 200 members takes a few seconds; a group of thousands takes a minute or two. You can
leave the page while it runs.

## How it works

- **Who can see it.** Workspace owners only (the `audience:read` permission). Editors, approvers
  and viewers see a notice instead. Another workspace gets a 404.
- **When it's read.** Only when an owner clicks **Read members** or **Read again**. It never
  refreshes by itself. One read per group at a time; at most 6 reads per person per 10 minutes.
- **Before reading,** PostHub checks through the Bot API that the bot is still an admin of the
  group. If not, it stops there and Telegram isn't asked for anyone.
- **Telegram's limits.** Short waits (up to a minute) are waited out. If Telegram asks for a
  longer wait, the read fails with the time it gave, and PostHub refuses a new read until then.
- **A failed read changes nothing.** Each read is stored on its own and replaces the list only when
  it finishes; a failed one is dropped and the previous list stays.
- **Storage.** The list is kept in MongoDB until the next read replaces it, or the group is
  disconnected, which deletes it. The bot's MTProto session (so it doesn't sign in again every
  time; Telegram limits bot sign-ins) is encrypted with the bot token, like every other secret.
- **Audit log.** Each read is recorded as `members.read` with who asked and how many members
  were read, never who they are.

## Errors

| PostHub says | Why | What to do |
| --- | --- | --- |
| Member lists aren't set up on this server | `TELEGRAM_API_ID` / `TELEGRAM_API_HASH` missing | Steps 1–4 above |
| @bot isn't an admin of this group | The bot is a plain member | Make it an admin, then **Read again** |
| The bot isn't in this group any more | Removed, or the group was deleted | Add the bot back and reconnect |
| Telegram asked to wait N minutes | Telegram's flood limit | Wait; the button works again after that |
| Telegram rejected this server's TELEGRAM_API_ID | Wrong id or hash | Check them at my.telegram.org |
| Telegram didn't accept the bot | Token changed in @BotFather | Reconnect the group |

## Trying it without Telegram

`scripts/fake-telegram.mjs` also answers member lists. Start it, then start the app with:

```
TELEGRAM_API_BASE=http://host.docker.internal:11600
TELEGRAM_MEMBERS_FAKE_BASE=http://host.docker.internal:11600
```

`TELEGRAM_MEMBERS_FAKE_BASE` is for the test double only: when it's set, the worker reads from it
instead of Telegram. Group names (connect `@group_…` as a supergroup, `@basicgroup_…` as a basic
group) choose what happens: `…big…` has 450 members, `…notadmin…` has the bot as a plain member,
`…flood…` gets a 2-minute wait on its first read. Any other group has 12 members.

The fake can't prove that teleproto talks to real Telegram. Do that once with a real group of
yours: set the real id and hash, unset `TELEGRAM_MEMBERS_FAKE_BASE`, and read a small group.
