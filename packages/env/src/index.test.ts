import { describe, expect, it } from "vitest";
import { parseEnv } from "./index";

const valid = {
  APP_URL: "http://localhost:3000",
  MONGODB_URI: "mongodb://localhost:27017/posthub?directConnection=true",
  REDIS_URL: "redis://localhost:6379",
  NEXTAUTH_URL: "http://localhost:3000",
  NEXTAUTH_SECRET: "x".repeat(32),
  ENCRYPTION_KEYS: "k1:AAAA",
  ENCRYPTION_PRIMARY_KEY_ID: "k1",
};

describe("parseEnv", () => {
  it("treats empty values as not set, and checks the Meta app settings", () => {
    const env = parseEnv({ ...valid, META_APP_ID: "", META_APP_SECRET: "", MEDIA_PUBLIC_BASE_URL: "" });
    expect(env.META_APP_ID).toBeUndefined();
    expect(env.MEDIA_PUBLIC_BASE_URL).toBeUndefined();
    expect(env.META_GRAPH_VERSION).toBe("v25.0");
    expect(env.PUBLIC_MEDIA_PORT).toBe(0);
    expect(() => parseEnv({ ...valid, META_APP_ID: "my-app" })).toThrow("META_APP_ID");
    expect(() => parseEnv({ ...valid, META_APP_SECRET: "nothex" })).toThrow("META_APP_SECRET");
    expect(parseEnv({ ...valid, META_APP_ID: "1234567890", META_APP_SECRET: "0123456789abcdef0123456789abcdef" }).META_APP_ID).toBe("1234567890");
  });

  it("applies defaults", () => {
    const env = parseEnv(valid);
    expect(env.APP_TIMEZONE).toBe("Asia/Kolkata");
    expect(env.ALLOW_SIGNUP).toBe(true);
    expect(env.LOG_LEVEL).toBe("info");
  });

  it("lists every problem at once, never the values", () => {
    const secret = "short-secret-value";
    let message = "";
    try {
      parseEnv({ ...valid, MONGODB_URI: "postgres://x", NEXTAUTH_SECRET: secret, ENCRYPTION_KEYS: undefined });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain("MONGODB_URI");
    expect(message).toContain("NEXTAUTH_SECRET");
    expect(message).toContain("ENCRYPTION_KEYS");
    expect(message).not.toContain(secret);
  });

  it("parses boolean flags", () => {
    expect(parseEnv({ ...valid, ALLOW_SIGNUP: "false" }).ALLOW_SIGNUP).toBe(false);
  });
});
