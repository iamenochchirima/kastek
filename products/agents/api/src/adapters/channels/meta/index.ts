import type { ChannelCommentSendRequest, ChannelProviderAdapter, ChannelSendRequest, ChannelProviderContext } from "../../../contracts/channel-adapters";
import { normalizeMetaComments, normalizeMetaWebhook } from "./normalize";
import { sendMetaComment, sendMetaMessage } from "./send";
import { verifyMetaChallenge, verifyMetaWebhook } from "./security";

function adapter(kind: "facebook" | "instagram"): ChannelProviderAdapter {
  return Object.freeze({ kind, verifyWebhook: verifyMetaWebhook, verifyChallenge: verifyMetaChallenge,
    normalize: (payload: unknown) => normalizeMetaWebhook(kind, payload),
    normalizeComments: (payload: unknown) => normalizeMetaComments(kind, payload),
    sendComment: (request: ChannelCommentSendRequest, context: ChannelProviderContext) => sendMetaComment(kind, request, context),
    send: (request: ChannelSendRequest, context: ChannelProviderContext) => sendMetaMessage(kind, request, context) });
}
export const facebookChannelAdapter = adapter("facebook");
export const instagramChannelAdapter = adapter("instagram");
export { normalizeMetaWebhook, normalizeMetaComments } from "./normalize";
export { sendMetaMessage, sendMetaComment } from "./send";
export { verifyMetaChallenge, verifyMetaWebhook } from "./security";
