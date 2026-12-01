import { Bell } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { ApiError, api, message, organizationPath, type Notification } from "./api";

export type NotificationDigestData = { conversations?: Array<{ id: string; displayName: string; unreadCount: number; link: string }>; totalUnread?: number; truncated?: boolean };
function ErrorMessage({ value }: { value: string }) { return value ? <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{value}</p> : null; }
function Loading() { return <p className="py-4 text-sm text-muted-foreground" role="status">Loading…</p>; }

export function useWorkspaceNotifications(organizationId: string, accountId: string) {
  const path = organizationId ? `${organizationPath(organizationId)}/notifications` : "";
  const [items, setItems] = useState<Notification[] | null>(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");

  const refresh = useCallback(async () => {
    if (!path || !accountId) return;
    try {
      const result = await api<{ notifications?: Notification[] }>(path);
      setItems(Array.isArray(result?.notifications) ? result.notifications : []);
      setError("");
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        setItems([]);
        setError("");
        return;
      }
      setError(message(e));
    }
  }, [path, accountId]);

  useEffect(() => {
    setItems(null);
    setError("");
    if (!path || !accountId) return;
    let live = true;
    const poll = async () => { if (live) await refresh(); };
    void poll();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void poll(); }, 60_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [path, accountId, refresh]);

  async function acknowledge(id: string) {
    if (!path) return;
    setBusyId(id); setError("");
    try {
      await api(`${path}/${encodeURIComponent(id)}/acknowledge`, {});
      await refresh();
    } catch (e) { setError(message(e)); } finally { setBusyId(""); }
  }

  const openItems = items?.filter((item) => item.state !== "acknowledged" && item.state !== "expired") ?? [];
  const historyItems = items?.filter((item) => item.state === "acknowledged" || item.state === "expired") ?? [];

  return { items, openItems, historyItems, error, busyId, refresh, acknowledge };
}

export function NotificationPreferencesDialog({
  organizationId,
  isOwner,
  open,
  onOpenChange,
}: {
  organizationId: string;
  isOwner: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const base = organizationPath(organizationId);
  const [prefs, setPrefs] = useState<Array<"in_app" | "email" | "whatsapp" | "telegram"> | null>(null);
  const [prefsError, setPrefsError] = useState(""), [prefsBusy, setPrefsBusy] = useState(false);
  const [defaults, setDefaults] = useState<Array<"in_app" | "email" | "whatsapp" | "telegram"> | null>(null);
  const [defaultsError, setDefaultsError] = useState(""), [defaultsBusy, setDefaultsBusy] = useState(false);

  useEffect(() => {
    if (!open || !organizationId) return;
    let live = true;
    setPrefsError(""); setPrefs(null); setDefaultsError(""); setDefaults(null);
    void (async () => {
      try {
        const result = await api<{ channels: Array<"in_app" | "email" | "whatsapp" | "telegram"> }>(`${base}/notification-preferences`);
        if (live) setPrefs(result.channels);
        if (isOwner) {
          const defResult = await api<{ channels: Array<"in_app" | "email" | "whatsapp" | "telegram"> }>(`${base}/notification-defaults`);
          if (live) setDefaults(defResult.channels);
        }
      } catch (e) { if (live) setPrefsError(message(e)); }
    })();
    return () => { live = false; };
  }, [open, organizationId, base, isOwner]);

  async function saveDefaults() {
    if (!defaults) return;
    setDefaultsBusy(true); setDefaultsError("");
    try { const result = await api<{ channels: Array<"in_app" | "email" | "whatsapp" | "telegram"> }>(`${base}/notification-defaults`, { channels: defaults, fallbackOrder: defaults }, "PUT"); setDefaults(result.channels); }
    catch (e) { setDefaultsError(message(e)); } finally { setDefaultsBusy(false); }
  }

  async function savePreferences() {
    if (!prefs) return;
    setPrefsBusy(true); setPrefsError("");
    try { const result = await api<{ channels: Array<"in_app" | "email" | "whatsapp" | "telegram"> }>(`${base}/notification-preferences`, { channels: prefs, fallbackOrder: prefs }, "PUT"); setPrefs(result.channels); onOpenChange(false); }
    catch (e) { setPrefsError(message(e)); } finally { setPrefsBusy(false); }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Notification preferences</DialogTitle><DialogDescription>Channels available for your reminders.</DialogDescription></DialogHeader>
        <ErrorMessage value={prefsError} />
        {!prefs && !prefsError ? <Loading /> : prefs ? <div className="space-y-3 text-sm">{(["in_app", "email", "whatsapp", "telegram"] as const).map((channel) => <label key={channel} className="flex items-center gap-2"><input type="checkbox" checked={prefs.includes(channel)} onChange={() => setPrefs((current) => current?.includes(channel) ? current.filter((value) => value !== channel) : [...(current ?? []), channel])} />{channel === "in_app" ? "In app" : channel === "email" ? "Email" : channel === "whatsapp" ? "WhatsApp" : "Telegram"}</label>)}</div> : null}
        {isOwner ? <div className="space-y-2 border-t border-border pt-3 text-sm"><p className="font-medium">Workspace defaults</p><p className="text-xs text-muted-foreground">Used when a member has no preference.</p><ErrorMessage value={defaultsError} />
          {defaults ? <div className="space-y-2">{(["in_app", "email", "whatsapp", "telegram"] as const).map((channel) => <label key={channel} className="flex items-center gap-2"><input type="checkbox" checked={defaults.includes(channel)} onChange={() => setDefaults((current) => current?.includes(channel) ? current.filter((value) => value !== channel) : [...(current ?? []), channel])} />{channel === "in_app" ? "In app" : channel === "email" ? "Email" : channel === "whatsapp" ? "WhatsApp" : "Telegram"}</label>)}<Button size="sm" variant="outline" disabled={defaultsBusy || !defaults.length} onClick={() => void saveDefaults()}>{defaultsBusy ? "Saving…" : "Save defaults"}</Button></div> : null}
        </div> : null}
        <div className="flex flex-wrap justify-end gap-2"><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={prefsBusy || !prefs?.length} onClick={() => void savePreferences()}>{prefsBusy ? "Saving…" : "Save"}</Button></div>
      </DialogContent>
    </Dialog>
  );
}

export function NotificationBell({ organizationId, isOwner }: { organizationId: string; isOwner: boolean }) {
  const controller = useWorkspaceNotifications(organizationId, "self");
  const [open, setOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const { items, openItems, historyItems, error, busyId, acknowledge } = controller;

  return <>
    <Button aria-label={openItems.length ? `${openItems.length} notifications` : "Notifications"} title="Notifications" size="icon" variant="ghost" className="relative" onClick={() => setOpen(true)}>
      <Bell size={16} />
      {openItems.length ? <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium text-primary-foreground">{openItems.length > 9 ? "9+" : openItems.length}</span> : null}
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Notifications</DialogTitle><DialogDescription>Reminders and schedule results.</DialogDescription></DialogHeader>
        <ErrorMessage value={error} />
        {!items && !error ? <Loading /> : openItems.length ? <ul className="space-y-4">{openItems.map((item) => {
          const data = item.data as NotificationDigestData | null;
          return <li key={item.id} className="space-y-2 border-b border-border pb-4 last:border-0">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div><p className="font-medium">{item.title}</p><p className="text-sm text-muted-foreground">{item.body}</p><p className="text-xs text-muted-foreground">{new Date(item.createdAt).toLocaleString()}</p></div>
              <Button size="sm" variant="outline" disabled={busyId === item.id} onClick={() => void acknowledge(item.id)}>{busyId === item.id ? "Saving…" : "Acknowledge"}</Button>
            </div>
            {data?.conversations?.length ? <ul className="space-y-1 text-sm">{data.conversations.map((conversation) => <li key={conversation.id}><Link className="underline underline-offset-4" to={conversation.link} onClick={() => setOpen(false)}>{conversation.displayName}</Link> <span className="text-muted-foreground">· {conversation.unreadCount} unread</span></li>)}</ul> : null}
            {data?.truncated ? <p className="text-xs text-muted-foreground">Showing the first conversations. Open the inbox for the rest.</p> : null}
          </li>;
        })}</ul> : <p className="text-sm text-muted-foreground">No notifications.</p>}
        {historyItems.length ? <details className="text-sm"><summary className="cursor-pointer text-muted-foreground">History</summary><ul className="mt-2 space-y-2">{historyItems.map((item) => <li key={item.id} className="border-b border-border pb-2 last:border-0"><p className="font-medium">{item.title}</p><p className="text-xs text-muted-foreground">{item.state} · {new Date(item.createdAt).toLocaleString()}</p></li>)}</ul></details> : null}
        <div className="flex flex-wrap justify-between gap-2"><Button size="sm" variant="ghost" onClick={() => setPrefsOpen(true)}>Preferences</Button><Button size="sm" onClick={() => setOpen(false)}>Close</Button></div>
      </DialogContent>
    </Dialog>
    <NotificationPreferencesDialog organizationId={organizationId} isOwner={isOwner} open={prefsOpen} onOpenChange={setPrefsOpen} />
  </>;
}
