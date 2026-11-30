/** Structured notification lifecycle output. Never include message bodies or destinations. */
export function notificationEvent(event: string, fields: Record<string, unknown>): void {
  console.info(JSON.stringify({ service: "agents-notifications", event, at: new Date().toISOString(), ...fields }));
}
