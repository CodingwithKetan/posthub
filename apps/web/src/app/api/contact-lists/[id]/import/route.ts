import { z } from "zod";
import { MAX_IMPORT_BYTES, OptInInput, parseContactsCsv } from "@posthub/core";
import { importContacts } from "@posthub/db";
import { route } from "@/server/route";

type Params = { id: string };

const Body = z.object({
  csv: z.string().min(1, "The file is empty").max(MAX_IMPORT_BYTES, "Files up to 2 MB"),
  /** For rows without their own opt-in columns. */
  optIn: OptInInput.optional(),
  /** Read the file and say what would happen, without importing. */
  dryRun: z.boolean().default(false),
});

/** Import a CSV of contacts into a list. Numbers already in the workspace keep their opt-in and any opt-out. */
export const POST = route<typeof Body, Params>({ permission: "contact:manage", body: Body, rateLimit: { name: "import", limit: 20, windowSec: 60 } }, async ({ ctx, params, body }) => {
  const parsed = parseContactsCsv(body.csv);
  const withoutOptIn = parsed.rows.filter((r) => !r.optIn).length;
  if (body.dryRun) return { preview: { rows: parsed.rows.length, withoutOptIn, problems: parsed.problems.slice(0, 50), problemCount: parsed.problems.length, columns: parsed.columns, sample: parsed.rows.slice(0, 5) } };
  const result = await importContacts(ctx.workspace.id, ctx.user.id, params.id, parsed.rows, body.optIn);
  return { result: { ...result, skipped: [...parsed.problems, ...result.skipped].slice(0, 100), skippedCount: parsed.problems.length + result.skipped.length } };
});
