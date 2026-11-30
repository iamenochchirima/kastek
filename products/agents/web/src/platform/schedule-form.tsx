import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { api, message, type Schedule, type ScheduleRule, type ScheduleTask, type Version } from "./api";
import { localDateTime } from "./time";
import { ErrorMessage } from "./shell";

export type ScheduleVersion = { agentId: string; agentName: string; version: Version };
export const currentScheduleAgents = (versions: ScheduleVersion[]) => versions
  .filter((item) => !versions.some((other) => other.agentId === item.agentId && other.version.number > item.version.number))
  .filter((item) => item.version.configuration.executionKind === "business" && item.version.configuration.capabilities.schedules.enabled);

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const channels = ["in_app", "email", "whatsapp", "telegram"] as const;

export function ScheduleForm({ open, schedule, operationId, versions, path, onClose, onSaved }: {
  open: boolean;
  schedule?: Schedule;
  operationId: string;
  versions: ScheduleVersion[];
  path: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const agents = currentScheduleAgents(versions);
  const pinned = schedule ? versions.find((item) => item.version.id === schedule.versionId) : undefined;
  const selectable = schedule && pinned ? [pinned, ...agents.filter((item) => item.agentId !== pinned.agentId)] : agents;
  const [name, setName] = useState(schedule?.name ?? "");
  const [versionId, setVersionId] = useState(schedule?.versionId ?? agents[0]?.version.id ?? "");
  const [taskKind, setTaskKind] = useState<ScheduleTask["kind"]>(schedule?.task.kind ?? "unread_digest");
  const [instruction, setInstruction] = useState(schedule?.task.kind === "agent_prompt" ? schedule.task.instruction : "");
  const [maxItems, setMaxItems] = useState(schedule?.task.kind === "unread_digest" || schedule?.task.kind === "workspace_digest" ? schedule.task.maxItems : 20);
  const [windowHours, setWindowHours] = useState(schedule?.task.kind === "unread_digest" || schedule?.task.kind === "workspace_digest" ? String(schedule.task.windowHours ?? "") : "");
  const [ruleKind, setRuleKind] = useState<ScheduleRule["kind"]>(schedule?.rule.kind ?? "daily");
  const [timeZone, setTimeZone] = useState(schedule?.rule.kind === "daily" || schedule?.rule.kind === "weekly" ? schedule.rule.timeZone : Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [localTime, setLocalTime] = useState(schedule?.rule.kind === "daily" || schedule?.rule.kind === "weekly" ? schedule.rule.localTime : "08:00");
  const [selectedDays, setSelectedDays] = useState<number[]>(schedule?.rule.kind === "weekly" ? schedule.rule.weekdays : [1]);
  const [at, setAt] = useState(localDateTime(schedule?.rule.kind === "once" ? schedule.rule.at : new Date(Date.now() + 300_000).toISOString()));
  const [anchor, setAnchor] = useState(localDateTime(schedule?.rule.kind === "interval" ? schedule.rule.anchor : new Date(Date.now() + 300_000).toISOString()));
  const [everySeconds, setEverySeconds] = useState(schedule?.rule.kind === "interval" ? schedule.rule.everySeconds : 3600);
  const [selectedChannels, setSelectedChannels] = useState<Array<(typeof channels)[number]>>(schedule?.delivery.channels ?? ["in_app"]);
  const [expiresAt, setExpiresAt] = useState(localDateTime(schedule?.expiresAt ?? new Date(Date.now() + 90 * 86_400_000).toISOString()));
  const [maxOccurrencesPerDay, setMaxOccurrencesPerDay] = useState(schedule?.maxOccurrencesPerDay ?? (taskKind === "agent_prompt" ? 20 : 1));
  const [scope, setScope] = useState<"member" | "workspace">(schedule?.scope ?? "member");
  const [reviewerAccountId, setReviewerAccountId] = useState(schedule?.reviewerAccountId ?? "");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [nextRuns, setNextRuns] = useState<string[] | null>(null);

  function toggleChannel(channel: (typeof channels)[number]) {
    setSelectedChannels((current) => current.includes(channel) ? current.filter((value) => value !== channel) : [...current, channel]);
  }

  function toggleDay(day: number) {
    setSelectedDays((current) => current.includes(day) ? current.filter((value) => value !== day) : [...current, day].sort());
  }

  function buildRule(): ScheduleRule {
    return ruleKind === "once"
      ? { kind: "once", at: new Date(at).toISOString() }
      : ruleKind === "interval"
        ? { kind: "interval", anchor: new Date(anchor).toISOString(), everySeconds }
        : ruleKind === "weekly"
          ? { kind: "weekly", timeZone, localTime, weekdays: selectedDays }
          : { kind: "daily", timeZone, localTime };
  }

  async function previewRuns() {
    setError("");
    try {
      const result = await api<{ nextRuns: string[] }>(`${path}/rule-preview`, { rule: buildRule() });
      setNextRuns(result.nextRuns);
    } catch (e) { setError(message(e)); }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const task: ScheduleTask = taskKind === "agent_prompt"
        ? { kind: "agent_prompt", instruction }
        : taskKind === "workspace_digest"
          ? { kind: "workspace_digest", maxItems, ...(Number(windowHours) > 0 ? { windowHours: Number(windowHours) } : {}) }
          : { kind: "unread_digest", maxItems, ...(Number(windowHours) > 0 ? { windowHours: Number(windowHours) } : {}) };
      const rule = buildRule();
      const agent = versions.find((item) => item.version.id === versionId);
      if (!agent) throw new Error("Choose an agent");
      await api(schedule ? `${path}/${encodeURIComponent(schedule.id)}` : path, {
        operationId,
        name,
        scope,
        agentId: agent.agentId,
        versionId: agent.version.id,
        task,
        rule,
        delivery: { channels: selectedChannels },
        expiresAt: new Date(expiresAt).toISOString(),
        maxOccurrencesPerDay,
        ...(reviewerAccountId.trim() ? { reviewerAccountId: reviewerAccountId.trim() } : {}),
        ...(schedule ? { expectedRevision: schedule.revision } : {}),
      }, schedule ? "PATCH" : "POST");
      await onSaved();
      onClose();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open={open} onOpenChange={(value) => { if (!value && !busy) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{schedule ? "Edit schedule" : "Create schedule"}</DialogTitle>
        <DialogDescription>{schedule ? "Changes apply to future runs. A run that already started keeps its version." : "A schedule runs a fixed task and delivers the result to you."}</DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={(event) => void save(event)} onChange={() => setNextRuns(null)}>
        <ErrorMessage value={error} />
        <label className="block space-y-2 text-sm">Name<Input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} autoFocus /></label>
        <label className="block space-y-2 text-sm">Agent<select required className="w-full min-w-0 rounded-md border border-border bg-background p-2" value={versionId} onChange={(event) => setVersionId(event.target.value)}>
          <option value="" disabled>Select agent</option>
          {versionId && !selectable.some((item) => item.version.id === versionId) ? <option value={versionId}>Current configuration unavailable</option> : null}
          {selectable.map((item) => <option key={item.version.id} value={item.version.id}>{item.agentName}</option>)}
        </select></label>
        <label className="block space-y-2 text-sm">Scope<select className="w-full rounded-md border border-border bg-background p-2" value={scope} onChange={(event) => setScope(event.target.value as "member" | "workspace")}>
          <option value="member">Personal</option>
          <option value="workspace">Workspace</option>
        </select></label>
        <label className="block space-y-2 text-sm">Task<select className="w-full rounded-md border border-border bg-background p-2" value={taskKind} onChange={(event) => setTaskKind(event.target.value as ScheduleTask["kind"])}>
          <option value="unread_digest">Unread messages</option>
          <option value="agent_prompt">Agent task</option>
          {scope === "workspace" ? <option value="workspace_digest">Workspace attention</option> : null}
        </select></label>
        {taskKind === "agent_prompt" ? <label className="block space-y-2 text-sm">Instructions<Textarea required rows={4} maxLength={8000} value={instruction} onChange={(event) => setInstruction(event.target.value)} /></label> : null}
        {taskKind !== "agent_prompt" ? <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-2 text-sm">Maximum conversations<Input type="number" min={1} max={50} value={maxItems} onChange={(event) => setMaxItems(Number(event.target.value))} /></label>
          <label className="block space-y-2 text-sm">Lookback hours<Input type="number" min={1} max={168} placeholder="No limit" value={windowHours} onChange={(event) => setWindowHours(event.target.value)} /></label>
        </div> : null}
        <label className="block space-y-2 text-sm">Repeat<select className="w-full rounded-md border border-border bg-background p-2" value={ruleKind} onChange={(event) => setRuleKind(event.target.value as ScheduleRule["kind"])}>
          <option value="daily">Every day</option>
          <option value="weekly">Every week</option>
          <option value="once">Once</option>
          <option value="interval">Fixed interval</option>
        </select></label>
        {ruleKind === "daily" || ruleKind === "weekly" ? <>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block space-y-2 text-sm">Time<Input required type="time" value={localTime} onChange={(event) => setLocalTime(event.target.value)} /></label>
            <label className="block space-y-2 text-sm">Time zone<Input required value={timeZone} onChange={(event) => setTimeZone(event.target.value)} /></label>
          </div>
          {ruleKind === "weekly" ? <fieldset className="space-y-2 text-sm"><legend>Days</legend><div className="flex flex-wrap gap-3">{weekdays.map((label, day) => <label key={label} className="flex items-center gap-2"><input type="checkbox" checked={selectedDays.includes(day)} onChange={() => toggleDay(day)} />{label}</label>)}</div></fieldset> : null}
        </> : null}
        {ruleKind === "once" ? <label className="block space-y-2 text-sm">Run at<Input required type="datetime-local" value={at} onChange={(event) => setAt(event.target.value)} /></label> : null}
        {ruleKind === "interval" ? <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-2 text-sm">First run<Input required type="datetime-local" value={anchor} onChange={(event) => setAnchor(event.target.value)} /></label>
          <label className="block space-y-2 text-sm">Interval in seconds<Input required type="number" min={900} value={everySeconds} onChange={(event) => setEverySeconds(Number(event.target.value))} /></label>
        </div> : null}
        {versions.find((item) => item.version.id === versionId)?.version.configuration.capabilities.workflows.enabled ? <label className="block space-y-2 text-sm">Report reviewer account<Input value={reviewerAccountId} onChange={(event) => setReviewerAccountId(event.target.value)} placeholder="Defaults to the schedule owner" /></label> : null}
        <fieldset className="space-y-2 text-sm"><legend>Deliver to</legend><div className="flex flex-wrap gap-3">{channels.map((channel) => <label key={channel} className="flex items-center gap-2"><input type="checkbox" checked={selectedChannels.includes(channel)} onChange={() => toggleChannel(channel)} />{channel === "in_app" ? "In app" : channel === "email" ? "Email" : channel === "whatsapp" ? "WhatsApp" : "Telegram"}</label>)}</div></fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-2 text-sm">Expires at<Input required type="datetime-local" value={expiresAt} max={localDateTime(new Date(Date.now() + 365 * 86_400_000).toISOString())} onChange={(event) => setExpiresAt(event.target.value)} /></label>
          <label className="block space-y-2 text-sm">Runs per day<Input required type="number" min={1} max={20} value={maxOccurrencesPerDay} onChange={(event) => setMaxOccurrencesPerDay(Number(event.target.value))} /></label>
        </div>
        {nextRuns ? <div className="rounded-md border border-border p-3 text-sm"><p className="font-medium">Next three runs</p>{nextRuns.length ? <ol className="mt-2 space-y-1 text-muted-foreground">{nextRuns.map((run) => <li key={run}>{new Date(run).toLocaleString()}</li>)}</ol> : <p className="mt-2 text-muted-foreground">No future runs.</p>}</div> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => void previewRuns()}>Preview runs</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !versionId || !selectedChannels.length}>{busy ? "Saving…" : schedule ? "Save changes" : "Create schedule"}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
