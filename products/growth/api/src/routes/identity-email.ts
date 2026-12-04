import type { FastifyInstance } from "fastify";
import type { CoreContext } from "../context.js";
import { ApiError } from "../error.js";
import { identityEmailSchema, identityEmailSecretMatches, sendIdentityEmail } from "../services/identity-email.js";

/** Internal endpoint called by the Ory Kratos HTTP courier. */
export function registerIdentityEmailRoutes(app: FastifyInstance, context: CoreContext): void {
  app.post("/internal/identity/email", async request => {
    const provided = request.headers["x-identity-email-secret"];
    if (!identityEmailSecretMatches(typeof provided === "string" ? provided : undefined, context.config.env.IDENTITY_EMAIL_SECRET)) {
      throw new ApiError(401, "unauthorized", "Identity email secret is invalid");
    }
    const payload = identityEmailSchema.parse(request.body ?? {});
    await sendIdentityEmail(context, payload);
    return { ok: true };
  });
}
