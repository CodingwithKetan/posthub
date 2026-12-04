import { describe, expect, it } from "vitest";

// The quick tunnel's metrics address is set, so the public base is read from it.
process.env.APP_URL = "http://localhost:3000";
process.env.NEXTAUTH_URL ??= "http://localhost:3000";
process.env.NEXTAUTH_SECRET ??= "x".repeat(40);
process.env.MONGODB_URI ??= "mongodb://localhost:27017/test";
process.env.REDIS_URL ??= "redis://localhost:6379";
process.env.ENCRYPTION_KEYS ??= `k1:${Buffer.alloc(32, 7).toString("base64")}`;
process.env.ENCRYPTION_PRIMARY_KEY_ID ??= "k1";
process.env.MEDIA_TUNNEL_METRICS_URL = "http://tunnel:2000";
delete process.env.MEDIA_PUBLIC_BASE_URL;

const { isInternetReachable, publicMediaTarget, resolvePublicMediaBase, signedMediaUrl, verifyMediaSignature } = await import("./signing");

const tunnel = (answer: unknown) => {
  const seen: string[] = [];
  const f = (async (url: string | URL) => {
    seen.push(String(url));
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { f, seen };
};

describe("public media address", () => {
  it("only public https addresses count as reachable", () => {
    expect(isInternetReachable("https://quiet-river-1234.trycloudflare.com")).toBe(true);
    expect(isInternetReachable("https://media.kulhad.example")).toBe(true);
    for (const b of ["http://media.kulhad.example", "https://localhost:3000", "https://posthub.local", "https://web", "https://10.0.0.5", "https://192.168.1.4", "https://172.20.0.3", "https://[::1]", "not a url"]) {
      expect(isInternetReachable(b), b).toBe(false);
    }
  });

  it("reads the quick tunnel's hostname, caches it, and falls back to APP_URL when it's down", async () => {
    const t0 = 1_000_000;
    const up = tunnel({ hostname: "quiet-river-1234.trycloudflare.com" });
    expect(await resolvePublicMediaBase(up.f, t0)).toBe("https://quiet-river-1234.trycloudflare.com");
    expect(up.seen).toEqual(["http://tunnel:2000/quicktunnel"]);
    expect(await resolvePublicMediaBase(up.f, t0 + 30_000)).toBe("https://quiet-river-1234.trycloudflare.com");
    expect(up.seen).toHaveLength(1); // cached for a minute
    const down = tunnel(new Error("ECONNREFUSED"));
    expect(await resolvePublicMediaBase(down.f, t0 + 120_000)).toBe("http://localhost:3000");
    const odd = tunnel({ hostname: "evil.com/path?x=" });
    expect(await resolvePublicMediaBase(odd.f, t0 + 240_000)).toBe("http://localhost:3000");
  });

  it("the tunnel counts as reachable; localhost alone doesn't", async () => {
    // publicMediaTarget uses the real clock: the cached failure above is long expired.
    expect(await publicMediaTarget(tunnel({ hostname: "quiet-river-1234.trycloudflare.com" }).f)).toEqual({ base: "https://quiet-river-1234.trycloudflare.com", reachable: true });
  });

  it("signed links are bound to the asset, the variant and the expiry", () => {
    const id = "a".repeat(24);
    const { url } = signedMediaUrl(id, "instagram.image", 7200, Date.now(), "https://quiet-river-1234.trycloudflare.com");
    const u = new URL(url);
    expect(u.origin).toBe("https://quiet-river-1234.trycloudflare.com");
    const [e, s] = [u.searchParams.get("e"), u.searchParams.get("s")];
    expect(verifyMediaSignature(id, "instagram.image", e, s)).toBe(true);
    expect(verifyMediaSignature(id, "instagram.reel", e, s)).toBe(false);
    expect(verifyMediaSignature("b".repeat(24), "instagram.image", e, s)).toBe(false);
    expect(verifyMediaSignature(id, "instagram.image", e, s, Date.now() + 3 * 3600_000)).toBe(false);
  });
});
