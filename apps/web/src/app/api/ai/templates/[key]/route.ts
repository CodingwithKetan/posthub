import { PromptTemplateInput, invalid, notFound } from "@posthub/core";
import { isTemplateKey, unknownVariables } from "@posthub/ai";
import { addTemplateVersion, templateHistory } from "@posthub/db";
import { route } from "@/server/route";

type Params = { key: string };

const keyOf = (k: string) => {
  if (!isTemplateKey(k)) throw notFound("Template");
  return k;
};

export const GET = route<undefined, Params>({ permission: "settings:ai" }, async ({ ctx, params }) => ({
  history: await templateHistory(ctx.workspace.id, keyOf(params.key)),
}));

export const PUT = route<typeof PromptTemplateInput, Params>({ permission: "settings:ai", body: PromptTemplateInput }, async ({ ctx, params, body }) => {
  const key = keyOf(params.key);
  const unknown = unknownVariables(key, body.body);
  if (unknown.length) throw invalid("The template uses variables that don't exist", { body: `Unknown: ${unknown.map((v) => `{{${v}}}`).join(", ")}` });
  return { version: await addTemplateVersion(ctx.workspace.id, ctx.user.id, key, body.body, body.note) };
});
