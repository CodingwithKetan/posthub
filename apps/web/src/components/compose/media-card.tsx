"use client";

import { useRef, useState } from "react";
import { AlertCircle, Captions, Check, CheckCircle2, Copy, Film, ImagePlus, Loader2, MapPinOff, Plus, RotateCcw, Sparkles, Trash2, Upload, Wand2, X } from "lucide-react";
import { ALT_TEXT_PREFERRED, PLATFORM_INFO, formatBytes, formatDuration, graphemeLength, type PlatformId } from "@posthub/core";
import type { MediaAssetDTO } from "@posthub/db";
import { Button } from "@/components/ui/button";
import { Select, Textarea } from "@/components/ui/input";
import { Modal, ModalClose } from "@/components/ui/modal";
import { Card, Notice } from "@/components/ui/misc";
import { Checkbox } from "@/components/ui/checkbox";
import { PlatformIcon } from "@/components/ui/platform";
import { cn } from "@/lib/utils";
import { ConflictBox, SourceBadge, type FieldSource } from "./field-editor";
import { LANGUAGES, languageLabel, type CaptionUI, type MediaImage, type MediaUI, type MediaVideo } from "./model";

const altProblems = (alt: string): string[] => {
  const out: string[] = [];
  if (/^\s*(an? )?(image|picture|photo(graph)?) of\b/i.test(alt)) out.push("Screen readers already say it's an image. Start with what's in it.");
  if (graphemeLength(alt) > ALT_TEXT_PREFERRED) out.push(`Over ${ALT_TEXT_PREFERRED} characters. Some apps cut it off.`);
  if ((alt.match(/#\w/g) ?? []).length > 0) out.push("No hashtags in alt text.");
  return out;
};

/** One item's copy for one platform, as the composer works it out from the rendered posts. */
export type PlatformCopy = { platform: PlatformId; variant: string | null; problem: string | null; unsupported: boolean; role?: "thumbnail" };

type Upload = { key: string; name: string; progress: number };

/** XHR, not fetch: fetch can't report upload progress, and videos are big. */
function sendFile(file: File, onProgress: (p: number) => void): Promise<{ ok: true; asset: MediaAssetDTO } | { ok: false; message: string }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/media");
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      try {
        const body = JSON.parse(xhr.responseText) as { asset?: MediaAssetDTO; error?: { message: string } };
        if (xhr.status < 300 && body.asset) resolve({ ok: true, asset: body.asset });
        else resolve({ ok: false, message: body.error?.message ?? `Upload failed (${xhr.status}).` });
      } catch {
        resolve({ ok: false, message: xhr.status === 413 ? "That file is too large." : `Upload failed (${xhr.status}).` });
      }
    };
    xhr.onerror = () => resolve({ ok: false, message: "The upload was interrupted. Check your connection and try again." });
    xhr.send(file);
  });
}

export function MediaCard({
  media,
  assets,
  processing,
  copies,
  stripsMetadata,
  provenance,
  conflicts,
  altRequired,
  canAlt,
  canImage,
  busyAlt,
  onUploaded,
  onDismissProcessing,
  onRemove,
  onAltChange,
  onDecorative,
  onReviewed,
  onWriteAlt,
  onResolve,
  onCreateImage,
  onRetryCopy,
  onCopyLink,
  languages,
  onCaptionsChange,
  onCaptionUploaded,
}: {
  media: MediaUI[];
  assets: Record<string, MediaAssetDTO | undefined>;
  processing: MediaAssetDTO[];
  copies: Record<string, PlatformCopy[]>;
  stripsMetadata: boolean;
  provenance: Record<string, FieldSource>;
  conflicts: Record<string, { proposed: unknown }>;
  /** Some chosen platform shows alt text and the workspace blocks without it. */
  altRequired: boolean;
  canAlt: boolean;
  canImage: boolean;
  busyAlt: Set<string>;
  onUploaded: (asset: MediaAssetDTO) => void;
  onDismissProcessing: (assetId: string) => void;
  onRemove: (id: string) => void;
  onAltChange: (id: string, alt: string) => void;
  onDecorative: (id: string, on: boolean) => void;
  onReviewed: (pointer: string) => void;
  onWriteAlt: (img: MediaImage) => void;
  onResolve: (pointer: string, use: boolean) => void;
  onCreateImage: (prompt: string, size: string) => Promise<string | null>;
  onRetryCopy: (assetId: string, variant: string) => Promise<void>;
  onCopyLink: (assetId: string, variant: string) => Promise<string | null>;
  /** The post's languages, primary first: offered first for caption files. */
  languages: string[];
  onCaptionsChange: (videoId: string, captions: CaptionUI[]) => void;
  onCaptionUploaded: (asset: MediaAssetDTO) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [creating, setCreating] = useState(false);
  const total = media.length + processing.length;

  async function upload(files: FileList | File[]) {
    setError(null);
    const list = [...files].slice(0, Math.max(0, 20 - total - uploads.length));
    await Promise.all(
      list.map(async (file) => {
        const key = crypto.randomUUID();
        setUploads((u) => [...u, { key, name: file.name, progress: 0 }]);
        const res = await sendFile(file, (p) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, progress: p } : x))));
        setUploads((u) => u.filter((x) => x.key !== key));
        if (!res.ok) return setError(`${file.name}: ${res.message}`);
        if (res.asset.kind !== "caption") return onUploaded(res.asset);
        // A caption file dropped here goes with the video.
        const video = media.find((m): m is MediaVideo => m.type === "video");
        if (!video) return setError(`${file.name}: add the video first, then its caption files.`);
        onCaptionUploaded(res.asset);
        onCaptionsChange(video.id, addTrack(video.captions ?? [], res.asset, languages));
      }),
    );
  }

  const empty = total === 0 && uploads.length === 0;
  return (
    <Card
      className={cn("transition-colors", drag && "border-accent bg-accent-wash/40")}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        if (e.dataTransfer.files.length) upload(e.dataTransfer.files);
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
        <div>
          <h2 className="font-bold">Photos and videos</h2>
          <p className="text-sm text-ink-2">
            Each platform gets its own copy, cropped and sized to fit.{" "}
            {stripsMetadata ? "Location and camera details are removed before anything is stored." : "This workspace keeps photo and video metadata (Settings → Workspace)."}
          </p>
        </div>
        <div className="flex gap-2">
          {canImage && (
            <Button size="sm" variant="ghost" onClick={() => setCreating(true)}>
              <Sparkles aria-hidden />
              Create with AI
            </Button>
          )}
          <Button size="sm" onClick={() => input.current?.click()} disabled={total >= 20}>
            <Upload aria-hidden />
            Upload
          </Button>
          <input
            ref={input}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm"
            multiple
            className="sr-only"
            tabIndex={-1}
            onChange={(e) => e.target.files && upload(e.target.files).then(() => (e.target.value = ""))}
          />
        </div>
      </div>

      <div className="p-5">
        {error && <Notice tone="err" className="mb-4">{error}</Notice>}
        {empty ? (
          <button type="button" onClick={() => input.current?.click()} className="flex w-full flex-col items-center rounded-xl border border-dashed px-6 py-8 text-center hover:border-accent hover:bg-accent-wash/30">
            <ImagePlus className="size-6 text-ink-3" aria-hidden />
            <span className="mt-2 font-semibold">Drop photos or videos here, or click to upload</span>
            <span className="mt-0.5 text-sm text-ink-2">JPEG, PNG, WebP, GIF, MP4, MOV or WebM. The AI can write alt text for photos.</span>
          </button>
        ) : (
          <ul className="flex flex-col divide-y">
            {media.map((item, i) => (
              <li key={item.id} className="grid gap-4 py-4 first:pt-0 last:pb-0 sm:grid-cols-[9rem_minmax(0,1fr)]">
                <Thumb item={item} index={i} asset={assets[item.assetId]} />
                <div className="flex min-w-0 flex-col gap-2">
                  {item.type === "image" ? (
                    <AltEditor
                      img={item}
                      provenance={provenance}
                      conflict={conflicts[`/media/${item.id}/altText`]}
                      altRequired={altRequired}
                      canAlt={canAlt}
                      busy={busyAlt.has(item.id)}
                      onAltChange={onAltChange}
                      onDecorative={onDecorative}
                      onReviewed={onReviewed}
                      onWriteAlt={onWriteAlt}
                      onResolve={onResolve}
                      onRemove={() => onRemove(item.id)}
                      index={i}
                    />
                  ) : (
                    <>
                      <VideoFacts asset={assets[item.assetId]} durationSec={item.durationSec} onRemove={() => onRemove(item.id)} index={i} />
                      <CaptionTracks
                        video={item}
                        assets={assets}
                        languages={languages}
                        onChange={(c) => onCaptionsChange(item.id, c)}
                        onUploaded={onCaptionUploaded}
                      />
                    </>
                  )}
                  <Copies copies={copies[item.id] ?? []} asset={assets[item.assetId]} onRetry={onRetryCopy} onCopyLink={onCopyLink} />
                </div>
              </li>
            ))}
            {processing.map((a) => (
              <li key={a.id} className="flex items-center gap-4 py-4 first:pt-0 last:pb-0">
                <span className="grid aspect-video w-36 shrink-0 place-items-center rounded-lg border bg-sunken">
                  {a.status === "failed" ? <AlertCircle className="size-5 text-err" aria-hidden /> : <Loader2 className="size-5 animate-spin text-ink-3" aria-hidden />}
                </span>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="truncate font-semibold">{a.originalName || "Video"}</p>
                  {a.status === "failed" ? (
                    <p className="text-err">{a.error ?? "Couldn't process this video."}</p>
                  ) : (
                    <p className="text-ink-2">Processing: reading the video and removing location data. Usually a few seconds.</p>
                  )}
                </div>
                {a.status === "failed" && (
                  <Button size="sm" variant="ghost" onClick={() => onDismissProcessing(a.id)} aria-label="Dismiss">
                    <Trash2 aria-hidden />
                  </Button>
                )}
              </li>
            ))}
            {uploads.map((u) => (
              <li key={u.key} className="flex items-center gap-4 py-4 first:pt-0 last:pb-0">
                <span className="grid aspect-video w-36 shrink-0 place-items-center rounded-lg border bg-sunken">
                  <Loader2 className="size-5 animate-spin text-ink-3" aria-hidden />
                </span>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="truncate font-semibold">{u.name}</p>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuenow={Math.round(u.progress * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={`Uploading ${u.name}`}>
                    <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.max(3, u.progress * 100)}%` }} />
                  </div>
                  <p className="num mt-1 text-xs text-ink-3">Uploading… {Math.round(u.progress * 100)}%</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {creating && <CreateImageModal onClose={() => setCreating(false)} onCreate={onCreateImage} />}
    </Card>
  );
}

function Thumb({ item, index, asset }: { item: MediaUI; index: number; asset: MediaAssetDTO | undefined }) {
  const alt = item.type === "image" ? (item.decorative ? "" : item.altText || `Image ${index + 1}, no alt text yet`) : `Video ${index + 1} poster frame`;
  return (
    <div className="relative">
      {/* eslint-disable-next-line @next/next/no-img-element -- authenticated API image, not a static asset */}
      <img src={`/api/media/${item.assetId}?size=thumb`} alt={alt} className="aspect-square w-full rounded-lg border bg-sunken object-cover" />
      <span className="num absolute top-1.5 left-1.5 rounded-md bg-ink/70 px-1.5 text-xs font-semibold text-white">{index + 1}</span>
      {item.type === "video" && (
        <span className="num absolute right-1.5 bottom-1.5 inline-flex items-center gap-1 rounded-md bg-ink/75 px-1.5 text-xs font-semibold text-white">
          <Film className="size-3" aria-hidden />
          {formatDuration(item.durationSec)}
        </span>
      )}
      {asset?.metadataStripped && (
        <span className="absolute right-1.5 top-1.5 grid size-6 place-items-center rounded-md bg-ink/70 text-white" title="Location and camera details removed">
          <MapPinOff className="size-3.5" aria-label="Location removed" />
        </span>
      )}
    </div>
  );
}

function AltEditor({
  img,
  index,
  provenance,
  conflict,
  altRequired,
  canAlt,
  busy,
  onAltChange,
  onDecorative,
  onReviewed,
  onWriteAlt,
  onResolve,
  onRemove,
}: {
  img: MediaImage;
  index: number;
  provenance: Record<string, FieldSource>;
  conflict: { proposed: unknown } | undefined;
  altRequired: boolean;
  canAlt: boolean;
  busy: boolean;
  onAltChange: (id: string, alt: string) => void;
  onDecorative: (id: string, on: boolean) => void;
  onReviewed: (pointer: string) => void;
  onWriteAlt: (img: MediaImage) => void;
  onResolve: (pointer: string, use: boolean) => void;
  onRemove: () => void;
}) {
  const ptr = `/media/${img.id}/altText`;
  const problems = img.decorative ? [] : altProblems(img.altText);
  const missing = !img.decorative && !img.altText.trim();
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`alt-${img.id}`} className="text-sm font-semibold">
          Alt text
        </label>
        <SourceBadge source={img.altText ? provenance[ptr] : undefined} onReviewed={() => onReviewed(ptr)} />
        <span className={cn("num ml-auto text-xs", graphemeLength(img.altText) > ALT_TEXT_PREFERRED ? "text-warn" : "text-ink-3")}>
          {graphemeLength(img.altText)} / {ALT_TEXT_PREFERRED}
        </span>
      </div>
      <Textarea
        id={`alt-${img.id}`}
        rows={2}
        value={img.altText}
        disabled={img.decorative}
        onChange={(e) => onAltChange(img.id, e.target.value)}
        placeholder={img.decorative ? "Decorative: screen readers skip it" : "What's in the picture? Include any text it shows."}
        maxLength={1000}
        aria-invalid={(missing && altRequired) || undefined}
        className="field-sizing-content"
      />
      {problems.map((p) => (
        <p key={p} className="text-sm text-warn">
          {p}
        </p>
      ))}
      {conflict && <ConflictBox current={img.altText} proposed={conflict.proposed} onUse={() => onResolve(ptr, true)} onKeep={() => onResolve(ptr, false)} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-ink-2">
          <Checkbox checked={img.decorative} onCheckedChange={(on) => onDecorative(img.id, on === true)} />
          Decorative, no description needed
        </label>
        <span className="ml-auto flex gap-1">
          {canAlt && !img.decorative && (
            <Button size="sm" variant="ghost" onClick={() => onWriteAlt(img)} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Wand2 aria-hidden />}
              {busy ? "Looking…" : img.altText ? "Rewrite with AI" : "Write with AI"}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onRemove} aria-label={`Remove image ${index + 1}`}>
            <Trash2 aria-hidden />
          </Button>
        </span>
      </div>
    </>
  );
}

function VideoFacts({ asset, durationSec, onRemove, index }: { asset: MediaAssetDTO | undefined; durationSec: number; onRemove: () => void; index: number }) {
  const v = asset?.video;
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{asset?.originalName || `Video ${index + 1}`}</p>
        <p className="num text-sm text-ink-2">
          {[asset ? `${asset.width}×${asset.height}` : null, formatDuration(durationSec), asset ? formatBytes(asset.sizeBytes) : null, v ? `${v.videoCodec.toUpperCase()}${v.audioCodec ? ` + ${v.audioCodec.toUpperCase()}` : ", no sound"}` : null]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="mt-1 text-sm text-ink-3">Videos don&apos;t take alt text. Add caption files below for YouTube.</p>
      </div>
      <Button size="sm" variant="ghost" onClick={onRemove} aria-label={`Remove video ${index + 1}`}>
        <Trash2 aria-hidden />
      </Button>
    </div>
  );
}

/** A new track for an uploaded file, in the first of the post's languages that has none yet. */
function addTrack(tracks: CaptionUI[], asset: MediaAssetDTO, languages: string[]): CaptionUI[] {
  const used = new Set(tracks.map((t) => t.language));
  const language = [...languages, ...LANGUAGES].find((l) => !used.has(l)) ?? languages[0] ?? "en";
  return [...tracks, { assetId: asset.id, format: asset.caption?.format ?? (asset.mimeType === "text/vtt" ? "vtt" : "srt"), language }];
}

/**
 * Caption files for the video, one per language. Only YouTube uses them; without one, YouTube
 * makes automatic captions.
 */
function CaptionTracks({
  video,
  assets,
  languages,
  onChange,
  onUploaded,
}: {
  video: MediaVideo;
  assets: Record<string, MediaAssetDTO | undefined>;
  languages: string[];
  onChange: (c: CaptionUI[]) => void;
  onUploaded: (asset: MediaAssetDTO) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tracks = video.captions ?? [];
  const options = [...new Set([...languages, ...LANGUAGES, ...tracks.map((t) => t.language)])];

  async function add(file: File) {
    setError(null);
    setBusy(true);
    const res = await sendFile(file, () => undefined);
    setBusy(false);
    if (!res.ok) return setError(`${file.name}: ${res.message}`);
    if (res.asset.kind !== "caption") return setError(`${file.name} isn’t a caption file. Use an .srt or .vtt file.`);
    onUploaded(res.asset);
    onChange(addTrack(tracks, res.asset, languages));
  }

  return (
    <div className="rounded-lg border px-3 py-2.5">
      <div className="flex items-center gap-2">
        <Captions className="size-4 text-ink-3" aria-hidden />
        <p className="text-sm font-semibold">Captions</p>
        <span className="hidden text-xs whitespace-nowrap text-ink-3 sm:inline">YouTube only</span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => fileInput.current?.click()} disabled={busy || tracks.length >= 20}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />}
          {busy ? "Uploading…" : "Add .srt or .vtt"}
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept=".srt,.vtt,text/vtt,application/x-subrip"
          className="sr-only"
          tabIndex={-1}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void add(f);
          }}
        />
      </div>
      {tracks.length === 0 ? (
        <p className="mt-1 text-sm text-ink-3">None added. YouTube makes automatic captions when it can.</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-1.5">
          {tracks.map((t, i) => {
            const facts = assets[t.assetId]?.caption;
            const dup = tracks.findIndex((x) => x.language === t.language) !== i;
            const long = facts && facts.endSec > video.durationSec + 5;
            return (
              <li key={t.assetId} className="flex flex-wrap items-center gap-2 text-sm">
                <Select
                  value={t.language}
                  aria-label={`Language of caption file ${i + 1}`}
                  className="h-8 w-36 sm:w-44"
                  onChange={(e) => onChange(tracks.map((x, j) => (j === i ? { ...x, language: e.target.value } : x)))}
                >
                  {options.map((l) => (
                    <option key={l} value={l}>
                      {languageLabel(l)}
                    </option>
                  ))}
                </Select>
                <span className="num min-w-0 flex-1 text-ink-2">
                  <span className="block truncate">{assets[t.assetId]?.originalName || `Captions.${t.format}`}</span>
                  {facts && <span className="block text-xs text-ink-3">{`${facts.cues.toLocaleString("en-US")} lines · to ${formatDuration(facts.endSec)}`}</span>}
                </span>
                <Button size="sm" variant="ghost" onClick={() => onChange(tracks.filter((_, j) => j !== i))} aria-label={`Remove ${languageLabel(t.language)} captions`}>
                  <X aria-hidden />
                </Button>
                {dup && <p className="basis-full text-xs text-err">Two files are set to {languageLabel(t.language)}. YouTube takes one per language.</p>}
                {long && <p className="basis-full text-xs text-warn">These captions run past the end of the video. Is it the right file?</p>}
              </li>
            );
          })}
        </ul>
      )}
      {error && <p className="mt-1 text-xs text-err">{error}</p>}
    </div>
  );
}

function Copies({
  copies,
  asset,
  onRetry,
  onCopyLink,
}: {
  copies: PlatformCopy[];
  asset: MediaAssetDTO | undefined;
  onRetry: (assetId: string, variant: string) => Promise<void>;
  onCopyLink: (assetId: string, variant: string) => Promise<string | null>;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  if (!copies.length) return null;
  return (
    <div className="mt-1 rounded-lg bg-sunken/60 px-3 py-2">
      <p className="mb-1 text-xs font-semibold text-ink-2">Copy for each platform</p>
      <ul className="flex flex-col gap-1">
        {copies.map((c) => {
          const v = c.variant ? asset?.variants.find((x) => x.key === c.variant) : undefined;
          const name = `${PLATFORM_INFO[c.platform].name}${c.role === "thumbnail" ? " thumbnail" : ""}`;
          let status: React.ReactNode;
          if (c.unsupported) status = <span className="text-ink-3">Not posted here</span>;
          else if (c.problem) status = <span className="text-err">{c.problem}</span>;
          else if (!v || v.status === "pending" || v.status === "processing")
            status = (
              <span className="inline-flex items-center gap-1.5 text-ink-2">
                <Loader2 className="size-3 animate-spin" aria-hidden />
                Preparing…
              </span>
            );
          else if (v.status === "failed")
            status = (
              <span className="inline-flex flex-wrap items-center gap-2 text-err">
                {v.error ?? "Failed"}
                <button type="button" onClick={() => asset && onRetry(asset.id, v.key)} className="inline-flex items-center gap-1 font-semibold text-accent hover:underline">
                  <RotateCcw className="size-3" aria-hidden />
                  Try again
                </button>
              </span>
            );
          else
            status = (
              <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 text-ink-2">
                <CheckCircle2 className="size-3.5 text-ok" aria-hidden />
                <span className="num">
                  {v.width}×{v.height} · {formatBytes(v.sizeBytes ?? 0)}
                </span>
                {v.notes[0] && <span className="text-ink-3">{v.notes.join(" ")}</span>}
                <button
                  type="button"
                  className="inline-flex items-center gap-1 font-semibold text-accent hover:underline"
                  title="A signed link that works without signing in for 1 hour. This is how Instagram fetches media."
                  onClick={async () => {
                    if (!asset) return;
                    setLinkError(null);
                    const err = await onCopyLink(asset.id, v.key);
                    if (err) setLinkError(err);
                    else {
                      setCopied(v.key);
                      setTimeout(() => setCopied(null), 1600);
                    }
                  }}
                >
                  {copied === v.key ? <Check className="size-3" aria-hidden /> : <Copy className="size-3" aria-hidden />}
                  {copied === v.key ? "Copied" : "Public link"}
                </button>
              </span>
            );
          return (
            <li key={`${c.platform}${c.variant}`} className="flex items-start gap-2 text-sm">
              <span className="inline-flex w-28 shrink-0 items-center gap-1.5 font-medium">
                <PlatformIcon platform={c.platform} className="size-3.5" />
                {name}
              </span>
              <span className="min-w-0 flex-1">{status}</span>
            </li>
          );
        })}
      </ul>
      {linkError && <p className="mt-1 text-sm text-err">{linkError}</p>}
    </div>
  );
}

function CreateImageModal({ onClose, onCreate }: { onClose: () => void; onCreate: (prompt: string, size: string) => Promise<string | null> }) {
  const [prompt, setPrompt] = useState("");
  const [size, setSize] = useState("1024x1024");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title="Create an image" description="The image is added to this post. AI images are labelled as AI-made where the platform supports it.">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setPending(true);
          setError(null);
          const err = await onCreate(prompt, size);
          setPending(false);
          if (err) setError(err);
          else onClose();
        }}
        className="flex flex-col gap-4"
      >
        {error && <Notice tone="err">{error}</Notice>}
        <Textarea aria-label="Describe the image" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={2000} placeholder="A glass of masala chai on a rain-streaked café window ledge, warm evening light" autoFocus />
        <div role="radiogroup" aria-label="Shape" className="flex gap-2">
          {[
            ["1024x1024", "Square"],
            ["1024x1536", "Portrait"],
            ["1536x1024", "Landscape"],
          ].map(([v, label]) => (
            <label key={v} className={cn("inline-flex h-8 cursor-pointer items-center rounded-lg border px-3 text-sm font-medium has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/10", size === v ? "border-accent bg-accent-wash text-accent" : "hover:bg-sunken")}>
              <input type="radio" name="size" value={v} checked={size === v} onChange={() => setSize(v!)} className="sr-only" />
              {label}
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <ModalClose asChild>
            <Button variant="ghost">Cancel</Button>
          </ModalClose>
          <Button type="submit" variant="primary" disabled={pending || prompt.trim().length < 5}>
            {pending ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />}
            {pending ? "Creating…" : "Create image"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
