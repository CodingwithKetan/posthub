import { z } from "zod";

export const ObjectId = z.string().regex(/^[a-f0-9]{24}$/, "Expected a Mongo ObjectId");
export const HttpUrl = z.url({ protocol: /^https?$/ });
export const LanguageTag = z
  .string()
  .regex(/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/, "BCP-47 tag, e.g. en, hi, pt-BR");
export const Slug = z.string().regex(/^(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/, "lowercase-words-with-hyphens").max(100);

/** IANA zone, aliases included (ICU lists Asia/Calcutta as canonical; people type Asia/Kolkata). */
export function isTimeZone(tz: string): boolean {
  if (!tz.includes("/") && tz !== "UTC") return false; // reject "IST", "+05:30"
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
export const TimeZone = z.string().refine(isTimeZone, "Unknown time zone (use an IANA name like Asia/Kolkata)");

export const Email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email("Enter a valid email address").max(254));
