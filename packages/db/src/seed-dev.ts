/**
 * Development seed: one user, one workspace, sample accounts on every platform in
 * different health states, and one account group. Tokens are fake and encrypted like
 * real ones. Every sample account is labelled "sample" and flagged in platformMeta.
 *
 *   pnpm seed:dev
 */
import { hashPassword } from "@posthub/crypto";
import type { AccountStatus, PlatformId } from "@posthub/core";
import { connectDb, disconnectDb } from "./connection";
import { createGroup, findUserForSignIn, createUserWithWorkspace, listWorkspacesForUser, setSignInCredentials, upsertConnectedAccount } from "./index";

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to seed sample data with NODE_ENV=production.");
  process.exit(1);
}

// Local development only (the guard above refuses production). Sign in with admin / admin,
// or with the email. Sign-up still requires 10+ character passwords.
const EMAIL = "dev@posthub.local";
const USERNAME = "admin";
const PASSWORD = "admin";
const day = 24 * 60 * 60 * 1000;

const SAMPLES: Array<{
  platform: PlatformId;
  displayName: string;
  externalId: string;
  handle: string | null;
  status: AccountStatus;
  statusReason?: string;
  expiresInDays: number | null;
  labels: string[];
}> = [
  { platform: "telegram", displayName: "Kulhad Café updates", externalId: "-1001234567001", handle: "@kulhadcafe", status: "active", expiresInDays: null, labels: ["Kulhad Café"] },
  { platform: "telegram", displayName: "Monsoon Botanicals", externalId: "-1001234567002", handle: "@monsoonbotanicals", status: "active", expiresInDays: null, labels: ["Monsoon Botanicals"] },
  { platform: "telegram", displayName: "Team test group", externalId: "-1001234567003", handle: null, status: "error", statusReason: "Bot was removed from the group. Add it back as an admin, then reconnect.", expiresInDays: null, labels: ["internal"] },
  { platform: "facebook", displayName: "Kulhad Café", externalId: "101234567890001", handle: null, status: "active", expiresInDays: null, labels: ["Kulhad Café"] },
  { platform: "facebook", displayName: "Monsoon Botanicals", externalId: "101234567890002", handle: null, status: "expiring", statusReason: "Page token expires in 5 days.", expiresInDays: 5, labels: ["Monsoon Botanicals"] },
  { platform: "instagram", displayName: "kulhad.cafe", externalId: "17841400000000001", handle: "@kulhad.cafe", status: "active", expiresInDays: 52, labels: ["Kulhad Café"] },
  { platform: "instagram", displayName: "monsoonbotanicals", externalId: "17841400000000002", handle: "@monsoonbotanicals", status: "expired", statusReason: "Access token expired. Reconnect to keep publishing.", expiresInDays: -5, labels: ["Monsoon Botanicals"] },
  { platform: "youtube", displayName: "Kulhad Kitchen", externalId: "UCxxxxxxxxxxxxxxxxxxxx01", handle: "@kulhadkitchen", status: "active", expiresInDays: null, labels: ["Kulhad Café", "video"] },
  { platform: "whatsapp", displayName: "Kulhad Café orders", externalId: "109876543210001", handle: "+91 98200 00001", status: "active", expiresInDays: null, labels: ["Kulhad Café"] },
  { platform: "medium", displayName: "Monsoon Botanicals journal", externalId: "1a2b3c4d5e6f", handle: "@monsoonbotanicals", status: "active", expiresInDays: null, labels: ["Monsoon Botanicals", "long-form"] },
];

async function main() {
  await connectDb();
  let user = await findUserForSignIn(EMAIL);
  if (!user) {
    await createUserWithWorkspace({ name: "Dev User", email: EMAIL, passwordHash: await hashPassword(PASSWORD) });
    user = await findUserForSignIn(EMAIL);
  }
  await setSignInCredentials(user!.id, USERNAME, await hashPassword(PASSWORD));
  const [workspace] = await listWorkspacesForUser(user!.id);
  if (!workspace) throw new Error("Seed user has no workspace");

  const ids: Record<string, string[]> = {};
  for (const s of SAMPLES) {
    const acc = await upsertConnectedAccount({
      workspaceId: workspace.id,
      actorId: user!.id,
      platform: s.platform,
      externalId: s.externalId,
      displayName: s.displayName,
      handle: s.handle,
      tokens: { sample: true, accessToken: `sample-not-a-real-token-${s.externalId}` },
      tokenExpiresAt: s.expiresInDays === null ? null : new Date(Date.now() + s.expiresInDays * day),
      status: s.status,
      statusReason: s.statusReason ?? null,
      labels: [...s.labels, "sample"],
      platformMeta: { sample: true },
    });
    for (const label of s.labels) (ids[label] ??= []).push(acc.id);
  }

  for (const brand of ["Kulhad Café", "Monsoon Botanicals"]) {
    try {
      await createGroup(workspace.id, user!.id, { name: `${brand}, all channels`, description: `Every ${brand} account`, accountIds: ids[brand] ?? [] });
    } catch (err) {
      if ((err as { code?: string }).code !== "conflict") throw err;
    }
  }

  console.log(`Seeded ${SAMPLES.length} sample accounts into "${workspace.name}".`);
  console.log(`Sign in with ${USERNAME} / ${PASSWORD} (or ${EMAIL})`);
  await disconnectDb();
}

main().catch(async (err) => {
  console.error(err);
  await disconnectDb();
  process.exit(1);
});
