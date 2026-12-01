import { useEffect, useRef, useState } from "react";
import { api, message, organizationPath } from "./api";

type Presence = { state:"available"|"away"|"unknown"; expiresAt:string|null; leaseId?:string };
export function InboxPresence({ organizationId }: { organizationId:string }) {
  const path=`${organizationPath(organizationId)}/inbox-presence`;
  const [state,setState]=useState<Presence["state"]>("unknown"),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const lease=useRef<string|null>(null);
  useEffect(()=>{
    let live=true;
    void api<Presence>(path).then(value=>{if(live)setState(value.state);}).catch(e=>{if(live)setError(message(e));});
    const timer=window.setInterval(()=>{
      if(!live||document.visibilityState!=="visible")return;
      if(!lease.current){void api<Presence>(path).then(value=>{if(live&&!lease.current)setState(value.state);}).catch(e=>{if(live)setError(message(e));});return;}
      const current=lease.current;
      void api<Presence>(`${path}/renew`,{leaseId:current}).then(value=>{if(live&&lease.current===current)setState(value.state);}).catch(e=>{
        if(live&&lease.current===current){lease.current=null;setState("unknown");setError(message(e));}
      });
    },30000);
    return()=>{live=false;lease.current=null;window.clearInterval(timer);};
  },[path]);
  async function select(next:"available"|"away") {
    setBusy(true);setError("");
    try {const value=await api<Presence>(path,{state:next});lease.current=next==="available"?value.leaseId??null:null;setState(value.state);}
    catch(e){setError(message(e));} finally {setBusy(false);}
  }
  const statusLabel = state === "unknown" ? "Availability unknown" : state === "available" ? "Available" : "Away";
  const dotClass = state === "available" ? "bg-emerald-500" : state === "away" ? "bg-amber-500" : "bg-muted-foreground/50";
  return <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border/60 bg-muted/30 px-4 py-1.5" aria-label="Your availability">
    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" title="Your live staff status — AI agents use this to tell customers if human support is online">
      <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
      <span className="truncate">{statusLabel}</span>
    </span>
    <div className="inline-flex shrink-0 items-center rounded-md border border-border bg-background p-0.5" role="group" aria-label="Set availability">
      <button type="button" disabled={busy} aria-pressed={state === "available"} onClick={() => void select("available")} className={`h-7 rounded-[4px] px-2.5 text-xs font-medium transition-colors disabled:opacity-50 ${state === "available" ? "bg-secondary text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"}`}>Available</button>
      <button type="button" disabled={busy} aria-pressed={state === "away"} onClick={() => void select("away")} className={`h-7 rounded-[4px] px-2.5 text-xs font-medium transition-colors disabled:opacity-50 ${state === "away" ? "bg-secondary text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"}`}>Away</button>
    </div>
    {error?<span role="alert" className="w-full text-xs text-destructive">{error}</span>:null}
  </div>;
}
