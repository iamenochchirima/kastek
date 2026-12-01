import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { HugeiconsIcon } from "@hugeicons/react";
import { Notification01Icon, ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@kasitek-labs/ui/tabs";
import { ApiError, api, message, organizationPath } from "./api";
import { NotificationPreferencesDialog, type NotificationDigestData, type useWorkspaceNotifications } from "./notifications-bell";
import "./inbox-alerts.css";

type SupportAlert = {
  id: string; conversationId: string; agentId: string; kind: string; createdAt: string; acknowledgedAt: string | null;
  state: string; assigneeAccountId: string | null; firstHumanReplyAt: string | null; href: string;
};
type AlertPage = { unread: number; alerts: SupportAlert[] };

export function useInboxAlerts(organizationId: string, accountId: string) {
  const [data, setData] = useState<AlertPage | null>(null);
  const [error, setError] = useState("");
  const generation = useRef(0), request = useRef(0);
  const base = organizationId ? `${organizationPath(organizationId)}/inbox-alerts` : "";
  const refresh = useCallback(async () => {
    if (!base || !accountId) return;
    const current = generation.current, sequence = ++request.current;
    try { const result = await api<Partial<AlertPage>>(base); if (current === generation.current && sequence === request.current) { setData({ unread: typeof result?.unread === "number" ? result.unread : 0, alerts: Array.isArray(result?.alerts) ? result.alerts : [] }); setError(""); } }
    catch (err) {
      if (current !== generation.current || sequence !== request.current) return;
      if (err instanceof ApiError && err.status === 404) { setData({ unread: 0, alerts: [] }); setError(""); return; }
      setError(message(err));
    }
  }, [base, accountId]);
  useEffect(() => {
    const activeGeneration = ++generation.current; setData(null); setError("");
    let running = false;
    const poll = async () => { if (running) return; running = true; try { await refresh(); } finally { running = false; } };
    void poll();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void poll(); }, 10000);
    const visible = () => { if (document.visibilityState === "visible") void poll(); };
    document.addEventListener("visibilitychange", visible);
    return () => { generation.current = activeGeneration + 1; window.clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [refresh]);
  async function acknowledge(id: string) {
    const current = generation.current;
    const result = await api<{ acknowledgedAt: string }>(`${base}/${encodeURIComponent(id)}/acknowledge`, {});
    if (current !== generation.current) return false;
    request.current++;
    setData(previous => previous ? { unread: Math.max(0, previous.unread - (previous.alerts.some(alert => alert.id === id && !alert.acknowledgedAt) ? 1 : 0)), alerts: previous.alerts.map(alert => alert.id === id ? { ...alert, acknowledgedAt: result.acknowledgedAt } : alert) } : previous);
    return true;
  }
  return { data, error, refresh, acknowledge };
}

export function NotificationsButton({ unread, onClick, mobile = false }: { unread: number; onClick(): void; mobile?: boolean }) {
  return <Button variant="ghost" className={mobile ? "inbox-alert-trigger inbox-alert-trigger-mobile" : "inbox-alert-trigger workspace-nav-link"} aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} title="Notifications" onClick={onClick}>
    <HugeiconsIcon icon={Notification01Icon} size={18} aria-hidden="true" /><span className="inbox-alert-trigger-label">Notifications</span>{unread > 0 ? <b className="inbox-alert-count" aria-hidden="true">{unread > 99 ? "99+" : unread}</b> : null}
  </Button>;
}
export const InboxAlertsButton = NotificationsButton;

function alertStatus(alert: SupportAlert) {
  if (alert.state === "resolved") return "Resolved";
  if (alert.firstHumanReplyAt) return "Human replied";
  if (alert.state === "automation_active") return "With agent";
  return alert.assigneeAccountId ? "Awaiting reply" : "Unassigned";
}

export function NotificationsDialog({
  organizationId,
  isOwner,
  open,
  onOpenChange,
  alertsController,
  notificationsController,
  restoreFocus,
}: {
  organizationId: string;
  isOwner: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  alertsController: ReturnType<typeof useInboxAlerts>;
  notificationsController: ReturnType<typeof useWorkspaceNotifications>;
  restoreFocus(): void;
}) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null), [actionError, setActionError] = useState("");
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [tab, setTab] = useState<"all" | "support" | "reminders">("all");
  const { data, error: alertsError, refresh: refreshAlerts, acknowledge: acknowledgeAlert } = alertsController;
  const { items, openItems, historyItems, error: notificationsError, busyId, refresh: refreshNotifications, acknowledge: acknowledgeNotification } = notificationsController;

  useEffect(() => {
    if (open) {
      setActionError("");
      void refreshAlerts();
      void refreshNotifications();
    }
  }, [open, refreshAlerts, refreshNotifications]);

  async function markAlertRead(alert: SupportAlert, visit: boolean) {
    setBusy(alert.id); setActionError("");
    try {
      if (!alert.acknowledgedAt && !await acknowledgeAlert(alert.id)) return;
      if (visit) { onOpenChange(false); navigate(alert.href || `/app/agents/${alert.agentId}?section=inbox&conversation=${encodeURIComponent(alert.conversationId)}`); }
    } catch (error) { setActionError(message(error)); } finally { setBusy(null); }
  }

  const supportAlerts = data?.alerts ?? [];
  const supportUnread = data?.unread ?? 0;
  const remindersLoading = items === null && !notificationsError;
  const supportLoading = data === null && !alertsError;

  const renderSupportSection = (emptyMessage: string | null) => {
    if (supportLoading) {
      return <div aria-label="Loading support alerts" className="space-y-3"><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div>;
    }
    return <>
      {alertsError || actionError ? <div className="space-y-2 pb-2"><p role="alert" className="text-sm text-destructive">{actionError || alertsError}</p><Button size="sm" variant="outline" onClick={() => { setActionError(""); void refreshAlerts(); }}>Retry</Button></div> : null}
      {supportAlerts.length ? <ul className="inbox-alert-list">{supportAlerts.map(alert => <li key={alert.id} className={alert.acknowledgedAt ? "" : "is-unread"}>
        <button type="button" className="inbox-alert-open" disabled={busy !== null} onClick={() => void markAlertRead(alert, true)}><span className="inbox-alert-copy"><strong>{alert.kind === "handoff_requested" ? "Human support requested" : alert.kind === "unassigned" ? "Request needs an assignee" : "Customer awaiting a reply"}</strong><span>{alertStatus(alert)} <span aria-hidden="true">·</span> <time dateTime={alert.createdAt}>{new Date(alert.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time></span></span><HugeiconsIcon icon={ArrowRight01Icon} size={16} aria-hidden="true" /><span className="sr-only">Open conversation</span></button>
        {!alert.acknowledgedAt ? <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void markAlertRead(alert, false)}>{busy === alert.id ? "Saving…" : "Mark read"}</Button> : null}
      </li>)}</ul> : !alertsError && emptyMessage ? <p className="py-6 text-center text-sm text-muted-foreground">{emptyMessage}</p> : null}
    </>;
  };

  const renderRemindersSection = (emptyMessage: string | null) => {
    if (remindersLoading) {
      return <p className="py-4 text-sm text-muted-foreground" role="status">Loading…</p>;
    }
    return <>
      {notificationsError ? <div className="space-y-2 pb-2"><p role="alert" className="text-sm text-destructive">{notificationsError}</p><Button size="sm" variant="outline" onClick={() => void refreshNotifications()}>Retry</Button></div> : null}
      {openItems.length ? <ul className="space-y-3">{openItems.map((item) => {
        const digest = item.data as NotificationDigestData | null;
        return <li key={item.id} className="space-y-2 border-b border-border pb-3 last:border-0">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div><p className="text-sm font-medium">{item.title}</p><p className="text-sm text-muted-foreground">{item.body}</p><p className="text-xs text-muted-foreground">{new Date(item.createdAt).toLocaleString()}</p></div>
            <Button size="sm" variant="outline" disabled={busyId === item.id} onClick={() => void acknowledgeNotification(item.id)}>{busyId === item.id ? "Saving…" : "Acknowledge"}</Button>
          </div>
          {digest?.conversations?.length ? <ul className="space-y-1 text-sm">{digest.conversations.map((conversation) => <li key={conversation.id}><Link className="underline underline-offset-4" to={conversation.link} onClick={() => onOpenChange(false)}>{conversation.displayName}</Link> <span className="text-muted-foreground">· {conversation.unreadCount} unread</span></li>)}</ul> : null}
          {digest?.truncated ? <p className="text-xs text-muted-foreground">Showing the first conversations. Open the inbox for the rest.</p> : null}
        </li>;
      })}</ul> : !notificationsError && emptyMessage ? <p className="py-6 text-center text-sm text-muted-foreground">{emptyMessage}</p> : null}
      {historyItems.length ? <details className="pt-2 text-sm"><summary className="cursor-pointer text-muted-foreground">History</summary><ul className="mt-2 space-y-2">{historyItems.map((item) => <li key={item.id} className="border-b border-border pb-2 last:border-0"><p className="font-medium">{item.title}</p><p className="text-xs text-muted-foreground">{item.state} · {new Date(item.createdAt).toLocaleString()}</p></li>)}</ul></details> : null}
    </>;
  };

  const nothingOpen = !supportLoading && !remindersLoading && !alertsError && !notificationsError && !supportAlerts.length && !openItems.length;

  return <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="inbox-alert-dialog max-h-[85dvh] overflow-y-auto sm:max-w-lg" onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
        <DialogHeader>
          <DialogTitle>Notifications</DialogTitle>
          <DialogDescription>Support escalations, reminders, and schedule updates.</DialogDescription>
        </DialogHeader>
        <Tabs value={tab} onValueChange={value => setTab(value as "all" | "support" | "reminders")}>
          <TabsList className="w-full">
            <TabsTrigger value="all">All{(supportUnread + openItems.length) > 0 ? ` (${supportUnread + openItems.length})` : ""}</TabsTrigger>
            <TabsTrigger value="support">Support{supportUnread > 0 ? ` (${supportUnread})` : ""}</TabsTrigger>
            <TabsTrigger value="reminders">Reminders{openItems.length > 0 ? ` (${openItems.length})` : ""}</TabsTrigger>
          </TabsList>
          <TabsContent value="all" className="space-y-4 pt-2">
            {nothingOpen ? <p className="py-6 text-center text-sm text-muted-foreground">No notifications</p> : null}
            {(supportAlerts.length > 0 || alertsError || actionError || supportLoading) ? <section aria-label="Support escalations" className="space-y-2">
              {openItems.length > 0 ? <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Support</h3> : null}
              {renderSupportSection(null)}
            </section> : null}
            {(openItems.length > 0 || historyItems.length > 0 || notificationsError || remindersLoading) ? <section aria-label="Reminders and schedules" className="space-y-2">
              {supportAlerts.length > 0 && openItems.length > 0 ? <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Reminders & schedules</h3> : null}
              {renderRemindersSection(null)}
            </section> : null}
          </TabsContent>
          <TabsContent value="support" className="pt-2">
            {renderSupportSection("No support alerts")}
          </TabsContent>
          <TabsContent value="reminders" className="pt-2">
            {renderRemindersSection("No reminders or schedule updates")}
          </TabsContent>
        </Tabs>
        <div className="flex flex-wrap justify-between gap-2 border-t border-border pt-3">
          <Button size="sm" variant="ghost" onClick={() => setPrefsOpen(true)}>Preferences</Button>
          <Button size="sm" onClick={() => onOpenChange(false)}>Close</Button>
        </div>
      </DialogContent>
    </Dialog>
    <NotificationPreferencesDialog organizationId={organizationId} isOwner={isOwner} open={prefsOpen} onOpenChange={setPrefsOpen} />
  </>;
}
