import { describe, expect, it } from "vitest";
import { UTM_DEFAULTS, localParts, zonedTimeToUtc } from "@posthub/core";
import type { AccountDTO } from "@posthub/db";
import { planPublish, type PlanInput } from "./planner";

const acct = (id: string, over: Partial<AccountDTO> = {}): AccountDTO => ({
  id,
  platform: "telegram",
  displayName: `Channel ${id}`,
  externalId: `-100${id}`,
  handle: null,
  avatarUrl: null,
  labels: [],
  status: "active",
  statusReason: null,
  scopes: [],
  tokenExpiresAt: null,
  lastVerifiedAt: null,
  defaultLanguage: null,
  defaultTags: [],
  defaultHashtags: [],
  defaultSignature: "",
  timezone: null,
  postingWindows: [],
  dailyCap: null,
  isSample: false,
  linkedinKind: null,
  utm: null,
  createdAt: new Date().toISOString(),
  ...over,
});

const NOW = zonedTimeToUtc("2026-07-12", "10:00", "Asia/Kolkata"); // a Sunday

const input = (over: Partial<PlanInput> = {}): PlanInput => ({
  pkg: { core: { language: "en" }, text: { body: "Chai is back." }, media: [], platformOverrides: {}, localizations: {}, provenance: {} },
  draftPlatforms: ["telegram", "facebook"],
  draftIssueCount: 0,
  accountIds: ["1"],
  accounts: [acct("1")],
  when: { kind: "now" },
  spread: true,
  workspace: { timezone: "Asia/Kolkata", jitterMinutes: { min: 1, max: 10 }, altTextPolicy: "block" },
  assets: {},
  countJobs: async () => 0,
  now: NOW,
  rand: () => 0.5,
  ...over,
});

describe("planPublish", () => {
  it("one account, now: goes immediately", async () => {
    const p = await planPublish(input());
    expect(p.ok).toBe(true);
    expect(p.items).toHaveLength(1);
    expect(p.items[0]).toMatchObject({ runAt: NOW, offsetMs: 0, language: "en", errors: [], warnings: [] });
  });

  it("spreads several accounts; the first goes on time", async () => {
    const p = await planPublish(input({ accountIds: ["1", "2", "3"], accounts: [acct("1"), acct("2"), acct("3")] }));
    expect(p.items.map((i) => i.offsetMs > 0)).toEqual([false, true, true]);
    expect(p.items[1]!.notes[0]).toMatch(/after the first account/);
    const noSpread = await planPublish(input({ spread: false, accountIds: ["1", "2"], accounts: [acct("1"), acct("2")] }));
    expect(noSpread.items.map((i) => i.offsetMs)).toEqual([0, 0]);
  });

  it("blocks on unreviewed AI text, but not on reviewed or manual text", async () => {
    const prov = { "/text/body": { source: "ai", updatedAt: "x" }, "/text/title": { source: "ai", updatedAt: "x", reviewedAt: "y" }, "/text/subtitle": { source: "ai", updatedAt: "x" } };
    const p = await planPublish(input({ pkg: { ...input().pkg, text: { body: "Chai", title: "T", subtitle: "" }, provenance: prov } }));
    expect(p.ok).toBe(false);
    expect(p.blockers).toEqual(["1 AI-written field hasn’t been reviewed. Read each one and mark it as good, or edit it."]);
  });

  it("the workspace can turn the AI review step off", async () => {
    const prov = { "/text/body": { source: "ai", updatedAt: "x" } };
    const pkg = { ...input().pkg, provenance: prov };
    expect((await planPublish(input({ pkg }))).ok).toBe(false);
    const off = await planPublish(input({ pkg, workspace: { ...input().workspace, requireAiReview: false } }));
    expect(off.ok).toBe(true);
    expect(off.blockers).toEqual([]);
  });

  it("moving a post keeps each account's spread offset (fixedOffsets)", async () => {
    const three = { accountIds: ["1", "2", "3"], accounts: [acct("1"), acct("2"), acct("3")] };
    const when = { kind: "at" as const, date: "2026-07-13", time: "09:00", timezone: "Asia/Kolkata" };
    const p = await planPublish(input({ ...three, when, fixedOffsets: { "1": 0, "2": 240_000, "3": 420_000 }, rand: () => 0.99 }));
    expect(p.ok).toBe(true);
    const base = zonedTimeToUtc("2026-07-13", "09:00", "Asia/Kolkata").getTime();
    expect(p.items.map((i) => i.runAt.getTime() - base)).toEqual([0, 240_000, 420_000]);
    expect(p.items.map((i) => i.offsetMs)).toEqual([0, 240_000, 420_000]);
  });

  it("UTM: links to own domains are tagged for the account when checking", async () => {
    const pkg = { ...input().pkg, text: { body: "Menu: https://kulhadcafe.in/menu" } };
    const utm = { enabled: true, domains: ["kulhadcafe.in"], content: "account" as const, platforms: UTM_DEFAULTS.platforms };
    // Telegram's 4,096 limit counts the final text; a body right at the limit goes over once tagged.
    const long = { ...pkg, text: { body: `${"a".repeat(4096 - 32)} https://kulhadcafe.in/menu` } };
    expect((await planPublish(input({ pkg: long }))).ok).toBe(true);
    const tagged = await planPublish(input({ pkg: long, workspace: { ...input().workspace, utm } }));
    expect(tagged.items[0]!.errors.join(" ")).toMatch(/long|limit|characters/i);
  });

  it("blocks a time that has passed, and converts the zone", async () => {
    const past = await planPublish(input({ when: { kind: "at", date: "2026-07-12", time: "09:00", timezone: "Asia/Kolkata" } }));
    expect(past.blockers[0]).toMatch(/already passed/);
    const later = await planPublish(input({ when: { kind: "at", date: "2026-07-12", time: "18:30", timezone: "Asia/Kolkata" } }));
    expect(later.ok).toBe(true);
    expect(later.items[0]!.runAt.toISOString()).toBe("2026-07-12T13:00:00.000Z");
  });

  it("per account: the platform's own checks, sample and broken accounts are errors", async () => {
    const p = await planPublish(
      input({
        accountIds: ["wa", "s", "x", "ok"],
        draftPlatforms: ["telegram", "whatsapp"],
        accounts: [acct("wa", { platform: "whatsapp" }), acct("s", { isSample: true }), acct("x", { status: "error", statusReason: "Bot was removed." }), acct("ok")],
      }),
    );
    expect(p.ok).toBe(false);
    expect(p.items.map((i) => i.errors[0] ?? "")).toEqual([
      expect.stringMatching(/at least one contact list/),
      expect.stringMatching(/sample account/),
      "Reconnect this account first. Bot was removed.",
      "",
    ]);
  });

  it("WhatsApp: who it reaches; Medium without a token waits for a person", async () => {
    const wa = { listIds: ["bbbbbbbbbbbbbbbbbbbbbbbb"], template: { name: "news", language: "en", variables: [] } };
    const def = { id: "1", name: "news", language: "en", status: "APPROVED", category: "UTILITY", parameterFormat: "positional", header: null, body: "New on the blog", footer: "", buttons: [], unsupported: [] };
    const pkg = { ...input().pkg, media: [], platformOverrides: { whatsapp: wa } };
    const base = { pkg, draftPlatforms: ["whatsapp" as const, "medium" as const], accountIds: ["wa", "md"], accounts: [acct("wa", { platform: "whatsapp" }), acct("md", { platform: "medium" })], accountMeta: { wa: { templates: [def] }, md: { mode: "handoff" } } };
    const p = await planPublish(input({ ...base, whatsappAudience: { reachable: 12, total: 15, optedOut: 3, missing: 0 } }));
    expect(p.items[0]!.errors).toEqual([]);
    expect(p.items[0]!.notes).toContain("Goes to 12 opted-in contacts; 3 who opted out are skipped.");
    expect(p.items[1]!.notes.join(" ")).toMatch(/waits for you to paste it into Medium/);
    const empty = await planPublish(input({ ...base, whatsappAudience: { reachable: 0, total: 2, optedOut: 2, missing: 1 } }));
    expect(empty.items[0]!.errors).toEqual(["One of the chosen contact lists was deleted. Pick the lists again.", "Nobody to send to: everyone on the chosen lists has opted out."]);
    const noTemplate = await planPublish(input({ ...base, accountMeta: { wa: { templates: [] } } }));
    expect(noTemplate.items[0]!.errors.join(" ")).toMatch(/has no template “news”/);
  });

  it("Meta platforms need the app set up, and Instagram needs a public media address", async () => {
    const pkg = { ...input().pkg, media: [] };
    const accounts = [acct("fb", { platform: "facebook" }), acct("ig", { platform: "instagram" })];
    const base = { pkg, draftPlatforms: ["facebook" as const, "instagram" as const], accountIds: ["fb", "ig"], accounts };
    const off = await planPublish(input({ ...base, unconfigured: ["facebook", "instagram"], publicMedia: false }));
    expect(off.items[0]!.errors).toContain("This server isn’t set up for this platform yet (its app id and secret are missing).");
    expect(off.items[1]!.errors.join(" ")).toMatch(/public https address/);
    const on = await planPublish(input({ ...base, unconfigured: [], publicMedia: true }));
    expect(on.items[0]!.errors).toEqual([]);
    expect(on.items[1]!.errors.join(" ")).not.toMatch(/public https address|isn’t set up/);
  });

  it("YouTube: a scheduled public video is uploaded 2 h early with publishAt; quota is checked", async () => {
    const yt = (privacyStatus: string) => ({ ...input().pkg, platformOverrides: { youtube: { privacyStatus } } });
    const base = { draftPlatforms: ["youtube" as const], accountIds: ["yt"], accounts: [acct("yt", { platform: "youtube" })], when: { kind: "at" as const, date: "2026-07-12", time: "18:30", timezone: "Asia/Kolkata" } };
    const pub = await planPublish(input({ ...base, pkg: yt("public") }));
    expect(pub.items[0]!.publishAt?.toISOString()).toBe("2026-07-12T13:00:00.000Z");
    expect(pub.items[0]!.runAt.toISOString()).toBe("2026-07-12T11:00:00.000Z");
    expect(pub.items[0]!.notes.join(" ")).toMatch(/YouTube makes it public/);
    // Less than 2 h away: uploaded now.
    const soon = await planPublish(input({ ...base, pkg: yt("public"), when: { kind: "at", date: "2026-07-12", time: "11:00", timezone: "Asia/Kolkata" } }));
    expect(soon.items[0]!.runAt).toEqual(NOW);
    expect(soon.items[0]!.publishAt?.toISOString()).toBe("2026-07-12T05:30:00.000Z");
    // Unlisted / private go out at the time; "now" has no publishAt.
    const unl = await planPublish(input({ ...base, pkg: yt("unlisted") }));
    expect(unl.items[0]).toMatchObject({ publishAt: null, runAt: new Date("2026-07-12T13:00:00.000Z") });
    const now = await planPublish(input({ ...base, pkg: yt("public"), when: { kind: "now" } }));
    expect(now.items[0]!.publishAt).toBeNull();
    // Not set up, and today's quota spent.
    const off = await planPublish(input({ ...base, when: { kind: "now" }, unconfigured: ["youtube"] }));
    expect(off.items[0]!.errors).toContain("This server isn’t set up for this platform yet (its app id and secret are missing).");
    const full = await planPublish(input({ ...base, when: { kind: "now" }, youtubeQuota: { units: 9_995, uploads: 3, dailyUnits: 10_000, dailyUploads: 100 } }));
    expect(full.items[0]!.warnings.join(" ")).toMatch(/quota for today is used up .*midnight Pacific/);
    const fine = await planPublish(input({ ...base, when: { kind: "now" }, youtubeQuota: { units: 100, uploads: 3, dailyUnits: 10_000, dailyUploads: 100 } }));
    expect(fine.items[0]!.warnings.join(" ")).not.toMatch(/quota/);
  });

  it("reports accounts from another workspace", async () => {
    const p = await planPublish(input({ accountIds: ["1", "elsewhere"] }));
    expect(p.blockers).toContain("One account isn’t in this workspace any more.");
  });

  it("posts in the account's language when the post has it", async () => {
    const pkg = { ...input().pkg, localizations: { hi: { text: { body: "चाय वापस आ गई है।" } } } };
    const p = await planPublish(input({ pkg, accountIds: ["hi", "ta"], accounts: [acct("hi", { defaultLanguage: "hi" }), acct("ta", { defaultLanguage: "ta" })] }));
    expect(p.items.map((i) => i.language)).toEqual(["hi", "en"]);
    expect(p.items[1]!.warnings[0]).toMatch(/no ta version/);
  });

  it("checks platform limits per account (the signature counts)", async () => {
    const pkg = { ...input().pkg, text: { body: "x".repeat(4090) } };
    const p = await planPublish(input({ pkg, accounts: [acct("1", { defaultSignature: "— Kulhad Café" })] }));
    expect(p.items[0]!.errors[0]).toMatch(/4,10\d\/4,096/);
  });

  it("holds a post to the next day when the account's daily limit is full", async () => {
    const counts: Record<string, number> = { "2026-07-12": 3 };
    const countJobs = async (_id: string, start: Date) => counts[localParts(start, "Asia/Kolkata").date] ?? 0;
    const p = await planPublish(input({ accounts: [acct("1", { dailyCap: 3 })], countJobs }));
    expect(localParts(p.items[0]!.runAt, "Asia/Kolkata")).toMatchObject({ date: "2026-07-13", time: "10:00" });
    expect(p.items[0]!.notes[0]).toMatch(/Daily limit of 3 reached on 2026-07-12/);
    // With posting windows, it goes at the next window's start (Monday 09:00).
    const windows = [{ days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" }];
    const w = await planPublish(input({ accounts: [acct("1", { dailyCap: 3, postingWindows: windows })], countJobs }));
    expect(localParts(w.items[0]!.runAt, "Asia/Kolkata")).toMatchObject({ date: "2026-07-13", time: "09:00" });
    expect(w.items[0]!.warnings).toEqual([]);
  });

  it("warns outside posting hours", async () => {
    const windows = [{ days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" }];
    const p = await planPublish(input({ accounts: [acct("1", { postingWindows: windows })] })); // Sunday
    expect(p.items[0]!.warnings[0]).toMatch(/Outside this account’s posting hours \(Mon, Tue, Wed, Thu, Fri 09:00–18:00, Asia\/Kolkata\)/);
  });
});
