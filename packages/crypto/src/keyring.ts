import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM envelope for secrets at rest (platform tokens, AI keys).
 *
 * Format: "v1.<keyId>.<iv>.<tag>.<ciphertext>" (base64url parts)
 *  - keyId lets us rotate: add k2, make it primary, re-encrypt, then drop k1.
 *  - Every call takes an AAD ("additional authenticated data") string that binds the
 *    ciphertext to its owner, e.g. "account-tokens:<accountId>". Copying one account's
 *    ciphertext onto another account makes decryption fail instead of silently working.
 *  - 12-byte random IV per encryption; 16-byte auth tag.
 */

const VERSION = "v1";
const IV_BYTES = 12;
const KEY_BYTES = 32;

export class DecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecryptionError";
  }
}

export type Keyring = {
  primaryKeyId: string;
  encrypt(plaintext: string, aad: string): string;
  decrypt(blob: string, aad: string): string;
  encryptJson(value: unknown, aad: string): string;
  decryptJson<T = unknown>(blob: string, aad: string): T;
  /** True when the blob was sealed with a key other than the current primary. */
  needsReencrypt(blob: string): boolean;
};

export function parseKeys(spec: string): Map<string, Buffer> {
  const keys = new Map<string, Buffer>();
  for (const entry of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const sep = entry.indexOf(":");
    if (sep < 1) throw new Error("ENCRYPTION_KEYS entries must look like <id>:<base64 key>");
    const id = entry.slice(0, sep);
    if (!/^[a-z0-9]{1,16}$/.test(id)) throw new Error(`Invalid encryption key id "${id}" (a-z, 0-9, max 16)`);
    const key = Buffer.from(entry.slice(sep + 1), "base64");
    if (key.length !== KEY_BYTES) throw new Error(`Encryption key "${id}" must be ${KEY_BYTES} bytes, got ${key.length}`);
    if (keys.has(id)) throw new Error(`Duplicate encryption key id "${id}"`);
    keys.set(id, key);
  }
  if (keys.size === 0) throw new Error("ENCRYPTION_KEYS is empty");
  return keys;
}

export function createKeyring(opts: { keys: string; primaryKeyId: string }): Keyring {
  const keys = parseKeys(opts.keys);
  const primary = keys.get(opts.primaryKeyId);
  if (!primary) throw new Error(`Primary encryption key "${opts.primaryKeyId}" is not in ENCRYPTION_KEYS`);

  const assertAad = (aad: string) => {
    if (!aad) throw new Error("AAD is required: bind the secret to its owner record");
  };

  function encrypt(plaintext: string, aad: string): string {
    assertAad(aad);
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", primary!, iv);
    cipher.setAAD(Buffer.from(aad, "utf8"));
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, opts.primaryKeyId, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
  }

  function split(blob: string) {
    const parts = blob.split(".");
    if (parts.length !== 5 || parts[0] !== VERSION) throw new DecryptionError("Malformed encrypted value");
    const [, keyId, iv, tag, ct] = parts as [string, string, string, string, string];
    return { keyId, iv: Buffer.from(iv, "base64url"), tag: Buffer.from(tag, "base64url"), ct: Buffer.from(ct, "base64url") };
  }

  function decrypt(blob: string, aad: string): string {
    assertAad(aad);
    const { keyId, iv, tag, ct } = split(blob);
    const key = keys.get(keyId);
    if (!key) throw new DecryptionError(`Encryption key "${keyId}" is not configured`);
    if (iv.length !== IV_BYTES || tag.length !== 16) throw new DecryptionError("Malformed encrypted value");
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(Buffer.from(aad, "utf8"));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
    } catch {
      // Never include the blob or the key in the message.
      throw new DecryptionError("Decryption failed: wrong key, wrong owner, or tampered value");
    }
  }

  return {
    primaryKeyId: opts.primaryKeyId,
    encrypt,
    decrypt,
    encryptJson: (value, aad) => encrypt(JSON.stringify(value), aad),
    decryptJson: <T>(blob: string, aad: string) => JSON.parse(decrypt(blob, aad)) as T,
    needsReencrypt: (blob) => split(blob).keyId !== opts.primaryKeyId,
  };
}

let shared: Keyring | undefined;

/** Process-wide keyring from ENCRYPTION_KEYS / ENCRYPTION_PRIMARY_KEY_ID. */
export function getKeyring(): Keyring {
  shared ??= createKeyring({
    keys: process.env.ENCRYPTION_KEYS ?? "",
    primaryKeyId: process.env.ENCRYPTION_PRIMARY_KEY_ID ?? "",
  });
  return shared;
}
