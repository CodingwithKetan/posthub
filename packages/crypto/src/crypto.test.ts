import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DecryptionError, createKeyring, parseKeys } from "./keyring";
import { hashPassword, verifyPassword } from "./password";

const k = () => randomBytes(32).toString("base64");
const K1 = k();
const K2 = k();
const ring1 = createKeyring({ keys: `k1:${K1}`, primaryKeyId: "k1" });
const AAD = "account-tokens:65a1b2c3d4e5f6a7b8c9d0e1";

describe("keyring", () => {
  it("round-trips strings and JSON, including non-ASCII", () => {
    const secret = "1234567890:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ ✓ नमस्ते";
    expect(ring1.decrypt(ring1.encrypt(secret, AAD), AAD)).toBe(secret);
    const tokens = { accessToken: "EAAB...", refreshToken: null, expiresAt: 1767225600 };
    expect(ring1.decryptJson(ring1.encryptJson(tokens, AAD), AAD)).toEqual(tokens);
  });

  it("never reuses an IV and never contains the plaintext", () => {
    const a = ring1.encrypt("same", AAD);
    const b = ring1.encrypt("same", AAD);
    expect(a).not.toBe(b);
    expect(a.split(".")[2]).not.toBe(b.split(".")[2]);
    expect(a).not.toContain("same");
    expect(a.startsWith("v1.k1.")).toBe(true);
  });

  it("rejects a ciphertext moved to a different owner (AAD mismatch)", () => {
    const blob = ring1.encrypt("token", AAD);
    expect(() => ring1.decrypt(blob, "account-tokens:000000000000000000000000")).toThrow(DecryptionError);
  });

  it.each([2, 3, 4])("rejects tampering in part %i", (part) => {
    const parts = ring1.encrypt("token-value", AAD).split(".");
    const buf = Buffer.from(parts[part]!, "base64url");
    buf[0] = buf[0]! ^ 0x01;
    parts[part] = buf.toString("base64url");
    expect(() => ring1.decrypt(parts.join("."), AAD)).toThrow(DecryptionError);
  });

  it("rejects malformed values and unknown key ids without leaking input", () => {
    expect(() => ring1.decrypt("not-encrypted", AAD)).toThrow("Malformed");
    const other = createKeyring({ keys: `k9:${k()}`, primaryKeyId: "k9" }).encrypt("x", AAD);
    expect(() => ring1.decrypt(other, AAD)).toThrow('"k9" is not configured');
  });

  it("supports rotation: old values decrypt, new values use the new primary", () => {
    const old = ring1.encrypt("legacy", AAD);
    const ring2 = createKeyring({ keys: `k1:${K1},k2:${K2}`, primaryKeyId: "k2" });
    expect(ring2.decrypt(old, AAD)).toBe("legacy");
    expect(ring2.needsReencrypt(old)).toBe(true);
    const fresh = ring2.encrypt("legacy", AAD);
    expect(fresh.startsWith("v1.k2.")).toBe(true);
    expect(ring2.needsReencrypt(fresh)).toBe(false);
  });

  it("requires AAD", () => {
    expect(() => ring1.encrypt("x", "")).toThrow("AAD is required");
  });

  it("validates key configuration", () => {
    expect(() => parseKeys("k1:" + Buffer.alloc(16).toString("base64"))).toThrow("must be 32 bytes");
    expect(() => parseKeys(`K1:${K1}`)).toThrow("Invalid encryption key id");
    expect(() => parseKeys(`k1:${K1},k1:${K2}`)).toThrow("Duplicate");
    expect(() => createKeyring({ keys: `k1:${K1}`, primaryKeyId: "k2" })).toThrow("not in ENCRYPTION_KEYS");
  });
});

describe("password", () => {
  it("verifies the right password and rejects the wrong one", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(hash.startsWith("scrypt$32768$8$1$")).toBe(true);
    expect(await verifyPassword("correct horse battery staple", hash)).toBe(true);
    expect(await verifyPassword("correct horse battery stapl", hash)).toBe(false);
  });

  it("treats Unicode-equivalent passwords as equal (NFKC)", async () => {
    const hash = await hashPassword("café");
    expect(await verifyPassword("café", hash)).toBe(true);
  });

  it("rejects malformed or hostile stored hashes", async () => {
    expect(await verifyPassword("x", "plaintext")).toBe(false);
    expect(await verifyPassword("x", "scrypt$1073741824$8$1$AAAA$AAAA")).toBe(false);
  });
});
