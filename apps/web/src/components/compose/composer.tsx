"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, CloudOff, Loader2, MoreHorizontal, Plus, Sparkles, Square, Trash2, X } from "lucide-react";
import {
  PLATFORMS,
  PLATFORM_INFO,
  applyProposal,
  checkDraft,
  getAt,
  markManual,
  markReviewed,
  measure,
  packageLanguages,
  renderPost,
  utmFor,
  setAt,
  type AssetFacts,
  type Finding,
  type PlatformId,
  type ProposedChange,
  type Provenance,
  type RegeneratePreset,
} from "@posthub/core";
import { allowedUrlsFrom, checkText, type GuardrailContext, type GuardrailFinding, type ModerationFinding } from "@posthub/ai/browser";
import type { AccountDTO, AccountGroupDTO, AiConnectionDTO, BrandVoiceDTO, DraftDTO, GenerationDTO, IWorkspaceAiSettings, MediaAssetDTO } from "@posthub/db";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Modal, ModalClose } from "@/components/ui/modal";
import { Card, Notice, PageHeader } from "@/components/ui/misc";
import { PlatformIcon } from "@/components/ui/platform";
import { Switch } from "@/components/ui/switch";
import { TokenInput } from "@/components/ui/token-input";
import { api } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";
import { FieldEditor, type FieldSource } from "./field-editor";
import { MediaCard, type PlatformCopy } from "./media-card";
import { LANGUAGES, buildTabs, isEmptyValue, languageLabel, pointerLabel, tabFor, type MediaImage, type MediaUI, type Pkg } from "./model";
import { PlatformChecks, PlatformOptions, PreviewColumn } from "./platform-panel";
import { chosenTemplate, type WhatsAppData } from "./whatsapp-options";
import type { LinkCard } from "@/components/preview/previews";
import { PublishDialog, type PublishSettings } from "./publish-dialog";
import { ReviewPanel, type AttentionItem, type Checklist, type GenerationSummary } from "./review-panel";

type GenerateResponse = {
  generationId: string;
  model: string;
  changes: ProposedChange[];
  findings: GuardrailFinding[];
  moderation: ModerationFinding[];
  notices: string[];
  totals: GenerationSummary["totals"];
};
type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";
type Brief = DraftDTO["brief"];

const TONES = ["Friendly", "Professional", "Playful", "Informative", "Urgent", "Inspiring"];

export function Composer({
  draft,
  voices,
  connections,
  aiSettings,
  altPolicy,
  stripsMetadata,
  brand,
  isOwner,
  pendingGeneration,
  accounts,
  groups,
  publishSettings,
  canPublish,
  canApprove,
}: {
  draft: DraftDTO;
  voices: BrandVoiceDTO[];
  connections: AiConnectionDTO[];
  aiSettings: IWorkspaceAiSettings;
  altPolicy: "block" | "warn";
  stripsMetadata: boolean;
  brand: string;
  isOwner: boolean;
  pendingGeneration: GenerationDTO | null;
  accounts: AccountDTO[];
  groups: AccountGroupDTO[];
  publishSettings: PublishSettings;
  canPublish: boolean;
  canApprove: boolean;
}) {
  const router = useRouter();
  const [pkg, setPkg] = useState<Pkg>(() => draft.package as Pkg);
  const [platforms, setPlatforms] = useState<PlatformId[]>(draft.platforms);
  const [brief, setBrief] = useState<Brief>(draft.brief);
  const [issues, setIssues] = useState(draft.issues);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState(draft.updatedAt);
  const [rev, setRev] = useState(0);
  const [conflicts, setConflicts] = useState<Record<string, { proposed: unknown; generationId?: string }>>({});
  const [moderation, setModeration] = useState<ModerationFinding[]>([]);
  const [summary, setSummary] = useState<GenerationSummary | null>(null);
  const [running, setRunning] = useState<{ startedAt: number; controller: AbortController } | null>(null);
  const [genError, setGenError] = useState<{ message: string; kind?: string; detail?: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busyFields, setBusyFields] = useState<Set<string>>(new Set());
  const [busyAlt, setBusyAlt] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState("main");
  const [override, setOverride] = useState("");
  const [briefErrors, setBriefErrors] = useState<Record<string, string>>({});
  const [recover, setRecover] = useState(pendingGeneration);
  const [assets, setAssets] = useState<Record<string, MediaAssetDTO>>({});
  const [processing, setProcessing] = useState<MediaAssetDTO[]>([]);
  const [previewLang, setPreviewLang] = useState<string | null>(null);
  const [link, setLink] = useState<{ url: string; card: LinkCard | null; state: "idle" | "loading" | "error" }>({ url: "", card: null, state: "idle" });
  const [waData, setWaData] = useState<WhatsAppData | null>(null);
  const [waLoading, setWaLoading] = useState(false);

  // Latest values for async handlers (save, apply results) without stale closures.
  const latest = useRef({ pkg, platforms, brief, version: draft.version, rev, seenGenerationId: draft.seenGenerationId });
  latest.current = { ...latest.current, pkg, platforms, brief, rev };
  const saving = useRef(false);
  const savedRev = useRef(0);

  const core = (pkg.core ?? {}) as { topic?: string; language?: string; tone?: string; audience?: string; brandVoiceId?: string; canonicalUrl?: string };
  const provenance = (pkg.provenance ?? {}) as Provenance;
  const media = ((pkg.media ?? []) as MediaUI[]).filter((m) => m.type === "image" || m.type === "video").slice().sort((a, b) => a.order - b.order);
  const images = media.filter((m): m is MediaImage => m.type === "image");
  const disclosure = (pkg.disclosure ?? {}) as { aiGenerated?: boolean; sponsored?: boolean; madeForKids?: boolean };
  const language = core.language ?? "en";
  const extraLanguages = brief.extraLanguages.filter((l) => l !== language);
  const tabs = useMemo(() => buildTabs(platforms, extraLanguages, media.length > 0), [platforms, extraLanguages.join(), media.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const activeTab = tabs.find((t) => t.id === tab) ?? tabs[0]!;
  const voice = voices.find((v) => v.id === core.brandVoiceId) ?? null;

  // ---------- editing ----------
  const touch = () => {
    setRev((r) => r + 1);
    setSaveState((s) => (s === "conflict" ? s : "dirty"));
  };
  const mutate = (fn: (p: Pkg) => Pkg) => {
    setPkg((p) => fn(p));
    touch();
  };
  const setCore = (key: keyof typeof core, value: string) =>
    mutate((p) => {
      const c = { ...((p.core ?? {}) as Record<string, unknown>) };
      if (value === "" && (key === "brandVoiceId" || key === "canonicalUrl")) delete c[key];
      else c[key] = value;
      return { ...p, core: c };
    });
  const editField = (pointer: string, value: string | string[]) => {
    mutate((p) => ({ ...setAt(p, pointer, value), provenance: markManual((p.provenance ?? {}) as Provenance, pointer) }));
    setModeration((m) => m.filter((x) => x.pointer !== pointer));
  };
  const review = (pointer: string) => mutate((p) => ({ ...p, provenance: markReviewed((p.provenance ?? {}) as Provenance, pointer) }));
  const reviewTab = () =>
    mutate((p) => {
      let prov = (p.provenance ?? {}) as Provenance;
      for (const f of activeTab.fields) if (!isEmptyValue(getAt(p, f.pointer))) prov = markReviewed(prov, f.pointer);
      return { ...p, provenance: prov };
    });
  const setBriefField = <K extends keyof Brief>(k: K, v: Brief[K]) => {
    setBrief((b) => ({ ...b, [k]: v }));
    touch();
  };

  /** Apply AI changes. Fields the person typed come back as conflicts instead of being replaced. */
  const applyChanges = useCallback((changes: ProposedChange[], generationId: string, accept?: Set<string>) => {
    const cur = latest.current.pkg;
    const out = applyProposal(cur, (cur.provenance ?? {}) as Provenance, changes, { generationId, accept });
    setPkg({ ...out.pkg, provenance: out.provenance });
    setRev((r) => r + 1);
    setSaveState((s) => (s === "conflict" ? s : "dirty"));
    setConflicts((c) => {
      const next = { ...c };
      for (const p of out.applied) delete next[p];
      for (const k of out.conflicts) next[k.pointer] = { proposed: k.proposed, generationId };
      return next;
    });
  }, []);

  const resolve = (pointer: string, use: boolean) => {
    const c = conflicts[pointer];
    if (!c) return;
    if (use) applyChanges([{ pointer, value: c.proposed as string | string[] | boolean, source: "ai" }], c.generationId ?? "", new Set([pointer]));
    else setConflicts((all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== pointer)));
  };

  // ---------- saving ----------
  const saveNow = useCallback(async (): Promise<boolean> => {
    if (saving.current) return false;
    saving.current = true;
    const snap = latest.current;
    setSaveState("saving");
    const res = await api<{ draft: DraftDTO }>(`/api/drafts/${draft.id}`, {
      method: "PUT",
      body: { package: snap.pkg, platforms: snap.platforms, version: snap.version, brief: snap.brief, ...(snap.seenGenerationId ? { seenGenerationId: snap.seenGenerationId } : {}) },
    });
    saving.current = false;
    if (res.ok) {
      latest.current.version = res.data.draft.version;
      setIssues(res.data.draft.issues);
      setSavedAt(res.data.draft.updatedAt);
      setSaveError(null);
      savedRev.current = snap.rev;
      setSaveState(latest.current.rev === snap.rev ? "saved" : "dirty");
      return true;
    }
    setSaveState(res.status === 409 ? "conflict" : "error");
    setSaveError(res.message);
    return false;
  }, [draft.id]);

  /** Before publishing: wait for a save in flight, then save anything newer. */
  const ensureSaved = useCallback(async (): Promise<boolean> => {
    for (let i = 0; i < 100 && saving.current; i++) await new Promise((r) => setTimeout(r, 100));
    if (latest.current.rev === savedRev.current) return true;
    return saveNow();
  }, [saveNow]);

  useEffect(() => {
    if (saveState !== "dirty") return;
    const t = setTimeout(saveNow, 1200);
    return () => clearTimeout(t);
  }, [rev, saveState, saveNow]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        void saveNow();
      }
    };
    const onLeave = (e: BeforeUnloadEvent) => {
      if (saveState !== "saved") e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeunload", onLeave);
    };
  }, [saveNow, saveState]);

  // ---------- AI ----------
  const writingDefault = aiSettings.tasks.copywriting;
  const overrideObj = override ? { connectionId: override.split("::")[0]!, model: override.split("::")[1]! } : undefined;
  const canWrite = !!writingDefault || !!overrideObj;
  const briefInput = () => ({
    topic: core.topic ?? "",
    language,
    tone: core.tone ?? "",
    audience: core.audience ?? "",
    brandVoiceId: core.brandVoiceId ?? null,
    canonicalUrl: core.canonicalUrl ?? null,
    keywords: brief.keywords,
    notes: brief.notes,
  });

  function briefFieldErrors(fields: Record<string, string>) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(fields)) if (k.startsWith("brief.")) out[k.slice(6)] = v;
    return out;
  }

  async function generate() {
    if ((core.topic ?? "").trim().length < 3) {
      setBriefErrors({ topic: "Describe what the post is about first." });
      document.getElementById("brief-topic")?.focus();
      return;
    }
    setBriefErrors({});
    setGenError(null);
    const controller = new AbortController();
    const startedAt = Date.now();
    setRunning({ startedAt, controller });
    const res = await api<GenerateResponse>("/api/ai/generate", {
      signal: controller.signal,
      body: {
        brief: briefInput(),
        platforms,
        extraLanguages,
        images: images.filter((m) => !m.decorative).map((m) => ({ mediaId: m.id, assetId: m.assetId })),
        override: overrideObj,
        draftId: draft.id,
      },
    });
    setRunning(null);
    if (!res.ok) {
      if (res.code === "aborted") return;
      const be = briefFieldErrors(res.fields);
      if (Object.keys(be).length) return setBriefErrors(be);
      return setGenError({ message: res.message, kind: res.ai?.kind, detail: res.ai?.detail });
    }
    finishGeneration(res.data, Date.now() - startedAt);
  }

  function finishGeneration(r: GenerateResponse, ms: number | null) {
    latest.current.seenGenerationId = r.generationId;
    applyChanges(r.changes, r.generationId);
    setModeration(r.moderation);
    setSummary({ model: r.model, totals: r.totals, notices: r.notices, ms });
    setRecover(null);
  }

  async function rewrite(pointer: string, opts: { preset?: RegeneratePreset; instruction?: string }) {
    const spec = activeTab.fields.find((f) => f.pointer === pointer)?.spec;
    const cur = getAt(latest.current.pkg, pointer);
    const text = (latest.current.pkg.text ?? {}) as Record<string, string>;
    setBusyFields((s) => new Set(s).add(pointer));
    setFieldErrors(({ [pointer]: _, ...rest }) => rest);
    const res = await api<{ value: string | string[]; generationId: string }>("/api/ai/rewrite", {
      body: {
        brief: briefInput(),
        pointer,
        current: cur ?? (spec?.kind === "list" ? [] : ""),
        ...(opts.preset ? { preset: opts.preset } : {}),
        instruction: opts.instruction ?? "",
        context: JSON.stringify({ title: text.title, summary: text.shortSummary, body: (text.body ?? "").slice(0, 4000) }),
        hasMedia: media.length > 0,
        override: overrideObj,
        draftId: draft.id,
      },
    });
    setBusyFields((s) => {
      const n = new Set(s);
      n.delete(pointer);
      return n;
    });
    if (!res.ok) return setFieldErrors((e) => ({ ...e, [pointer]: res.message }));
    // The person asked for this rewrite, but their own text is still not replaced without a click.
    applyChanges([{ pointer, value: res.data.value, source: "ai" }], res.data.generationId);
    setModeration((m) => m.filter((x) => x.pointer !== pointer));
  }

  async function writeAlt(img: MediaImage) {
    setBusyAlt((s) => new Set(s).add(img.id));
    const res = await api<{ altText: string; decorative: boolean; generationId: string }>("/api/ai/alt-text", {
      body: { assetId: img.assetId, language, topic: core.topic ?? "", draftId: draft.id },
    });
    setBusyAlt((s) => {
      const n = new Set(s);
      n.delete(img.id);
      return n;
    });
    if (!res.ok) return setFieldErrors((e) => ({ ...e, [`/media/${img.id}/altText`]: res.message }));
    applyChanges(
      [
        { pointer: `/media/${img.id}/altText`, value: res.data.altText, source: "ai" },
        { pointer: `/media/${img.id}/decorative`, value: res.data.decorative, source: "ai" },
      ],
      res.data.generationId,
    );
  }

  function addAsset(asset: MediaAssetDTO) {
    setAssets((a) => ({ ...a, [asset.id]: asset }));
    mutate((p) => {
      const list = ((p.media ?? []) as MediaUI[]).slice();
      const order = list.reduce((m, x) => Math.max(m, x.order + 1), 0);
      const base = { id: crypto.randomUUID(), assetId: asset.id, mimeType: asset.mimeType, width: asset.width, height: asset.height, order, caption: "", title: "", description: "" };
      list.push(asset.kind === "video" ? { ...base, type: "video", durationSec: asset.durationSec ?? 1, burnInCaptions: false } : { ...base, type: "image", altText: "", decorative: false });
      const next: Pkg = { ...p, media: list };
      return asset.source === "ai" ? setAt(next, "/disclosure/aiGenerated", true) : next;
    });
  }

  /** Upload finished: images go straight in; videos wait for the worker to probe and clean them. */
  function uploaded(asset: MediaAssetDTO) {
    if (asset.status === "ready") addAsset(asset);
    else setProcessing((p) => [...p, asset]);
  }

  // Poll while a video is processing or a platform copy is being made. Stops when nothing is pending.
  const assetIds = media.flatMap((m) => [m.assetId, ...(m.type === "video" ? (m.captions ?? []).map((c) => c.assetId) : [])]).join(",");
  const pendingWork = processing.some((a) => a.status === "processing") || media.some((m) => !assets[m.assetId] || assets[m.assetId]!.variants.some((v) => v.status === "pending" || v.status === "processing"));
  useEffect(() => {
    const ids = [...new Set([...assetIds.split(",").filter(Boolean), ...processing.filter((a) => a.status === "processing").map((a) => a.id)])];
    if (!ids.length) return;
    let live = true;
    const load = async () => {
      const res = await api<{ assets: MediaAssetDTO[] }>(`/api/media?ids=${ids.join(",")}`);
      if (!live || !res.ok) return;
      setAssets((cur) => ({ ...cur, ...Object.fromEntries(res.data.assets.map((a) => [a.id, a])) }));
      for (const a of res.data.assets) {
        const waiting = processing.find((p) => p.id === a.id);
        if (!waiting) continue;
        if (a.status === "ready") {
          setProcessing((p) => p.filter((x) => x.id !== a.id));
          addAsset(a);
        } else if (a.status === "failed") setProcessing((p) => p.map((x) => (x.id === a.id ? a : x)));
      }
    };
    void load();
    if (!pendingWork) return () => void (live = false);
    const t = setInterval(load, 2500);
    return () => {
      live = false;
      clearInterval(t);
    };
    // Re-run when the set of assets changes or after a save (new copies may have been requested).
  }, [assetIds, pendingWork, savedAt, processing.length]); // eslint-disable-line react-hooks/exhaustive-deps

  async function retryCopy(assetId: string, variant: string) {
    const res = await api(`/api/media/${assetId}/retry`, { body: { variant } });
    if (res.ok) setAssets((a) => ({ ...a, [assetId]: { ...a[assetId]!, variants: a[assetId]!.variants.map((v) => (v.key === variant ? { ...v, status: "pending", error: null } : v)) } }));
  }
  async function copyLink(assetId: string, variant: string): Promise<string | null> {
    const res = await api<{ url: string }>(`/api/media/${assetId}/public-link`, { body: { variant } });
    if (!res.ok) return res.message;
    await navigator.clipboard.writeText(res.data.url).catch(() => undefined);
    return null;
  }

  // Link preview for the brief's link (Facebook, LinkedIn, Telegram and WhatsApp show one).
  const linkUrl = (core.canonicalUrl ?? "").trim();
  const wantsLink = /^https?:\/\/\S+\.\S+/.test(linkUrl) && platforms.some((p) => p === "facebook" || p === "linkedin" || p === "telegram" || p === "whatsapp");
  useEffect(() => {
    if (!wantsLink) return;
    if (link.url === linkUrl) return;
    const t = setTimeout(async () => {
      setLink({ url: linkUrl, card: null, state: "loading" });
      const res = await api<{ preview: LinkCard }>(`/api/link-preview?url=${encodeURIComponent(linkUrl)}`);
      setLink({ url: linkUrl, card: res.ok ? res.data.preview : null, state: res.ok ? "idle" : "error" });
    }, 600);
    return () => clearTimeout(t);
  }, [linkUrl, wantsLink]); // eslint-disable-line react-hooks/exhaustive-deps

  async function createImage(prompt: string, size: string): Promise<string | null> {
    const res = await api<{ asset: MediaAssetDTO }>("/api/ai/image", { body: { prompt, size, draftId: draft.id } });
    if (!res.ok) return res.message;
    addAsset(res.data.asset);
    return null;
  }

  // WhatsApp: the numbers' synced templates and the contact lists, loaded once WhatsApp is picked.
  const wantsWhatsApp = platforms.includes("whatsapp");
  const loadWhatsApp = useCallback(async (): Promise<string | null> => {
    setWaLoading(true);
    const [t, l] = await Promise.all([api<{ numbers: WhatsAppData["numbers"] }>("/api/whatsapp/templates"), api<{ lists: WhatsAppData["lists"] }>("/api/contact-lists")]);
    setWaLoading(false);
    if (!t.ok) return t.message;
    if (!l.ok) return l.message;
    setWaData({ numbers: t.data.numbers, lists: l.data.lists });
    return null;
  }, []);
  useEffect(() => {
    if (wantsWhatsApp && !waData && !waLoading) void loadWhatsApp();
  }, [wantsWhatsApp]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Read every number's templates again from Meta, then reload. */
  const refreshWhatsApp = useCallback(async (): Promise<string | null> => {
    for (const n of waData?.numbers ?? []) {
      const r = await api(`/api/accounts/${n.accountId}/templates`, { method: "POST" });
      if (!r.ok) return `${n.displayName}: ${r.message}`;
    }
    return loadWhatsApp();
  }, [waData, loadWhatsApp]);
  const waTemplate = useMemo(() => chosenTemplate(pkg, waData), [pkg, waData]);

  // ---------- checks ----------
  const gctx: GuardrailContext = useMemo(
    () => ({
      allowedUrls: allowedUrlsFrom({ canonicalUrl: core.canonicalUrl ?? null, notes: brief.notes, topic: core.topic ?? "" }),
      bannedClaims: aiSettings.bannedClaims,
      dontWords: voice?.dontWords ?? [],
      sourceText: [core.topic, brief.notes, core.audience, brief.keywords.join(" "), core.canonicalUrl].filter(Boolean).join("\n"),
    }),
    [core.canonicalUrl, core.topic, core.audience, brief.notes, brief.keywords, aiSettings.bannedClaims, voice],
  );

  /** Live guardrails. Text the person wrote is only checked for banned phrases and brand words. */
  const findings = useMemo(() => {
    const out: Record<string, GuardrailFinding[]> = {};
    for (const t of tabs) {
      for (const f of t.fields) {
        const v = getAt(pkg, f.pointer);
        const texts = typeof v === "string" ? [v] : Array.isArray(v) ? (v as string[]) : [];
        const manual = provenance[f.pointer]?.source === "manual";
        const list = texts.flatMap((s) => checkText(f.pointer, s, gctx)).filter((x) => !manual || x.code === "banned_claim" || x.code === "dont_word");
        if (list.length) out[f.pointer] = list;
      }
    }
    return out;
  }, [tabs, pkg, provenance, gctx]);

  // Platform checks run on the rendered post (what is really sent), in every language.
  const facts = useMemo(() => {
    const out: Record<string, AssetFacts> = {};
    for (const a of Object.values(assets)) {
      out[a.id] = {
        sizeBytes: a.sizeBytes,
        format: a.mimeType === "image/png" ? "png" : a.mimeType === "image/webp" ? "webp" : a.mimeType === "image/gif" ? "gif" : "jpeg",
        ...(a.video ? { video: { ...a.video, durationSec: a.durationSec ?? undefined } } : {}),
      };
    }
    return out;
  }, [assets]);
  const utmSettings = publishSettings.utm;
  const platformFindings = useMemo(
    () => checkDraft(pkg, platforms, { altPolicy, assets: facts, whatsappTemplate: waTemplate, utm: (p) => utmFor(utmSettings, p) }),
    [pkg, platforms, altPolicy, facts, waTemplate, utmSettings],
  );
  const { primary: primaryLang, all: allLangs } = packageLanguages(pkg);

  /** Platform field limits are judged on the rendered post above; here only the package's own fields. */
  const overLimit = useMemo(() => {
    const out: Array<{ pointer: string; label: string }> = [];
    for (const t of tabs) {
      for (const f of t.fields) {
        if (f.pointer.includes("/platformOverrides/")) continue;
        const v = getAt(pkg, f.pointer);
        const over = f.spec.kind === "list" ? Array.isArray(v) && f.spec.maxItems !== undefined && v.length > f.spec.maxItems : typeof v === "string" && measure(v, f.spec.mode) > f.spec.max;
        if (over) out.push({ pointer: f.pointer, label: pointerLabel(f.pointer, media) });
      }
    }
    return out;
  }, [tabs, pkg, media]);

  const toReview = Object.entries(provenance)
    .filter(([ptr, p]) => p.source !== "manual" && !p.reviewedAt && !isEmptyValue(getAt(pkg, ptr)) && !ptr.endsWith("/decorative") && ptr !== "/disclosure/aiGenerated")
    .map(([ptr]) => ptr)
    .filter((ptr) => ptr.startsWith("/media/") || tabs.some((t) => t.fields.some((f) => f.pointer === ptr)));
  const missingAlt = images.filter((m) => !m.decorative && !m.altText.trim());
  // Alt text blocks only where a chosen platform shows it (Facebook, Instagram feed, Medium).
  const altFindings = platformFindings.filter((f) => f.code === "alt_missing");
  const altBlocking = altFindings.some((f) => f.severity === "error");
  const platformErrors = platformFindings.filter((f) => f.severity === "error" && f.code !== "alt_missing");
  const allFindings = Object.values(findings).flat();
  const blocks = allFindings.filter((f) => f.severity === "block").length + moderation.filter((m) => m.severity === "block").length + platformErrors.length;
  const hasContent = !!((pkg.text as Record<string, string> | undefined)?.title || (pkg.text as Record<string, string> | undefined)?.body);

  const checklist: Checklist = [
    { label: "Topic written", done: (core.topic ?? "").trim().length >= 3 },
    { label: "Platforms chosen", done: platforms.length > 0, detail: "Pick where this goes." },
    { label: "Content written", done: hasContent, detail: "Generate, or write the title and body yourself." },
    // The workspace can turn the review step off; AI fields are still marked, but don't block.
    ...(publishSettings.requireAiReview
      ? [{ label: "AI text reviewed", done: toReview.length === 0, detail: toReview.length ? `${toReview.length} field${toReview.length === 1 ? "" : "s"} still marked “AI draft”.` : undefined }]
      : []),
    { label: "No blocking problems", done: blocks === 0 && overLimit.length === 0, detail: [blocks ? `${blocks} to fix` : "", overLimit.length ? `${overLimit.length} over the limit` : ""].filter(Boolean).join(", ") },
    { label: "Alt text on every image", done: missingAlt.length === 0, detail: missingAlt.length ? `${missingAlt.length} image${missingAlt.length === 1 ? "" : "s"} without it.${altBlocking ? "" : " Not required by the platforms chosen."}` : undefined },
    { label: "No suggestions waiting", done: Object.keys(conflicts).length === 0, detail: `${Object.keys(conflicts).length === 1 ? "1 AI suggestion" : `${Object.keys(conflicts).length} AI suggestions`} for fields you edited.` },
  ];

  const attention: AttentionItem[] = [
    ...Object.keys(conflicts).map((p) => ({ pointer: p, label: pointerLabel(p, media), message: "You edited this; the AI has a suggestion.", tone: "conflict" as const })),
    ...Object.entries(findings).flatMap(([p, fs]) => fs.map((f) => ({ pointer: p, label: pointerLabel(p, media), message: f.message, tone: f.severity === "block" ? ("block" as const) : ("warn" as const) }))),
    ...moderation.map((m) => ({ pointer: m.pointer, label: pointerLabel(m.pointer, media), message: `Safety review: ${m.reason}`, tone: m.severity === "block" ? ("block" as const) : ("warn" as const) })),
    ...overLimit.map((o) => ({ pointer: o.pointer, label: o.label, message: "Over the length limit.", tone: "block" as const })),
    ...groupFindings(platformFindings.filter((f) => f.severity !== "info" && f.code !== "alt_missing"), primaryLang),
    ...missingAlt.map((m) => {
      const fs = altFindings.filter((f) => f.pointer === `/media/${m.id}/altText`);
      const names = [...new Set(fs.map((f) => PLATFORM_INFO[f.platform].name))];
      return {
        pointer: `/media/${m.id}/altText`,
        label: pointerLabel(`/media/${m.id}/altText`, media),
        message: names.length ? `No alt text yet. ${names.join(", ")} ${names.length === 1 ? "shows" : "show"} it to screen-reader users.` : "No alt text yet.",
        tone: fs.some((f) => f.severity === "error") ? ("block" as const) : ("warn" as const),
      };
    }),
    ...toReview.map((p) => ({ pointer: p, label: pointerLabel(p, media), message: "AI draft. Read it, then mark it as looking good or edit it.", tone: "review" as const })),
  ].sort((a, b) => ["block", "conflict", "warn", "review"].indexOf(a.tone) - ["block", "conflict", "warn", "review"].indexOf(b.tone));

  function jump(pointer: string) {
    if (pointer.startsWith("platform:")) return setTab(pointer.slice(9));
    if (!pointer.startsWith("/media/")) setTab(tabFor(pointer));
    requestAnimationFrame(() => {
      const el = document.getElementById(pointer.startsWith("/media/") ? `alt-${pointer.split("/")[2]}` : `field-${pointer}`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      (el?.querySelector("input,textarea") as HTMLElement | null)?.focus({ preventScroll: true });
      if (el instanceof HTMLTextAreaElement) el.focus({ preventScroll: true });
    });
  }

  const tabBadge = (id: string) => {
    const t = tabs.find((x) => x.id === id)!;
    const ptrs = new Set(t.fields.map((f) => f.pointer));
    const bad =
      [...ptrs].some((p) => findings[p]?.some((f) => f.severity === "block") || moderation.some((m) => m.pointer === p && m.severity === "block") || overLimit.some((o) => o.pointer === p)) ||
      (t.kind === "platform" && platformFindings.some((f) => f.platform === t.platform && f.severity === "error")) ||
      (t.kind === "language" && platformFindings.some((f) => f.language === t.language && f.severity === "error"));
    const pending = toReview.some((p) => ptrs.has(p)) || Object.keys(conflicts).some((p) => ptrs.has(p));
    return bad ? "block" : pending ? "review" : null;
  };

  const renderField = (f: (typeof activeTab.fields)[number]) => (
    <div key={f.pointer}>
      <FieldEditor
        pointer={f.pointer}
        spec={f.spec}
        value={getAt(pkg, f.pointer)}
        source={provenance[f.pointer]}
        findings={findings[f.pointer] ?? []}
        moderation={moderation.filter((m) => m.pointer === f.pointer)}
        conflict={conflicts[f.pointer]}
        fallbackText={f.fallback ? pointerLabel(f.fallback, media).toLowerCase() : undefined}
        canRegenerate={canWrite && (core.topic ?? "").trim().length >= 3}
        regenerating={busyFields.has(f.pointer)}
        onChange={(v) => editField(f.pointer, v)}
        onReviewed={() => review(f.pointer)}
        onRegenerate={(o) => rewrite(f.pointer, o)}
        onResolve={(use) => resolve(f.pointer, use)}
      />
      {fieldErrors[f.pointer] && <p className="mt-1.5 text-sm text-err">{fieldErrors[f.pointer]}</p>}
    </div>
  );

  /** What happens to each media item on each chosen platform: its copy, or why there isn't one. */
  const copies = useMemo(() => {
    const out: Record<string, PlatformCopy[]> = {};
    for (const p of platforms) {
      const r = renderPost(pkg, p, { assets: facts, whatsappTemplate: waTemplate });
      const thumb = r.thumbnail && !r.thumbnail.missing ? r.thumbnail : null;
      for (const m of r.media) {
        // YouTube posts only the video, but an image chosen as its thumbnail gets a copy too.
        if (!m.target && thumb && m.type === "image" && m.assetId === thumb.assetId) {
          (out[m.id] ??= []).push({ platform: p, variant: thumb.variant, problem: thumb.plan && !thumb.plan.ok ? thumb.plan.message : null, unsupported: false, role: "thumbnail" });
          continue;
        }
        (out[m.id] ??= []).push({ platform: p, variant: m.variant, problem: m.plan && !m.plan.ok ? m.plan.message : null, unsupported: !m.target });
      }
    }
    return out;
  }, [pkg, platforms, facts, waTemplate]);

  /** The link card a platform shows. Facebook may use the Page's own title/description override. */
  const linkFor = (p: PlatformId): LinkCard | null => {
    if (!link.card || link.url !== linkUrl) return null;
    if (p !== "facebook") return link.card;
    const o = (getAt(pkg, "/platformOverrides/facebook/linkPreview") ?? {}) as { title?: string; description?: string };
    return { ...link.card, title: o.title || link.card.title, description: o.description || link.card.description };
  };

  const title = (pkg.text as Record<string, string> | undefined)?.title || core.topic || "Untitled draft";
  const textModels = connections.flatMap((c) => c.models.filter((m) => m.capabilities.includes("text")).map((m) => ({ c, m })));
  const defaultLabel = writingDefault ? `${writingDefault.model}` : null;

  return (
    <>
      <PageHeader
        parent={{ href: "/drafts", label: "Drafts" }}
        title={title.length > 90 ? `${title.slice(0, 89)}…` : title}
        actions={
          <>
            <SaveStatus state={saveState} savedAt={savedAt} error={saveError} onRetry={saveNow} />
            <DraftMenu draftId={draft.id} onDeleted={() => router.push("/drafts")} />
          </>
        }
      />

      {recover?.output && (
        <Notice
          tone="neutral"
          className="mb-4"
          title="A generation finished after this draft was last saved"
          action={
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  latest.current.seenGenerationId = recover.id;
                  setRecover(null);
                  touch();
                }}
              >
                Dismiss
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  const o = recover.output as unknown as GenerateResponse;
                  finishGeneration({ ...o, generationId: recover.id, model: recover.model, totals: recover.totals }, null);
                }}
              >
                Review results
              </Button>
            </div>
          }
        >
          Finished {relativeTime(recover.finishedAt)} with {recover.model}, probably after this tab was closed. Review it to bring the results in; fields you edited won&apos;t be replaced.
        </Notice>
      )}
      {draft.returnedNote && (
        <Notice tone="warn" className="mb-4" title="Sent back for changes">
          {draft.returnedNote.note}
        </Notice>
      )}
      {draft.retryOf && (
        <Notice className="mb-4" title="Retrying a post that failed">
          Fix what went wrong, then publish. The accounts that failed are picked for you.{" "}
          <Link href={`/posts/${draft.retryOf.postId}`} className="font-semibold text-accent underline-offset-2 hover:underline">
            See the original post
          </Link>
        </Notice>
      )}
      {saveState === "conflict" && (
        <Notice tone="err" className="mb-4" title="This draft changed somewhere else" action={<Button size="sm" onClick={() => location.reload()}>Reload</Button>}>
          {saveError} Your latest edits here aren&apos;t saved. Copy anything you need, then reload.
        </Notice>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          {/* ---------- brief ---------- */}
          <Card>
            <div className="border-b px-5 py-4">
              <h2 className="font-bold">Brief</h2>
              <p className="text-sm text-ink-2">What the post is about. The AI writes only from this, and never adds links you didn&apos;t give it.</p>
            </div>
            <div className="grid gap-5 p-5 sm:grid-cols-2">
              <Field label="What is this post about?" error={briefErrors.topic} className="sm:col-span-2">
                {(p) => (
                  <Textarea
                    {...p}
                    id="brief-topic"
                    rows={2}
                    value={core.topic ?? ""}
                    onChange={(e) => setCore("topic", e.target.value)}
                    maxLength={300}
                    placeholder="Launch of our monsoon menu: ginger chai and hot pakoras, from 12 July at both cafés"
                    className="field-sizing-content text-lg"
                  />
                )}
              </Field>
              <Field label="Language" error={briefErrors.language}>
                {(p) => (
                  <Select {...p} value={language} onChange={(e) => setCore("language", e.target.value)}>
                    {(LANGUAGES.includes(language) ? LANGUAGES : [language, ...LANGUAGES]).map((l) => (
                      <option key={l} value={l}>
                        {languageLabel(l)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Tone" error={briefErrors.tone}>
                {(p) => (
                  <>
                    <Input {...p} list="tones" value={core.tone ?? ""} onChange={(e) => setCore("tone", e.target.value)} maxLength={60} placeholder="Friendly" />
                    <datalist id="tones">
                      {TONES.map((t) => (
                        <option key={t} value={t} />
                      ))}
                    </datalist>
                  </>
                )}
              </Field>
              <Field label="Who is it for?" error={briefErrors.audience} className="sm:col-span-2">
                {(p) => <Input {...p} value={core.audience ?? ""} onChange={(e) => setCore("audience", e.target.value)} maxLength={200} placeholder="Office workers near our cafés who want a quick evening snack" />}
              </Field>
              <Field label="Brand voice" hint={voices.length === 0 ? (isOwner ? <Link href="/settings/brand-voices" className="font-semibold text-accent hover:underline">Create a brand voice</Link> : "None set up yet.") : undefined}>
                {(p) => (
                  <Select {...p} value={core.brandVoiceId ?? ""} onChange={(e) => setCore("brandVoiceId", e.target.value)} disabled={voices.length === 0}>
                    <option value="">None</option>
                    {voices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Link" error={briefErrors.canonicalUrl} hint="Optional. The page the post points to.">
                {(p) => <Input {...p} type="url" value={core.canonicalUrl ?? ""} onChange={(e) => setCore("canonicalUrl", e.target.value.trim())} placeholder="https://" spellCheck={false} />}
              </Field>
              <Field label="Keywords" hint="Worked in naturally, never stuffed." className="sm:col-span-2" error={briefErrors.keywords}>
                {(p) => <TokenInput {...p} value={brief.keywords} onChange={(v) => setBriefField("keywords", v)} max={20} placeholder="masala chai, monsoon special" />}
              </Field>
              <Field label="Facts the AI may use" hint="Offers, prices, dates, addresses and links. Anything not here or in Link won't be invented." className="sm:col-span-2" error={briefErrors.notes}>
                {(p) => (
                  <Textarea
                    {...p}
                    rows={3}
                    value={brief.notes}
                    onChange={(e) => setBriefField("notes", e.target.value)}
                    maxLength={5000}
                    placeholder={"From 12 July, 4–9 pm\n20% off the first week\nOrder: https://example.com/menu"}
                    className="field-sizing-content"
                  />
                )}
              </Field>

              <fieldset className="sm:col-span-2">
                <legend className="text-sm font-semibold">Platforms</legend>
                <div className="mt-2 flex flex-wrap gap-2">
                  {PLATFORMS.map((p) => {
                    const on = platforms.includes(p);
                    return (
                      <button
                        key={p}
                        type="button"
                        aria-pressed={on}
                        onClick={() => {
                          setPlatforms((ps) => (on ? ps.filter((x) => x !== p) : PLATFORMS.filter((x) => x === p || ps.includes(x))));
                          touch();
                        }}
                        className={cn(
                          "inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-sm font-semibold transition-colors",
                          on ? "border-accent bg-accent-wash text-ink ring-1 ring-accent" : "text-ink-2 hover:bg-sunken",
                        )}
                      >
                        <PlatformIcon platform={p} />
                        {PLATFORM_INFO[p].name}
                        {on && <Check className="size-3.5 text-accent" aria-hidden />}
                      </button>
                    );
                  })}
                </div>
                {platforms.includes("whatsapp") && (
                  <Notice tone="neutral" className="mt-3">
                    WhatsApp goes through the official WhatsApp Business Platform only: an approved template, sent to contacts who opted in. WhatsApp has no API for Channels, Status or groups,
                    so PostHub can&apos;t post there, and it won&apos;t use unofficial tools to do it.
                  </Notice>
                )}
                {platforms.includes("medium") && (
                  <Notice tone="neutral" className="mt-3">
                    Medium no longer gives out API tokens. Profiles without one get a &ldquo;Your turn&rdquo; step at the scheduled time: copy the story, paste it into Medium, then share its link.
                  </Notice>
                )}
              </fieldset>

              <fieldset className="sm:col-span-2">
                <legend className="text-sm font-semibold">Also write in</legend>
                <p className="text-sm text-ink-2">Written natively for each language, not translated word for word.</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {extraLanguages.map((l) => (
                    <span key={l} className="inline-flex h-8 items-center gap-1 rounded-lg bg-sunken pr-1 pl-2.5 text-sm font-medium">
                      {languageLabel(l)}
                      <button type="button" aria-label={`Remove ${languageLabel(l)}`} onClick={() => setBriefField("extraLanguages", brief.extraLanguages.filter((x) => x !== l))} className="grid size-6 place-items-center rounded-md text-ink-3 hover:bg-rule hover:text-ink">
                        <X className="size-3.5" />
                      </button>
                    </span>
                  ))}
                  {extraLanguages.length < 5 && (
                    <label className="relative inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-dashed px-2.5 text-sm font-medium text-ink-2 hover:border-solid hover:bg-sunken">
                      <Plus className="size-3.5" aria-hidden />
                      Add language
                      <select
                        aria-label="Add a language"
                        value=""
                        onChange={(e) => e.target.value && setBriefField("extraLanguages", [...brief.extraLanguages, e.target.value])}
                        className="absolute inset-0 cursor-pointer opacity-0"
                      >
                        <option value="">Choose…</option>
                        {LANGUAGES.filter((l) => l !== language && !extraLanguages.includes(l)).map((l) => (
                          <option key={l} value={l}>
                            {languageLabel(l)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              </fieldset>
            </div>

            {/* ---------- generate ---------- */}
            <div className="flex flex-wrap items-center gap-3 rounded-b-xl border-t bg-sunken/50 px-5 py-4">
              {canWrite || textModels.length > 0 ? (
                <label className="flex min-w-0 items-center gap-2 text-sm text-ink-2">
                  <span className="shrink-0">Model</span>
                  <Select value={override} onChange={(e) => setOverride(e.target.value)} className="h-8 max-w-60 text-sm" disabled={!!running}>
                    {defaultLabel ? <option value="">Default · {defaultLabel}</option> : <option value="">Choose a model</option>}
                    {connections.map((c) => {
                      const ms = c.models.filter((m) => m.capabilities.includes("text"));
                      return ms.length ? (
                        <optgroup key={c.id} label={c.name}>
                          {ms.map((m) => (
                            <option key={m.id} value={`${c.id}::${m.id}`}>
                              {m.id}
                            </option>
                          ))}
                        </optgroup>
                      ) : null;
                    })}
                  </Select>
                </label>
              ) : (
                <p className="text-sm text-ink-2">
                  No AI connected.{" "}
                  {isOwner ? (
                    <Link href="/settings/ai" className="font-semibold text-accent hover:underline">
                      Connect one in Settings
                    </Link>
                  ) : (
                    "Ask a workspace owner to connect one."
                  )}
                </p>
              )}
              <div className="ml-auto flex items-center gap-3">
                {running ? (
                  <>
                    <Elapsed since={running.startedAt} />
                    <Button onClick={() => running.controller.abort()}>
                      <Square aria-hidden />
                      Stop
                    </Button>
                  </>
                ) : (
                  <Button variant="primary" size="lg" onClick={generate} disabled={!canWrite}>
                    <Sparkles aria-hidden />
                    {hasContent ? "Generate again" : "Generate drafts"}
                  </Button>
                )}
              </div>
              {hasContent && !running && <p className="w-full text-right text-xs text-ink-3">Fields you&apos;ve edited won&apos;t be replaced; you&apos;ll be asked first.</p>}
            </div>
          </Card>

          {genError && (
            <Notice
              tone="err"
              title={genError.kind === "not_configured" ? "No model chosen" : "Generation failed"}
              action={
                genError.kind === "not_configured" && isOwner ? (
                  <Button size="sm" asChild>
                    <Link href="/settings/ai">Open AI settings</Link>
                  </Button>
                ) : undefined
              }
            >
              {genError.message}
              {genError.detail && <span className="mt-1 block font-mono text-xs break-words text-ink-2">{genError.detail}</span>}
            </Notice>
          )}

          <MediaCard
            media={media}
            assets={assets}
            processing={processing}
            copies={copies}
            stripsMetadata={stripsMetadata}
            provenance={provenance as Record<string, FieldSource>}
            conflicts={conflicts}
            altRequired={altBlocking}
            canAlt={!!aiSettings.tasks.vision}
            canImage={!!aiSettings.tasks.image}
            busyAlt={busyAlt}
            onUploaded={uploaded}
            onDismissProcessing={(id) => setProcessing((p) => p.filter((x) => x.id !== id))}
            onRetryCopy={retryCopy}
            onCopyLink={copyLink}
            onRemove={(id) => mutate((p) => ({ ...p, media: ((p.media ?? []) as MediaUI[]).filter((m) => m.id !== id) }))}
            onAltChange={(id, alt) => editField(`/media/${id}/altText`, alt)}
            onDecorative={(id, on) => mutate((p) => ({ ...setAt(p, `/media/${id}/decorative`, on), provenance: markManual((p.provenance ?? {}) as Provenance, `/media/${id}/decorative`) }))}
            onReviewed={review}
            onWriteAlt={writeAlt}
            onResolve={resolve}
            onCreateImage={createImage}
            languages={allLangs}
            onCaptionUploaded={(a) => setAssets((cur) => ({ ...cur, [a.id]: a }))}
            onCaptionsChange={(id, captions) =>
              mutate((p) => ({ ...p, media: ((p.media ?? []) as MediaUI[]).map((m) => (m.id === id && m.type === "video" ? { ...m, captions: captions.length ? captions : undefined } : m)) }))
            }
          />
          {Object.entries(fieldErrors)
            .filter(([k]) => k.startsWith("/media/"))
            .map(([k, msg]) => (
              <Notice key={k} tone="err" title={`${pointerLabel(k, media)} wasn't written`}>
                {msg}
              </Notice>
            ))}

          {/* ---------- content ---------- */}
          <Card>
            <div className="flex items-center gap-1 overflow-x-auto border-b px-3" role="tablist" aria-label="Versions">
              {tabs.map((t) => {
                const badge = tabBadge(t.id);
                const on = t.id === activeTab.id;
                return (
                  <button
                    key={t.id}
                    role="tab"
                    type="button"
                    aria-selected={on}
                    onClick={() => setTab(t.id)}
                    className={cn(
                      "-mb-px inline-flex h-12 shrink-0 items-center gap-2 border-b-2 px-3 text-sm font-semibold whitespace-nowrap transition-colors",
                      on ? "border-accent text-ink" : "border-transparent text-ink-2 hover:text-ink",
                    )}
                  >
                    {t.platform && <PlatformIcon platform={t.platform} />}
                    {t.kind === "language" ? t.label.split(" · ")[0] : t.label}
                    {badge && <span className={cn("size-1.5 rounded-full", badge === "block" ? "bg-err" : "bg-warn")} aria-label={badge === "block" ? "has problems" : "needs review"} />}
                  </button>
                );
              })}
            </div>

            <div role="tabpanel" className="p-5">
              {running ? (
                <>
                  <TabIntro tab={activeTab} onReviewAll={reviewTab} hasUnreviewed={false} />
                  <Progress platforms={platforms} languages={extraLanguages} images={images.filter((m) => !m.decorative).length} />
                </>
              ) : activeTab.kind === "platform" && activeTab.platform ? (
                <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_360px]">
                  <div className="min-w-0">
                    <TabIntro tab={activeTab} onReviewAll={reviewTab} hasUnreviewed={activeTab.fields.some((f) => toReview.includes(f.pointer))} />
                    <PlatformChecks findings={platformFindings.filter((f) => f.platform === activeTab.platform)} primary={primaryLang} onJump={(f) => f.pointer && jump(f.pointer)} />
                    <FieldGroups tab={activeTab} render={renderField} />
                    <PlatformOptions
                      platform={activeTab.platform}
                      pkg={pkg}
                      hasLink={!!linkUrl}
                      images={media.flatMap((m, i) => (m.type === "image" ? [{ assetId: m.assetId, label: `Item ${i + 1}${m.altText ? `: ${m.altText.length > 40 ? `${m.altText.slice(0, 40)}…` : m.altText}` : ""}` }] : []))}
                      onSet={(ptr, v) => mutate((p) => ({ ...setAt(p, ptr, v), provenance: markManual((p.provenance ?? {}) as Provenance, ptr) }))}
                      whatsapp={{ data: waData, loading: waLoading, onRefresh: refreshWhatsApp }}
                    />
                  </div>
                  <aside className="min-w-0 xl:sticky xl:top-6 xl:self-start" aria-label={`${activeTab.label} preview`}>
                    <PreviewColumn
                      post={renderPost(pkg, activeTab.platform, {
                        language: allLangs.includes(previewLang ?? "") ? previewLang! : primaryLang,
                        assets: facts,
                        whatsappTemplate: waTemplate,
                        utm: utmFor(utmSettings, activeTab.platform),
                      })}
                      languages={allLangs}
                      primary={primaryLang}
                      language={allLangs.includes(previewLang ?? "") ? previewLang! : primaryLang}
                      onLanguage={setPreviewLang}
                      brand={brand}
                      assets={assets}
                      link={linkFor(activeTab.platform)}
                      linkState={link.url === linkUrl ? link.state : "idle"}
                    />
                  </aside>
                </div>
              ) : (
                <>
                  <TabIntro tab={activeTab} onReviewAll={reviewTab} hasUnreviewed={activeTab.fields.some((f) => toReview.includes(f.pointer))} />
                  {activeTab.kind === "language" && platforms.length > 0 && (
                    <PlatformChecks findings={platformFindings.filter((f) => f.language === activeTab.language && f.severity !== "info")} primary={primaryLang} onJump={(f) => f.pointer && jump(f.pointer)} />
                  )}
                  <FieldGroups tab={activeTab} render={renderField} />
                </>
              )}

              {activeTab.kind === "main" && !running && (
                <section className="mt-8 border-t pt-6">
                  <h3 className="text-sm font-bold text-ink-2">Disclosure</h3>
                  <div className="mt-3 flex flex-col gap-3">
                    <Toggle
                      label="Made with AI"
                      hint="Turned on when AI writes or creates anything. Platforms that support it label the post."
                      checked={!!disclosure.aiGenerated}
                      onChange={(on) => mutate((p) => setAt(p, "/disclosure/aiGenerated", on))}
                    />
                    <Toggle label="Paid partnership or sponsored" checked={!!disclosure.sponsored} onChange={(on) => mutate((p) => setAt(p, "/disclosure/sponsored", on))} />
                    <Toggle label="Made for kids" hint="YouTube requires this for content aimed at children." checked={!!disclosure.madeForKids} onChange={(on) => mutate((p) => setAt(p, "/disclosure/madeForKids", on))} />
                  </div>
                </section>
              )}
              {issues.length > 0 && activeTab.kind === "main" && !running && hasContent && (
                <details className="mt-6 rounded-lg bg-sunken/60 px-4 py-3 text-sm">
                  <summary className="cursor-pointer font-semibold text-ink-2">{issues.length} structural note{issues.length === 1 ? "" : "s"} from the last save</summary>
                  <ul className="mt-2 flex flex-col gap-1 text-ink-2">
                    {issues.slice(0, 20).map((i) => (
                      <li key={`${i.path}${i.message}`}>
                        <span className="font-mono text-xs">{i.path}</span> {i.message}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          </Card>
        </div>

        <aside className="lg:sticky lg:top-6 lg:self-start">
          <ReviewPanel
            checklist={checklist}
            items={attention}
            summary={summary}
            onJump={jump}
            footer={
              canPublish ? (
                <PublishDialog
                  draftId={draft.id}
                  platforms={platforms}
                  accounts={accounts}
                  groups={groups}
                  settings={publishSettings}
                  canApprove={canApprove}
                  preselect={draft.retryOf?.accountIds ?? []}
                  ensureSaved={ensureSaved}
                  ready={checklist.every((c) => c.done)}
                />
              ) : (
                <p className="text-sm text-ink-2">Your role can write posts but not publish them. An editor or owner publishes.</p>
              )
            }
          />
        </aside>
      </div>
    </>
  );
}

// ---------- pieces ----------
/** Platform findings for the review panel: the same problem on several platforms is one row. */
function groupFindings(fs: Finding[], primary: string): AttentionItem[] {
  const groups = new Map<string, { f: Finding; platforms: PlatformId[] }>();
  for (const f of fs) {
    // Messages name the platform; group by what's wrong and where, not by wording.
    const key = `${f.code}|${f.pointer ?? `platform:${f.platform}`}|${f.language}|${f.pointer ? "" : f.platform}|${f.count ?? ""}`;
    const g = groups.get(key);
    if (g) g.platforms.push(f.platform);
    else groups.set(key, { f, platforms: [f.platform] });
  }
  return [...groups.values()].map(({ f, platforms }) => {
    const lang = f.language !== primary ? ` · ${languageLabel(f.language).split(" · ")[0]}` : "";
    return {
      pointer: f.pointer ?? `platform:${f.platform}`,
      label: `${platforms.map((p) => PLATFORM_INFO[p].name).join(", ")}${lang}`,
      message: f.message,
      tone: f.severity === "error" ? ("block" as const) : ("warn" as const),
    };
  });
}

function FieldGroups({ tab, render }: { tab: ReturnType<typeof buildTabs>[number]; render: (f: ReturnType<typeof buildTabs>[number]["fields"][number]) => React.ReactNode }) {
  const groups: Array<[string, typeof tab.fields]> = [];
  for (const f of tab.fields) {
    const g = groups.find(([name]) => name === f.group);
    if (g) g[1].push(f);
    else groups.push([f.group, [f]]);
  }
  return (
    <div className="flex flex-col gap-8">
      {groups.map(([name, fields]) => (
        <section key={name}>
          {groups.length > 1 && <h3 className="mb-3 text-xs font-bold tracking-wide text-ink-3 uppercase">{name}</h3>}
          <div className="flex flex-col gap-5">{fields.map(render)}</div>
        </section>
      ))}
    </div>
  );
}

function TabIntro({ tab, onReviewAll, hasUnreviewed }: { tab: ReturnType<typeof buildTabs>[number]; onReviewAll: () => void; hasUnreviewed: boolean }) {
  const text =
    tab.kind === "main"
      ? "The main version. Platforms and languages fall back to it for anything left empty."
      : tab.kind === "platform"
        ? `Only what's different on ${tab.label}. Empty fields use the main version.`
        : `Written natively in ${tab.label.split(" · ")[0]}. Empty fields use the main language.`;
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-ink-2">{text}</p>
      {hasUnreviewed && (
        <Button size="sm" variant="ghost" onClick={onReviewAll} title="Marks every AI field on this tab as reviewed. Read them first.">
          <Check aria-hidden />
          I&apos;ve read this tab
        </Button>
      )}
    </div>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-6">
      <span>
        <span className="block text-sm font-semibold">{label}</span>
        {hint && <span className="block text-sm text-ink-2">{hint}</span>}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="num inline-flex items-center gap-2 text-sm text-ink-2" role="status">
      <Loader2 className="size-4 animate-spin text-accent" aria-hidden />
      Writing… {Math.max(0, Math.round((now - since) / 1000))} s
    </span>
  );
}

function Progress({ platforms, languages, images }: { platforms: PlatformId[]; languages: string[]; images: number }) {
  const steps = [
    "Main text, search and tags",
    ...(platforms.length ? [`Versions for ${platforms.map((p) => PLATFORM_INFO[p].name).join(", ")}`] : []),
    ...languages.map((l) => `${languageLabel(l).split(" · ")[0]} version`),
    ...(images ? [`Alt text for ${images} image${images === 1 ? "" : "s"}`] : []),
    "Checks: links, banned phrases, numbers, safety",
  ];
  return (
    <div className="rounded-xl border border-dashed px-5 py-6">
      <p className="font-semibold">Writing your drafts</p>
      <p className="text-sm text-ink-2">Usually 20 seconds to a minute. Local models can take longer. You can leave this page; the result is kept.</p>
      <ul className="mt-4 flex flex-col gap-2">
        {steps.map((s) => (
          <li key={s} className="flex items-center gap-2.5 text-sm">
            <Loader2 className="size-4 animate-spin text-ink-3" aria-hidden />
            {s}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SaveStatus({ state, savedAt, error, onRetry }: { state: SaveState; savedAt: string; error: string | null; onRetry: () => void }) {
  if (state === "saving" || state === "dirty")
    return (
      <span className="inline-flex items-center gap-1.5 text-sm text-ink-2" role="status">
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        Saving…
      </span>
    );
  if (state === "error")
    return (
      <span className="inline-flex items-center gap-2 text-sm text-err" role="alert" title={error ?? undefined}>
        <CloudOff className="size-4" aria-hidden />
        Not saved
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      </span>
    );
  if (state === "conflict") return <span className="text-sm font-semibold text-err">Not saved</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-sm text-ink-2" role="status">
      <Check className="size-4 text-ok" aria-hidden />
      Saved {relativeTime(savedAt)}
    </span>
  );
}

function DraftMenu({ draftId, onDeleted }: { draftId: string; onDeleted: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Menu
        trigger={
          <button type="button" aria-label="Draft actions" className="grid size-9 place-items-center rounded-lg border bg-surface text-ink-2 shadow-xs hover:bg-sunken hover:text-ink">
            <MoreHorizontal className="size-4" />
          </button>
        }
      >
        <MenuItem danger onSelect={() => setConfirm(true)}>
          <Trash2 aria-hidden />
          Delete draft…
        </MenuItem>
      </Menu>
      <Modal open={confirm} onOpenChange={setConfirm} size="sm" title="Delete this draft?" description="Its text is removed for good. Uploaded images and the AI usage record stay.">
        {error && <Notice tone="err" className="mb-4">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <ModalClose asChild>
            <Button variant="ghost">Cancel</Button>
          </ModalClose>
          <Button
            variant="danger-solid"
            onClick={async () => {
              const res = await api(`/api/drafts/${draftId}`, { method: "DELETE" });
              if (!res.ok) return setError(res.message);
              onDeleted();
            }}
          >
            Delete draft
          </Button>
        </div>
      </Modal>
    </>
  );
}
