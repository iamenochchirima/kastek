import { useSearchParams } from "react-router-dom";
import { AgentComments } from "./agent-comments";
import { InboxPage } from "./inbox";

export function AgentInbox({ organizationId, agentId }: { organizationId: string; agentId: string }) {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "comments" ? "comments" : "conversations";
  function select(next: "conversations" | "comments") {
    const value = new URLSearchParams(params);
    value.set("section", "inbox");
    if (next === "comments") { value.set("tab", "comments"); value.delete("conversation"); }
    else value.delete("tab");
    setParams(value, { replace: true });
  }
  return <section className="agent-section agent-inbox-page">
    <header className="agent-section-heading"><div><h1>Inbox</h1><p>Conversations and public comments for this agent.</p></div></header>
    <nav className="agent-subtabs" aria-label="Agent inbox sections">
      <button type="button" onClick={() => select("conversations")} aria-current={tab === "conversations" ? "page" : undefined}>Conversations</button>
      <button type="button" onClick={() => select("comments")} aria-current={tab === "comments" ? "page" : undefined}>Comments</button>
    </nav>
    {tab === "conversations" ? <InboxPage embedded fixedAgentId={agentId} /> : <AgentComments organizationId={organizationId} agentId={agentId} />}
  </section>;
}
