/**
 * Short links at publish time. The post is rendered once with a collector in place of the short
 * link function, to learn which links it carries (after UTM tagging). Each gets a code, stored per
 * job and link, so a retry sends the same codes. The real render then swaps them in.
 */
import { shortLinksOn, type ShortLinkSettings } from "@posthub/core";
import { ensureShortLinks } from "@posthub/db";
import type { AdapterAccount, PlatformAdapter, ValidateOptions } from "./adapter";

export type ShortLinker = {
  /** Original link → short link. */
  fn: (url: string) => string;
  /** Short link → original (for readers that must see the page itself, like LinkedIn's preview). */
  original: (url: string) => string;
};

export async function shortLinkerFor(args: {
  base: string | undefined;
  settings: Partial<ShortLinkSettings> | null | undefined;
  timezone: string | null | undefined;
  job: { id: string; workspaceId: string; postId: string };
  account: AdapterAccount;
  adapter: PlatformAdapter<unknown, unknown>;
  pkg: unknown;
  opts: ValidateOptions;
}): Promise<ShortLinker | null> {
  const { base, account } = args;
  if (!base || !shortLinksOn(args.settings, account.platform)) return null;
  const prefix = `${base}/l/`;
  const urls: string[] = [];
  const collect = (u: string) => {
    if (!u.startsWith(prefix)) urls.push(u);
    return u;
  };
  args.adapter.validate(args.pkg, { ...account, shortLink: collect }, args.opts);
  if (!urls.length) return null;
  const codes = await ensureShortLinks(
    { id: args.job.id, workspaceId: args.job.workspaceId, postId: args.job.postId, accountId: account.id, platform: account.platform, timezone: args.timezone || "UTC" },
    urls,
  );
  const back = new Map(Object.entries(codes).map(([url, code]) => [`${prefix}${code}`, url]));
  return {
    fn: (u) => (codes[u] ? `${prefix}${codes[u]}` : u),
    original: (u) => back.get(u) ?? u,
  };
}
