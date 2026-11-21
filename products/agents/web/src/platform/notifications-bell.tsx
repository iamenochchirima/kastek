import { Bell } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { api, message, organizationPath, type Notification } from "./api";

type DigestData = { conversations?: Array<{ id: string; displayName: string; unreadCount: number; link: string }>; totalUnread?: number; truncated?: boolean };
function ErrorMessage({ value }: { value: string }) { return value ? <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{value}</p> : null; }
function Loading() { return <p className="py-4 text-sm text-muted-foreground" role="status">Loading…</p>; }

export function NotificationBell({ organizationId }: { organizationId: string }) {
  const path = `${organizationPath(organizationId)}/notifications`;
  const [items, setItems] = useState<Notification[] | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(""), [busy, setBusy] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    const load = () => api<{ notifications: Notification[] }>(path)
      .then((result) => { if (live) setItems(result.notifications); })
      .catch((e) => { if (live) setError(message(e)); });
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => { live = false; clearInterval(timer); };
  }, [path, reload]);

  async function acknowledge(id: string) {
    setBusy(id); setError("");
    try {
      await api(`${path}/${encodeURIComponent(id)}/acknowledge`, {});
      setReload((value) => value + 1);
    } catch (e) { setError(message(e)); } finally { setBusy(""); }
  }

  const openItems = items?.filter((item) => item.state !== "acknowledged" && item.state !== "expired") ?? [];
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
          const data = item.data as DigestData | null;
          return <li key={item.id} className="space-y-2 border-b border-border pb-4 last:border-0">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div><p className="font-medium">{item.title}</p><p className="text-sm text-muted-foreground">{item.body}</p><p className="text-xs text-muted-foreground">{new Date(item.createdAt).toLocaleString()}</p></div>
              <Button size="sm" variant="outline" disabled={busy === item.id} onClick={() => void acknowledge(item.id)}>{busy === item.id ? "Saving…" : "Acknowledge"}</Button>
            </div>
            {data?.conversations?.length ? <ul className="space-y-1 text-sm">{data.conversations.map((conversation) => <li key={conversation.id}><Link className="underline underline-offset-4" to={conversation.link} onClick={() => setOpen(false)}>{conversation.displayName}</Link> <span className="text-muted-foreground">· {conversation.unreadCount} unread</span></li>)}</ul> : null}
            {data?.truncated ? <p className="text-xs text-muted-foreground">Showing the first conversations. Open the inbox for the rest.</p> : null}
          </li>;
        })}</ul> : <p className="text-sm text-muted-foreground">No notifications.</p>}
      </DialogContent>
    </Dialog>
  </>;
}
