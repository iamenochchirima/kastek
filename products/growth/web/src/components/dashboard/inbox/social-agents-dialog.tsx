import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiUrl } from "@/lib/server-api";

type Channel = {
  provider: "whatsapp" | "telegram" | "facebook" | "instagram";
  connectionId: string;
  name: string;
  identity: string | null;
  state: string;
  linked: boolean;
  available: boolean;
  comments?: boolean;
};
type SocialAgent = {
  agentId: string;
  name: string;
  provider: "facebook" | "instagram";
  connectionId: string;
  providerAssetId: string;
  state: string;
  comments: boolean;
  messages: boolean;
  grantId: string;
};
type Scope = "comments" | "messages" | "both";

const providerLabel = { facebook: "Facebook Page", instagram: "Instagram" } as const;

export default function SocialAgentsDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [agents, setAgents] = useState<SocialAgent[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [connectionId, setConnectionId] = useState("");
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [scope, setScope] = useState<Scope>("both");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const agentsBase = (import.meta.env.VITE_AGENTS_APP_URL ?? "").replace(/\/+$/, "");

  async function load() {
    setLoading(true);
    setError("");
    try {
      const [channelResponse, agentResponse] = await Promise.all([
        fetch(apiUrl("/api/assistant/channels"), { credentials: "include", cache: "no-store" }),
        fetch(apiUrl("/api/social-agents"), { credentials: "include", cache: "no-store" }),
      ]);
      const channelBody = await channelResponse.json();
      const agentBody = await agentResponse.json();
      if (!channelResponse.ok) throw new Error(channelBody.error || "Failed to load channels");
      if (!agentResponse.ok) throw new Error(agentBody.error || "Failed to load social agents");
      const social = (channelBody.channels ?? []).filter((channel: Channel) => channel.provider === "facebook" || channel.provider === "instagram");
      setChannels(social);
      setCanManage(Boolean(channelBody.canManage));
      setConnectionId((current) => social.some((channel: Channel) => channel.connectionId === current) ? current : social[0]?.connectionId ?? "");
      setAgents(agentBody.agents ?? []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to load social agents");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) void load();
    // The open transition owns the refresh.
  }, [open]);

  const connection = channels.find((channel) => channel.connectionId === connectionId);
  const scopeAllowed = (value: Scope) => {
    if (!connection) return false;
    if (value === "comments") return connection.comments === true;
    if (value === "messages") return connection.available;
    return connection.available && connection.comments === true;
  };

  async function create() {
    if (!connection || !name.trim() || !instructions.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(apiUrl("/api/social-agents"), {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: connection.provider, connectionId: connection.connectionId, name: name.trim(), instructions: instructions.trim(), scope }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Failed to create the agent");
      setNotice(`${body.name} is connected to ${providerLabel[body.provider as "facebook" | "instagram"]}.`);
      setName("");
      setInstructions("");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to create the agent");
    } finally { setBusy(false); }
  }

  async function unlink(agent: SocialAgent) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(apiUrl(`/api/social-agents/${encodeURIComponent(agent.grantId)}`), {
        method: "DELETE", credentials: "include", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Failed to unlink the agent");
      setNotice(`${agent.name} disconnected. The agent and its history were kept.`);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to unlink the agent");
    } finally { setBusy(false); }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Connect agent</DialogTitle>
          <DialogDescription className="sr-only">Create an agent for a Facebook Page or Instagram account.</DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p> : null}
        {notice ? <p role="status" className="rounded-lg border border-status-success/30 bg-status-success-soft px-3 py-2 text-sm text-status-success">{notice}</p> : null}
        {loading ? <div className="space-y-2"><div className="h-20 animate-pulse rounded-lg bg-secondary" /><div className="h-20 animate-pulse rounded-lg bg-secondary" /></div> : null}

        {!loading && agents.length ? <section className="space-y-2">
          <h3 className="text-sm font-semibold">Social agents</h3>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {agents.map((agent) => <li key={agent.grantId} className="flex flex-wrap items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">{agent.name}</p>
                <p className="text-xs text-muted-foreground">{providerLabel[agent.provider]} · {agent.comments && agent.messages ? "Messages and comments" : agent.comments ? "Comments" : "Messages"}{agent.state === "needs_attention" ? " · Needs attention" : ""}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {agentsBase ? <Button asChild size="sm" variant="outline"><a href={`${agentsBase}/app/agents/${agent.agentId}?section=inbox&tab=comments`} target="_blank" rel="noreferrer">Open in Agents</a></Button> : null}
                {canManage ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void unlink(agent)}>Unlink</Button> : null}
              </div>
            </li>)}
          </ul>
        </section> : null}

        {!loading && !channels.length ? <section className="space-y-2 rounded-lg border border-border p-4">
          <p className="text-sm font-medium">No social accounts yet</p>
          <p className="text-sm text-muted-foreground">Connect a Facebook Page or Instagram account in Connections.</p>
          <Button asChild size="sm" variant="outline"><a href="/connections">Open Connections</a></Button>
        </section> : null}

        {!loading && channels.length ? <section className="space-y-3">
          <h3 className="text-sm font-semibold">New social agent</h3>
          <label className="block space-y-1 text-sm">Account
            <select className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm" value={connectionId} disabled={!canManage || busy} onChange={(event) => setConnectionId(event.target.value)}>
              {channels.map((channel) => <option key={channel.connectionId} value={channel.connectionId}>{channel.name} · {providerLabel[channel.provider as "facebook" | "instagram"]}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm">Agent name
            <Input value={name} maxLength={120} disabled={!canManage || busy} onChange={(event) => setName(event.target.value)} placeholder="Sandwich Baron support" />
          </label>
          <label className="block space-y-1 text-sm">Instructions
            <Textarea value={instructions} rows={3} maxLength={4000} disabled={!canManage || busy} onChange={(event) => setInstructions(event.target.value)} placeholder="Help customers with orders, delivery and opening hours." />
          </label>
          <label className="block space-y-1 text-sm">Handles
            <select className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm" value={scope} disabled={!canManage || busy} onChange={(event) => setScope(event.target.value as Scope)}>
              <option value="both" disabled={!scopeAllowed("both")}>Messages and comments</option>
              <option value="comments" disabled={!scopeAllowed("comments")}>Comments only</option>
              <option value="messages" disabled={!scopeAllowed("messages")}>Messages only</option>
            </select>
          </label>
          {connection && !scopeAllowed(scope) ? <p role="status" className="text-xs text-muted-foreground">This account is missing the permission for that scope. Update it in Connections.</p> : null}
          <Button size="sm" disabled={!canManage || busy || !connection || !name.trim() || !instructions.trim() || !scopeAllowed(scope)} onClick={() => void create()}>
            {busy ? "Creating..." : "Create agent"}
          </Button>
          {!canManage ? <p className="text-xs text-muted-foreground">Workspace admins can create social agents.</p> : null}
          <a className="text-xs text-muted-foreground underline underline-offset-2" href="/agents/assistant?tab=settings#channels">Manage assistant channels</a>
        </section> : null}
      </DialogContent>
    </Dialog>
  );
}
