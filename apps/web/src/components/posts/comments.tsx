"use client";

import { useEffect, useState } from "react";
import { Loader2, MessageSquare } from "lucide-react";
import type { PostCommentDTO } from "@posthub/db";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { api } from "@/lib/api";
import { cn, relativeTime } from "@/lib/utils";

/**
 * The conversation about a post between whoever wrote it and whoever approves it. Comments stay
 * with the draft too, so they're still there after "send back" and the next submit.
 */
export function Comments({ postId, initial, className, compact }: { postId: string; initial?: PostCommentDTO[]; className?: string; compact?: boolean }) {
  const [comments, setComments] = useState<PostCommentDTO[] | null>(initial ?? null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initial) return;
    let stop = false;
    void api<{ comments: PostCommentDTO[] }>(`/api/posts/${postId}/comments`).then((r) => {
      if (stop) return;
      if (r.ok) setComments(r.data.comments);
      else setError(r.message);
    });
    return () => {
      stop = true;
    };
  }, [postId, initial]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    setError(null);
    const r = await api<{ comment: PostCommentDTO }>(`/api/posts/${postId}/comments`, { body: { body } });
    setBusy(false);
    if (!r.ok) return setError(r.fields.body ?? r.message);
    setComments((c) => [...(c ?? []), r.data.comment]);
    setBody("");
  }

  return (
    <section aria-label="Comments" className={cn("flex flex-col", className)}>
      {!compact && (
        <h2 className="flex items-center gap-2 border-b px-5 py-3.5 font-bold">
          Comments {comments && comments.length > 0 && <span className="num font-normal text-ink-3">{comments.length}</span>}
        </h2>
      )}
      <div className={cn("flex flex-col gap-4", compact ? "pb-3" : "px-5 py-4")}>
        {comments === null && !error && (
          <p className="flex items-center gap-2 text-sm text-ink-3">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Loading comments…
          </p>
        )}
        {comments?.length === 0 && (
          <p className="flex items-center gap-2 text-sm text-ink-3">
            <MessageSquare className="size-4" aria-hidden /> No comments yet. Ask a question or leave a note for the approver.
          </p>
        )}
        {comments && comments.length > 0 && (
          <ol className="flex flex-col gap-4">
            {comments.map((c) => (
              <li key={c.id} className="flex gap-3">
                <Avatar name={c.author.name} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm">
                    <span className="font-semibold">{c.mine ? "You" : c.author.name}</span>{" "}
                    <time dateTime={c.createdAt} title={new Date(c.createdAt).toLocaleString("en-IN")} className="text-ink-3">
                      {relativeTime(c.createdAt)}
                    </time>
                  </p>
                  <p className="mt-0.5 text-sm break-words whitespace-pre-wrap text-ink">{c.body}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
        <form onSubmit={send} className="flex flex-col gap-2">
          <label htmlFor={`comment-${postId}`} className="sr-only">
            Add a comment
          </label>
          <Textarea
            id={`comment-${postId}`}
            rows={2}
            value={body}
            maxLength={2000}
            placeholder="Add a comment…"
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send(e);
            }}
            aria-invalid={!!error}
          />
          {error && (
            <p role="alert" className="text-sm text-err">
              {error}
            </p>
          )}
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy || !body.trim()}>
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              Comment
            </Button>
          </div>
        </form>
      </div>
    </section>
  );
}
