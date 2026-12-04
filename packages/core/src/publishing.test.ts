import { describe, expect, it } from "vitest";
import {
  PublishInput,
  TelegramConnectInput,
  backoffMs,
  checkPost,
  insidePostingWindow,
  localDayBounds,
  localParts,
  normalizeTelegramChat,
  postStatusFrom,
  renderPost,
  spreadOffsets,
  zonedTimeToUtc,
  parseSubtitles,
  sniffSubtitles,
  youtubeJobUnits,
  youtubeQuotaDay,
  youtubeQuotaResetsAt,
  type JobStatus,
} from "./index";

describe("YouTube quota day", () => {
  it("is the Pacific calendar day, reset at Pacific midnight (with DST)", () => {
    // 06:30 UTC on 12 July is 23:30 on the 11th in Los Angeles (PDT, UTC-7).
    expect(youtubeQuotaDay(new Date("2026-07-12T06:30:00Z"))).toBe("2026-07-11");
    expect(youtubeQuotaResetsAt(new Date("2026-07-12T06:30:00Z")).toISOString()).toBe("2026-07-12T07:00:00.000Z");
    // Winter: PST, UTC-8.
    expect(youtubeQuotaResetsAt(new Date("2026-01-15T12:00:00Z")).toISOString()).toBe("2026-01-16T08:00:00.000Z");
  });
  it("counts what one upload costs", () => {
    expect(youtubeJobUnits({ thumbnail: false, captions: 0, playlists: 0 })).toBe(10);
    expect(youtubeJobUnits({ thumbnail: true, captions: 2, playlists: 1 })).toBe(10 + 50 + 800 + 50);
  });
});

describe("caption files", () => {
  const srt = "1\n00:00:01,000 --> 00:00:04,000\nChai is back.\n\n2\n00:00:05,000 --> 00:01:02,500\nWith pakoras.\n";
  const vtt = "WEBVTT\n\n00:01.000 --> 00:04.000\nChai is back.\n\n01:02:03.000 --> 01:02:04.000\nLate one.\n";
  it("tells SRT and WebVTT apart from anything else", () => {
    expect(sniffSubtitles(srt)).toBe("srt");
    expect(sniffSubtitles("\ufeff" + srt)).toBe("srt");
    expect(sniffSubtitles(vtt)).toBe("vtt");
    expect(sniffSubtitles("hello world")).toBeNull();
    expect(sniffSubtitles("<html>")).toBeNull();
  });
  it("counts cues and the end time", () => {
    expect(parseSubtitles(srt)).toEqual({ format: "srt", cues: 2, endSec: 62.5, errors: [], warnings: [] });
    expect(parseSubtitles(vtt)).toMatchObject({ format: "vtt", cues: 2, endSec: 3724, errors: [] });
  });
  it("finds problems", () => {
    expect(parseSubtitles("1\n00:00:05,000 --> 00:00:04,000\nBackwards\n").errors[0]).toMatch(/ends before it starts/);
    expect(parseSubtitles("WEBVTT\n\nno cues").errors[0]).toMatch(/no timed captions/);
    expect(parseSubtitles(srt, "vtt").errors[0]).toMatch(/must start with the line WEBVTT/);
    expect(parseSubtitles("1\n00:00:05,000 --> 00:00:06,000\nB\n\n2\n00:00:01,000 --> 00:00:02,000\nA\n").warnings[0]).toMatch(/out of order/);
  });
});

describe("time zones", () => {
  it("converts Kolkata wall time (no DST)", () => {
    expect(zonedTimeToUtc("2026-07-12", "18:30", "Asia/Kolkata").toISOString()).toBe("2026-07-12T13:00:00.000Z");
    expect(zonedTimeToUtc("2026-01-01", "00:00", "Asia/Kolkata").toISOString()).toBe("2025-12-31T18:30:00.000Z");
  });
  it("handles DST on both sides", () => {
    expect(zonedTimeToUtc("2026-07-01", "09:00", "America/New_York").toISOString()).toBe("2026-07-01T13:00:00.000Z");
    expect(zonedTimeToUtc("2026-12-01", "09:00", "America/New_York").toISOString()).toBe("2026-12-01T14:00:00.000Z");
  });
  it("moves a time skipped by spring-forward to after the jump", () => {
    // 2026-03-08 02:30 doesn't exist in New York; 03:30 EDT is 07:30Z.
    expect(zonedTimeToUtc("2026-03-08", "02:30", "America/New_York").toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });
  it("takes the first of a repeated fall-back time", () => {
    // 2026-11-01 01:30 happens twice; the first is EDT (05:30Z).
    expect(zonedTimeToUtc("2026-11-01", "01:30", "America/New_York").toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });
  it("round-trips local parts", () => {
    const at = zonedTimeToUtc("2026-08-15", "07:05", "Europe/London");
    expect(localParts(at, "Europe/London")).toEqual({ date: "2026-08-15", time: "07:05", weekday: 6 });
  });
  it("finds the local day, including a 23-hour DST day", () => {
    const { start, end } = localDayBounds(new Date("2026-07-12T20:00:00Z"), "Asia/Kolkata");
    expect([start.toISOString(), end.toISOString()]).toEqual(["2026-07-12T18:30:00.000Z", "2026-07-13T18:30:00.000Z"]);
    const dst = localDayBounds(new Date("2026-03-08T12:00:00Z"), "America/New_York");
    expect(dst.end.getTime() - dst.start.getTime()).toBe(23 * 3_600_000);
  });
  it("checks posting windows in the account's zone", () => {
    const windows = [{ days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" }];
    expect(insidePostingWindow(zonedTimeToUtc("2026-07-13", "10:00", "Asia/Kolkata"), "Asia/Kolkata", windows)).toBe(true); // Monday
    expect(insidePostingWindow(zonedTimeToUtc("2026-07-13", "18:00", "Asia/Kolkata"), "Asia/Kolkata", windows)).toBe(false);
    expect(insidePostingWindow(zonedTimeToUtc("2026-07-12", "10:00", "Asia/Kolkata"), "Asia/Kolkata", windows)).toBe(false); // Sunday
    expect(insidePostingWindow(new Date(), "Asia/Kolkata", [])).toBe(true);
  });
});

describe("spread across accounts", () => {
  it("keeps the first account on time and the rest inside the range, 30 s apart", () => {
    let seed = 1;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const o = spreadOffsets(8, { min: 1, max: 10 }, rand);
    expect(o[0]).toBe(0);
    for (const x of o.slice(1)) expect(x).toBeGreaterThanOrEqual(60_000);
    const sorted = [...o].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]! - sorted[i - 1]!).toBeGreaterThanOrEqual(30_000);
  });
  it("still separates accounts when the range is zero", () => {
    const o = spreadOffsets(3, { min: 0, max: 0 }, () => 0.5);
    expect(new Set(o).size).toBe(3);
  });
});

describe("retry backoff", () => {
  it("grows 1 → 4 → 16 min and stops at an hour, with ±20% jitter", () => {
    expect(backoffMs(1, () => 0.5)).toBe(60_000);
    expect(backoffMs(2, () => 0.5)).toBe(240_000);
    expect(backoffMs(3, () => 0.5)).toBe(960_000);
    expect(backoffMs(9, () => 0.5)).toBe(3_600_000);
    expect(backoffMs(1, () => 0)).toBe(48_000);
    expect(backoffMs(1, () => 1)).toBe(72_000);
  });
});

describe("post status from job states", () => {
  const cases: Array<[JobStatus[], string]> = [
    [["awaiting_approval", "awaiting_approval"], "pending_approval"],
    [["scheduled", "scheduled"], "scheduled"],
    [["scheduled", "published"], "publishing"],
    [["retrying", "failed"], "publishing"],
    [["published", "published"], "published"],
    [["published", "canceled"], "published"],
    [["published", "failed"], "partially_published"],
    [["failed", "failed"], "failed"],
    [["published", "needs_verification"], "needs_verification"],
    [["canceled", "canceled"], "canceled"],
  ];
  it.each(cases)("%j → %s", (jobs, want) => expect(postStatusFrom(jobs)).toBe(want));
});

describe("publish inputs", () => {
  it("accepts a schedule and dedupes accounts", () => {
    const r = PublishInput.parse({
      draftId: "a".repeat(24),
      accountIds: ["b".repeat(24), "b".repeat(24)],
      when: { kind: "at", date: "2026-07-12", time: "18:30", timezone: "Asia/Kolkata" },
      requestId: crypto.randomUUID(),
    });
    expect(r.accountIds).toHaveLength(1);
    expect(r.spread).toBe(true);
  });
  it("rejects a bad time and a made-up zone", () => {
    const base = { draftId: "a".repeat(24), accountIds: ["b".repeat(24)], requestId: crypto.randomUUID() };
    expect(PublishInput.safeParse({ ...base, when: { kind: "at", date: "2026-07-12", time: "25:00", timezone: "Asia/Kolkata" } }).success).toBe(false);
    expect(PublishInput.safeParse({ ...base, when: { kind: "at", date: "2026-07-12", time: "10:00", timezone: "IST" } }).success).toBe(false);
  });
  it.each([
    ["@kulhadcafe", "@kulhadcafe"],
    ["kulhadcafe", "@kulhadcafe"],
    ["https://t.me/kulhadcafe", "@kulhadcafe"],
    ["t.me/s/kulhadcafe/", "@kulhadcafe"],
    ["-1001234567890", "-1001234567890"],
    ["https://t.me/+AbCdEf123", null],
    ["kul", null],
  ])("reads the chat %s", (raw, want) => expect(normalizeTelegramChat(raw)).toBe(want));
  it("checks bot token shape", () => {
    expect(TelegramConnectInput.safeParse({ botToken: "123456789:AAH" + "x".repeat(32), chat: "@kulhadcafe" }).success).toBe(true);
    expect(TelegramConnectInput.safeParse({ botToken: "not-a-token", chat: "@kulhadcafe" }).success).toBe(false);
  });
});

describe("account signature and hashtags in the rendered post", () => {
  const pkg = {
    core: { language: "en" },
    text: { title: "Monsoon menu", body: "**Chai** is back. #Monsoon" },
    taxonomy: { hashtags: ["GingerChai"] },
    media: [],
    platformOverrides: {},
    localizations: {},
  };
  const account = { signature: "— Kulhad Café, Pune", hashtags: ["#KulhadCafe", "monsoon"] };

  it("Telegram: escaped signature, then hashtags it doesn't already have", () => {
    const p = renderPost(pkg, "telegram", { account });
    expect(p.html).toBe("<b>Chai</b> is back. #Monsoon\n\n— Kulhad Café, Pune\n\n#KulhadCafe");
    expect(p.text).toContain("#KulhadCafe");
  });
  it("Telegram: a signature with markup characters is escaped, not interpreted", () => {
    expect(renderPost(pkg, "telegram", { account: { signature: "<b>&co</b>" } }).html).toContain("&lt;b&gt;&amp;co&lt;/b&gt;");
  });
  it("Instagram: signature in the caption, account hashtags joined to the post's", () => {
    const p = renderPost(pkg, "instagram", { account });
    expect(p.text).toBe("Chai is back. #Monsoon\n\n— Kulhad Café, Pune\n\n#GingerChai #KulhadCafe");
  });
  it("counts the additions against the limit", () => {
    const long = { ...pkg, text: { body: "x".repeat(4090) } };
    expect(checkPost(long, "telegram", { altPolicy: "block" }).findings.some((f) => f.code === "text_too_long")).toBe(false);
    expect(checkPost(long, "telegram", { altPolicy: "block", account: { signature: "— Kulhad Café" } }).findings.some((f) => f.code === "text_too_long")).toBe(true);
  });
  it("without an account nothing changes", () => {
    expect(renderPost(pkg, "telegram").html).toBe("<b>Chai</b> is back. #Monsoon");
  });
});
