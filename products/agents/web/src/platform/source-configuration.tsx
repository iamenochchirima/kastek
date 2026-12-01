import "./management.css";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ApiError, api, message, organizationPath, type Agent, type Configuration, type KnowledgeSource, type KnowledgeTest } from "./api";
import { KnowledgeSourceTable, useSourceDocumentModal, type KnowledgeSourceTableRow } from "./knowledge-source-workspace";
import { useWorkspace } from "./shell";

export function selectedEmbeddingRelease(sources: KnowledgeSource[], ids: readonly string[]): string | null {
  if (!ids.length) return null;
  const revisions = ids.map(id => sources.flatMap(source => source.revisions).find(revision => revision.id === id && revision.state === "approved"));
  const release = revisions[0]?.embeddingRelease;
  return release && revisions.every(revision => revision?.embeddingRelease === release) ? release : null;
}

export function SourceConfiguration({ agentId, sources, configuration, onChange, action, onRefresh }: {
  agentId: string; sources: KnowledgeSource[]; configuration: Configuration; onChange: (value: Configuration) => void; action?: ReactNode; onRefresh?: () => void | Promise<void>;
}) {
  const { organizationId } = useWorkspace();
  const [testQuery, setTestQuery] = useState(""), [testResult, setTestResult] = useState<KnowledgeTest | null>(null), [testing, setTesting] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false), [pickerQuery, setPickerQuery] = useState("");

  const ids = configuration.sourceRevisionIds ?? [];
  const embeddingRelease = selectedEmbeddingRelease(sources, ids), retrieval = configuration.retrievalProfile ?? { kind: "lexical-v1" };
  function update(sourceRevisionIds: string[]) {
    const delegation = configuration.capabilities.delegation;
    onChange({
      ...configuration,
      sourceRevisionIds,
      capabilities: {
        ...configuration.capabilities,
        delegation: delegation.enabled ? {
          ...delegation,
          bindings: delegation.bindings.map(binding => ({
            ...binding,
            sourceRevisionIds: (binding.sourceRevisionIds ?? []).filter(id => sourceRevisionIds.includes(id)),
          })),
        } : delegation,
      },
    });
  }

  const { openPreview, modal } = useSourceDocumentModal({
    organizationId,
    onRevisionSaved: async ({ previousSource, freshSource, revisionId }) => {
      const sourceRevisionIds = new Set([
        ...(previousSource.revisions ?? []).map(item => item.id),
        ...(freshSource.revisions ?? []).map(item => item.id),
      ]);
      const base = organizationPath(organizationId);
      const agentPath = `${base}/agents/${encodeURIComponent(agentId)}`;
      const currentAgent = (await api<{ agent: Agent }>(agentPath)).agent;
      const serverIds = currentAgent.draft.sourceRevisionIds ?? [];
      if (serverIds.some(id => sourceRevisionIds.has(id))) {
        const nextServerIds = [...new Set(serverIds.map(id => sourceRevisionIds.has(id) ? revisionId : id))];
        const delegation = currentAgent.draft.capabilities.delegation;
        const nextServerConfig: Configuration = {
          ...currentAgent.draft,
          sourceRevisionIds: nextServerIds,
          capabilities: {
            ...currentAgent.draft.capabilities,
            delegation: delegation.enabled ? {
              ...delegation,
              bindings: delegation.bindings.map(binding => ({
                ...binding,
                sourceRevisionIds: [...new Set((binding.sourceRevisionIds ?? []).map(id => sourceRevisionIds.has(id) ? revisionId : id))],
              })),
            } : delegation,
          },
        };
        try {
          await api(`${agentPath}/configuration`, { name: currentAgent.name, expectedRevision: currentAgent.draftRevision, configuration: nextServerConfig });
        } catch (reason) {
          if (!(reason instanceof ApiError) || reason.code !== "CONFIGURATION_CONFIRMATION_REQUIRED") throw reason;
          await api(`${agentPath}/configuration`, { name: currentAgent.name, expectedRevision: currentAgent.draftRevision, configuration: nextServerConfig, confirmImpact: true });
        }
      }
      if (ids.some(id => sourceRevisionIds.has(id))) {
        const nextLocalIds = [...new Set(ids.map(id => sourceRevisionIds.has(id) ? revisionId : id))];
        update(nextLocalIds);
      }
      await onRefresh?.();
    },
  });

  async function testRetrieval() {
    const query = testQuery.trim();
    if (!query) return;
    setTesting(true);
    try {
      setTestResult(await api<KnowledgeTest>(`${organizationPath(organizationId)}/agents/${encodeURIComponent(agentId)}/knowledge/test`, { query }));
    } catch (reason) {
      toast.error(message(reason));
    } finally {
      setTesting(false);
    }
  }

  const missingIds = ids.filter(id => !sources.some(source => source.revisions.some(revision => revision.id === id)));
  const attachedSources = sources.filter(source => source.revisions.some(revision => ids.includes(revision.id)));
  const attachedBytes = attachedSources.reduce((total, source) => total
    + (source.revisions.find(revision => ids.includes(revision.id))?.bytes ?? 0), 0);
  const pinnedOverCore = configuration.knowledge?.mode === "pinned" && (attachedSources.length > 8 || attachedBytes > 6_000);
  const availableSources = sources.filter(source => source.state === "active" && source.revisions.some(revision => revision.state === "approved") && !source.revisions.some(revision => ids.includes(revision.id)));
  const pickerSources = availableSources.filter(source => source.title.toLowerCase().includes(pickerQuery.trim().toLowerCase()));

  const rows: KnowledgeSourceTableRow[] = [
    ...attachedSources.map((source): KnowledgeSourceTableRow => {
      const revisions = source.revisions.filter(revision => revision.state === "approved").sort((a, b) => b.revision - a.revision);
      const pinned = source.revisions.find(revision => ids.includes(revision.id));
      const unavailable = source.state !== "active" || pinned?.state === "withdrawn";
      const canPreview = Boolean(pinned ?? source.revisions.some(item => item.state !== "withdrawn"));
      function setRevision(id?: string) {
        update([...ids.filter(value => !source.revisions.some(revision => revision.id === value)), ...(id ? [id] : [])]);
      }
      return {
        id: source.id,
        title: source.title,
        kind: source.kind,
        attachedAgents: source.attachedAgents,
        canOpen: canPreview,
        onOpen: () => void openPreview(source, pinned),
        statusLabel: unavailable ? "Unavailable" : "Ready",
        statusTone: unavailable ? "unavailable" : "ready",
        revisionCell: pinned ? (
          <select
            aria-label={`${source.title} revision`}
            className="agent-knowledge-revision"
            value={pinned.id}
            onChange={event => setRevision(event.target.value)}
          >
            {!revisions.some(revision => revision.id === pinned.id) ? (
              <option value={pinned.id}>Revision {pinned.revision} unavailable</option>
            ) : null}
            {revisions.map(revision => (
              <option key={revision.id} value={revision.id}>Revision {revision.revision}</option>
            ))}
          </select>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
        updatedAt: pinned?.acquiredAt ?? revisions[0]?.acquiredAt ?? source.createdAt,
        actionsLabel: `Actions for ${source.title}`,
        menuContent: (
          <>
            <DropdownMenuItem disabled={!canPreview} onSelect={() => void openPreview(source, pinned, { openHistory: true })}>
              Version history
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link to="/app/knowledge">Manage</Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => setRevision(undefined)}>
              Detach
            </DropdownMenuItem>
          </>
        ),
      };
    }),
    ...missingIds.map((id): KnowledgeSourceTableRow => ({
      id,
      title: "Source unavailable",
      canOpen: false,
      statusLabel: "Unavailable",
      statusTone: "unavailable",
      revisionCell: "—",
      updatedAt: null,
      actionsLabel: "Actions for unavailable source",
      menuContent: (
        <DropdownMenuItem variant="destructive" onSelect={() => update(ids.filter(value => value !== id))}>
          Detach
        </DropdownMenuItem>
      ),
    })),
  ];

  return (
    <div className="agent-knowledge-section">
      <div className="agent-knowledge-heading">
        <h2>Training data</h2>
        <div className="flex flex-wrap gap-2">
          {action}
          <Button type="button" size="sm" variant="outline" onClick={() => { setPickerQuery(""); setPickerOpen(true); }}>
            Pick from workspace
          </Button>
        </div>
      </div>
      {pinnedOverCore ? <p className="text-sm text-muted-foreground">Large source sets use retrieved knowledge.</p> : null}
      {!rows.length ? (
        <p className="agent-knowledge-empty">No sources attached. Add documents or pick from workspace.</p>
      ) : (
        <KnowledgeSourceTable rows={rows} />
      )}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Pick from workspace</DialogTitle>
            <DialogDescription>Approved sources in this workspace.</DialogDescription>
          </DialogHeader>
          <Input aria-label="Search sources" placeholder="Search sources" value={pickerQuery} onChange={event => setPickerQuery(event.target.value)} />
          {pickerSources.length ? (
            <div className="max-h-[50dvh] space-y-2 overflow-y-auto">
              {pickerSources.map(source => {
                const latest = source.revisions.filter(revision => revision.state === "approved").sort((a, b) => b.revision - a.revision)[0];
                const kind = source.kind === "public_url" ? "Website" : source.kind === "provider_snapshot" ? "Snapshot" : "Document";
                const size = latest?.bytes ? latest.bytes < 1024 ? `${latest.bytes} B` : `${Math.round(latest.bytes / 1024)} KB` : null;
                return (
                  <div key={source.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
                    <div className="min-w-0">
                      <span className="block truncate text-sm font-medium">{source.title}</span>
                      <span className="text-xs text-muted-foreground">
                        {kind}{size ? ` · ${size}` : ""}{latest ? ` · Revision ${latest.revision}` : ""} · {source.attachedAgents?.length ? `Attached to ${source.attachedAgents.length} ${source.attachedAgents.length === 1 ? "agent" : "agents"}` : "Not attached"}
                      </span>
                    </div>
                    <Button type="button" size="sm" disabled={!latest} onClick={() => { if (latest) update([...ids, latest.id]); }}>
                      Attach
                    </Button>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{availableSources.length ? "No matching sources." : "No other approved sources."}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPickerOpen(false)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {modal}
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">Test retrieval</summary>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Input
            aria-label="Test question"
            className="min-w-0 flex-1"
            maxLength={1024}
            placeholder="Ask what a customer might ask"
            value={testQuery}
            onChange={event => setTestQuery(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void testRetrieval(); } }}
          />
          <Button type="button" size="sm" disabled={testing || !testQuery.trim()} onClick={() => void testRetrieval()}>
            {testing ? "Testing…" : "Test"}
          </Button>
        </div>
        {testResult ? (
          <div className="mt-3 space-y-2">
            {testResult.configuredProfile === "hybrid-v1" ? <p className="text-xs text-muted-foreground">Keyword matches only. Semantic ranking runs in private preview and live replies.</p> : null}
            {testResult.hits.length ? testResult.hits.map(hit => (
              <div key={`${hit.revisionId}-${hit.start}`} className="rounded-md border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{hit.title}</span>
                  {hit.page === null ? null : <span>Page {hit.page}</span>}
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm">{hit.text}</p>
              </div>
            )) : <p className="text-sm text-muted-foreground">{testResult.attached ? "No keyword matches." : "No sources attached."}</p>}
          </div>
        ) : null}
      </details>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">Search options</summary>
        <label className="mt-3 block space-y-2">
          Search method
          <select
            className="w-full min-w-0 rounded-md border border-border bg-background p-2"
            value={retrieval.kind}
            onChange={event => onChange({
              ...configuration,
              retrievalProfile: event.target.value === "hybrid-v1" && embeddingRelease
                ? { kind: "hybrid-v1", embeddingRelease }
                : { kind: "lexical-v1" },
            })}
          >
            <option value="lexical-v1">Keyword search</option>
            <option value="hybrid-v1" disabled={!embeddingRelease}>Keyword and semantic search</option>
          </select>
        </label>
        {retrieval.kind === "hybrid-v1" && retrieval.embeddingRelease !== embeddingRelease ? (
          <p role="alert" className="mt-2 text-sm text-destructive">Selected sources do not support the saved semantic search profile. Choose keyword search or compatible source revisions.</p>
        ) : !embeddingRelease ? (
          <p className="mt-2 text-xs text-muted-foreground">Semantic search needs compatible indexed source revisions.</p>
        ) : null}
      </details>
    </div>
  );
}
