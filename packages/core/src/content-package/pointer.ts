/**
 * JSON Pointer helpers and provenance-aware merging of AI proposals into a package.
 * Shared by the server (which builds proposals) and the composer (which applies them),
 * so "never silently overwrite a manual edit" is enforced by one function.
 */
type Json = unknown;

const unescape = (s: string) => s.replace(/~1/g, "/").replace(/~0/g, "~");
export const splitPointer = (p: string): string[] => (p === "" ? [] : p.slice(1).split("/").map(unescape));

/**
 * Arrays of objects are addressed by the item's `id` (e.g. /media/<uuid>/altText), so a
 * pointer stays valid when items are reordered. A numeric segment still means an index.
 */
function arrayIndex(arr: Json[], key: string): number {
  if (/^\d+$/.test(key)) return Number(key);
  return arr.findIndex((item) => item !== null && typeof item === "object" && (item as Record<string, Json>).id === key);
}

export function getAt(obj: Json, pointer: string): Json {
  let cur: Json = obj;
  for (const key of splitPointer(pointer)) {
    if (cur === null || typeof cur !== "object") return undefined;
    if (Array.isArray(cur)) {
      const i = arrayIndex(cur, key);
      cur = i >= 0 ? cur[i] : undefined;
    } else cur = (cur as Record<string, Json>)[key];
  }
  return cur;
}

/**
 * Returns a copy with `value` set at `pointer`, creating intermediate objects. Inside an
 * array the item must already exist (addressed by id or index); otherwise the object is
 * returned unchanged, because a missing media item can't be invented from a pointer.
 */
export function setAt<T>(obj: T, pointer: string, value: Json): T {
  const keys = splitPointer(pointer);
  if (keys.length === 0) return value as T;
  const root = structuredClone((obj ?? {}) as Record<string, Json>);
  let cur: Record<string, Json> | Json[] = root;
  for (const k of keys.slice(0, -1)) {
    if (Array.isArray(cur)) {
      const i = arrayIndex(cur, k);
      const item = i >= 0 ? cur[i] : undefined;
      if (!item || typeof item !== "object") return obj;
      cur = item as Record<string, Json> | Json[];
      continue;
    }
    const next: Json = cur[k];
    if (!next || typeof next !== "object") cur[k] = {};
    cur = cur[k] as Record<string, Json> | Json[];
  }
  const last = keys.at(-1)!;
  if (Array.isArray(cur)) {
    const i = arrayIndex(cur, last);
    if (i < 0) return obj;
    cur[i] = value;
  } else cur[last] = value;
  return root as T;
}

export type Provenance = Record<string, { source: "manual" | "ai" | "derived"; generationId?: string; derivedFrom?: string; updatedAt: string; reviewedAt?: string }>;

export type ProposedChange = { pointer: string; value: string | string[] | boolean; source: "ai" | "derived"; derivedFrom?: string };

export type Conflict = { pointer: string; current: Json; proposed: Json };

const isEmpty = (v: Json) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
const same = (a: Json, b: Json) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Apply AI/derived proposals. A field the person typed ("manual") that already has a
 * different, non-empty value is NOT changed; it comes back as a conflict for the UI to
 * ask about. `accept` lists pointers the person has already agreed to replace.
 */
export function applyProposal<P>(
  pkg: P,
  provenance: Provenance,
  changes: ProposedChange[],
  opts: { generationId?: string; accept?: ReadonlySet<string>; now?: string } = {},
): { pkg: P; provenance: Provenance; conflicts: Conflict[]; applied: string[] } {
  const now = opts.now ?? new Date().toISOString();
  let next = pkg;
  const prov: Provenance = { ...provenance };
  const conflicts: Conflict[] = [];
  const applied: string[] = [];
  for (const c of changes) {
    const current = getAt(next, c.pointer);
    if (same(current, c.value)) continue;
    const manual = prov[c.pointer]?.source === "manual";
    if (manual && !isEmpty(current) && !opts.accept?.has(c.pointer)) {
      conflicts.push({ pointer: c.pointer, current, proposed: c.value });
      continue;
    }
    next = setAt(next, c.pointer, c.value);
    prov[c.pointer] = {
      source: c.source,
      updatedAt: now,
      ...(c.source === "ai" && opts.generationId ? { generationId: opts.generationId } : {}),
      ...(c.derivedFrom ? { derivedFrom: c.derivedFrom } : {}),
    };
    applied.push(c.pointer);
  }
  return { pkg: next, provenance: prov, conflicts, applied };
}

/** Record that the person read an AI value and accepted it unchanged. */
export function markReviewed(provenance: Provenance, pointer: string, now = new Date().toISOString()): Provenance {
  const p = provenance[pointer];
  if (!p || p.source === "manual") return provenance;
  return { ...provenance, [pointer]: { ...p, reviewedAt: now } };
}

/** AI or derived fields nobody has reviewed yet. */
export function unreviewed(provenance: Provenance): string[] {
  return Object.entries(provenance)
    .filter(([, p]) => p.source !== "manual" && !p.reviewedAt)
    .map(([k]) => k);
}

/** Record that the person edited a field by hand. */
export function markManual(provenance: Provenance, pointer: string, now = new Date().toISOString()): Provenance {
  return { ...provenance, [pointer]: { source: "manual", updatedAt: now } };
}
