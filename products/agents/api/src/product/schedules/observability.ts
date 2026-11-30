/** Structured schedule lifecycle output. Never include instructions, message bodies or destinations. */
export function scheduleEvent(event: string, fields: Record<string, unknown>): void {
  console.info(JSON.stringify({ service: "agents-schedules", event, at: new Date().toISOString(), ...fields }));
}
