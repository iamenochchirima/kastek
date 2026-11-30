import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiUrl } from "@/lib/server-api";

type Reply = {
  id: string;
  body: string;
  state: "draft" | "pending" | "sending" | "sent" | "failed" | "unknown" | "suppressed";
  providerReplyId: string | null;
  createdAt: string;
  sentAt: string | null;
  errorCode: string | null;
};
type Comment = {
  id: string;
  connectionId: string;
  connectionName: string;
  agentId: string;
  provider: "facebook" | "instagram";
  providerPostId: string;
  parentProviderCommentId: string | null;
  authorName: string | null;
  body: string;
  permalink: string | null;
  occurredAt: string | null;
  updatedAt: string;
  state: "received" | "drafting" | "awaiting_review" | "replied" | "failed" | "unknown" | "hidden" | "deleted";
  lastErrorCode: string | null;
  draft: Reply | null;
  lastReply: Reply | null;
};
type Payload = { targetAgentId: string | null; comments: Comment[]; nextCursor: string | null; canManage?: boolean };

const stateLabel: Record<Comment["state"], string> = {
  received: "New",
  drafting: "Drafting",
  awaiting_review: "Needs review",
  replied: "Replied",
  failed: "Failed",
  unknown: "Outcome unknown",
  hidden: "Hidden",
  deleted: "Deleted",
};

function timeLabel(value: string | null) {
  return value
    ? new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : "Time unavailable";
}

export default function CommentsDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [provider, setProvider] = useState("");
  const [state, setState] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const agentsBase = (import.meta.env.VITE_AGENTS_APP_URL ?? "").replace(/\/+$/, "");

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    setError("");
    const query = new URLSearchParams({
      ...(provider ? { provider } : {}),
      ...(state ? { state } : {}),
    });
    fetch(apiUrl(`/api/comments?${query}`), { credentials: "include", cache: "no-store" })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Failed to load comments");
        if (live) setPayload(body as Payload);
      })
      .catch((cause) => { if (live) setError(cause instanceof Error ? cause.message : "Failed to load comments"); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [open, provider, state, revision]);

  async function draft(comment: Comment) {
    setBusyId(comment.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(apiUrl(`/api/comments/${encodeURIComponent(comment.id)}/draft`), {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Failed to draft a reply");
      setEditing((current) => ({ ...current, [comment.id]: body.reply.body }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to draft a reply");
    } finally { setBusyId(null); }
  }

  async function send(comment: Comment) {
    const text = (editing[comment.id] ?? "").trim();
    if (!text) return;
    setBusyId(comment.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(apiUrl(`/api/comments/${encodeURIComponent(comment.id)}/reply`), {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, requestKey: crypto.randomUUID() }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Failed to send the reply");
      setEditing((current) => ({ ...current, [comment.id]: "" }));
      setNotice("Reply sent");
      setRevision((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to send the reply");
    } finally { setBusyId(null); }
  }

  const agentHref = payload?.targetAgentId && agentsBase
    ? `${agentsBase}/app/agents/${payload.targetAgentId}?section=inbox&tab=comments`
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Comments</DialogTitle>
          <DialogDescription className="sr-only">Public comments handled by the linked agent.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Filter comments by channel" className="h-9 rounded-md border border-border bg-background px-2 text-sm" value={provider} onChange={(event) => setProvider(event.target.value)}>
            <option value="">All channels</option>
            <option value="facebook">Facebook</option>
            <option value="instagram">Instagram</option>
          </select>
          <select aria-label="Filter comments by state" className="h-9 rounded-md border border-border bg-background px-2 text-sm" value={state} onChange={(event) => setState(event.target.value)}>
            <option value="">All states</option>
            <option value="received">New</option>
            <option value="awaiting_review">Needs review</option>
            <option value="replied">Replied</option>
            <option value="failed">Failed</option>
            <option value="unknown">Outcome unknown</option>
          </select>
          {agentHref ? <Button asChild size="sm" variant="outline" className="ml-auto"><a href={agentHref} target="_blank" rel="noreferrer">Open in Agents</a></Button> : null}
        </div>
        {error ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p> : null}
        {notice ? <p role="status" className="rounded-lg border border-status-success/30 bg-status-success-soft px-3 py-2 text-sm text-status-success">{notice}</p> : null}
        {loading && !payload ? <div className="space-y-2 py-4"><div className="h-16 animate-pulse rounded-lg bg-secondary" /><div className="h-16 animate-pulse rounded-lg bg-secondary" /></div> : null}
        {!loading && payload && !payload.comments.length ? <p className="py-8 text-center text-sm text-muted-foreground">{provider || state ? "No matching comments" : "No comments yet"}</p> : null}
        {payload?.comments.length ? <ul className="divide-y divide-border rounded-lg border border-border">
          {payload.comments.map((comment) => <li key={comment.id} className="space-y-2 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{comment.provider === "facebook" ? "Facebook" : "Instagram"}</span>
              <span className="text-sm font-medium">{comment.authorName || "Comment"}</span>
              <span className="ml-auto text-xs text-muted-foreground">{timeLabel(comment.occurredAt ?? comment.updatedAt)}</span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">{stateLabel[comment.state]}</span>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm leading-6">{comment.body}</p>
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span>{comment.connectionName}</span>
              {comment.permalink ? <a className="underline underline-offset-2" href={comment.permalink} target="_blank" rel="noreferrer">Open post</a> : null}
              {comment.lastErrorCode === "provider_acknowledgement_unknown" ? <span>Provider did not confirm the last reply</span> : null}
            </div>
            {payload.canManage && comment.state !== "replied" && comment.state !== "deleted" ? (
              <div className="space-y-2 border-t border-border pt-3">
                <Textarea aria-label={`Reply to ${comment.authorName || "comment"}`} rows={2} maxLength={8000}
                  value={editing[comment.id] ?? ""} disabled={busyId === comment.id}
                  placeholder="Write a public reply..." onChange={(event) => setEditing((current) => ({ ...current, [comment.id]: event.target.value }))} />
                <div className="flex flex-wrap justify-end gap-2">
                  <Button size="sm" variant="outline" disabled={busyId === comment.id} onClick={() => void draft(comment)}>
                    {busyId === comment.id ? "Working..." : "Draft with agent"}
                  </Button>
                  <Button size="sm" disabled={busyId === comment.id || !(editing[comment.id] ?? "").trim()} onClick={() => void send(comment)}>
                    {busyId === comment.id ? "Sending..." : "Send reply"}
                  </Button>
                </div>
              </div>
            ) : null}
          </li>)}
        </ul> : null}
        {payload && !agentHref ? <p className="text-xs text-muted-foreground">The Growth assistant is not provisioned for this workspace.</p> : null}
      </DialogContent>
    </Dialog>
  );
}
