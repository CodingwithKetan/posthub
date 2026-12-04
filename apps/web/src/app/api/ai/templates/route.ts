import { TEMPLATES, TEMPLATE_KEYS } from "@posthub/ai";
import { latestTemplates } from "@posthub/db";
import { route } from "@/server/route";

export const GET = route({ permission: "settings:ai" }, async ({ ctx }) => {
  const stored = await latestTemplates(ctx.workspace.id);
  return {
    templates: TEMPLATE_KEYS.map((key) => {
      const def = TEMPLATES[key];
      const s = stored[key];
      return {
        key,
        name: def.name,
        description: def.description,
        variables: def.variables,
        defaultBody: def.body,
        body: s?.body ?? def.body,
        version: s?.version ?? 0,
        versions: s?.versions ?? 0,
        updatedAt: s?.createdAt ?? null,
        isDefault: !s || s.body === def.body,
      };
    }),
  };
});
