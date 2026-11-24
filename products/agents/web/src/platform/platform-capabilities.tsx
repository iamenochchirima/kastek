import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { api, organizationPath, type Configuration, type WebSearchUsage } from "./api";

type Destination = "knowledge" | "general" | "tools" | "skills";

export function PlatformCapabilities({ organizationId, configuration, onConfigure, onToggleSchedules, onToggleWeb }: {
  organizationId: string;
  configuration: Configuration;
  onConfigure: (destination: Destination) => void;
  onToggleSchedules?: () => void;
  onToggleWeb?: (enabled: boolean) => void;
}) {
  const webEnabled = Boolean(configuration.capabilities.web?.enabled);
  const [usage, setUsage] = useState<WebSearchUsage | null>(null);
  useEffect(() => {
    if (!webEnabled) { setUsage(null); return; }
    let live = true;
    api<WebSearchUsage>(`${organizationPath(organizationId)}/web-search/usage`)
      .then(value => { if (live) setUsage(value); })
      .catch(() => { if (live) setUsage(null); });
    return () => { live = false; };
  }, [organizationId, webEnabled]);
  const webStatus = usage && !usage.enabled ? "Plan required" : webEnabled ? "On" : "Off";
  const webNote = usage
    ? `${usage.searches}${usage.limit === null ? "" : ` of ${usage.limit}`} searches this month · resets ${new Date(usage.resetsAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}${usage.toolCalls ? ` · ${Math.round(usage.cacheHitRate * 100)}% cached` : ""}`
    : undefined;
  const selectedTools = configuration.connectedToolBindingIds?.length ?? 0;
  const knowledge = configuration.sourceRevisionIds?.length ?? 0;
  const skills = configuration.skillIds?.length ?? 0;
  const workflows = configuration.procedures?.length ?? 0;
  const delegation = configuration.capabilities.delegation;
  const handoff = configuration.tools?.some(tool => ["channel.request_handoff", "support.request_handoff", "support.request_handoff_v2"].includes(tool));
  const cards: Array<{ name: string; status: string; destination?: Destination; note?: string }> = [
    { name: "Tools", status: selectedTools ? `${selectedTools} connected` : "No connected tools", destination: "tools" },
    { name: "Knowledge", status: knowledge ? `${knowledge} sources selected` : "No sources selected", destination: "knowledge" },
    { name: "Memory", status: configuration.memory?.enabled ? "On" : "Off", destination: "general" },
    { name: "Human handoff", status: handoff ? "Tool assigned" : "No handoff tool assigned", destination: "tools" },
    { name: "Delegation", status: delegation.enabled ? `${delegation.bindings.length} agents assigned` : "Off", destination: "general" },
    { name: "Workflows", status: workflows ? `${workflows} selected` : "None selected", destination: "tools" },
    { name: "Skills", status: skills ? `${skills} selected` : "None selected", destination: "skills" },
    { name: "Schedules", status: configuration.capabilities.schedules.enabled ? "On" : "Off" },
    { name: "Web search", status: webStatus, note: webNote },
    { name: "Code execution", status: "Unavailable", note: "Python analysis is configured in Behaviour." },
    { name: "Browser use", status: "Unavailable" },
  ];
  return <section className="agent-section agent-capabilities-page">
    <header className="agent-section-heading"><div><h1>Platform capabilities</h1></div></header>
    <div className="agent-capability-grid">{cards.map(card => <article className="agent-capability-card" key={card.name}>
      <div className="agent-capability-main"><h2>{card.name}</h2><span className="agent-capability-status">{card.status}</span></div>
      {card.note ? <p className="text-xs text-muted-foreground">{card.note}</p> : null}
      {card.name === "Schedules" && onToggleSchedules ? <div className="agent-capability-actions"><Button type="button" size="sm" variant="outline" onClick={onToggleSchedules}>{configuration.capabilities.schedules.enabled ? "Disable" : "Enable"}</Button></div> : null}
      {card.name === "Web search" && onToggleWeb ? <div className="agent-capability-actions"><Switch checked={webEnabled} onCheckedChange={onToggleWeb} aria-label="Enable web search" /></div> : null}
      {card.destination ? <div className="agent-capability-actions"><Button type="button" size="sm" variant="outline" onClick={() => onConfigure(card.destination!)}>Configure</Button></div> : null}
    </article>)}</div>
  </section>;
}
