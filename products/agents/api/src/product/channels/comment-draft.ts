import type { Pool } from "pg";
import type { ActionScope } from "../../contracts/connections";
import { PlatformError } from "../../contracts/contracts";
import { contextGrantCeiling, executionModelLayers, modelServicePolicy } from "../../execution/models/settings";
import { resolveAcceptedModelRoutes } from "../../execution/models/resolution";
import { dispatchBoundModel } from "../../execution/models/dispatch";
import { transaction } from "../../infrastructure/database";
import type { ModelProviderStore } from "../model-providers/store";
import { PlatformStore } from "../agents/store";
import type { CommentDrafter } from "./channel-comments";

/**
 * Comment drafting uses only public comment context and the agent's published identity.
 * It never exposes knowledge tools, memory, customer records or Growth business data.
 */
export function commentDrafter(pool: Pool, providers: ModelProviderStore): CommentDrafter {
  return async ({ scope, agentId, comment }) => {
    const agent = await new PlatformStore(pool).getAgent(scope.accountId, scope.organizationId, agentId);
    const configuration = agent.draft;
    const routes = await transaction(pool, db => resolveAcceptedModelRoutes(db, {
      organizationId: scope.organizationId, agentId, product: "agents",
      selection: configuration.model.selection, generation: configuration.model.generation,
      layers: executionModelLayers(configuration, { id: "comment-draft",
        maxInputBytes: configuration.model.maxInputBytes,
        maxOutputTokens: configuration.model.maxOutputTokens,
        maxContextTokens: contextGrantCeiling(configuration),
        rootTokenLimit: modelServicePolicy().maxRootTokens }),
      requiresTools: false,
    }));
    const identity = configuration.identity;
    const system = [
      "You draft one public reply to a social media comment on behalf of a business.",
      "Use only the public post and comment below. Do not mention private customer records, orders, bookings, internal notes, analytics or any information not present here.",
      "Do not claim an action was taken. Do not ask for private details in the reply. If the comment needs private help, invite the person to send a direct message.",
      "Write one short reply in the business voice. Return only the reply text.",
      `Business: ${agent.name}`,
      identity?.purpose ? `Purpose: ${identity.purpose}` : "",
      identity?.voice ? `Voice: ${identity.voice}` : "",
      identity?.values ? `Values: ${identity.values}` : "",
      identity?.boundaries ? `Boundaries: ${identity.boundaries}` : "",
      identity?.refusal ? `When refusing: ${identity.refusal}` : "",
      identity?.escalation ? `Escalation: ${identity.escalation}` : "",
      identity?.examples.length ? `Examples: ${identity.examples.join(" | ")}` : "",
      configuration.instructions ? `Agent instructions: ${configuration.instructions}` : "",
    ].filter(Boolean).join("\n");
    const user = [
      `Channel: ${comment.provider === "facebook" ? "Facebook Page" : "Instagram"}`,
      `Comment author: ${comment.authorName ?? "Member of the public"}`,
      `Comment: ${comment.body}`,
      comment.parentProviderCommentId ? "This is a reply in a public thread." : "",
    ].filter(Boolean).join("\n");
    let response;
    try {
      response = await dispatchBoundModel({
        pool, providerStore: providers, accepted: routes.primary,
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
        maxRequestBytes: routes.primary.policy.maxRequestBytes,
      });
    } catch (error) {
      if (error instanceof PlatformError) throw error;
      throw new PlatformError("COMMENT_DRAFT_UNAVAILABLE", 502, "The agent could not draft a reply");
    }
    const text = typeof response.message.content === "string" ? response.message.content : "";
    return text.replace(/^["'\s]+|["'\s]+$/g, "").slice(0, 8000);
  };
}
