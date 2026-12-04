/**
 * WhatsApp contacts: who may receive template messages. Every contact needs a recorded opt-in
 * (where and when they agreed), and an opt-out (a STOP reply, or marked by hand) always wins:
 * imports and edits never clear it. Phone numbers are stored E.164 (+, country code, number).
 */
import { z } from "zod";
import { ObjectId } from "./primitives";
import { normalizePhone } from "./platform/whatsapp";

export const OPT_IN_SOURCES = ["website_form", "checkout", "in_store", "whatsapp_chat", "event", "other"] as const;
export const OPT_IN_LABELS: Record<(typeof OPT_IN_SOURCES)[number], string> = {
  website_form: "Website form",
  checkout: "Checkout",
  in_store: "In store",
  whatsapp_chat: "WhatsApp chat",
  event: "Event",
  other: "Other",
};

const Phone = z
  .string()
  .trim()
  .max(40)
  .transform(normalizePhone)
  .refine((p) => p !== null, "Use the full number with + and country code, like +91 98200 00001")
  .transform((p) => p!);

const OptInDate = z.iso.date("Use a date like 2026-11-30").refine((d) => new Date(`${d}T00:00:00Z`).getTime() <= Date.now() + 86_400_000, "The opt-in date can’t be in the future");

export const OptInInput = z.object({
  source: z.enum(OPT_IN_SOURCES),
  /** The day they agreed. */
  date: OptInDate,
  note: z.string().trim().max(200).default(""),
});
export type OptInInput = z.infer<typeof OptInInput>;

export const ContactListInput = z.object({
  name: z.string().trim().min(1, "Name the list").max(80),
  description: z.string().trim().max(300).default(""),
});
export type ContactListInput = z.infer<typeof ContactListInput>;

export const ContactInput = z.object({
  phone: Phone,
  name: z.string().trim().max(60).default(""),
  listIds: z.array(ObjectId).max(50).default([]),
  optIn: OptInInput,
});
export type ContactInput = z.infer<typeof ContactInput>;

export const ContactUpdateInput = z.object({
  name: z.string().trim().max(60).optional(),
  listIds: z.array(ObjectId).max(50).optional(),
});
export type ContactUpdateInput = z.infer<typeof ContactUpdateInput>;

/** Marking someone out, or back in: back in needs a new opt-in (they agreed again). */
export const ContactOptInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("opt_out") }),
  z.object({ action: z.literal("opt_in"), optIn: OptInInput }),
]);
export type ContactOptInput = z.infer<typeof ContactOptInput>;

export const MAX_IMPORT_ROWS = 10_000;
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

export const ContactImportInput = z.object({
  listId: ObjectId,
  csv: z.string().min(1, "The file is empty").max(MAX_IMPORT_BYTES, "Files up to 2 MB"),
  /** For rows without their own opt-in columns. */
  optIn: OptInInput.optional(),
});
export type ContactImportInput = z.infer<typeof ContactImportInput>;

export type ParsedContactRow = { line: number; phone: string; name: string; optIn: OptInInput | null };
export type ParsedContacts = { rows: ParsedContactRow[]; problems: Array<{ line: number; message: string }>; columns: { phone: string; name: string | null; source: string | null; date: string | null } | null };

/** RFC 4180: commas (or semicolons), quoted fields with "" escapes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const HEADER = {
  phone: /^(phone|phone ?number|mobile|whatsapp|whatsapp ?number|number|wa_?id|msisdn)$/,
  name: /^(name|full ?name|first ?name|contact|contact ?name)$/,
  source: /^(opt[-_ ]?in[-_ ]?source|source|consent ?source)$/,
  date: /^(opt[-_ ]?in[-_ ]?(date|at)|opted ?in|consent ?date|date)$/,
};

const SOURCE_WORDS: Array<[RegExp, (typeof OPT_IN_SOURCES)[number]]> = [
  [/web|form|site|signup|sign-up|newsletter/, "website_form"],
  [/checkout|order|purchase/, "checkout"],
  [/store|shop|counter|in.?person/, "in_store"],
  [/whatsapp|chat|message/, "whatsapp_chat"],
  [/event|fair|expo/, "event"],
];

/**
 * Reads a contacts CSV. The first row must name the columns; a phone column is required, name and
 * opt-in source/date are optional (the import form gives a default opt-in for rows without one).
 */
export function parseContactsCsv(text: string): ParsedContacts {
  const all = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ""));
  const problems: ParsedContacts["problems"] = [];
  if (!all.length) return { rows: [], problems: [{ line: 1, message: "The file is empty." }], columns: null };
  const head = all[0]!.map((h) => h.trim().toLowerCase());
  const col = (re: RegExp) => head.findIndex((h) => re.test(h));
  const ix = { phone: col(HEADER.phone), name: col(HEADER.name), source: col(HEADER.source), date: col(HEADER.date) };
  if (ix.phone < 0) return { rows: [], problems: [{ line: 1, message: "No phone column. Name the first row’s columns, e.g. phone,name,opt_in_source,opt_in_date." }], columns: null };
  if (all.length - 1 > MAX_IMPORT_ROWS) problems.push({ line: MAX_IMPORT_ROWS + 2, message: `Only the first ${MAX_IMPORT_ROWS.toLocaleString("en-US")} rows are read.` });
  const rows: ParsedContactRow[] = [];
  const seen = new Set<string>();
  for (const [i, r] of all.slice(1, MAX_IMPORT_ROWS + 1).entries()) {
    const line = i + 2;
    const raw = (r[ix.phone] ?? "").trim();
    const phone = normalizePhone(raw);
    if (!phone) {
      problems.push({ line, message: raw ? `“${raw}” isn’t a full number with + and country code.` : "No phone number." });
      continue;
    }
    if (seen.has(phone)) {
      problems.push({ line, message: `${phone} is already on an earlier row.` });
      continue;
    }
    seen.add(phone);
    let optIn: OptInInput | null = null;
    const src = ix.source >= 0 ? (r[ix.source] ?? "").trim() : "";
    const date = ix.date >= 0 ? (r[ix.date] ?? "").trim() : "";
    if (src || date) {
      const d = /^\d{4}-\d{2}-\d{2}/.exec(date)?.[0];
      const parsed = d ? OptInInput.safeParse({ source: sourceFrom(src), date: d, note: src.slice(0, 200) }) : null;
      if (!parsed?.success) {
        problems.push({ line, message: date ? `Opt-in date “${date}” isn’t a past date like 2026-11-30.` : "Opt-in source given without a date." });
        continue;
      }
      optIn = parsed.data;
    }
    rows.push({ line, phone, name: ix.name >= 0 ? (r[ix.name] ?? "").trim().slice(0, 60) : "", optIn });
  }
  return { rows, problems, columns: { phone: head[ix.phone]!, name: ix.name >= 0 ? head[ix.name]! : null, source: ix.source >= 0 ? head[ix.source]! : null, date: ix.date >= 0 ? head[ix.date]! : null } };
}

function sourceFrom(s: string): (typeof OPT_IN_SOURCES)[number] {
  const k = s.toLowerCase().trim();
  if ((OPT_IN_SOURCES as readonly string[]).includes(k)) return k as (typeof OPT_IN_SOURCES)[number];
  return SOURCE_WORDS.find(([re]) => re.test(k))?.[1] ?? "other";
}
