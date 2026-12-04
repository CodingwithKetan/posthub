export const PLATFORMS = ["telegram", "facebook", "instagram", "linkedin", "youtube", "whatsapp", "medium"] as const;
export type PlatformId = (typeof PLATFORMS)[number];

export type PlatformInfo = {
  id: PlatformId;
  name: string;
  /** What one connected account is on this platform, singular/plural. */
  accountNoun: [string, string];
  /** The one constraint people trip over, shown next to the platform in the UI. */
  constraint: string;
  /** Phase in which connecting becomes possible. */
  availableInPhase: number;
};

export const PLATFORM_INFO: Record<PlatformId, PlatformInfo> = {
  telegram: {
    id: "telegram",
    name: "Telegram",
    accountNoun: ["channel or group", "channels and groups"],
    constraint: "The bot must be an admin of the channel before it can post.",
    availableInPhase: 4,
  },
  facebook: {
    id: "facebook",
    name: "Facebook",
    accountNoun: ["Page", "Pages"],
    constraint: "Pages only. Personal profiles and Groups can’t be posted to through the API.",
    availableInPhase: 5,
  },
  instagram: {
    id: "instagram",
    name: "Instagram",
    accountNoun: ["professional account", "professional accounts"],
    constraint: "Needs a Business or Creator account linked to a Facebook Page.",
    availableInPhase: 5,
  },
  linkedin: {
    id: "linkedin",
    name: "LinkedIn",
    accountNoun: ["profile or Page", "profiles and Pages"],
    constraint: "Sign in again every 60 days to keep posting; one sign-in renews the profile and its Pages. Company Pages need LinkedIn to approve the app for its Community Management API.",
    availableInPhase: 9,
  },
  youtube: {
    id: "youtube",
    name: "YouTube",
    accountNoun: ["channel", "channels"],
    constraint: "Each upload uses the Google project’s daily quota (100 uploads, 10,000 units a day, shared by every channel).",
    availableInPhase: 6,
  },
  whatsapp: {
    id: "whatsapp",
    name: "WhatsApp",
    accountNoun: ["business number", "business numbers"],
    constraint: "Sends approved templates to opted-in contacts. Channels and Status have no official API.",
    availableInPhase: 7,
  },
  medium: {
    id: "medium",
    name: "Medium",
    accountNoun: ["profile", "profiles"],
    constraint: "Medium no longer issues API tokens. Without an existing token, export and paste instead.",
    availableInPhase: 7,
  },
};

export const platformName = (id: PlatformId) => PLATFORM_INFO[id].name;

/** The build phase this code is at: platforms from earlier phases can be connected and published to. */
export const CURRENT_PHASE = 9;
export const LIVE_PLATFORMS: readonly PlatformId[] = PLATFORMS.filter((p) => PLATFORM_INFO[p].availableInPhase <= CURRENT_PHASE);
