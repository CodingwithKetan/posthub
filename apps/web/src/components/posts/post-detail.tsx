"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, ChevronDown, Loader2, MoreHorizontal, RotateCcw, ShieldCheck, Undo2 } from "lucide-react";
import { HANDOFF_CODE, PLATFORM_INFO, formatPhone, YOUTUBE_LEAD_NOTE, packageLanguages, renderPost, utmFor, type AssetFacts, type JobStatus, type PlatformId, type UtmSettings, type WhatsAppTemplateDef } from "@posthub/core";
import type { DraftDTO, MediaAssetDTO, PostDTO, PublishJobDTO, WhatsAppJobStats } from "@posthub/db";
import { Comments } from "./comments";
import { HandoffDialog } from "./handoff-dialog";
import { MoveDialog } from "./move-dialog";
import { PostPreview } from "@/components/preview/previews";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Card, Facts, Notice, PageHeader } from "@/components/ui/misc";
import { Modal, ModalClose } from "@/components/ui/modal";
import { PlatformIcon } from "@/components/ui/platform";
import { api } from "@/lib/api";
import { cn, formatDateTime, plural, relativeTime } from "@/lib/utils";
import { HandoffPostBadge, JobStatusBadge, PostStatusBadge } from "./status";

/** Retry codes that mean "waiting", not "failed". */
const WAITING = new Set(["platform_processing", "media_processing", "upload_continuing", "upload_restart", "quota_exceeded", "upload_limit", "sending_continuing", "rate_limited"]);

/** A job waiting for a person to post it by hand (Medium without an API token). */
const isHandoff = (j: PublishJobDTO) => j.status === "needs_verification" && j.lastError?.code === HANDOFF_CODE;

const CANCELABLE: JobStatus[] = ["awaiting_approval", "scheduled", "queued", "retrying"];
const MOVING: JobStatus[] = ["queued", "publishing", "retrying"];

const EVENT_LABEL: Record<string, string> = {
  published: "Sent",
  retryable: "Failed, will retry",
  permanent: "Failed",
  ambiguous: "Couldn’t confirm",
  waiting: "Waiting",
  held: "Held",
  canceled: "Canceled",
  approved: "Approved",
  rescheduled: "Moved",
  retried_by_user: "Retried",
  resolved_posted: "Marked as posted",
  resolved_not_posted: "Marked as not posted",
  worker_lost: "Interrupted",
};

/**
 * One post after it left the composer: how it went on each account, and the actions that fit
 * its state. Refreshes itself while anything is still moving.
 */
export function PostDetail({
  post,
  jobs,
  whatsapp = {},
  waTemplate = null,
  canSeeContacts = false,
  assets,
  brand,
  canPublish,
  canApprove,
  utm,
  workspaceTz,
  results,
}: {
  post: PostDTO;
  jobs: PublishJobDTO[];
  /** Per-recipient counts of WhatsApp jobs, by job id. */
  whatsapp?: Record<string, WhatsAppJobStats>;
  /** The approved template the post uses, for its preview. */
  waTemplate?: WhatsAppTemplateDef | null;
  canSeeContacts?: boolean;
  assets: MediaAssetDTO[];
  brand: string;
  canPublish: boolean;
  canApprove: boolean;
  /** The workspace's UTM rules, so the preview shows the links as they go out. */
  utm?: UtmSettings;
  workspaceTz: string;
  /** The post's numbers (Analytics), rendered on the server. */
  results?: React.ReactNode;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<number | null>(null);

  // Times relative to "now" only after mount, so server and browser render the same HTML.
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  // Poll while something is moving; slower while it's only waiting for its time.
  const moving = jobs.some((j) => MOVING.includes(j.status));
  const soon = jobs.some((j) => j.status === "scheduled" && new Date(j.runAt).getTime() - Date.now() < 10 * 60_000);
  useEffect(() => {
    if (!moving && !soon) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, moving ? 3_000 : 15_000);
    return () => clearInterval(t);
  }, [moving, soon, router]);

  async function act(key: string, path: string, body?: unknown, after?: (data: unknown) => void) {
    setBusy(key);
    setError(null);
    const res = await api(path, { method: "POST", body });
    setBusy(null);
    if (!res.ok) {
      setError(res.message);
      router.refresh();
      return false;
    }
    if (after) after(res.data);
    else router.refresh();
    return true;
  }

  const live = jobs.filter((j) => !j.supersededBy);
  const awaiting = live.some((j) => j.status === "awaiting_approval");
  const nothingSent = live.every((j) => j.attempts === 0 && ["awaiting_approval", "scheduled", "canceled"].includes(j.status)) && live.some((j) => j.status !== "canceled");
  const cancelable = live.filter((j) => CANCELABLE.includes(j.status)).length;
  const failed = live.filter((j) => j.status === "failed");
  const handoffs = live.filter(isHandoff);
  const unsure = live.filter((j) => j.status === "needs_verification" && !isHandoff(j));
  const tz = post.timezone;

  const retryWithEdits = () =>
    act("edits", `/api/posts/${post.id}/retry-with-edits`, undefined, (d) => {
      router.push(`/compose/${(d as { draft: DraftDTO }).draft.id}`);
    });

  const movable = live.filter((j) => (j.status === "scheduled" || j.status === "awaiting_approval") && j.attempts === 0);
  const firstMovable = movable.reduce<string | null>((m, j) => (!m || j.runAt < m ? j.runAt : m), null);

  const actions = (
    <>
      {movable.length > 0 && (canPublish || canApprove) && firstMovable && (
        <MoveDialog postId={post.id} title={post.title || "Untitled post"} at={firstMovable} timezone={workspaceTz} onMoved={() => router.refresh()} />
      )}
      {awaiting && canApprove && (
        <>
          <SendBack postId={post.id} onDone={(draftId) => router.push(draftId ? `/compose/${draftId}` : "/drafts")} />
          <Button variant="primary" disabled={!!busy} onClick={() => act("approve", `/api/posts/${post.id}/approve`)}>
            {busy === "approve" ? <Loader2 className="animate-spin" aria-hidden /> : <ShieldCheck aria-hidden />}
            Approve
          </Button>
        </>
      )}
      {nothingSent && canPublish && !(awaiting && canApprove) && (
        <Button
          disabled={!!busy}
          onClick={() =>
            act("back", `/api/posts/${post.id}/send-back`, { note: "" }, (d) => {
              const id = (d as { draftId: string | null }).draftId;
              router.push(id ? `/compose/${id}` : "/drafts");
            })
          }
        >
          {busy === "back" ? <Loader2 className="animate-spin" aria-hidden /> : <Undo2 aria-hidden />}
          Back to drafts
        </Button>
      )}
      {canPublish && failed.length + unsure.length > 0 && (
        <Button disabled={!!busy} onClick={retryWithEdits}>
          {busy === "edits" && <Loader2 className="animate-spin" aria-hidden />}
          Retry with edits
        </Button>
      )}
      {canPublish && failed.length > 0 && (
        <Button variant="primary" disabled={!!busy} onClick={() => act("retry", `/api/posts/${post.id}/retry-failed`)}>
          {busy === "retry" ? <Loader2 className="animate-spin" aria-hidden /> : <RotateCcw aria-hidden />}
          Retry {failed.length === 1 ? "failed" : `${failed.length} failed`}
        </Button>
      )}
      {canPublish && cancelable > 0 && (
        <Menu
          trigger={
            <Button variant="ghost" aria-label="More actions">
              <MoreHorizontal aria-hidden />
            </Button>
          }
        >
          <MenuItem danger onSelect={() => void act("cancel", `/api/posts/${post.id}/cancel`)}>
            {cancelable === live.length ? "Cancel post" : `Cancel the ${plural(cancelable, "account", "accounts")} not sent yet`}
          </MenuItem>
        </Menu>
      )}
    </>
  );

  return (
    <>
      <PageHeader
        parent={{ href: "/posts", label: "Posts" }}
        title={post.title || "Untitled post"}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {post.status === "needs_verification" && unsure.length === 0 && handoffs.length > 0 ? <HandoffPostBadge /> : <PostStatusBadge status={post.status} />}
            <span>{summaryLine(post, live, now)}</span>
          </span>
        }
        actions={actions}
      />

      <div className="flex flex-col gap-3">
        {error && <Notice tone="err">{error}</Notice>}
        {post.retryOf && (
          <Notice title="This retries an earlier post">
            Only the accounts that failed there are included.{" "}
            <Link href={`/posts/${post.retryOf}`} className="font-semibold text-accent hover:underline">
              See the earlier post
            </Link>
          </Notice>
        )}
        {awaiting && (
          <Notice tone="warn" title="Waiting for approval">
            {canApprove
              ? "Check the preview and each account, then approve. If a planned time has passed by then, that account goes out right away instead."
              : "Nothing goes out until an approver OKs it. They can also send it back to you with a note."}
          </Notice>
        )}
        {handoffs.length > 0 && (
          <Notice tone="neutral" title={`Your turn: post it on ${handoffs.length === 1 ? PLATFORM_INFO[handoffs[0]!.platform].name : `${handoffs.length} accounts`}`}>
            {handoffs[0]!.platform === "medium"
              ? "This Medium profile has no API token, so PostHub got the story ready for you. Copy it into Medium’s editor, publish it there, then paste the story’s link here."
              : "Post it yourself, then paste the link here."}
          </Notice>
        )}
        {unsure.length > 0 && (
          <Notice tone="warn" title={`We couldn’t confirm ${plural(unsure.length, "account", "accounts")}`}>
            The connection broke after the post was handed to the platform, so it may already be live. Look at the account on the platform, then say what you see below. PostHub never resends these on its own, so nothing goes out twice.
          </Notice>
        )}
        {failed.length > 0 && canPublish && (
          <Notice tone="err" title={`${plural(failed.length, "account", "accounts")} failed`}>
            Each one says what went wrong. <b>Retry</b> sends the same post again. <b>Retry with edits</b> opens a new draft for just those accounts.
          </Notice>
        )}
      </div>

      <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex flex-col gap-6">
          <Card>
            <h2 className="border-b px-5 py-3.5 font-bold">
              Accounts <span className="num font-normal text-ink-3">{live.length}</span>
            </h2>
            <ul className="divide-y">
              {jobs.map((j) => (
                <JobRow key={j.id} job={j} tz={tz} now={now} busy={busy} canPublish={canPublish} act={act} stats={whatsapp[j.id]} canSeeContacts={canSeeContacts} />
              ))}
            </ul>
          </Card>

          {results}

          <Card className="px-5 py-2">
            <Facts
              items={[
                ["Planned for", post.scheduledAt ? `${formatDateTime(post.scheduledAt, tz)} · ${tz.replace(/_/g, " ")}` : "Right away"],
                ["Spread", post.spread && live.length > 1 ? "On: accounts go out a few minutes apart" : "Off"],
                ["Approval", post.approval.required ? (post.approval.approvedAt ? `Approved ${formatDateTime(post.approval.approvedAt, tz)}` : "Waiting") : "Not required"],
                ["Created", formatDateTime(post.createdAt, tz)],
              ]}
            />
          </Card>

          <Card>
            <Comments postId={post.id} />
          </Card>
        </div>

        <PreviewCard post={post} assets={assets} brand={brand} waTemplate={waTemplate} utm={utm} />
      </div>
    </>
  );
}

function summaryLine(post: PostDTO, live: PublishJobDTO[], now: number | null): string {
  const counted = live.filter((j) => j.status !== "canceled");
  const sent = counted.filter((j) => j.status === "published").length;
  if (post.status === "scheduled" || post.status === "pending_approval") {
    const first = counted.map((j) => j.runAt).sort()[0];
    return first ? `First account ${formatDateTime(first, post.timezone)}` : "";
  }
  if (post.status === "canceled") return "Nothing more will go out";
  if (counted.length <= 1) return now ? `Updated ${relativeTime(post.updatedAt, now)}` : "";
  return `${sent} of ${counted.length} accounts sent`;
}

function JobRow({
  job: j,
  tz,
  now,
  busy,
  canPublish,
  act,
  stats,
  canSeeContacts,
}: {
  job: PublishJobDTO;
  tz: string;
  now: number | null;
  busy: string | null;
  canPublish: boolean;
  act: (key: string, path: string, body?: unknown) => Promise<boolean>;
  stats?: WhatsAppJobStats;
  canSeeContacts: boolean;
}) {
  const [open, setOpen] = useState(false);
  const handoff = isHandoff(j);
  const name = j.account?.displayName ?? "Removed account";
  const zone = j.account?.timezone || tz;
  const k = (s: string) => `${s}:${j.id}`;

  let line: React.ReactNode;
  if (j.supersededBy) line = "Retried in a newer post";
  else
    switch (j.status) {
      case "published":
        line = (
          <>
            {j.publishAt && now !== null && Date.parse(j.publishAt) > now && j.finishedAt && Date.parse(j.finishedAt) < Date.parse(j.publishAt)
              ? `Uploaded as private. YouTube makes it public ${formatDateTime(j.publishAt, zone)}.`
              : `Sent ${j.finishedAt ? formatDateTime(j.finishedAt, zone) : ""}`}
            {j.result?.url && (
              <>
                {" · "}
                <a href={j.result.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-semibold text-accent hover:underline">
                  View post
                  <ArrowUpRight className="size-3.5" aria-hidden />
                </a>
              </>
            )}
          </>
        );
        break;
      case "awaiting_approval":
      case "scheduled":
        // The spread is explained in the job's notes. A scheduled public YouTube video is
        // uploaded ahead of its time, and YouTube makes it public at the time.
        line = j.publishAt
          ? `Goes public on YouTube ${formatDateTime(j.publishAt, zone)} (uploaded from ${formatDateTime(j.runAt, zone)})`
          : `Goes out ${formatDateTime(j.runAt, zone)}`;
        break;
      case "queued":
      case "publishing":
        line = "Sending now…";
        break;
      case "retrying":
        // Waiting on the platform (processing, a long upload, the daily quota) isn't a failure.
        if (j.lastError && WAITING.has(j.lastError.code)) {
          line = `${j.lastError.message} Next check ${now ? relativeTime(j.runAt, now) : "soon"}.`;
          break;
        }
        line = `Attempt ${j.attempts} of ${j.maxAttempts} didn’t go through. Trying again ${now ? relativeTime(j.runAt, now) : "soon"}.`;
        break;
      case "failed":
        line = j.lastError?.class === "permanent" ? "Stopped. Sending again as-is would fail the same way." : `Gave up after ${plural(j.attempts, "attempt", "attempts")}.`;
        break;
      case "needs_verification":
        line = handoff ? `Ready for you to post on ${PLATFORM_INFO[j.platform].name}.` : "Handed to the platform, but we couldn’t confirm it arrived.";
        break;
      case "canceled":
        line = "Canceled";
        break;
    }

  // The status line already says when a YouTube video goes public.
  const notes = j.publishAt ? j.notes.filter((n) => n !== YOUTUBE_LEAD_NOTE) : j.notes;
  const showError = j.lastError && !handoff && !["published", "canceled"].includes(j.status) && !(j.status === "retrying" && WAITING.has(j.lastError.code));

  return (
    <li className={cn("px-5 py-4", j.supersededBy && "opacity-60")}>
      <div className="flex gap-3">
        <Avatar name={name} platform={j.platform} size="sm" className="mt-0.5 self-start" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p className="min-w-0 truncate font-semibold">
              {name}
              {j.account?.handle && <span className="ml-1.5 font-normal text-ink-3">{j.account.handle}</span>}
            </p>
            <JobStatusBadge status={j.status} handoff={handoff} />
          </div>
          <p className="mt-0.5 text-sm text-ink-2">{line}</p>
          {stats && stats.total > 0 && <Delivery jobId={j.id} stats={stats} canSeeContacts={canSeeContacts} />}

          {showError && (
            <div className={cn("mt-2 rounded-lg px-3 py-2 text-sm", j.status === "retrying" ? "bg-warn-wash" : "bg-err-wash")}>
              <p className="text-ink">{j.lastError!.message}</p>
              <p className="mt-0.5 font-mono text-xs text-ink-3">{j.lastError!.code}</p>
            </div>
          )}
          {notes.length > 0 && (
            <ul className="mt-2 flex flex-col gap-1 text-sm text-ink-2">
              {notes.map((n) => (
                <li key={n}>· {n}</li>
              ))}
            </ul>
          )}

          {canPublish && !j.supersededBy && (
            <div className="mt-2 flex flex-wrap items-center gap-2 empty:hidden">
              {j.status === "failed" && j.account && j.account.status !== "active" && (
                <Button size="sm" variant="primary" asChild>
                  <Link href={`/accounts/${j.accountId}`}>Fix the account</Link>
                </Button>
              )}
              {j.status === "failed" && (
                <Button size="sm" disabled={!!busy} onClick={() => void act(k("retry"), `/api/jobs/${j.id}/retry`)}>
                  {busy === k("retry") ? <Loader2 className="animate-spin" aria-hidden /> : <RotateCcw aria-hidden />}
                  Retry
                </Button>
              )}
              {handoff && (
                <>
                  <HandoffDialog job={j} disabled={!!busy} />
                  <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void act(k("cancel"), `/api/jobs/${j.id}/cancel`)}>
                    I won’t post it there
                  </Button>
                </>
              )}
              {j.status === "needs_verification" && !handoff && (
                <>
                  <MarkPosted job={j} act={act} busy={busy} />
                  <Button size="sm" disabled={!!busy} onClick={() => void act(k("not"), `/api/jobs/${j.id}/resolve`, { outcome: "not_posted" })}>
                    {busy === k("not") && <Loader2 className="animate-spin" aria-hidden />}
                    It’s not there, send again
                  </Button>
                </>
              )}
              {CANCELABLE.includes(j.status) && (
                <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void act(k("cancel"), `/api/jobs/${j.id}/cancel`)}>
                  Cancel this account
                </Button>
              )}
            </div>
          )}

          {j.history.length > 0 && (
            <div className="mt-2">
              <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="inline-flex items-center gap-1 text-xs font-semibold text-ink-3 hover:text-ink">
                <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
                Activity ({j.history.length})
              </button>
              {open && (
                <ol className="mt-2 flex flex-col gap-1.5 border-l-2 border-rule pl-3 text-xs">
                  {[...j.history].reverse().map((h, i) => (
                    <li key={i}>
                      <span className="font-semibold text-ink">{EVENT_LABEL[h.event] ?? h.event}</span>
                      <span className="text-ink-3">
                        {" · "}
                        {formatDateTime(h.at, zone)}
                        {h.attempt > 0 && ` · attempt ${h.attempt}`}
                        {h.ms !== null && ` · ${(h.ms / 1000).toFixed(1)} s`}
                      </span>
                      {h.message && <p className="text-ink-2">{h.message}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

/** WhatsApp: how many people it went to, and what happened since (from delivery webhooks). */
function Delivery({ jobId, stats: s, canSeeContacts }: { jobId: string; stats: WhatsAppJobStats; canSeeContacts: boolean }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Array<{ to: string; status: string; code: string; message: string }> | null>(null);
  const sent = s.accepted + s.sent + s.delivered + s.read;
  const delivered = s.delivered + s.read;
  const problems = s.failed + s.unconfirmed;
  const items: Array<[string, number, string]> = [
    ["Sent", sent, "bg-accent"],
    ["Delivered", delivered, "bg-ok"],
    ["Read", s.read, "bg-ok"],
    ["Not delivered", s.failed, "bg-err"],
  ];
  async function load() {
    setOpen((o) => !o);
    if (rows) return;
    const res = await api<{ recipients: Array<{ to: string; status: string; code: string; message: string }> }>(`/api/jobs/${jobId}/recipients`);
    setRows(res.ok ? res.data.recipients : []);
  }
  return (
    <div className="mt-2 rounded-lg border px-3 py-2.5">
      <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {items.map(([label, n, dot]) => (
          <div key={label} className="flex items-center gap-1.5">
            <span className={cn("size-1.5 rounded-full", dot)} aria-hidden />
            <dt className="text-ink-2">{label}</dt>
            <dd className="num font-semibold">{n.toLocaleString("en-US")}</dd>
          </div>
        ))}
        {s.unconfirmed > 0 && (
          <div className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-warn" aria-hidden />
            <dt className="text-ink-2">Unconfirmed</dt>
            <dd className="num font-semibold">{s.unconfirmed.toLocaleString("en-US")}</dd>
          </div>
        )}
      </dl>
      <p className="mt-1 text-xs text-ink-3">
        Of {plural(s.total, "person", "people")}. Delivered and read come from WhatsApp’s webhook; without it they stay at “sent”.
      </p>
      {problems > 0 && canSeeContacts && (
        <div className="mt-1.5">
          <button type="button" onClick={load} aria-expanded={open} className="inline-flex items-center gap-1 text-xs font-semibold text-ink-3 hover:text-ink">
            <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
            Who didn’t get it ({problems})
          </button>
          {open && (
            <ul className="mt-1.5 flex flex-col gap-1 text-xs">
              {rows === null ? (
                <li className="text-ink-3">Loading…</li>
              ) : (
                rows.map((r, i) => (
                  <li key={i}>
                    <span className="num font-semibold text-ink">{formatPhone(r.to)}</span> <span className="text-ink-2">{r.message}</span>
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

const POST_LINK_EXAMPLE: Partial<Record<PublishJobDTO["platform"], string>> = {
  telegram: "https://t.me/yourchannel/123",
  facebook: "https://www.facebook.com/…",
  instagram: "https://www.instagram.com/p/…",
};

function MarkPosted({ job, act, busy }: { job: PublishJobDTO; act: (key: string, path: string, body?: unknown) => Promise<boolean>; busy: string | null }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const key = `posted:${job.id}`;
  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      size="sm"
      title="It was posted"
      description="Paste the link to the post if you have it, so it shows up here."
      trigger={
        <Button size="sm" variant="primary" disabled={!!busy}>
          It’s there
        </Button>
      }
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (await act(key, `/api/jobs/${job.id}/resolve`, { outcome: "posted", ...(url.trim() ? { url: url.trim() } : {}) })) setOpen(false);
        }}
      >
        <Field label="Link to the post" hint="Optional">
          {(p) => <Input {...p} type="url" placeholder={POST_LINK_EXAMPLE[job.platform] ?? "https://…"} value={url} onChange={(e) => setUrl(e.target.value)} />}
        </Field>
        <div className="mt-5 flex justify-end gap-2">
          <ModalClose asChild>
            <Button variant="ghost">Cancel</Button>
          </ModalClose>
          <Button type="submit" variant="primary" disabled={busy === key}>
            {busy === key && <Loader2 className="animate-spin" aria-hidden />}
            Mark as posted
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function SendBack({ postId, onDone }: { postId: string; onDone: (draftId: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      title="Send back for changes"
      description="It goes back to drafts with your note on top. Nothing is posted."
      trigger={
        <Button>
          <Undo2 aria-hidden />
          Send back
        </Button>
      }
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          const res = await api<{ draftId: string | null }>(`/api/posts/${postId}/send-back`, { body: { note } });
          setBusy(false);
          if (!res.ok) return setError(res.message);
          setOpen(false);
          onDone(res.data.draftId);
        }}
      >
        <Field label="What needs to change">
          {(p) => <Textarea {...p} rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="The second line overstates the discount…" />}
        </Field>
        {error && (
          <Notice tone="err" className="mt-3">
            {error}
          </Notice>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <ModalClose asChild>
            <Button variant="ghost">Cancel</Button>
          </ModalClose>
          <Button type="submit" variant="primary" disabled={busy || !note.trim()}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            Send back
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** The frozen package as each platform gets it. */
export function PreviewCard({
  post,
  assets,
  brand,
  waTemplate,
  utm,
  heading = "What was scheduled",
  footnote = true,
}: {
  post: PostDTO;
  assets: MediaAssetDTO[];
  brand: string;
  waTemplate: WhatsAppTemplateDef | null;
  utm?: UtmSettings;
  heading?: string;
  footnote?: boolean;
}) {
  const [platform, setPlatform] = useState<PlatformId>(post.platforms[0] ?? "telegram");
  const byId = useMemo(() => Object.fromEntries(assets.map((a) => [a.id, a])), [assets]);
  const facts = useMemo(() => {
    const out: Record<string, AssetFacts> = {};
    for (const a of assets) out[a.id] = { sizeBytes: a.sizeBytes, ...(a.video ? { video: { ...a.video, durationSec: a.durationSec ?? undefined } } : {}) };
    return out;
  }, [assets]);
  const rendered = useMemo(
    () => renderPost(post.package, platform, { assets: facts, language: packageLanguages(post.package).primary, whatsappTemplate: waTemplate, utm: utmFor(utm, platform) }),
    [post.package, platform, facts, waTemplate, utm],
  );

  return (
    <div className="flex flex-col gap-3 lg:sticky lg:top-6">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold tracking-wide text-ink-3 uppercase">{heading}</p>
        {post.platforms.length > 1 && (
          <div className="flex gap-1 rounded-lg bg-sunken p-0.5" role="tablist" aria-label="Preview platform">
            {post.platforms.map((p) => (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={p === platform}
                onClick={() => setPlatform(p)}
                className={cn("grid size-7 place-items-center rounded-md", p === platform ? "bg-surface shadow-card" : "opacity-60 hover:opacity-100")}
                title={PLATFORM_INFO[p].name}
              >
                <PlatformIcon platform={p} />
              </button>
            ))}
          </div>
        )}
      </div>
      <PostPreview post={rendered} brand={brand} assets={byId} link={null} />
      {utmFor(utm, platform) && <p className="text-xs text-ink-3">Links to your own site show their UTM tags.{utm?.content === "account" ? " Each account adds its own utm_content too." : ""}</p>}
      {footnote && <p className="text-xs text-ink-3">Locked when it was scheduled. To change it, use Back to drafts before it goes out, or Retry with edits after.</p>}
    </div>
  );
}
