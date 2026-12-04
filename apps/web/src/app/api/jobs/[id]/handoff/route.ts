import { markdownToHtml, renderPost } from "@posthub/core";
import { getHandoffJob } from "@posthub/db";
import { getEnv } from "@posthub/env";
import { publicMediaTarget, signedMediaUrl } from "@posthub/media";
import { MEDIUM_IMPORT_URL, MEDIUM_NEW_STORY_URL } from "@posthub/publishing";
import { route } from "@/server/route";

type Params = { id: string };

/**
 * What a person needs to post a hand-off job by hand (Medium without an API token): the story as
 * Markdown and as HTML (to paste as rich text), its title, subtitle and tags, and its images.
 * Images point at public links when this server has one (Medium copies them on paste), otherwise
 * at this app, for downloading and adding in Medium's editor.
 */
export const GET = route<undefined, Params>({ permission: "post:publish" }, async ({ ctx, params }) => {
  const h = await getHandoffJob(ctx.workspace.id, params.id);
  const pub = await publicMediaTarget();
  const appUrl = getEnv().APP_URL;
  const urlFor = (assetId: string, variant: string) => signedMediaUrl(assetId, variant, 6 * 3600, Date.now(), pub.reachable ? pub.base : appUrl).url;
  const post = renderPost(h.pkg, "medium", { language: h.language, mediumImageUrl: urlFor });
  const story = post.markup ?? "";
  const images = post.media
    .filter((m) => m.type === "image" && m.variant)
    .map((m, i) => ({ alt: m.decorative ? "" : m.altText, url: urlFor(m.assetId, m.variant!), download: signedMediaUrl(m.assetId, m.variant!, 6 * 3600, Date.now(), appUrl).url, fileName: `image-${i + 1}.jpg` }));
  const s = (h.pkg.platformOverrides as { medium?: Record<string, unknown> } | undefined)?.medium ?? {};
  return {
    platform: h.platform,
    account: h.account ? { displayName: h.account.displayName, handle: h.account.handle, profileUrl: (h.account.platformMeta.url as string | undefined) ?? null } : null,
    title: post.title,
    subtitle: post.subtitle,
    tags: post.tags.slice(0, 5),
    canonicalUrl: post.canonicalUrl,
    license: (s.license as string | undefined) ?? null,
    publishStatus: (s.publishStatus as string | undefined) ?? "draft",
    markdown: story,
    html: markdownToHtml(story),
    images,
    imagesArePublic: pub.reachable,
    newStoryUrl: MEDIUM_NEW_STORY_URL,
    importUrl: post.canonicalUrl ? MEDIUM_IMPORT_URL : null,
  };
});
