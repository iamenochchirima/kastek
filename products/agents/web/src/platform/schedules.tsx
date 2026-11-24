import "./management.css";
import "./workspace-surfaces.css";
import { CalendarClock } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { api, hasPermission, message, organizationPath, type Agent, type Schedule, type ScheduleOccurrence, type Version } from "./api";
import { ErrorMessage, Loading, useWorkspace } from "./shell";
import { ScheduleForm, currentScheduleAgents, type ScheduleVersion } from "./schedule-form";

function describeRule(schedule: Schedule) {
  const rule = schedule.rule;
  if (rule.kind === "daily") return `Every day at ${rule.localTime} · ${rule.timeZone}`;
  if (rule.kind === "weekly") return `${rule.weekdays.map((day) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day]).join(", ")} at ${rule.localTime} · ${rule.timeZone}`;
  if (rule.kind === "once") return new Date(rule.at).toLocaleString();
  if (rule.kind === "interval") return `Every ${rule.everySeconds} seconds from ${new Date(rule.anchor).toLocaleString()}`;
  return "Event trigger";
}

function describeTask(schedule: Schedule, report = false) {
  if (schedule.task.kind === "unread_digest") return "Unread messages";
  if (schedule.task.kind === "workspace_digest") return "Workspace attention";
  return report ? "Report" : "Agent task";
}

export function SchedulesPage() {
  const { organizationId, session } = useWorkspace();
  const isOwner = hasPermission(session.organizations.find((organization) => organization.id === organizationId), "workspace.manage");
  const path = `${organizationPath(organizationId)}/schedules`;
  const [schedules, setSchedules] = useState<Schedule[] | null>(null);
  const [versions, setVersions] = useState<ScheduleVersion[]>([]);
  const [tab, setTab] = useState<"member" | "workspace">("member");
  const [editing, setEditing] = useState<{ schedule?: Schedule; operationId: string } | null>(null);
  const [confirm, setConfirm] = useState<{ schedule: Schedule; action: "pause" | "resume" | "revoke"; operationId: string } | null>(null);
  const [selected, setSelected] = useState<Schedule | null>(null);
  const [occurrences, setOccurrences] = useState<ScheduleOccurrence[] | null>(null);
  const [preview, setPreview] = useState<{ schedule: Schedule; runs: string[] } | null>(null);
  const [dryRun, setDryRun] = useState<{ schedule: Schedule; supported: boolean; taskKind: string; wouldNotify: boolean; conversations: Array<{ id: string; displayName: string; unreadCount: number; link: string }> } | null>(null);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);

  async function refresh() {
    const result = await api<{ schedules: Schedule[] }>(path);
    setSchedules(result.schedules);
  }

  useEffect(() => {
    let live = true;
    api<{ enabled: boolean }>(`${path}/settings`).then((value) => { if (live) setEnabled(value.enabled); }).catch(() => { if (live) setEnabled(true); });
    Promise.all([
      api<{ schedules: Schedule[] }>(path),
      api<{ agents: Agent[] }>(`${organizationPath(organizationId)}/agents`).then(async ({ agents }) => {
        const details = await Promise.all(agents.map(async (agent) => {
          const { versions: available } = await api<{ versions: Version[] }>(`${organizationPath(organizationId)}/agents/${encodeURIComponent(agent.id)}`);
          return available.map((version) => ({ agentId: agent.id, agentName: agent.name, version }));
        }));
        return details.flat();
      }),
    ]).then(([result, available]) => {
      if (live) { setSchedules(result.schedules); setVersions(available); }
    }).catch((e) => { if (live) setError(message(e)); });
    return () => { live = false; };
  }, [organizationId, path]);

  async function toggleEnabled(next: boolean) {
    setBusy(true); setError("");
    try {
      const result = await api<{ enabled: boolean }>(`${path}/settings`, { enabled: next }, "PUT");
      setEnabled(result.enabled);
      toast.success(result.enabled ? "Schedules enabled" : "Schedules disabled");
      await refresh();
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  async function control() {
    if (!confirm) return;
    setBusy(true); setError("");
    try {
      await api(`${path}/${encodeURIComponent(confirm.schedule.id)}/${confirm.action}`, { operationId: confirm.operationId, expectedRevision: confirm.schedule.revision });
      await refresh();
      setConfirm(null);
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  async function runNow(schedule: Schedule) {
    setBusy(true); setError("");
    try { await api(`${path}/${encodeURIComponent(schedule.id)}/run-now`, {}); toast.success("Run started"); await refresh(); }
    catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  async function skipNext(schedule: Schedule) {
    setBusy(true); setError("");
    try { await api(`${path}/${encodeURIComponent(schedule.id)}/skip-next`, { operationId: crypto.randomUUID() }); toast.success("Next run skipped"); await refresh(); }
    catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  async function openDryRun(schedule: Schedule) {
    setError("");
    try {
      const result = await api<{ supported: boolean; taskKind: string; wouldNotify: boolean; result: { conversations?: Array<{ id: string; displayName: string; unreadCount: number; link: string }> } | null }>(`${path}/${encodeURIComponent(schedule.id)}/dry-run`, {});
      setDryRun({ schedule, supported: result.supported, taskKind: result.taskKind, wouldNotify: result.wouldNotify, conversations: result.result?.conversations ?? [] });
    } catch (e) { setError(message(e)); }
  }

  async function openOccurrences(schedule: Schedule) {
    setSelected(schedule); setOccurrences(null); setError("");
    try {
      const result = await api<{ occurrences: ScheduleOccurrence[] }>(`${path}/${encodeURIComponent(schedule.id)}/occurrences`);
      setOccurrences(result.occurrences);
    } catch (e) { setError(message(e)); }
  }

  async function openPreview(schedule: Schedule) {
    setError("");
    try {
      const result = await api<{ nextRuns: string[] }>(`${path}/${encodeURIComponent(schedule.id)}/preview`);
      setPreview({ schedule, runs: result.nextRuns });
    } catch (e) { setError(message(e)); }
  }

  const visible = schedules?.filter((schedule) => schedule.scope === tab) ?? null;

  return <section className="management-page">
    <div className="management-header">
      <h1>Schedules</h1>
      <div className="flex flex-wrap items-center gap-3">
        {isOwner && enabled !== null ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} disabled={busy} onChange={(event) => void toggleEnabled(event.target.checked)} />Schedules enabled</label> : null}
        <Button disabled={!currentScheduleAgents(versions).length || enabled === false} onClick={() => { setError(""); setEditing({ operationId: crypto.randomUUID() }); }}>Create schedule</Button>
      </div>
    </div>
    {enabled === false ? <p role="status" className="rounded-md border border-border p-3 text-sm text-muted-foreground">Schedules are disabled for this workspace.</p> : null}
    <div className="flex gap-2" role="tablist" aria-label="Schedule scope">
      {(["member", "workspace"] as const).map((value) => <Button key={value} role="tab" aria-selected={tab === value} variant={tab === value ? "default" : "outline"} size="sm" onClick={() => setTab(value)}>{value === "member" ? "Personal" : "Workspace"}</Button>)}
    </div>
    {!confirm && !editing && !selected && !preview ? <ErrorMessage value={error} /> : null}
    {!schedules && !error ? <Loading /> : visible ? <div className="workspace-record-list">
      {visible.length ? visible.map((schedule) => {
        const pinned = versions.find((item) => item.version.id === schedule.versionId);
        return <div key={schedule.id} className="workspace-record space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="workspace-record-heading">
              <span className="workspace-record-icon"><CalendarClock size={17} strokeWidth={1.7} aria-hidden="true" /></span>
              <div className="workspace-record-copy">
                <h2>{schedule.name}</h2>
                <p>{pinned ? pinned.agentName : "Agent configuration unavailable"} · {describeTask(schedule, pinned?.version.configuration.capabilities.workflows.enabled)} · {schedule.state}</p>
                <p>{describeRule(schedule)}</p>
                <p>{schedule.nextOccurrenceAt ? `Next ${new Date(schedule.nextOccurrenceAt).toLocaleString()}` : "No next run"}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => void openPreview(schedule)}>Preview</Button>
              <Button variant="outline" size="sm" onClick={() => void openDryRun(schedule)}>Dry run</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void runNow(schedule)}>Run now</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void skipNext(schedule)}>Skip next</Button>
              <Button variant="outline" size="sm" onClick={() => void openOccurrences(schedule)}>Runs</Button>
              {schedule.state !== "revoked" ? <>
                <Button variant="outline" size="sm" onClick={() => { setError(""); setEditing({ schedule, operationId: crypto.randomUUID() }); }}>Edit</Button>
                <Button variant="ghost" size="sm" onClick={() => { setError(""); setConfirm({ schedule, action: schedule.state === "paused" ? "resume" : "pause", operationId: crypto.randomUUID() }); }}>{schedule.state === "paused" ? "Resume" : "Pause"}</Button>
                <Button variant="ghost" size="sm" onClick={() => { setError(""); setConfirm({ schedule, action: "revoke", operationId: crypto.randomUUID() }); }}>Revoke</Button>
              </> : null}
            </div>
          </div>
          <details className="workspace-record-extra text-xs text-muted-foreground">
            <summary className="cursor-pointer">Delivery and limits</summary>
            <dl className="mt-3 grid gap-2 break-all">
              <div><dt className="font-medium">Deliver to</dt><dd>{schedule.delivery.channels.join(", ")}</dd></div>
              <div><dt className="font-medium">Expiry</dt><dd>{new Date(schedule.expiresAt).toLocaleString()}</dd></div>
              <div><dt className="font-medium">Daily limit</dt><dd>{schedule.maxOccurrencesPerDay}</dd></div>
              <div><dt className="font-medium">Configuration</dt><dd>{schedule.versionId}</dd></div>
            </dl>
          </details>
        </div>;
      }) : <p className="management-empty">{currentScheduleAgents(versions).length ? tab === "member" ? "No personal schedules yet." : "No workspace schedules yet." : <>Enable Schedules on an agent first. <Link to="/app/agents" className="underline underline-offset-4">Configure agent</Link></>}</p>}
    </div> : null}
    <ScheduleForm key={editing?.operationId ?? "closed"} open={Boolean(editing)} schedule={editing?.schedule} operationId={editing?.operationId ?? ""} versions={versions} path={path} onClose={() => setEditing(null)} onSaved={refresh} />
    <Dialog open={Boolean(confirm)} onOpenChange={(value) => { if (!value && !busy) setConfirm(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{confirm?.action === "pause" ? "Pause schedule" : confirm?.action === "resume" ? "Resume schedule" : "Revoke schedule"}</DialogTitle>
          <DialogDescription>{confirm?.action === "pause" ? "Future runs will pause. A run that already started can finish." : confirm?.action === "resume" ? "Future runs resume from the next occurrence." : "Future runs stop and active runs are cancelled. This cannot be undone."}</DialogDescription>
        </DialogHeader>
        <ErrorMessage value={error} />
        <p className="break-words text-sm">{confirm?.schedule.name}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={() => setConfirm(null)}>Cancel</Button>
          <Button variant={confirm?.action === "revoke" ? "destructive" : "default"} disabled={busy} onClick={() => void control()}>{busy ? "Saving…" : confirm?.action === "pause" ? "Pause" : confirm?.action === "resume" ? "Resume" : "Revoke"}</Button>
        </div>
      </DialogContent>
    </Dialog>
    <Dialog open={Boolean(selected)} onOpenChange={(value) => { if (!value) setSelected(null); }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{selected?.name} runs</DialogTitle><DialogDescription>Times are shown in your local timezone.</DialogDescription></DialogHeader>
        <ErrorMessage value={error} />
        {!occurrences && !error ? <Loading /> : occurrences?.length ? <ul className="management-list">{occurrences.map((occurrence) => {
          const elapsed = occurrence.startedAt && occurrence.completedAt ? Math.max(0, new Date(occurrence.completedAt).getTime() - new Date(occurrence.startedAt).getTime()) : null;
          const result = occurrence.result as { totalUnread?: number; truncated?: boolean; noChange?: boolean } | null;
          const outcome = result?.noChange ? "No changes" : typeof result?.totalUnread === "number" ? `${result.totalUnread} conversation${result.totalUnread === 1 ? "" : "s"}${result.truncated ? ", truncated" : ""}` : "";
          return <li key={occurrence.id} className="flex flex-wrap items-start justify-between gap-3 py-4 text-sm">
            <div className="min-w-0 space-y-1"><p>{new Date(occurrence.scheduledAt).toLocaleString()}</p><p className="break-words text-xs text-muted-foreground">{occurrence.status.replaceAll("_", " ")}{elapsed === null ? "" : ` · ${elapsed < 60_000 ? `${Math.round(elapsed / 1000)}s` : `${Math.round(elapsed / 60_000)}m`}`}{outcome ? ` · ${outcome}` : ""}</p>{occurrence.errorCode ? <p className="break-words text-xs text-muted-foreground">Reason: {occurrence.errorCode.replaceAll("_", " ").toLowerCase()}</p> : null}</div>
            {occurrence.taskId ? <Link className="underline underline-offset-4" to={`/app/tasks/${encodeURIComponent(occurrence.taskId)}`} onClick={() => setSelected(null)}>Open task</Link> : null}
          </li>;
        })}</ul> : occurrences ? <p className="text-sm text-muted-foreground">No runs yet.</p> : null}
      </DialogContent>
    </Dialog>
    <Dialog open={Boolean(dryRun)} onOpenChange={(value) => { if (!value) setDryRun(null); }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Dry run</DialogTitle><DialogDescription>Reads only. Nothing is sent or recorded.</DialogDescription></DialogHeader>
        {dryRun?.supported ? dryRun.conversations.length ? <ul className="space-y-2 text-sm">{dryRun.conversations.map((conversation) => <li key={conversation.id}><Link className="underline underline-offset-4" to={conversation.link} onClick={() => setDryRun(null)}>{conversation.displayName}</Link> <span className="text-muted-foreground">· {conversation.unreadCount} unread</span></li>)}</ul> : <p className="text-sm text-muted-foreground">Nothing to report. The run would be silent.</p> : <p className="text-sm text-muted-foreground">Dry run is available for digest schedules. This is an {dryRun?.taskKind?.replaceAll("_", " ")} schedule.</p>}
        <div className="flex justify-end"><Button onClick={() => setDryRun(null)}>Done</Button></div>
      </DialogContent>
    </Dialog>
    <Dialog open={Boolean(preview)} onOpenChange={(value) => { if (!value) setPreview(null); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Next runs</DialogTitle><DialogDescription>These times are resolved from the saved rule and timezone.</DialogDescription></DialogHeader>
        {preview?.runs.length ? <ol className="space-y-2 text-sm">{preview.runs.map((run) => <li key={run}>{new Date(run).toLocaleString()}</li>)}</ol> : <p className="text-sm text-muted-foreground">No future runs.</p>}
        <div className="flex justify-end"><Button onClick={() => setPreview(null)}>Done</Button></div>
      </DialogContent>
    </Dialog>
  </section>;
}
