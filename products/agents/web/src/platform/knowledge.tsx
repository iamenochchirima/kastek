import "./management.css";
import "./workspace-surfaces.css";
import "./knowledge.css";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { PiMagnifyingGlass as SearchIcon } from "react-icons/pi";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api, message, organizationPath, type KnowledgeImport, type KnowledgeSource, type KnowledgeSources } from "./api";
import {
  KnowledgeSourceTable,
  useSourceDocumentModal,
  type KnowledgeSourceTableRow,
  type KnowledgeStatusTone,
} from "./knowledge-source-workspace";
import { ErrorMessage, Loading, useWorkspace } from "./shell";

const activeImport = (job: KnowledgeImport) => ["queued", "acquiring", "extracting", "indexing"].includes(job.state);
type SourceDialog = { kind: "import"; source?: KnowledgeSource; operationId: string }
  | { kind: "delete"; source: KnowledgeSource };
type StatusFilter = "active" | "ready" | "candidate" | "importing" | "deleted" | "all";
const fileTypes: Record<string, string> = { pdf: "application/pdf", html: "text/html", htm: "text/html", txt: "text/plain", md: "text/markdown", json: "application/json", csv: "text/csv" };

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 8192) binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return btoa(binary);
}

export function KnowledgePage() {
  const { organizationId } = useWorkspace(), path = `${organizationPath(organizationId)}/knowledge`;
  const [data, setData] = useState<KnowledgeSources | null>(null), [error, setError] = useState("");
  const [dialog, setDialog] = useState<SourceDialog | null>(null), [dialogError, setDialogError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  function fieldError(field: string) { return fieldErrors[field] ? <p id={`source-error-${field}`} role="alert" className="mt-1 text-sm text-destructive">{fieldErrors[field]}</p> : null; }
  function fieldProps(field: string) { return { name: field, "aria-invalid": fieldErrors[field] ? true : undefined, "aria-describedby": fieldErrors[field] ? `source-error-${field}` : undefined }; }
  const [title, setTitle] = useState(""), [kind, setKind] = useState<"text" | "file" | "url">("text");
  const [content, setContent] = useState(""), [url, setUrl] = useState(""), [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [agentFilter, setAgentFilter] = useState("all");

  async function refresh() { setData(await api<KnowledgeSources>(`${path}/sources`)); }
  useEffect(() => {
    let live = true;
    api<KnowledgeSources>(`${path}/sources`).then(value => { if (live) setData(value); }).catch(e => { if (live) setError(message(e)); });
    return () => { live = false; };
  }, [path]);
  const importing = data?.imports.some(activeImport) ?? false;
  useEffect(() => {
    if (!importing) return;
    let live = true;
    const timer = setInterval(() => { api<KnowledgeSources>(`${path}/sources`).then(value => { if (live) setData(value); }).catch(e => { if (live) setError(message(e)); }); }, 2000);
    return () => { live = false; clearInterval(timer); };
  }, [path, importing]);

  const { openPreview, modal: documentModal } = useSourceDocumentModal({
    organizationId,
    onRevisionSaved: async () => { await refresh(); },
  });

  function openImport(source?: KnowledgeSource) {
    setDialogError(""); setFieldErrors({}); setTitle(source?.title ?? ""); setKind("text"); setContent(""); setFile(null); setUrl("");
    setDialog({ kind: "import", source, operationId: crypto.randomUUID() });
  }
  function close() { if (!busy) { setDialog(null); setDialogError(""); } }

  async function importSource(event: FormEvent) {
    event.preventDefault(); if (dialog?.kind !== "import") return;
    setBusy(true); setDialogError("");
    try {
      const common = { operationId: dialog.operationId, title, ...(dialog.source ? { sourceId: dialog.source.id } : {}) };
      if (kind === "url") await api(`${path}/imports`, { ...common, kind: "public_url", url });
      else {
        let bytes: Uint8Array, contentType = "text/plain";
        if (kind === "file") {
          if (!file) throw new Error("Choose a file.");
          contentType = fileTypes[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? "";
          if (!contentType) throw new Error("Choose a PDF, HTML, Markdown, text, JSON or CSV file.");
          if (file.size > 10_485_760) throw new Error("Files must be 10 MB or smaller.");
          bytes = new Uint8Array(await file.arrayBuffer());
        } else bytes = new TextEncoder().encode(content);
        if (!bytes.length || bytes.length > 10_485_760) throw new Error("Source content must be between 1 byte and 10 MB.");
        await api(`${path}/imports`, { ...common, kind: "upload", contentType, contentBase64: base64(bytes) });
      }
      await refresh(); setDialog(null); toast.success("Import started");
    } catch (e) { setDialogError(message(e)); } finally { setBusy(false); }
  }
  async function approveSource(source: KnowledgeSource, revisionId?: string) {
    setBusy(true); setError(""); setDialogError("");
    try {
      await api(`${path}/sources/${source.id}/policy`, {
        operationId: crypto.randomUUID(),
        expectedGeneration: source.generation,
        action: "approve",
        ...(revisionId ? { revisionId } : {}),
      });
      await refresh(); toast.success("Source approved");
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }
  async function removeSource(source: KnowledgeSource) {
    setBusy(true); setDialogError("");
    try { await api(`${path}/sources/${source.id}?force=true`, undefined, "DELETE"); await refresh(); setDialog(null); toast.success("Source deleted"); }
    catch (e) { setDialogError(message(e)); } finally { setBusy(false); }
  }
  async function restoreSource(source: KnowledgeSource) {
    setBusy(true); setError("");
    try { await api(`${path}/sources/${source.id}/restore`, {}); await refresh(); toast.success("Source restored"); }
    catch (e) { setError(message(e)); } finally { setBusy(false); }
  }
  async function cancel(job: KnowledgeImport) {
    setBusy(true); setError("");
    try { await api(`${path}/imports/${job.id}/cancel`, {}); await refresh(); }
    catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  const agentNames = useMemo(() => {
    if (!data) return [];
    const names = new Set<string>();
    for (const source of data.sources) {
      for (const name of source.attachedAgents ?? []) names.add(name);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [data]);

  const filteredEntries = useMemo(() => {
    if (!data) return [];
    const query = searchQuery.trim().toLowerCase();
    return data.sources.flatMap(source => {
      const revisions = [...source.revisions].sort((a, b) => b.revision - a.revision);
      const latest = revisions.find(revision => revision.state !== "withdrawn");
      const job = [...data.imports].filter(item => item.sourceId === source.id).sort((a, b) => b.revision - a.revision)[0];
      const running = Boolean(job && activeImport(job));
      const deleted = source.state === "deleted";
      const withdrawn = source.state === "withdrawn";
      const approved = revisions.some(revision => revision.state === "approved");

      if (statusFilter === "active" && (deleted || withdrawn)) return [];
      if (statusFilter === "ready" && (deleted || withdrawn || running || latest?.state === "candidate" || !approved)) return [];
      if (statusFilter === "candidate" && (deleted || withdrawn || running || latest?.state !== "candidate")) return [];
      if (statusFilter === "importing" && (deleted || withdrawn || !running)) return [];
      if (statusFilter === "deleted" && !deleted) return [];

      if (query && !source.title.toLowerCase().includes(query) && !(source.attachedAgents ?? []).some(name => name.toLowerCase().includes(query))) {
        return [];
      }
      if (agentFilter === "attached" && !(source.attachedAgents?.length)) return [];
      if (agentFilter === "unattached" && (source.attachedAgents?.length ?? 0) > 0) return [];
      if (agentFilter.startsWith("agent:")) {
        const targetAgent = agentFilter.slice("agent:".length);
        if (!(source.attachedAgents ?? []).includes(targetAgent)) return [];
      }

      const statusLabel = deleted ? "Deleted"
        : withdrawn ? "Withdrawn"
          : running ? "Importing…"
            : job?.state === "failed" ? "Import failed"
              : job?.state === "cancelled" ? "Import cancelled"
                : latest?.state === "candidate" ? "Awaiting approval"
                  : approved ? "Ready"
                    : "Pending";
      const statusTone: KnowledgeStatusTone = deleted || withdrawn || job?.state === "cancelled"
        ? "unavailable"
        : running
          ? "importing"
          : job?.state === "failed" || latest?.state === "candidate" || !approved
            ? "warning"
            : "ready";
      const canOpen = Boolean(latest && !deleted && !withdrawn);
      const updatedAt = latest?.acquiredAt ?? job?.createdAt ?? revisions[0]?.acquiredAt ?? source.createdAt;
      return [{ source, latest, job, running, deleted, withdrawn, statusLabel, statusTone, canOpen, updatedAt }];
    });
  }, [data, searchQuery, statusFilter, agentFilter]);

  const rows: KnowledgeSourceTableRow[] = filteredEntries.map(({ source, latest, job, running, deleted, withdrawn, statusLabel, statusTone, canOpen, updatedAt }) => ({
    id: source.id,
    title: source.title,
    kind: source.kind,
    attachedAgents: source.attachedAgents,
    canOpen,
    onOpen: () => { if (latest && canOpen) void openPreview(source, latest); },
    statusLabel,
    statusTone,
    revisionCell: latest ? <span>Revision {latest.revision}</span> : <span className="text-muted-foreground">—</span>,
    updatedAt,
    actionsLabel: `Actions for ${source.title}`,
    menuContent: deleted ? (
      source.canApprove ? (
        <DropdownMenuItem disabled={busy} onSelect={() => void restoreSource(source)}>
          Restore
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem disabled>Deleted</DropdownMenuItem>
      )
    ) : (
      <>
        <DropdownMenuItem disabled={!canOpen || busy} onSelect={() => { if (latest && canOpen) void openPreview(source, latest, { openHistory: true }); }}>
          Version history
        </DropdownMenuItem>
        {source.canApprove && latest?.state === "candidate" && !running && !withdrawn ? (
          <DropdownMenuItem disabled={busy} onSelect={() => void approveSource(source, latest.id)}>
            Approve source
          </DropdownMenuItem>
        ) : null}
        {!withdrawn ? (
          running && job ? (
            <DropdownMenuItem disabled={busy} onSelect={() => void cancel(job)}>
              Cancel import
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem disabled={busy} onSelect={() => openImport(source)}>
              Refresh
            </DropdownMenuItem>
          )
        ) : null}
        {source.canApprove ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={busy} onSelect={() => { setDialogError(""); setDialog({ kind: "delete", source }); }}>
              Delete
            </DropdownMenuItem>
          </>
        ) : null}
      </>
    ),
  }));

  const hasActiveFilters = Boolean(searchQuery.trim() || statusFilter !== "active" || agentFilter !== "all");

  function resetFilters() {
    setSearchQuery("");
    setStatusFilter("active");
    setAgentFilter("all");
  }

  return (
    <section className="management-page">
      <div className="management-header">
        <h1>Knowledge</h1>
        <Button onClick={() => openImport()}>Add source</Button>
      </div>
      <ErrorMessage value={error} />
      {!data && !error ? <Loading /> : data ? (
        !data.sources.length ? (
          <p className="management-empty">No sources yet</p>
        ) : (
          <>
            <div className="knowledge-toolbar">
              <div className="knowledge-search">
                <SearchIcon size={15} aria-hidden="true" />
                <Input
                  aria-label="Search knowledge"
                  placeholder="Search knowledge"
                  value={searchQuery}
                  onChange={event => setSearchQuery(event.target.value)}
                />
              </div>
              <div className="knowledge-filter-group">
                <select
                  aria-label="Filter by status"
                  className="knowledge-filter"
                  value={statusFilter}
                  onChange={event => setStatusFilter(event.target.value as StatusFilter)}
                >
                  <option value="active">Active</option>
                  <option value="ready">Ready</option>
                  <option value="candidate">Awaiting approval</option>
                  <option value="importing">Importing</option>
                  <option value="deleted">Deleted</option>
                  <option value="all">All statuses</option>
                </select>
                <select
                  aria-label="Filter by agent"
                  className="knowledge-filter"
                  value={agentFilter}
                  onChange={event => setAgentFilter(event.target.value)}
                >
                  <option value="all">All agents</option>
                  <option value="attached">Attached to agents</option>
                  <option value="unattached">Unattached</option>
                  {agentNames.map(name => (
                    <option key={name} value={`agent:${name}`}>{name}</option>
                  ))}
                </select>
                {hasActiveFilters ? (
                  <Button type="button" size="sm" variant="ghost" onClick={resetFilters}>
                    Clear filters
                  </Button>
                ) : null}
              </div>
            </div>
            {rows.length ? (
              <KnowledgeSourceTable rows={rows} />
            ) : (
              <div className="knowledge-empty-filtered">
                <span>No matching sources.</span>
                {hasActiveFilters ? (
                  <Button type="button" size="sm" variant="outline" onClick={resetFilters}>
                    Reset filters
                  </Button>
                ) : null}
              </div>
            )}
          </>
        )
      ) : null}

      <Dialog open={Boolean(dialog)} onOpenChange={open => { if (!open) close(); }}>
        <DialogContent showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>
              {dialog?.kind === "import" ? (dialog.source ? "Refresh source" : "Add source") : "Delete source"}
            </DialogTitle>
            <DialogDescription>
              {dialog?.kind === "import"
                ? "Sources need approval before use."
                : dialog?.kind === "delete"
                  ? dialog.source.attachedAgents?.length
                    ? `This permanently removes the source and its content. It will be detached from ${dialog.source.attachedAgents.length === 1 ? "this agent" : `${dialog.source.attachedAgents.length} agents`}. This cannot be undone.`
                    : "This permanently removes the source and its content. No agents are using it. This cannot be undone."
                  : ""}
            </DialogDescription>
          </DialogHeader>
          <ErrorMessage value={dialogError} />
          {dialog?.kind === "delete" && dialog.source.attachedAgents?.length ? (
            <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
              <p className="font-medium">Attached to</p>
              <ul className="mt-1 space-y-1 text-muted-foreground">
                {dialog.source.attachedAgents.map(name => <li key={name}>{name}</li>)}
              </ul>
            </div>
          ) : null}
          {dialog?.kind === "import" ? (
            <form
              className="space-y-4"
              onSubmit={event => void importSource(event)}
              onInvalid={event => {
                const field = event.target;
                if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || !field.name) return;
                event.preventDefault();
                setFieldErrors(current => ({ ...current, [field.name]: field.validationMessage }));
                if (event.currentTarget.querySelector(":invalid") === field) { field.focus(); field.scrollIntoView({ block: "nearest" }); }
              }}
              onInput={event => {
                const field = event.target;
                if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || !field.name || !field.validity.valid) return;
                setFieldErrors(current => { if (!current[field.name]) return current; const next = { ...current }; delete next[field.name]; return next; });
              }}
            >
              <div>
                <label className="block space-y-2 text-sm">
                  Title
                  <Input autoFocus {...fieldProps("title")} required maxLength={200} value={title} onChange={event => setTitle(event.target.value)} />
                </label>
                {fieldError("title")}
              </div>
              <label className="block space-y-2 text-sm">
                Source
                <select className="w-full min-w-0 rounded-md border border-border bg-background p-2" value={kind} onChange={event => setKind(event.target.value as typeof kind)}>
                  <option value="text">Text</option>
                  <option value="file">File</option>
                  <option value="url">Public URL</option>
                </select>
              </label>
              {kind === "text" ? (
                <div>
                  <label className="block space-y-2 text-sm">
                    Content
                    <Textarea rows={7} {...fieldProps("content")} required maxLength={1_048_576} value={content} onChange={event => setContent(event.target.value)} />
                  </label>
                  {fieldError("content")}
                </div>
              ) : kind === "file" ? (
                <div>
                  <label className="block space-y-2 text-sm">
                    File
                    <Input type="file" {...fieldProps("file")} required accept=".pdf,.html,.htm,.md,.txt,.json,.csv" onChange={event => setFile(event.target.files?.[0] ?? null)} />
                    <span className="text-xs text-muted-foreground">PDF, HTML, Markdown, text, JSON or CSV · up to 10 MB</span>
                  </label>
                  {fieldError("file")}
                </div>
              ) : (
                <div>
                  <label className="block space-y-2 text-sm">
                    URL
                    <Input type="url" {...fieldProps("url")} required maxLength={2048} placeholder="https://example.com/document" value={url} onChange={event => setUrl(event.target.value)} />
                  </label>
                  {fieldError("url")}
                </div>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="outline" type="button" disabled={busy} onClick={close}>Cancel</Button>
                <Button type="submit" disabled={busy}>{busy ? "Importing…" : "Import source"}</Button>
              </div>
            </form>
          ) : dialog?.kind === "delete" ? (
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={busy} onClick={close}>Cancel</Button>
              <Button disabled={busy} variant="destructive" onClick={() => void removeSource(dialog.source)}>
                {busy ? "Saving…" : "Delete source"}
              </Button>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
      {documentModal}
    </section>
  );
}
