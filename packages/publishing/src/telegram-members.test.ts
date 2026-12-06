import { describe, expect, it } from "vitest";
import { PublishError } from "./adapter";
import { checkBotIsAdmin, classifyMembersError, httpFakeReader, memberFromTelegram, roleOf } from "./telegram/members";

const TOKEN = "123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** A fetch that answers the Bot API from a table: method → result (or a failing answer). */
function botApi(answers: Record<string, unknown>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const method = String(input).split("/").pop()!;
    const a = answers[method];
    if (a instanceof Response) return a;
    return new Response(JSON.stringify({ ok: true, result: a }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
const fail = (code: number, description: string) => new Response(JSON.stringify({ ok: false, error_code: code, description }), { status: code, headers: { "content-type": "application/json" } });

describe("reading what Telegram returns", () => {
  it("maps participant kinds to roles", () => {
    expect(roleOf("ChannelParticipantCreator")).toBe("creator");
    expect(roleOf("ChatParticipantCreator")).toBe("creator");
    expect(roleOf("ChannelParticipantAdmin")).toBe("admin");
    expect(roleOf("ChatParticipantAdmin")).toBe("admin");
    expect(roleOf("ChannelParticipantBanned")).toBe("restricted");
    expect(roleOf("ChannelParticipant")).toBe("member");
    expect(roleOf("ChannelParticipantSelf")).toBe("member");
    expect(roleOf(undefined)).toBe("member");
  });

  it("keeps only what Telegram gave: a phone only when shown, usernames from the new list too", () => {
    const m = memberFromTelegram({ id: { toString: () => "5000000001" }, firstName: "Asha", lastName: "Rao", usernames: [{ username: "old", active: false }, { username: "asha_r", active: true }], phone: "919820000001", premium: true, participant: { className: "ChannelParticipantAdmin", date: 1_700_000_000 } });
    expect(m).toEqual({ userId: "5000000001", firstName: "Asha", lastName: "Rao", username: "asha_r", phone: "+919820000001", isBot: false, isPremium: true, isDeleted: false, role: "admin", joinedAt: new Date(1_700_000_000_000) });
    const hidden = memberFromTelegram({ id: { toString: () => "7" }, deleted: true });
    expect(hidden).toMatchObject({ firstName: "", username: null, phone: null, isDeleted: true, role: "member", joinedAt: null });
  });
});

describe("Telegram's errors, in words", () => {
  it("a flood wait says how long and when to try again", () => {
    const e = classifyMembersError("FLOOD_WAIT_120");
    expect(e).toMatchObject({ code: "flood_wait", errorClass: "retryable", retryAfterMs: 120_000 });
    expect(e.message).toContain("2 minutes");
    expect(classifyMembersError("FLOOD_WAIT", 30).message).toContain("30 seconds");
  });
  it("not an admin, not in the group, a dead token, a bad app id", () => {
    expect(classifyMembersError("CHAT_ADMIN_REQUIRED")).toMatchObject({ code: "not_admin", errorClass: "permanent" });
    expect(classifyMembersError("CHANNEL_PRIVATE")).toMatchObject({ code: "not_in_group" });
    expect(classifyMembersError("ACCESS_TOKEN_INVALID")).toMatchObject({ code: "token_rejected" });
    expect(classifyMembersError("API_ID_INVALID").message).toContain("TELEGRAM_API_ID");
    expect(classifyMembersError("SOMETHING_NEW")).toMatchObject({ errorClass: "retryable" });
  });
});

describe("the bot must be an admin of the group", () => {
  it("passes for an admin or the owner", async () => {
    await expect(checkBotIsAdmin("https://api", TOKEN, "-1001", botApi({ getMe: { id: 1, username: "b" }, getChatMember: { status: "administrator" } }))).resolves.toBeUndefined();
    await expect(checkBotIsAdmin("https://api", TOKEN, "-1001", botApi({ getMe: { id: 1, username: "b" }, getChatMember: { status: "creator" } }))).resolves.toBeUndefined();
  });
  it("refuses a bot that is only a member, before Telegram is asked for anyone", async () => {
    const err = await checkBotIsAdmin("https://api", TOKEN, "-1001", botApi({ getMe: { id: 1, username: "kulhad_bot" }, getChatMember: { status: "member" } })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PublishError);
    expect(err).toMatchObject({ code: "not_admin" });
    expect((err as Error).message).toContain("@kulhad_bot isn’t an admin");
  });
  it("a bot that left or a group that's gone", async () => {
    await expect(checkBotIsAdmin("https://api", TOKEN, "-1001", botApi({ getMe: { id: 1 }, getChatMember: fail(400, "Bad Request: chat not found") }))).rejects.toMatchObject({ code: "not_in_group" });
    await expect(checkBotIsAdmin("https://api", TOKEN, "-1001", botApi({ getMe: fail(401, "Unauthorized") }))).rejects.toMatchObject({ code: "token_rejected" });
  });
});

describe("the test double's reader", () => {
  it("pages through the list and hands over every member once", async () => {
    const all = Array.from({ length: 450 }, (_, i) => ({ userId: String(i), firstName: `M${i}`, lastName: "", username: null, phone: null, isBot: false, isPremium: false, isDeleted: false, role: "member", joinedAt: null }));
    const asked: string[] = [];
    const f = (async (u: string) => {
      const q = new URL(u).searchParams;
      asked.push(q.get("offset")!);
      const o = Number(q.get("offset"));
      return new Response(JSON.stringify({ ok: true, total: 450, users: all.slice(o, o + Number(q.get("limit"))) }));
    }) as unknown as typeof fetch;
    const got: string[] = [];
    const r = await httpFakeReader("http://fake", f).read({ botToken: TOKEN, chatId: "-1001" }, async (rows) => void got.push(...rows.map((x) => x.userId)));
    expect(r).toMatchObject({ total: 450, read: 450 });
    expect(new Set(got).size).toBe(450);
    expect(asked).toEqual(["0", "200", "400", "450"]);
  });
  it("turns Telegram's error names into the same errors as MTProto", async () => {
    const f = (async () => new Response(JSON.stringify({ ok: false, error: "FLOOD_WAIT_120", seconds: 120 }), { status: 420 })) as unknown as typeof fetch;
    await expect(httpFakeReader("http://fake", f).read({ botToken: TOKEN, chatId: "-1001" }, async () => undefined)).rejects.toMatchObject({ code: "flood_wait", retryAfterMs: 120_000 });
  });
});
