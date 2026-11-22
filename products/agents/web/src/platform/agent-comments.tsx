import { useEffect, useRef, useState, type FormEvent } from "react";
import { PiArrowLeft, PiChatCircleDots, PiPaperPlaneTilt, PiSparkle } from "react-icons/pi";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, hasPermission, message, organizationPath } from "./api";
import { ErrorMessage, Loading, useWorkspace } from "./shell";
import { CommentPolicyDialog, type CommentPolicy } from "./comment-policy-dialog";
import "./agent-comments.css";

type ReplyState = "draft" | "pending" | "sending" | "sent" | "failed" | "unknown" | "suppressed";
type CommentState = "received" | "drafting" | "awaiting_review" | "replied" | "failed" | "unknown" | "hidden" | "deleted";
type ReplyOrigin = "human" | "agent" | "auto" | "shadow";
type CommentReply = { id: string; body: string; state: ReplyState; origin: ReplyOrigin; providerReplyId: string | null; createdBy: string | null; reviewedBy: string | null; createdAt: string; sentAt: string | null; errorCode: string | null };
type CommentSummary = { id: string; connectionId: string; connectionName: string; agentId: string; provider: "facebook" | "instagram"; providerPostId: string; parentProviderCommentId: string | null; authorName: string | null; body: string; permalink: string | null; occurredAt: string | null; updatedAt: string; state: CommentState; lastErrorCode: string | null; draft: CommentReply | null; lastReply: CommentReply | null };
type CommentDetail = Omit<CommentSummary, "draft" | "lastReply"> & { replies: CommentReply[] };

const stateLabels: Record<CommentState, string> = { received: "New", drafting: "Drafting", awaiting_review: "Needs review", replied: "Replied", failed: "Failed", unknown: "Outcome unknown", hidden: "Hidden", deleted: "Deleted" };
const providerLabels = { facebook: "Facebook", instagram: "Instagram" } as const;
const timeLabel = (value: string | null) => value ? new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "Time unavailable";
const replyLabel = (reply: CommentReply) => reply.state === "sent" ? (reply.origin === "auto" ? "Sent automatically" : "Sent") : reply.state === "failed" ? "Failed" : reply.state === "unknown" ? "Outcome unknown" : reply.state === "draft" ? (reply.origin === "shadow" ? "Shadow draft" : reply.origin === "agent" ? "Agent draft" : "Draft") : "Sending";

export function AgentComments({ organizationId, agentId }: { organizationId: string; agentId: string }) {
  const { session } = useWorkspace();
  const base = `${organizationPath(organizationId)}/agents/${encodeURIComponent(agentId)}/comments`;
  const workspace = session.organizations.find(organization => organization.id === organizationId);
  const canReply = hasPermission(workspace, "comments.reply");
  const canManagePolicy = hasPermission(workspace, "comments.auto_reply");
  const [items, setItems] = useState<CommentSummary[] | null>(null), [cursor, setCursor] = useState<string | null>(null);
  const [provider, setProvider] = useState(""), [state, setState] = useState("");
  const [selected, setSelected] = useState(""), [detail, setDetail] = useState<CommentDetail | null>(null);
  const [error, setError] = useState(""), [listError, setListError] = useState(""), [detailError, setDetailError] = useState("");
  const [busy, setBusy] = useState(false), [body, setBody] = useState(""), [requestKey, setRequestKey] = useState<string | null>(null);
  const [policy, setPolicy] = useState<CommentPolicy | null>(null), [policyOpen, setPolicyOpen] = useState(false);
  const selectedRef = useRef(selected); selectedRef.current = selected;

  async function loadList(cursorValue?: string) {
    const path = `${base}?${new URLSearchParams({ ...(provider ? { provider } : {}), ...(state ? { state } : {}), ...(cursorValue ? { cursor: cursorValue } : {}) })}`;
    const result = await api<{ comments: CommentSummary[]; nextCursor: string | null }>(path);
    setItems(current => cursorValue ? [...new Map([...(current ?? []), ...result.comments].map(comment => [comment.id, comment])).values()] : result.comments);
    setCursor(result.nextCursor); setListError("");
  }
  useEffect(() => {
    let live = true; setItems(null); setCursor(null); setListError("");
    api<{ comments: CommentSummary[]; nextCursor: string | null }>(`${base}?${new URLSearchParams({ ...(provider ? { provider } : {}), ...(state ? { state } : {}) })}`)
      .then(result => { if (live) { setItems(result.comments); setCursor(result.nextCursor); } })
      .catch(reason => { if (live) setListError(message(reason)); });
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void loadList().catch(reason => { if (live) setListError(message(reason)); });
    }, 15000);
    return () => { live = false; window.clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, provider, state]);
  useEffect(() => {
    let live = true;
    api<{ policy: CommentPolicy }>(`${base}/policy`).then(result => { if (live) setPolicy(result.policy); }).catch(() => { if (live) setPolicy(null); });
    return () => { live = false; };
  }, [base]);
  useEffect(() => {
    if (!selected) { setDetail(null); return; }
    let live = true, running = false;
    const load = async () => {
      if (running) return; running = true;
      try {
        const result = await api<{ comment: CommentDetail }>(`${base}/${encodeURIComponent(selected)}`);
        if (live && selectedRef.current === selected) { setDetail(result.comment); setDetailError(""); }
      } catch (reason) { if (live) setDetailError(message(reason)); }
      finally { running = false; }
    };
    void load();
    const timer = window.setInterval(() => { void load(); }, 5000);
    return () => { live = false; window.clearInterval(timer); };
  }, [base, selected]);
  useEffect(() => {
    if (!detail) return;
    const draft = detail.replies.find(reply => reply.state === "draft");
    setBody(draft?.body ?? (detail.state === "awaiting_review" ? body : ""));
    setRequestKey(null);
    // Selection owns the editor contents; later polls must not overwrite an edit in progress.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id]);
  function selectComment(id: string) { setSelected(id); setDetail(null); setDetailError(""); setError(""); }
  async function draft() {
    if (!detail || busy) return;
    setBusy(true); setError("");
    try {
      const result = await api<{ reply: CommentReply }>(`${base}/${encodeURIComponent(detail.id)}/draft`, {});
      setBody(result.reply.body);
      setDetail(current => current ? { ...current, state: "awaiting_review", replies: [result.reply, ...current.replies.filter(reply => reply.id !== result.reply.id)] } : current);
      toast.success("Draft ready");
    } catch (reason) { setError(message(reason)); }
    finally { setBusy(false); }
  }
  async function send(event: FormEvent) {
    event.preventDefault();
    if (!detail || busy || !body.trim()) return;
    const key = requestKey ?? crypto.randomUUID();
    setRequestKey(key); setBusy(true); setError("");
    try {
      const result = await api<{ reply: CommentReply }>(`${base}/${encodeURIComponent(detail.id)}/replies`, { body: body.trim(), requestKey: key });
      setDetail(current => current ? { ...current, state: "replied", replies: [result.reply, ...current.replies.filter(reply => reply.id !== result.reply.id)] } : current);
      setBody(""); setRequestKey(null);
      toast.success("Reply sent");
      await loadList().catch(() => undefined);
    } catch (reason) {
      const ambiguous = reason instanceof ApiError && /UNKNOWN|UNAVAILABLE|OUTCOME/.test(reason.code ?? "");
      if (!ambiguous) setRequestKey(null);
      setError(message(reason));
    } finally { setBusy(false); }
  }
  const active = Boolean(provider || state);
  return <section className="agent-comments-page">
    <div className={`agent-comments-layout ${selected ? "has-selection" : ""}`}>
      <div className="agent-comments-queue">
        <header className="agent-comments-heading agent-comments-heading-row"><div><h2>Comments</h2><p>Public comments on connected posts.</p></div><div className="agent-comments-policy"><span className="agent-comment-policy-state" data-mode={policy?.mode ?? "draft"}>{policy?.mode === "auto" ? "Automatic" : policy?.mode === "shadow" ? "Shadow" : "Draft only"}</span><Button size="sm" variant="outline" onClick={() => setPolicyOpen(true)}>Policy</Button></div></header>
        <div className="agent-comments-filters">
          <select aria-label="Filter comments by provider" value={provider} onChange={event => setProvider(event.target.value)}>
            <option value="">All channels</option><option value="facebook">Facebook</option><option value="instagram">Instagram</option>
          </select>
          <select aria-label="Filter comments by state" value={state} onChange={event => setState(event.target.value)}>
            <option value="">All states</option><option value="received">New</option><option value="awaiting_review">Needs review</option><option value="replied">Replied</option><option value="failed">Failed</option><option value="unknown">Outcome unknown</option>
          </select>
          {active ? <Button size="sm" variant="ghost" onClick={() => { setProvider(""); setState(""); }}>Clear</Button> : null}
        </div>
        <ErrorMessage value={listError} />
        {!items && !listError ? <Loading /> : null}
        {items?.length ? <div className="agent-comments-list">{items.map(comment => <button key={comment.id} type="button" className={`agent-comment-row ${selected === comment.id ? "is-active" : ""}`} aria-current={selected === comment.id ? "true" : undefined} onClick={() => selectComment(comment.id)}>
          <span className="agent-comment-provider" data-provider={comment.provider}>{providerLabels[comment.provider]}</span>
          <span className="agent-comment-row-main"><span className="agent-comment-author">{comment.authorName || "Comment"}</span><span className="agent-comment-preview">{comment.body}</span><span className="agent-comment-meta">{timeLabel(comment.occurredAt ?? comment.updatedAt)}</span></span>
          <span className="agent-comment-state" data-state={comment.state}>{stateLabels[comment.state]}</span>
        </button>)}</div> : items?.length === 0 ? <div className="agent-comments-empty"><span><PiChatCircleDots size={22} /></span><p>{active ? "No matching comments" : "No comments yet"}</p><p className="text-xs text-muted-foreground">Comments appear after a Facebook Page or Instagram account is connected.</p></div> : null}
        {cursor ? <Button size="sm" variant="outline" onClick={() => void loadList(cursor).catch(reason => setListError(message(reason)))}>Load older comments</Button> : null}
      </div>
      <div className="agent-comments-detail">
        {selected ? <>
          <Button size="sm" variant="ghost" className="agent-comments-back" onClick={() => selectComment("")}><PiArrowLeft size={16} />Comments</Button>
          <ErrorMessage value={detailError} />
          {!detail && !detailError ? <Loading /> : null}
          {detail ? <>
            <header className="agent-comment-detail-head">
              <div><p className="agent-comment-detail-provider">{providerLabels[detail.provider]} · {detail.connectionName}</p><h2>{detail.authorName || "Comment"}</h2><p className="agent-comment-detail-time">{timeLabel(detail.occurredAt ?? detail.updatedAt)}</p></div>
              <span className="agent-comment-state" data-state={detail.state}>{stateLabels[detail.state]}</span>
            </header>
            <blockquote className="agent-comment-body">{detail.body}</blockquote>
            <div className="agent-comment-post"><span>Post {detail.providerPostId}</span>{detail.permalink ? <a href={detail.permalink} target="_blank" rel="noreferrer">Open post</a> : null}</div>
            {detail.state === "deleted" ? <p className="agent-comment-note">This comment was deleted by its author. Replies are disabled.</p> : null}
            {detail.lastErrorCode ? <p role="status" className="agent-comment-note">{detail.lastErrorCode === "provider_acknowledgement_unknown" ? "The provider did not confirm the last reply. Check the post before sending again." : "The last reply failed. Review the text and try again."}</p> : null}
            {detail.replies.filter(reply => reply.state !== "draft").length ? <section className="agent-comment-history" aria-label="Reply history"><h3>Replies</h3>{detail.replies.filter(reply => reply.state !== "draft").map(reply => <div key={reply.id} className="agent-comment-history-row"><p>{reply.body}</p><span>{replyLabel(reply)}{reply.sentAt ? ` · ${timeLabel(reply.sentAt)}` : ""}</span></div>)}</section> : null}
            <ErrorMessage value={error} />
            {canReply && detail.state !== "deleted" && detail.state !== "replied" ? <form className="agent-comment-composer" onSubmit={send}>
              {detail.replies.find(reply => reply.state === "draft")?.origin === "shadow" ? <p className="agent-comment-note">Shadow reply. This was not posted.</p> : detail.replies.find(reply => reply.state === "draft")?.origin === "agent" ? <p className="agent-comment-note">Agent draft. Review before sending.</p> : null}
              <label className="sr-only" htmlFor="comment-reply">Reply to comment</label>
              <Textarea id="comment-reply" rows={3} maxLength={8000} value={body} disabled={busy} placeholder="Write a public reply…" onChange={event => setBody(event.target.value)} />
              <div className="agent-comment-composer-actions">
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void draft()}><PiSparkle size={15} />{busy ? "Working…" : "Draft with agent"}</Button>
                <Button type="submit" size="sm" disabled={busy || !body.trim()}>{busy ? "Sending…" : "Send reply"}<PiPaperPlaneTilt size={15} /></Button>
              </div>
            </form> : detail.state === "replied" ? <p className="agent-comment-note">This comment has a sent reply.</p> : detail.state !== "deleted" ? <p className="agent-comment-note">You need permission to reply to public comments.</p> : null}
          </> : null}
        </> : <div className="agent-comments-placeholder"><span><PiChatCircleDots size={24} /></span><p>Select a comment</p></div>}
      </div>
    </div>
    <CommentPolicyDialog open={policyOpen} onOpenChange={setPolicyOpen} organizationId={organizationId} agentId={agentId}
      policy={policy} canManage={canManagePolicy} onSaved={setPolicy} />
  </section>;
}
