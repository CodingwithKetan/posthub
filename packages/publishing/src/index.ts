export * from "./adapter";
export * from "./registry";
export * from "./queue";
export * from "./planner";
export * from "./processor";
export * from "./throttle";
export * from "./health";
export * from "./assets";
export { connectTelegram, telegramAdapter, telegramMessageUrl, CONNECT_TEST_MESSAGE, type TelegramPayload } from "./telegram/adapter";
export { checkBotIsAdmin, classifyMembersError, httpFakeReader, memberFromTelegram, mtprotoReader, roleOf, type MembersReader, type ReadMember } from "./telegram/members";
export { MEMBERS_QUEUE, enqueueMembersRead, getMembersQueue, membersConfigured, membersReaderFromEnv, runMembersRead, type MembersDeps, type MembersQueueJob } from "./telegram/members-job";
export { classifyTelegramFailure, TELEGRAM_DEFAULT_BASE } from "./telegram/api";

export { facebookAdapter, facebookPostUrl, type FacebookPayload, type FacebookTokens } from "./facebook/adapter";
export { instagramAdapter, type InstagramPayload, type InstagramTokens } from "./instagram/adapter";
export { classifyGraphFailure, graphCall } from "./meta/graph";
export { META_SCOPES, debugMetaToken, exchangeMetaCode, listMetaTargets, metaAuthUrl, type MetaTarget } from "./meta/oauth";
export * from "./media-ready";
export { youtubeAdapter, youtubeVideoUrl, type YouTubePayload } from "./youtube/adapter";
export { classifyYouTubeFailure } from "./youtube/api";
export { YOUTUBE_SCOPES, SCOPE_MANAGE, exchangeGoogleCode, fetchMyChannel, googleAuthUrl, refreshGoogleToken, type YouTubeChannel, type YouTubeTokens } from "./youtube/oauth";

export { whatsappAdapter, connectWhatsApp, syncWhatsAppTemplates, templateFor, templatesOf, components as whatsappComponents, SEND_SLICE_MS, type WhatsAppPayload, type WhatsAppTokens } from "./whatsapp/adapter";
export { classifyWhatsAppFailure, parseTemplate, fetchTemplates, WHATSAPP_DEFAULT_BASE, type GraphTemplate } from "./whatsapp/api";
export { handleWhatsAppWebhook, verifyChallenge, verifySignature, STOP_WORDS, type WebhookDeps, type WebhookSummary } from "./whatsapp/webhook";
export { linkedinAdapter, linkedinAuthor, accessEnds as linkedinAccessEnds, type LinkedInPayload } from "./linkedin/adapter";
export { classifyLinkedInFailure } from "./linkedin/api";
export {
  LINKEDIN_MEMBER_SCOPES,
  LINKEDIN_PAGE_SCOPES,
  exchangeLinkedInCode,
  fetchLinkedInMember,
  linkedinAuthUrl,
  linkedinScopes,
  listLinkedInTargets,
  refreshLinkedInToken,
  type LinkedInMember,
  type LinkedInTarget,
  type LinkedInTokens,
} from "./linkedin/oauth";
export { mediumAdapter, connectMedium, mediumMode, classifyMediumFailure, MEDIUM_NEW_STORY_URL, MEDIUM_IMPORT_URL, MEDIUM_API_TAGS, type MediumPayload, type MediumTokens } from "./medium/adapter";

import { youtubeQuotaDay } from "@posthub/core";
import * as db from "@posthub/db";
import { getQuota, spendQuota } from "@posthub/db";
import { getEnv } from "@posthub/env";
import type { AdapterContext, GoogleConfig, LinkedInConfig, MetaConfig, QuotaMeter, WhatsAppConfig, WhatsAppStore } from "./adapter";
import { fetchPagePreview, fetchPublicImage } from "./net/safe-fetch";

/** Meta settings from the environment. */
export function metaConfigFromEnv(): MetaConfig {
  const env = getEnv();
  return {
    graphBase: env.META_GRAPH_BASE,
    videoBase: env.META_GRAPH_VIDEO_BASE,
    oauthBase: env.META_OAUTH_BASE,
    version: env.META_GRAPH_VERSION,
    appId: env.META_APP_ID,
    appSecret: env.META_APP_SECRET,
  };
}

/** Google settings from the environment. clientId/secret are absent until YouTube is set up. */
export function googleConfigFromEnv(): GoogleConfig {
  const env = getEnv();
  return {
    authBase: env.GOOGLE_AUTH_BASE,
    tokenBase: env.GOOGLE_TOKEN_BASE,
    apiBase: env.YOUTUBE_API_BASE,
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    dailyUnits: env.YOUTUBE_DAILY_UNITS,
    dailyUploads: env.YOUTUBE_DAILY_UPLOADS,
  };
}

export const youtubeConfigured = () => {
  const g = googleConfigFromEnv();
  return !!(g.clientId && g.clientSecret);
};

/** The YouTube project quota, kept per Pacific day in Mongo (one Google project per server). */
export const youtubeQuotaMeter: QuotaMeter = {
  today: () => getQuota("youtube", youtubeQuotaDay(new Date())),
  spend: (units, uploads = 0) => spendQuota("youtube", youtubeQuotaDay(new Date()), units, uploads),
};

/** LinkedIn settings from the environment. clientId/secret are absent until LinkedIn is set up. */
export function linkedinConfigFromEnv(): LinkedInConfig {
  const env = getEnv();
  return {
    authBase: env.LINKEDIN_AUTH_BASE,
    tokenBase: env.LINKEDIN_TOKEN_BASE,
    apiBase: env.LINKEDIN_API_BASE,
    version: env.LINKEDIN_VERSION,
    clientId: env.LINKEDIN_CLIENT_ID,
    clientSecret: env.LINKEDIN_CLIENT_SECRET,
    pages: env.LINKEDIN_PAGES,
  };
}

export const linkedinConfigured = () => {
  const c = linkedinConfigFromEnv();
  return !!(c.clientId && c.clientSecret);
};

export function whatsappConfigFromEnv(): WhatsAppConfig {
  const env = getEnv();
  return { apiBase: env.WHATSAPP_API_BASE, version: env.WHATSAPP_GRAPH_VERSION ?? env.META_GRAPH_VERSION };
}

/** WhatsApp's per-recipient records and contacts, in Mongo. */
export const whatsappStore: WhatsAppStore = {
  recipients: (ws, listIds, after, limit) => db.reachableContacts(ws, listIds, after, limit),
  claim: (m) => db.claimWhatsAppMessage(m),
  settle: (jobId, contactId, r) => db.settleWhatsAppMessage(jobId, contactId, r),
  release: (jobId, contactId) => db.releaseWhatsAppMessage(jobId, contactId),
  interrupted: (jobId) => db.markInterruptedWhatsAppMessages(jobId),
  stats: async (jobId) => (await db.whatsappJobStats([jobId]))[jobId] ?? { total: 0, sending: 0, accepted: 0, sent: 0, delivered: 0, read: 0, failed: 0, unconfirmed: 0 },
  optOut: async (contactId) => {
    await db.optOutContact(contactId, "marketing_stopped");
  },
};

/** The webhook's view of the database. */
export const whatsappWebhookDeps = {
  workspacesFor: async (phoneNumberId: string) => (await db.findAccountsByExternalId("whatsapp", phoneNumberId)).map((a) => a.workspaceId),
  applyStatus: db.applyWhatsAppStatus,
  optOutContact: (contactId: string) => db.optOutContact(contactId, "marketing_stopped"),
  optOutByPhone: db.optOutByPhone,
  resumeByPhone: db.resumeByPhone,
};

/**
 * The real context: global fetch, the configured APIs, a media reader, and (for platforms that
 * download media themselves) signed public links when an internet-reachable base exists.
 */
export function adapterContext(deps: {
  readMedia: AdapterContext["readMedia"];
  openMedia?: AdapterContext["openMedia"];
  publicMediaUrl?: AdapterContext["publicMediaUrl"];
}): AdapterContext {
  return {
    fetch: globalThis.fetch,
    apiBase: getEnv().TELEGRAM_API_BASE,
    meta: metaConfigFromEnv(),
    google: googleConfigFromEnv(),
    quota: youtubeQuotaMeter,
    whatsapp: { config: whatsappConfigFromEnv(), store: whatsappStore },
    medium: { apiBase: getEnv().MEDIUM_API_BASE },
    linkedin: linkedinConfigFromEnv(),
    linkPreview: fetchPagePreview,
    fetchImage: (url) => fetchPublicImage(url),
    shortLinkBase: (getEnv().SHORT_LINK_BASE_URL ?? getEnv().APP_URL).replace(/\/+$/, ""),
    ...deps,
  };
}export { SafeFetchError, checkPublicUrl, fetchPagePreview, fetchPublicImage, isPublicAddress, parseHead, type LinkPreview } from "./net/safe-fetch";

export { backfillStats, readDueStats, readFollowers, readStatsGroup, telegramPostsReaderFromEnv, RECONNECT_NOTE, type StatsDeps, type StatRead, type StatsReader, type StatsAccount, type TelegramPostsReader } from "./stats";
export { facebookStats, instagramStats } from "./meta/stats";
export { youtubeStats } from "./youtube/stats";
export { linkedinStats } from "./linkedin/stats";
export { telegramStats, httpFakePostsReader } from "./telegram/stats";
