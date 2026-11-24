"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { BookOpen, Globe2, Headphones, CalendarDays, RotateCcw, ArrowUpRight } from "lucide-react";
import {
  demoReply,
  playgroundAgents,
  type PlaygroundAgentKey,
  type PlaygroundReply,
  type PlaygroundSource,
} from "./playground-demo";

const agentIcons = { knowledge: BookOpen, research: Globe2, support: Headphones, bookings: CalendarDays };

type ChatMessage = {
  id: string;
  role: "agent" | "user";
  text: string;
  sources?: PlaygroundSource[];
  operation?: string;
  card?: PlaygroundReply["card"];
};

type PlaygroundProps = {
  telegramUrl: string | null;
};

function greeting(agent: PlaygroundAgentKey): ChatMessage {
  const definition = playgroundAgents.find((item) => item.key === agent)!;
  return { id: `${agent}-greeting`, role: "agent", text: definition.greeting };
}

function sourceHost(source: PlaygroundSource) {
  if (!source.url) return "Demo source";
  try { return new URL(source.url).hostname.replace(/^www\./, ""); } catch { return "Source"; }
}

export function PlaygroundSection({ telegramUrl }: PlaygroundProps) {
  const [agent, setAgent] = useState<PlaygroundAgentKey>("knowledge");
  const [messages, setMessages] = useState<ChatMessage[]>(() => [greeting("knowledge")]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const counter = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transcript = useRef<HTMLDivElement | null>(null);
  const definition = playgroundAgents.find((item) => item.key === agent)!;

  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [messages, pending]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  function nextId(role: ChatMessage["role"]) {
    counter.current += 1;
    return `${role}-${counter.current}`;
  }

  function resetConversation(next: PlaygroundAgentKey = agent) {
    if (timer.current) clearTimeout(timer.current);
    setAgent(next);
    setMessages([greeting(next)]);
    setInput("");
    setPending(false);
  }

  function selectAgent(next: PlaygroundAgentKey) {
    if (next !== agent) resetConversation(next);
  }

  function appendReply(reply: PlaygroundReply) {
    setMessages((current) => [...current, {
      id: nextId("agent"), role: "agent", text: reply.text, sources: reply.sources,
      operation: reply.operation, card: reply.card,
    }]);
    setPending(false);
  }

  async function send(value: string) {
    const text = value.trim();
    if (!text || pending) return;
    if (timer.current) clearTimeout(timer.current);
    setInput("");
    setMessages((current) => [...current, { id: nextId("user"), role: "user", text }]);
    setPending(true);

    timer.current = setTimeout(() => {
      appendReply(demoReply(agent, text));
      timer.current = null;
    }, 650);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send(input);
  }

  return <section className="playground" id="playground" aria-labelledby="playground-title">
    <div className="container">
      <div className="playground-intro">
        <div>
          <p className="eyebrow">Playground</p>
          <h1 id="playground-title">Your turn.<br /><em>Put an agent to work.</em></h1>
        </div>
        <div className="playground-intro-copy">
          <p>Choose a job and try a sample conversation. See the sources and the next step.</p>
          <a className="text-action" href="/contact?topic=agents-demo">Request a live demo <ArrowUpRight size={15} aria-hidden="true" /></a>
        </div>
      </div>

      <div className="pg-window">
        <aside className="pg-agents" aria-label="Demo agents">
          <p className="pg-agents-head">Choose an agent</p>
          {playgroundAgents.map((item) => {
            const Icon = agentIcons[item.key];
            return <button key={item.key} type="button" className="pg-agent" aria-pressed={agent === item.key} onClick={() => selectAgent(item.key)}>
              <Icon size={19} strokeWidth={1.5} aria-hidden="true" />
              <span className="pg-agent-copy"><b>{item.name}</b><small>{item.capability}</small></span>
              <span className="pg-agent-mark" aria-hidden="true">↗</span>
            </button>;
          })}
          <p className="pg-agents-foot">Sample conversations.<br />Explore with demo data.</p>
        </aside>

        <div className="pg-chat">
          <header className="pg-chat-head">
            <div>
              <b>{definition.name} agent</b>
              <span>{definition.capability}</span>
            </div>
            <div className="pg-chat-tools">
              <span className="pg-mode">Sample conversation</span>
              <button type="button" onClick={() => resetConversation()} aria-label="Reset conversation"><RotateCcw size={14} aria-hidden="true" /> Reset</button>
            </div>
          </header>

          <div className="pg-transcript" ref={transcript} aria-live="polite" aria-relevant="additions">
            {messages.map((message) => <article key={message.id} className={`pg-message is-${message.role}`}>
              <span className="pg-message-who">{message.role === "agent" ? `${definition.name} agent` : "You"}</span>
              <p>{message.text}</p>
              {message.sources?.length ? <div className="pg-sources">
                <span className="pg-sources-label">Sources</span>
                {message.sources.map((source, index) => {
                  const body = <>
                    <span className="pg-source-index">{index + 1}</span>
                    <span className="pg-source-copy"><b>{source.title}</b><small>{sourceHost(source)}</small></span>
                    {source.url ? <span className="pg-source-arrow" aria-hidden="true">↗</span> : null}
                  </>;
                  return source.url
                    ? <a className="pg-source" key={source.title} href={source.url} target="_blank" rel="noreferrer">{body}</a>
                    : <div className="pg-source" key={source.title}>{body}</div>;
                })}
              </div> : null}
              {message.card ? <div className="pg-result">
                <span className="pg-result-label">{message.card.label}</span>
                <b>{message.card.title}</b>
                <ul>{message.card.lines.map((line) => <li key={line}>{line}</li>)}</ul>
              </div> : null}
              {message.operation ? <div className="pg-operation"><span aria-hidden="true" />{message.operation}</div> : null}
            </article>)}
            {messages.length === 1 && !pending ? <div className="pg-empty"><p>{definition.emptyHint}</p></div> : null}
            {pending ? <div className="pg-message is-agent pg-pending" role="status" aria-label={`${definition.name} agent is working`}>
              <span className="pg-message-who">{definition.name} agent</span>
              <div className="pg-typing"><i /><i /><i /></div>
            </div> : null}
          </div>

          <div className="pg-compose-wrap">
            <div className="pg-prompts" aria-label="Suggested prompts">
              {definition.prompts.map((prompt) => <button key={prompt} type="button" disabled={pending} onClick={() => void send(prompt)}>{prompt}</button>)}
            </div>
            <form className="pg-compose" onSubmit={submit}>
              <label className="sr-only" htmlFor="playground-input">Message the {definition.name} agent</label>
              <input id="playground-input" value={input} onChange={(event) => setInput(event.target.value)}
                placeholder={`Ask the ${definition.name.toLowerCase()} agent…`} maxLength={1000} autoComplete="off" disabled={pending} />
              <button type="submit" disabled={pending || !input.trim()} aria-label="Send message">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
              </button>
            </form>
          </div>
        </div>
      </div>

      <div className="pg-channels">
        <div>
          <span className="pg-channels-label">Continue the conversation</span>
          {telegramUrl ? <a className="pg-channel is-live" href={telegramUrl} target="_blank" rel="noreferrer">Telegram <span>Open bot ↗</span></a>
            : <a className="pg-channel" href="/contact?topic=agents-telegram">Telegram <span>Request demo</span></a>}
          <span className="pg-channel">WhatsApp</span>
          <span className="pg-channel">Messenger</span>
          <span className="pg-channel is-muted">Discord <small>Planned</small></span>
        </div>
        <p>Bring your agents to the channels your customers use.</p>
      </div>
    </div>
  </section>;
}
