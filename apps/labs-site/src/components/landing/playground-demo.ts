export type PlaygroundAgentKey = "knowledge" | "research" | "support" | "bookings";

export interface PlaygroundSource {
  title: string;
  url?: string;
}

export interface PlaygroundReply {
  text: string;
  sources?: PlaygroundSource[];
  operation?: string;
  card?: { label: string; title: string; lines: string[] };
}

export const playgroundAgents = [
  {
    key: "knowledge",
    number: "01",
    name: "Knowledge",
    title: "Knowledge assistant",
    description: "Answers questions about your business using approved documents, policies and website content.",
    capability: "Answers with sources",
    greeting: "Ask about the demo business. I answer from approved sources and show where each fact came from.",
    emptyHint: "Grounded answers with a source for every claim.",
    prompts: ["What is the return window?", "When are you open?", "Do you deliver outside Johannesburg?"],
  },
  {
    key: "research",
    number: "02",
    name: "Research",
    title: "Web researcher",
    description: "Finds information online and brings back an answer with links to its sources.",
    capability: "Searches the public web",
    greeting: "Ask a current question. I search the public web, keep the useful results and cite every source.",
    emptyHint: "Public web results, bounded and cited.",
    prompts: ["What is an AI agent?", "How do agents use tools?", "What is the EU AI Act?"],
  },
  {
    key: "support",
    number: "03",
    name: "Support",
    title: "Customer support",
    description: "Helps customers with common requests and passes the conversation to your team when needed.",
    capability: "Resolves and hands off",
    greeting: "Describe a customer issue. I check the policy, take the safe step and show when a person takes over.",
    emptyHint: "A policy check, a safe action and a visible handoff.",
    prompts: ["My order arrived damaged", "I need to change my delivery address", "Can I speak to a person?"],
  },
  {
    key: "bookings",
    number: "04",
    name: "Bookings",
    title: "Booking assistant",
    description: "Checks available times and helps customers request an appointment.",
    capability: "Checks availability",
    greeting: "Ask for an appointment. I check the demo calendar and record a request. No real booking is created.",
    emptyHint: "Availability checks with no real appointment created.",
    prompts: ["Book a consultation for Tuesday morning", "Do you have anything after 15:00?", "Can I reschedule?"],
  },
] as const satisfies ReadonlyArray<{
  key: PlaygroundAgentKey;
  number: string;
  name: string;
  title: string;
  description: string;
  capability: string;
  greeting: string;
  emptyHint: string;
  prompts: readonly string[];
}>;

const knowledgeSources: PlaygroundSource[] = [
  { title: "Returns policy" },
  { title: "Delivery and returns" },
];
const hoursSources: PlaygroundSource[] = [
  { title: "Support hours" },
  { title: "Contact policy" },
];
const deliverySources: PlaygroundSource[] = [
  { title: "Delivery guide" },
  { title: "Pricing" },
];

/** Local sample answers keep the landing demo useful before a live playground is configured. */
export function demoReply(agent: PlaygroundAgentKey, input: string): PlaygroundReply {
  const text = input.toLowerCase();

  if (agent === "knowledge") {
    if (text.includes("return")) return {
      text: "Returns are accepted within 30 days of delivery when the item is unused and in its original packaging. A receipt or order number is required.",
      sources: knowledgeSources,
      operation: "Knowledge search · 2 passages · 0.8s",
    };
    if (text.includes("open") || text.includes("hours") || text.includes("time")) return {
      text: "Support is open Monday to Friday, 09:00–17:00 SAST. Messages received after 17:00 are answered on the next business day.",
      sources: hoursSources,
      operation: "Knowledge search · 2 passages · 0.6s",
    };
    if (text.includes("deliver") || text.includes("johannesburg") || text.includes("ship")) return {
      text: "Standard delivery covers all South African provinces. Orders over R750 ship free; otherwise the flat fee is R95.",
      sources: deliverySources,
      operation: "Knowledge search · 2 passages · 0.7s",
    };
    return {
      text: "That is not in the demo knowledge base. I can pass the question to a person, or you can try another agent.",
      operation: "Knowledge search · no matching passage",
    };
  }

  if (agent === "research") {
    if (text.includes("tool")) return {
      text: "Tools give a model a typed action: search, read, create, send or hand off. A safe runtime checks authority before the call, bounds the result and treats returned content as untrusted data.",
      sources: [
        { title: "Model Context Protocol — specification", url: "https://modelcontextprotocol.io/specification/2025-06-18" },
        { title: "Anthropic — Building effective agents", url: "https://www.anthropic.com/engineering/building-effective-agents" },
      ],
      operation: "Web search · 3 results · 2 kept · 1.4s",
    };
    if (text.includes("eu") || text.includes("act") || text.includes("regulation")) return {
      text: "The EU AI Act uses a risk-based approach. It separates prohibited uses, high-risk systems and limited-risk systems, and adds transparency duties for general-purpose AI models. The practical work is mapping each use case to its obligations.",
      sources: [
        { title: "European Commission — AI Act", url: "https://digital-strategy.ec.europa.eu/en/policies/regulatory-framework-ai" },
        { title: "EU AI Act — official explorer", url: "https://artificialintelligenceact.eu/" },
      ],
      operation: "Web search · 4 results · 2 kept · 2.1s",
    };
    return {
      text: "An AI agent combines a model with instructions, tools and a loop. It decides when to call a tool, reads the result and continues until it can answer or hand off. The useful distinction is how much authority the agent has, not whether it can chat.",
      sources: [
        { title: "Anthropic — Building effective agents", url: "https://www.anthropic.com/engineering/building-effective-agents" },
        { title: "OpenAI — A practical guide to building agents", url: "https://openai.com/business/guides-and-resources/a-practical-guide-to-building-ai-agents/" },
      ],
      operation: "Web search · 3 results · 2 kept · 1.6s",
    };
  }

  if (agent === "support") {
    if (text.includes("damage") || text.includes("broken") || text.includes("arrived")) return {
      text: "I can replace the item or refund it. Share a photo of the damage and the order number, and I will attach them to the request.",
      operation: "Policy check · Replacement request · Handoff",
      card: { label: "Handoff", title: "Demo inbox · Thandi M.", lines: ["Priority: normal", "Response target: 2 hours", "Conversation context attached"] },
    };
    if (text.includes("address") || text.includes("delivery")) return {
      text: "Address changes are possible before dispatch. I have flagged the order and asked the demo fulfilment team to confirm whether it has left the warehouse.",
      operation: "Order check · Fulfilment request · Handoff",
      card: { label: "Handoff", title: "Demo inbox · Fulfilment", lines: ["Order flagged", "Awaiting dispatch check", "Customer context attached"] },
    };
    return {
      text: "A person can take over from here. I am handing the conversation to the demo inbox with the context attached.",
      operation: "Handoff request · Demo inbox",
      card: { label: "Handoff", title: "Demo inbox · Thandi M.", lines: ["Priority: normal", "Response target: 2 hours", "Conversation context attached"] },
    };
  }

  if (text.includes("after") || text.includes("15") || text.includes("afternoon")) return {
    text: "The first opening after 15:00 is 15:30 on Tuesday. The 16:00 slot is also free. I have held 15:30 for you in the demo calendar.",
    operation: "Calendar check · 2 openings",
    card: { label: "Booking request", title: "Consultation · Tue 25 Nov", lines: ["15:30–16:00 SAST", "Demo calendar", "Awaiting confirmation"] },
  };
  if (text.includes("reschedule") || text.includes("move")) return {
    text: "Send me the new day and time and I will move the demo request. Nothing is confirmed until a person accepts it.",
    operation: "Booking lookup · Reschedule request",
    card: { label: "Booking request", title: "Consultation · Demo calendar", lines: ["Reschedule requested", "Awaiting a new time", "No real booking created"] },
  };
  return {
    text: "Tuesday morning has 09:00 and 10:30 available for a 30-minute consultation. I have held 10:30 for you in the demo calendar.",
    operation: "Calendar check · 2 openings",
    card: { label: "Booking request", title: "Consultation · Tue 25 Nov", lines: ["10:30–11:00 SAST", "Demo calendar", "Awaiting confirmation"] },
  };
}
