import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, message, organizationPath } from "./api";

export type CommentPolicy = {
  mode: "draft" | "shadow" | "auto";
  allowedIntents: Array<"hours" | "location" | "delivery" | "contact">;
  blockedTopics: string[];
  maxAutoRepliesPerHour: number;
  revision: number;
  updatedAt: string;
};
const intents = [["hours", "Opening hours"], ["location", "Location"], ["delivery", "Delivery"], ["contact", "Contact details"]] as const;

export function CommentPolicyDialog({ open, onOpenChange, organizationId, agentId, policy, canManage, onSaved }: {
  open: boolean; onOpenChange(open: boolean): void; organizationId: string; agentId: string;
  policy: CommentPolicy | null; canManage: boolean; onSaved(policy: CommentPolicy): void;
}) {
  const path = `${organizationPath(organizationId)}/agents/${encodeURIComponent(agentId)}/comments/policy`;
  const [mode, setMode] = useState<CommentPolicy["mode"]>("draft");
  const [allowed, setAllowed] = useState<CommentPolicy["allowedIntents"]>(["hours", "location", "delivery"]);
  const [blocked, setBlocked] = useState("");
  const [max, setMax] = useState(5);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    if (policy) {
      setMode(policy.mode); setAllowed(policy.allowedIntents); setBlocked(policy.blockedTopics.join("\n"));
      setMax(policy.maxAutoRepliesPerHour);
    } else {
      setMode("draft"); setAllowed(["hours", "location", "delivery"]); setBlocked(""); setMax(5);
    }
    setError("");
  }, [open, policy]);
  async function save() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const result = await api<{ policy: CommentPolicy }>(path, { expectedRevision: policy?.revision ?? 0, mode, allowedIntents: allowed,
        blockedTopics: blocked.split("\n").map(value => value.trim()).filter(Boolean).slice(0, 30),
        maxAutoRepliesPerHour: max }, "PUT");
      onSaved(result.policy); onOpenChange(false);
    } catch (reason) { setError(message(reason)); }
    finally { setBusy(false); }
  }
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="sm:max-w-lg">
    <DialogHeader><DialogTitle>Comment replies</DialogTitle><DialogDescription>Choose when the agent may send without review.</DialogDescription></DialogHeader>
    {!canManage ? <p className="text-sm text-muted-foreground">You need permission to manage automatic replies.</p> : <>
      <label className="block space-y-1 text-sm">Mode
        <select className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm" value={mode} disabled={busy} onChange={event => setMode(event.target.value as CommentPolicy["mode"])}>
          <option value="draft">Draft only</option>
          <option value="shadow">Shadow</option>
          <option value="auto">Automatic</option>
        </select>
      </label>
      <p className="text-xs text-muted-foreground">{mode === "draft" ? "Every reply waits for a person." : mode === "shadow" ? "The agent writes and records the reply it would send, without posting." : "The agent sends only comments that match the allowed topics and pass every guardrail."}</p>
      <fieldset className="space-y-1"><legend className="text-sm font-medium">Allowed topics</legend>{intents.map(([id, label]) => <label key={id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={allowed.includes(id)} disabled={busy} onChange={event => setAllowed(current => event.target.checked ? [...current, id] : current.filter(value => value !== id))} />{label}</label>)}</fieldset>
      <label className="block space-y-1 text-sm">Blocked topics<Textarea rows={2} value={blocked} disabled={busy} placeholder="One phrase per line" onChange={event => setBlocked(event.target.value)} /></label>
      <label className="block space-y-1 text-sm">Maximum automatic replies per hour<Input type="number" min={1} max={100} value={max} disabled={busy} onChange={event => setMax(Number(event.target.value))} /></label>
      <p className="text-xs text-muted-foreground">Refunds, complaints, legal, medical, account, payment and order-specific comments always wait for a person.</p>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save policy"}</Button></DialogFooter>
    </>}
  </DialogContent></Dialog>;
}
