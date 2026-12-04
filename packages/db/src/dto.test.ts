import { Types } from "mongoose";
import { describe, expect, it } from "vitest";
import { toAccountDTO } from "./dto";
import { Account } from "./models";

describe("account secrets never leave the data layer", () => {
  const doc = new Account({
    workspaceId: new Types.ObjectId(),
    createdBy: new Types.ObjectId(),
    platform: "telegram",
    displayName: "Kulhad Café updates",
    externalId: "-1001",
    encryptedTokens: "v1.k1.iv.tag.ciphertext",
    platformMeta: { sample: true },
  });

  it("strips encryptedTokens from toJSON and toObject", () => {
    expect(JSON.stringify(doc)).not.toContain("encryptedTokens");
    expect(doc.toObject()).not.toHaveProperty("encryptedTokens");
  });

  it("builds the DTO from an allowlist, so unknown fields never appear", () => {
    const raw = { ...doc.toObject({ transform: false }), createdAt: new Date(), someFutureSecret: "x" } as any;
    expect(raw.encryptedTokens).toBe("v1.k1.iv.tag.ciphertext"); // present on the raw doc…
    const dto = toAccountDTO(raw);
    expect(JSON.stringify(dto)).not.toContain("ciphertext"); // …but never in the DTO
    expect(dto).not.toHaveProperty("someFutureSecret");
    expect(dto).not.toHaveProperty("platformMeta");
    expect(dto.isSample).toBe(true);
    expect(dto.id).toBe(String(doc._id));
  });
});
