import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger, scrub, scrubString, withLogContext } from "./index";

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  return { log: createLogger({ level: "debug" }, stream), lines };
}

const BOT_TOKEN = "1234567890:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ";

describe("scrub", () => {
  it("redacts secret-looking keys at any depth but keeps safe lookalikes", () => {
    const out = scrub({
      account: { accessToken: "abc", refreshToken: "def", tokenExpiresAt: "2026-01-01", encryptedTokens: "v1.k1..." },
      job: { idempotencyKey: "post:1:acc:2" },
      headers: { authorization: "Bearer x", cookie: "a=b" },
      password: "hunter2",
    }) as any;
    expect(out.account.accessToken).toBe("[redacted]");
    expect(out.account.refreshToken).toBe("[redacted]");
    expect(out.account.encryptedTokens).toBe("[redacted]");
    expect(out.account.tokenExpiresAt).toBe("2026-01-01");
    expect(out.job.idempotencyKey).toBe("post:1:acc:2");
    expect(out.headers.authorization).toBe("[redacted]");
    expect(out.headers.cookie).toBe("[redacted]");
    expect(out.password).toBe("[redacted]");
  });

  it("masks token-shaped substrings inside strings", () => {
    expect(scrubString(`POST https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`)).not.toContain(BOT_TOKEN);
    expect(scrubString("https://graph.facebook.com/v23.0/me?access_token=EAAB123&fields=id")).toBe(
      "https://graph.facebook.com/v23.0/me?access_token=[redacted]&fields=id",
    );
    expect(scrubString("Authorization: Bearer ya29.a0AfH6SMBxyz")).toBe("Authorization: Bearer [redacted]");
    expect(scrubString("key sk-ant-api03-abcdefghijklmnopqrstuv failed")).toBe("key [redacted] failed");
  });
});

describe("logger", () => {
  it("never writes secrets, including inside errors and format args", () => {
    const { log, lines } = capture();
    log.error({ err: new Error(`401 for bot${BOT_TOKEN}`), apiKey: "sk-live-123" }, "publish failed for %s", BOT_TOKEN);
    const out = lines.join("\n");
    expect(out).not.toContain(BOT_TOKEN);
    expect(out).not.toContain("sk-live-123");
    expect(out).toContain("publish failed");
  });

  it("adds the correlation id from context, including across awaits", async () => {
    const { log, lines } = capture();
    await withLogContext({ correlationId: "req-42", jobId: "j1" }, async () => {
      await new Promise((r) => setTimeout(r, 1));
      log.info("inside");
    });
    log.info("outside");
    const [inside, outside] = lines.map((l) => JSON.parse(l));
    expect(inside.correlationId).toBe("req-42");
    expect(inside.jobId).toBe("j1");
    expect(outside.correlationId).toBeUndefined();
  });
});
