import "./knowledge-source-workspace.css";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  PiArrowCounterClockwise as RestoreIcon,
  PiCaretDown as CaretDown,
  PiCaretUp as CaretUp,
  PiClockCounterClockwise as HistoryIcon,
  PiDotsThreeVertical as MoreVertical,
  PiDownload as DownloadIcon,
  PiFileText as FileText,
  PiGlobe as Globe,
  PiX as CloseIcon,
} from "react-icons/pi";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import {
  ApiError,
  api,
  message,
  organizationPath,
  type KnowledgeImport,
  type KnowledgePreview,
  type KnowledgeRevision,
  type KnowledgeSource,
  type KnowledgeSources,
} from "./api";
import { ErrorMessage, Loading } from "./shell";
import { diffDocument } from "./text-diff";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 8192) binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return btoa(binary);
}

function formatVersionTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatFullTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function versionDateGroup(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Earlier";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfTarget) / 86_400_000);
  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth()) return "This month";
  return "Earlier";
}

function groupRevisionsByDate(revisions: readonly KnowledgeRevision[]): Array<{ label: string; items: KnowledgeRevision[] }> {
  const groups: Array<{ label: string; items: KnowledgeRevision[] }> = [];
  for (const revision of revisions) {
    const label = versionDateGroup(revision.acquiredAt);
    const existing = groups.find(group => group.label === label);
    if (existing) existing.items.push(revision);
    else groups.push({ label, items: [revision] });
  }
  return groups;
}

export type KnowledgeStatusTone = "ready" | "warning" | "importing" | "unavailable";

export type KnowledgeSourceTableRow = {
  id: string;
  title: string;
  kind?: KnowledgeSource["kind"];
  attachedAgents?: string[];
  canOpen: boolean;
  onOpen?: () => void;
  statusLabel: string;
  statusTone: KnowledgeStatusTone;
  revisionCell: ReactNode;
  updatedAt?: string | null;
  actionsLabel: string;
  menuContent: ReactNode;
};

export function KnowledgeSourceTable({ rows }: { rows: KnowledgeSourceTableRow[] }) {
  return (
    <div className="agent-knowledge-table-wrap">
      <table className="agent-knowledge-table">
        <thead>
          <tr>
            <th scope="col">Source</th>
            <th scope="col">Status</th>
            <th scope="col">Revision</th>
            <th scope="col">Last updated</th>
            <th scope="col" className="agent-knowledge-actions-col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => {
            const Icon = row.kind === "public_url" ? Globe : FileText;
            const statusClass = row.statusTone === "ready"
              ? "agent-knowledge-status"
              : row.statusTone === "warning"
                ? "agent-knowledge-status is-warning"
                : row.statusTone === "importing"
                  ? "agent-knowledge-status is-importing"
                  : "agent-knowledge-status is-unavailable";
            const badgeTitle = row.attachedAgents?.length ? row.attachedAgents.join(", ") : undefined;
            const titleContent = (
              <>
                <Icon size={16} aria-hidden="true" />
                <span className="agent-knowledge-name">{row.title}</span>
              </>
            );
            return (
              <tr key={row.id}>
                <td>
                  <div className="agent-knowledge-source">
                    {row.onOpen ? (
                      <button
                        type="button"
                        className="agent-knowledge-trigger"
                        disabled={!row.canOpen}
                        onClick={row.onOpen}
                      >
                        {titleContent}
                      </button>
                    ) : (
                      <span className="agent-knowledge-trigger">{titleContent}</span>
                    )}
                    {row.attachedAgents?.length ? (
                      <span className="agent-knowledge-badge" title={badgeTitle}>
                        {row.attachedAgents.length === 1 ? "1 agent" : `${row.attachedAgents.length} agents`}
                      </span>
                    ) : null}
                  </div>
                </td>
                <td>
                  <span className={statusClass}>{row.statusLabel}</span>
                </td>
                <td>{row.revisionCell}</td>
                <td className="agent-knowledge-updated">
                  {row.updatedAt ? (
                    <time dateTime={row.updatedAt} title={formatFullTimestamp(row.updatedAt)}>
                      {formatVersionTimestamp(row.updatedAt)}
                    </time>
                  ) : (
                    <span>—</span>
                  )}
                </td>
                <td className="agent-knowledge-actions">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button type="button" size="icon-sm" variant="ghost" aria-label={row.actionsLabel}>
                        <MoreVertical size={16} aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">{row.menuContent}</DropdownMenuContent>
                  </DropdownMenu>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function useSourceDocumentModal({
  organizationId,
  onRevisionSaved,
}: {
  organizationId: string;
  onRevisionSaved?: (result: {
    previousSource: KnowledgeSource;
    freshSource: KnowledgeSource;
    revisionId: string;
    revision: number;
  }) => Promise<void> | void;
}) {
  const [preview, setPreview] = useState<{
    source: KnowledgeSource;
    currentRevision: KnowledgeRevision;
    revision: KnowledgeRevision;
    text: string | null;
  } | null>(null);
  const [draftText, setDraftText] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [savingPreview, setSavingPreview] = useState(false);
  const [discardPromptOpen, setDiscardPromptOpen] = useState(false);
  const [pendingCloseAction, setPendingCloseAction] = useState<"close" | { restoreFrom: KnowledgeRevision; text: string } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showChanges, setShowChanges] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [activeHunk, setActiveHunk] = useState(0);
  const [cacheVersion, setCacheVersion] = useState(0);
  const revisionCache = useRef<Map<string, string>>(new Map());
  const diffContainerRef = useRef<HTMLDivElement | null>(null);
  const previewSequence = useRef(0);

  const canEditSource = Boolean(preview && preview.source.canApprove && preview.source.state === "active" && preview.text !== null);
  const isPreviewDirty = Boolean(canEditSource && preview && draftText !== preview.text);

  const orderedRevisions = useMemo(() => {
    if (!preview) return [];
    return [...preview.source.revisions]
      .filter(item => item.state !== "withdrawn")
      .sort((a, b) => b.revision - a.revision);
  }, [preview]);

  const groupedHistory = useMemo(() => groupRevisionsByDate(orderedRevisions), [orderedRevisions]);

  const previousRevision = useMemo(() => {
    if (!preview) return null;
    return orderedRevisions.find(item => item.revision < preview.revision.revision) ?? null;
  }, [orderedRevisions, preview]);

  const isViewingCurrent = Boolean(preview && preview.revision.id === preview.currentRevision.id);

  const selectedRevisionText = useMemo(() => {
    if (!preview) return undefined;
    void cacheVersion;
    if (isViewingCurrent && preview.text !== null) return preview.text;
    return revisionCache.current.get(preview.revision.id);
  }, [preview, isViewingCurrent, cacheVersion]);

  const previousRevisionText = useMemo(() => {
    if (!previousRevision) return undefined;
    void cacheVersion;
    return revisionCache.current.get(previousRevision.id);
  }, [previousRevision, cacheVersion]);

  const isEditingMode = Boolean(
    preview && (!historyOpen || (isViewingCurrent && (!showChanges || !previousRevision))),
  );

  const documentDiff = useMemo(() => {
    if (!historyOpen || !showChanges || !previousRevision) return null;
    if (selectedRevisionText === undefined || previousRevisionText === undefined) return null;
    return diffDocument(previousRevisionText, selectedRevisionText);
  }, [historyOpen, showChanges, previousRevision, selectedRevisionText, previousRevisionText]);

  useEffect(() => {
    setActiveHunk(0);
  }, [preview?.revision.id, showChanges, historyOpen]);

  function scrollToHunk(index: number) {
    if (!documentDiff || documentDiff.editCount === 0) return;
    const wrapped = ((index % documentDiff.editCount) + documentDiff.editCount) % documentDiff.editCount;
    setActiveHunk(wrapped);
    const target = diffContainerRef.current?.querySelector<HTMLElement>(`[data-diff-hunk="${wrapped}"]`);
    target?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  async function ensureRevisionText(sourceId: string, revisionId: string, sequence: number): Promise<string> {
    const cached = revisionCache.current.get(revisionId);
    if (cached !== undefined) return cached;
    const result = await api<KnowledgePreview>(`${organizationPath(organizationId)}/knowledge/sources/${sourceId}/revisions/${revisionId}/preview`);
    if (sequence !== previewSequence.current) throw new Error("Cancelled");
    revisionCache.current.set(revisionId, result.text);
    setCacheVersion(v => v + 1);
    return result.text;
  }

  function closePreviewImmediately() {
    previewSequence.current++;
    revisionCache.current.clear();
    setDiscardPromptOpen(false);
    setPendingCloseAction(null);
    setHistoryOpen(false);
    setHistoryLoading(false);
    setHistoryError("");
    setPreview(null);
    setDraftText("");
    setPreviewError("");
  }

  function requestClosePreview() {
    if (savingPreview) return;
    if (isPreviewDirty) {
      setPendingCloseAction("close");
      setDiscardPromptOpen(true);
      return;
    }
    closePreviewImmediately();
  }

  async function openPreview(source: KnowledgeSource, selected?: KnowledgeRevision, options?: { openHistory?: boolean }) {
    const currentRevision = selected ?? [...source.revisions].filter(item => item.state !== "withdrawn").sort((a, b) => b.revision - a.revision)[0];
    if (!currentRevision) return;
    const sequence = ++previewSequence.current;
    revisionCache.current.clear();
    setPreview({ source, currentRevision, revision: currentRevision, text: null });
    setDraftText("");
    setPreviewError("");
    setHistoryError("");
    setDiscardPromptOpen(false);
    setPendingCloseAction(null);
    setShowChanges(true);
    setHistoryOpen(Boolean(options?.openHistory));
    setPreviewLoading(true);

    const ordered = [...source.revisions].filter(item => item.state !== "withdrawn").sort((a, b) => b.revision - a.revision);
    const prev = ordered.find(item => item.revision < currentRevision.revision) ?? null;
    if (options?.openHistory && prev) setHistoryLoading(true);

    try {
      const text = await ensureRevisionText(source.id, currentRevision.id, sequence);
      if (sequence !== previewSequence.current) return;
      setPreview({ source, currentRevision, revision: currentRevision, text });
      setDraftText(text);
      if (options?.openHistory && prev) {
        await ensureRevisionText(source.id, prev.id, sequence);
      }
    } catch (reason) {
      if (sequence === previewSequence.current) {
        if (options?.openHistory && revisionCache.current.has(currentRevision.id)) {
          setHistoryError(message(reason));
        } else {
          setPreviewError(message(reason));
        }
      }
    } finally {
      if (sequence === previewSequence.current) {
        setPreviewLoading(false);
        setHistoryLoading(false);
      }
    }
  }

  async function selectHistoryRevision(targetRevision: KnowledgeRevision) {
    if (!preview || savingPreview) return;
    const sequence = previewSequence.current;
    setPreview(current => current ? { ...current, revision: targetRevision } : current);
    setHistoryError("");
    const prev = orderedRevisions.find(item => item.revision < targetRevision.revision) ?? null;
    const needsTarget = !revisionCache.current.has(targetRevision.id);
    const needsPrev = Boolean(showChanges && prev && !revisionCache.current.has(prev.id));
    if (!needsTarget && !needsPrev) return;
    setHistoryLoading(true);
    try {
      await Promise.all([
        ensureRevisionText(preview.source.id, targetRevision.id, sequence),
        ...(showChanges && prev ? [ensureRevisionText(preview.source.id, prev.id, sequence)] : []),
      ]);
    } catch (reason) {
      if (sequence === previewSequence.current) setHistoryError(message(reason));
    } finally {
      if (sequence === previewSequence.current) setHistoryLoading(false);
    }
  }

  async function toggleVersionHistory() {
    if (!preview || savingPreview) return;
    const nextOpen = !historyOpen;
    setHistoryOpen(nextOpen);
    setHistoryError("");
    if (nextOpen) {
      setShowChanges(true);
      const sequence = previewSequence.current;
      const prev = orderedRevisions.find(item => item.revision < preview.revision.revision) ?? null;
      if (prev && !revisionCache.current.has(prev.id)) {
        setHistoryLoading(true);
        try {
          await ensureRevisionText(preview.source.id, prev.id, sequence);
        } catch (reason) {
          if (sequence === previewSequence.current) setHistoryError(message(reason));
        } finally {
          if (sequence === previewSequence.current) setHistoryLoading(false);
        }
      }
    } else if (preview.revision.id !== preview.currentRevision.id) {
      setPreview(current => current ? { ...current, revision: current.currentRevision } : current);
    }
  }

  async function toggleShowChanges(checked: boolean) {
    setShowChanges(checked);
    if (!checked || !preview || !previousRevision) return;
    if (revisionCache.current.has(previousRevision.id)) return;
    const sequence = previewSequence.current;
    setHistoryLoading(true);
    setHistoryError("");
    try {
      await ensureRevisionText(preview.source.id, previousRevision.id, sequence);
    } catch (reason) {
      if (sequence === previewSequence.current) setHistoryError(message(reason));
    } finally {
      if (sequence === previewSequence.current) setHistoryLoading(false);
    }
  }

  async function waitForImportReady(job: KnowledgeImport, sequence: number): Promise<KnowledgeImport> {
    if (job.state === "ready") return job;
    if (job.state === "failed" || job.state === "cancelled") throw new Error(job.errorCode ?? "Could not process the updated document.");
    const deadline = Date.now() + 10 * 60 * 1000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 750));
      if (sequence !== previewSequence.current) throw new Error("Save cancelled.");
      const result = await api<{ job: KnowledgeImport }>(`${organizationPath(organizationId)}/knowledge/imports/${job.id}`);
      if (result.job.state === "ready") return result.job;
      if (result.job.state === "failed" || result.job.state === "cancelled") {
        throw new Error(result.job.errorCode ?? "Could not process the updated document.");
      }
    }
    throw new Error("Document processing timed out. Try again.");
  }

  async function persistNewRevision(
    contentToSave: string,
    options?: { closeAfter?: boolean; restoredFromRevision?: number },
  ): Promise<boolean> {
    if (!preview || !canEditSource || savingPreview) return false;
    if (!contentToSave.trim()) {
      setPreviewError("Document content cannot be empty.");
      return false;
    }
    const bytes = new TextEncoder().encode(contentToSave);
    if (bytes.byteLength > 10_485_760) {
      setPreviewError("Document content must be 10 MB or smaller.");
      return false;
    }
    const sequence = previewSequence.current;
    const source = preview.source;
    const base = organizationPath(organizationId);
    setSavingPreview(true);
    setPreviewError("");
    setHistoryError("");
    try {
      let job: KnowledgeImport | null = null;
      const operationId = crypto.randomUUID();
      for (let attempt = 0; attempt < 30; attempt++) {
        try {
          const result = await api<{ job: KnowledgeImport }>(`${base}/knowledge/imports`, {
            operationId,
            title: source.title,
            sourceId: source.id,
            kind: "upload",
            contentType: "text/markdown",
            contentBase64: toBase64(bytes),
          });
          job = result.job;
          break;
        } catch (reason) {
          if (reason instanceof ApiError && reason.code === "IMPORT_CONCURRENCY_LIMIT") {
            await new Promise(resolve => setTimeout(resolve, 1500));
            continue;
          }
          throw reason;
        }
      }
      if (!job) throw new Error("Import capacity is busy. Try again.");
      const readyJob = await waitForImportReady(job, sequence);
      const currentSources = (await api<KnowledgeSources>(`${base}/knowledge/sources`)).sources ?? [];
      let freshSource = currentSources.find(item => item.id === source.id) ?? source;
      const newRevision = freshSource.revisions.find(item => item.id === readyJob.revisionId);
      if (newRevision?.state === "candidate") {
        const updated = await api<{ source?: Partial<KnowledgeSource> }>(`${base}/knowledge/sources/${freshSource.id}/policy`, {
          operationId: crypto.randomUUID(),
          expectedGeneration: freshSource.generation,
          action: "approve",
          revisionId: readyJob.revisionId,
        });
        const refreshed = ((await api<KnowledgeSources>(`${base}/knowledge/sources`)).sources ?? []).find(item => item.id === source.id);
        freshSource = refreshed ?? {
          ...freshSource,
          ...updated.source,
          revisions: Array.isArray(updated.source?.revisions)
            ? updated.source.revisions
            : freshSource.revisions.map(item =>
                item.id === readyJob.revisionId ? { ...item, state: "approved" } : item,
              ),
        };
      }
      await onRevisionSaved?.({
        previousSource: source,
        freshSource,
        revisionId: readyJob.revisionId,
        revision: readyJob.revision,
      });
      toast.success(
        options?.restoredFromRevision !== undefined
          ? `Restored Revision ${options.restoredFromRevision} as Revision ${readyJob.revision}`
          : "Document updated",
      );
      if (sequence !== previewSequence.current) return true;
      revisionCache.current.set(readyJob.revisionId, contentToSave);
      setCacheVersion(v => v + 1);
      if (options?.closeAfter) {
        closePreviewImmediately();
      } else {
        const savedRevision = freshSource.revisions.find(item => item.id === readyJob.revisionId) ?? {
          id: readyJob.revisionId,
          revision: readyJob.revision,
          state: "approved" as const,
          acquiredAt: new Date().toISOString(),
        };
        setPreview({
          source: freshSource,
          currentRevision: savedRevision,
          revision: savedRevision,
          text: contentToSave,
        });
        setDraftText(contentToSave);
      }
      return true;
    } catch (reason) {
      if (sequence === previewSequence.current) setPreviewError(message(reason));
      return false;
    } finally {
      setSavingPreview(false);
    }
  }

  function requestRestoreVersion() {
    if (!preview || !canEditSource || savingPreview || isViewingCurrent || selectedRevisionText === undefined) return;
    if (isPreviewDirty) {
      setPendingCloseAction({ restoreFrom: preview.revision, text: selectedRevisionText });
      setDiscardPromptOpen(true);
      return;
    }
    void persistNewRevision(selectedRevisionText, { restoredFromRevision: preview.revision.revision });
  }

  function downloadPreview() {
    const content = isEditingMode && canEditSource ? draftText : selectedRevisionText;
    if (!preview || !content) return;
    const name = preview.source.title.replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "") || "source";
    const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name}-revision-${preview.revision.revision}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const downloadContent = isEditingMode && canEditSource ? draftText : selectedRevisionText;

  const modal = (
    <>
      <Dialog open={Boolean(preview)} onOpenChange={open => { if (!open) requestClosePreview(); }}>
        <DialogContent
          className={historyOpen ? "sm:max-w-5xl w-[min(94vw,66rem)]" : "sm:max-w-2xl"}
          showCloseButton={!savingPreview}
          onEscapeKeyDown={event => { if (savingPreview || discardPromptOpen) event.preventDefault(); }}
          onInteractOutside={event => { if (savingPreview || discardPromptOpen) event.preventDefault(); }}
        >
          <DialogHeader>
            <div className="flex flex-wrap items-start justify-between gap-3 pr-7">
              <div className="min-w-0 space-y-1">
                <DialogTitle>{preview?.source.title ?? "Source"}</DialogTitle>
                <DialogDescription>
                  {preview ? `Revision ${preview.revision.revision} · ${new Date(preview.revision.acquiredAt).toLocaleString()}${isViewingCurrent && isPreviewDirty ? " · Unsaved changes" : ""}` : ""}
                </DialogDescription>
              </div>
              <Button
                type="button"
                size="sm"
                variant={historyOpen ? "secondary" : "outline"}
                disabled={savingPreview || previewLoading}
                aria-pressed={historyOpen}
                onClick={() => void toggleVersionHistory()}
              >
                <HistoryIcon size={15} aria-hidden="true" />
                Version history
              </Button>
            </div>
          </DialogHeader>
          <ErrorMessage value={previewError || historyError} />
          {previewLoading ? <Loading /> : preview ? (
            <div className={historyOpen ? "doc-history-layout" : undefined}>
              <div className="min-w-0 space-y-3">
                {historyOpen ? (
                  <div className="doc-history-toolbar">
                    <div className="doc-history-toolbar-left">
                      {previousRevision ? (
                        <>
                          <label className="doc-history-toggle">
                            <input
                              type="checkbox"
                              checked={showChanges}
                              disabled={historyLoading || savingPreview}
                              onChange={event => void toggleShowChanges(event.target.checked)}
                            />
                            <span>Show changes</span>
                          </label>
                          {showChanges && documentDiff ? (
                            <div className="doc-history-edits">
                              <span className="text-xs text-muted-foreground">
                                Total: {documentDiff.editCount} {documentDiff.editCount === 1 ? "edit" : "edits"}
                              </span>
                              {documentDiff.editCount > 0 ? (
                                <div className="flex items-center gap-0.5">
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    className="h-7 w-7"
                                    variant="ghost"
                                    aria-label="Previous edit"
                                    onClick={() => scrollToHunk(activeHunk - 1)}
                                  >
                                    <CaretUp size={13} aria-hidden="true" />
                                  </Button>
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    className="h-7 w-7"
                                    variant="ghost"
                                    aria-label="Next edit"
                                    onClick={() => scrollToHunk(activeHunk + 1)}
                                  >
                                    <CaretDown size={13} aria-hidden="true" />
                                  </Button>
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </>
                      ) : (
                        <span className="text-xs text-muted-foreground">Initial version</span>
                      )}
                    </div>
                    <div className="doc-history-toolbar-right">
                      {isViewingCurrent && canEditSource && showChanges && previousRevision ? (
                        <Button type="button" size="sm" variant="outline" onClick={() => setShowChanges(false)}>
                          Edit document
                        </Button>
                      ) : null}
                      {!isViewingCurrent && canEditSource ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={savingPreview || historyLoading || selectedRevisionText === undefined}
                          onClick={requestRestoreVersion}
                        >
                          <RestoreIcon size={13} aria-hidden="true" />
                          {savingPreview ? "Restoring…" : "Restore this version"}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {isEditingMode ? (
                  canEditSource ? (
                    <Textarea
                      autoFocus
                      aria-label="Document content"
                      className="[field-sizing:fixed] h-[52dvh] min-h-[30dvh] max-h-[60dvh] w-full resize-y overflow-y-auto p-4 font-sans text-sm leading-6"
                      disabled={savingPreview}
                      value={draftText}
                      onChange={event => setDraftText(event.target.value)}
                    />
                  ) : selectedRevisionText ? (
                    <pre className="max-h-[55dvh] overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border p-4 font-sans text-sm leading-6">{selectedRevisionText}</pre>
                  ) : (
                    <p className="text-sm text-muted-foreground">This revision has no preview.</p>
                  )
                ) : historyLoading ? (
                  <div className="flex h-[52dvh] items-center justify-center rounded-md border border-border">
                    <Loading />
                  </div>
                ) : showChanges && previousRevision && documentDiff ? (
                  <div ref={diffContainerRef} className="doc-diff-view" role="region" aria-label={`Changes in Revision ${preview.revision.revision}`}>
                    <div className="doc-diff-banner">
                      <span>
                        Comparing Revision {preview.revision.revision} against Revision {previousRevision.revision}
                      </span>
                      {documentDiff.editCount === 0 ? (
                        <span className="text-muted-foreground">No changes</span>
                      ) : (
                        <span className="doc-diff-counts">
                          {documentDiff.addedLines > 0 ? <span className="doc-diff-count-add">+{documentDiff.addedLines}</span> : null}
                          {documentDiff.removedLines > 0 ? <span className="doc-diff-count-del">−{documentDiff.removedLines}</span> : null}
                        </span>
                      )}
                    </div>
                    <div className="doc-diff-lines">
                      {documentDiff.lines.map((line, index) => (
                        <div
                          key={index}
                          data-diff-hunk={line.isHunkStart && line.hunkIndex !== null ? line.hunkIndex : undefined}
                          className={`doc-diff-line is-${line.kind}${line.hunkIndex !== null && line.hunkIndex === activeHunk ? " is-active-hunk" : ""}`}
                        >
                          <span className="doc-diff-marker" aria-hidden="true">
                            {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : ""}
                          </span>
                          <span className="doc-diff-text">
                            {line.tokens ? line.tokens.map((token, tokenIndex) => (
                              <span
                                key={tokenIndex}
                                className={token.changed ? (line.kind === "added" ? "doc-diff-token-add" : "doc-diff-token-del") : undefined}
                              >
                                {token.text}
                              </span>
                            )) : (line.text || "\u00a0")}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : selectedRevisionText ? (
                  <pre className="max-h-[52dvh] overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border p-4 font-sans text-sm leading-6">{selectedRevisionText}</pre>
                ) : (
                  <p className="text-sm text-muted-foreground">This revision has no preview.</p>
                )}
              </div>

              {historyOpen ? (
                <aside className="doc-history-sidebar" aria-label="Version history">
                  <div className="doc-history-sidebar-header">
                    <h3 className="text-sm font-medium">Version history</h3>
                    <Button
                      type="button"
                      size="icon-sm"
                      className="h-7 w-7"
                      variant="ghost"
                      aria-label="Hide version history"
                      disabled={savingPreview}
                      onClick={() => void toggleVersionHistory()}
                    >
                      <CloseIcon size={14} aria-hidden="true" />
                    </Button>
                  </div>
                  <div className="doc-history-groups">
                    {groupedHistory.length ? groupedHistory.map(group => (
                      <div key={group.label} className="doc-history-group">
                        <div className="doc-history-group-label">{group.label}</div>
                        <div className="doc-history-list">
                          {group.items.map(item => {
                            const isCurrent = item.id === preview.currentRevision.id;
                            const isSelected = item.id === preview.revision.id;
                            return (
                              <button
                                key={item.id}
                                type="button"
                                aria-current={isSelected ? "true" : undefined}
                                className={`doc-history-item${isSelected ? " is-selected" : ""}`}
                                onClick={() => void selectHistoryRevision(item)}
                              >
                                <span className="doc-history-item-time">{formatVersionTimestamp(item.acquiredAt)}</span>
                                <span className="doc-history-item-meta">
                                  {isCurrent ? "Current version · " : ""}Revision {item.revision}
                                  {item.state === "candidate" ? " · Awaiting approval" : ""}
                                </span>
                                {item.authorName ? (
                                  <span className="doc-history-item-author">
                                    <span className="doc-history-author-dot" aria-hidden="true" />
                                    {item.authorName}
                                  </span>
                                ) : null}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )) : (
                      <p className="text-xs text-muted-foreground">No matching versions.</p>
                    )}
                  </div>
                </aside>
              ) : null}
            </div>
          ) : !previewError ? <p className="text-sm text-muted-foreground">This revision has no preview.</p> : null}
          <DialogFooter className="mt-4">
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="Download text"
              title="Download text"
              disabled={savingPreview || !downloadContent}
              onClick={downloadPreview}
            >
              <DownloadIcon size={16} aria-hidden="true" />
            </Button>
            {canEditSource && isEditingMode ? (
              <Button type="button" disabled={!isPreviewDirty || !draftText.trim() || savingPreview} onClick={() => void persistNewRevision(draftText)}>
                {savingPreview ? "Saving…" : "Save changes"}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={discardPromptOpen} onOpenChange={open => { if (!open && !savingPreview) { setDiscardPromptOpen(false); setPendingCloseAction(null); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingCloseAction && typeof pendingCloseAction === "object"
                ? `Discard unsaved edits and restore Revision ${pendingCloseAction.restoreFrom.revision}?`
                : `Save changes to ${preview?.source.title ?? "document"}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingCloseAction && typeof pendingCloseAction === "object"
                ? "You have unsaved edits in the current version. Save them first or discard them to restore the selected version."
                : "You have unsaved edits. Save them as a new revision or discard them before closing."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={savingPreview}>Keep editing</AlertDialogCancel>
            {pendingCloseAction && typeof pendingCloseAction === "object" ? (
              <>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={savingPreview}
                  onClick={() => {
                    const restore = pendingCloseAction;
                    setDiscardPromptOpen(false);
                    setPendingCloseAction(null);
                    void persistNewRevision(restore.text, { restoredFromRevision: restore.restoreFrom.revision });
                  }}
                >
                  Discard &amp; restore
                </Button>
                <Button
                  type="button"
                  disabled={!draftText.trim() || savingPreview}
                  onClick={() => {
                    setDiscardPromptOpen(false);
                    setPendingCloseAction(null);
                    void persistNewRevision(draftText);
                  }}
                >
                  {savingPreview ? "Saving…" : "Save edits"}
                </Button>
              </>
            ) : (
              <>
                <Button type="button" variant="destructive" disabled={savingPreview} onClick={() => closePreviewImmediately()}>Discard</Button>
                <Button type="button" disabled={!draftText.trim() || savingPreview} onClick={() => {
                  setDiscardPromptOpen(false);
                  setPendingCloseAction(null);
                  void persistNewRevision(draftText, { closeAfter: true });
                }}>
                  {savingPreview ? "Saving…" : "Save"}
                </Button>
              </>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  return { openPreview, modal };
}
