import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ChannelAdapterError, channelCommentEventSchema, channelWebhookEventSchema, type MessagingChannelKind } from "../../contracts/channel-adapters";
import { PlatformError } from "../../contracts/contracts";
import { messagingChannelAdapter } from "../../adapters/channels/providers";
import type { ChannelStore } from "./channel-store";
import type { ChannelDelivery } from "./channel-delivery";
import { metaSetupProfileDigest, type MetaSetupProfile } from "./meta-setup";
import { growthAgentChannelRequestSchema, type GrowthAgentChannelEvent } from "@kasitek-labs/contracts";
import { GrowthServiceAuth, type GrowthServiceTrust } from "../../adapters/products/growth-service-auth";
import type { ChannelComments } from "./channel-comments";

function growthCommentEvent(provider: "facebook" | "instagram", event: GrowthAgentChannelEvent) {
  const providerCommentId = event.providerCommentId ?? event.providerMessageId;
  const providerPostId = event.providerPostId;
  if (!providerCommentId || !providerPostId) throw new PlatformError("GROWTH_CHANNEL_EVENT_INVALID", 400, "Invalid comment event");
  return channelCommentEventSchema.parse({ provider, assetId: event.assetId, eventId: event.eventId,
    providerCommentId, providerPostId, ...(event.parentProviderCommentId ? { parentProviderCommentId: event.parentProviderCommentId } : {}),
    authorProviderId: event.authorProviderId ?? event.senderId, ...(event.authorName ? { authorName: event.authorName } : {}),
    body: event.text ?? "", ...(event.permalink ? { permalink: event.permalink } : {}), occurredAt: event.occurredAt,
    change: event.change ?? "created" });
}

function messagingEvent(event: GrowthAgentChannelEvent) {
  const { providerCommentId: _providerCommentId, providerPostId: _providerPostId, parentProviderCommentId: _parentComment,
    authorProviderId: _authorId, authorName: _authorName, permalink: _permalink, change: _change, ...rest } = event;
  return channelWebhookEventSchema.parse(rest);
}

export async function registerChannelWebhooks(app: FastifyInstance,options:{channels:ChannelStore;delivery:ChannelDelivery;comments?:ChannelComments;profiles:readonly MetaSetupProfile[];growthTrust?:GrowthServiceTrust}) {
  const growthAuth=options.growthTrust?new GrowthServiceAuth(options.growthTrust):undefined;
  app.post("/internal/agents/channel-events",{bodyLimit:65536},async request=>{
    if(!growthAuth)throw new PlatformError("GROWTH_CHANNEL_UNAVAILABLE",503,"Growth channel delivery is unavailable");
    const parsed=growthAgentChannelRequestSchema.safeParse(request.body);
    if(!parsed.success||parsed.data.operation!=="webhook.deliver")throw new PlatformError("GROWTH_CHANNEL_EVENT_INVALID",400,"Invalid channel event");
    const command=parsed.data;
    const bearer=request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_.-]+)$/)?.[1];
    if(!bearer)throw new PlatformError("PRODUCT_SERVICE_DENIED",401,"Growth service authentication is required");
    await growthAuth.verify(bearer,command);
    await options.channels.assertGrowthManagedInboundAuthority({workspaceId:command.workspaceId,agentId:command.agentId,
      connectionId:command.agentsConnectionId,grantId:command.grantId,provider:command.provider,
      providerAssetId:command.providerAssetId,actor:command.actor});
    try {
      let admitted = 0;
      if (command.event.kind === "comment") {
        if (!options.comments) throw new PlatformError("CHANNEL_COMMENTS_UNAVAILABLE",503,"Comment ingestion is unavailable");
        const provider = command.provider;
        if (provider !== "facebook" && provider !== "instagram") throw new PlatformError("GROWTH_CHANNEL_EVENT_INVALID",400,"Invalid comment provider");
        admitted = await options.comments.ingestGranted({ workspaceId: command.workspaceId, agentId: command.agentId,
          connectionId: command.agentsConnectionId, provider, events: [growthCommentEvent(provider, command.event)] });
      } else {
        admitted = await options.delivery.persist(command.provider,[messagingEvent(command.event)]);
      }
      request.log.info({ event: "agents.growth_channel.inbox.admission", provider: command.provider,
        outcome: "accepted", admitted_events: admitted, correlation_id: command.requestId });
    } catch (error) {
      request.log.warn({ event: "agents.growth_channel.inbox.admission", provider: command.provider,
        outcome: "failed", correlation_id: command.requestId,
        error_code: error instanceof PlatformError ? error.code : "internal" });
      throw error;
    }
    return {accepted:true};
  });
  // Encapsulation keeps signed bytes intact without changing ordinary JSON application routes.
  await app.register(async webhooks=>{
    webhooks.removeContentTypeParser("application/json");
    webhooks.addContentTypeParser("application/json",{parseAs:"buffer",bodyLimit:128000},(_request,body,done)=>done(null,body));
    webhooks.get("/api/channel-webhooks/:kind/:mode",async(request,reply)=>{
      const {kind,mode}=z.object({kind:z.enum(["facebook","instagram","whatsapp"]),mode:z.enum(["meta","instagram_login","cloud_api"])}).parse(request.params);
      const profile=options.profiles.find(profile=>profile.kind===kind&&profile.mode===mode);
      if(!profile)throw new PlatformError("CHANNEL_WEBHOOK_UNAVAILABLE",404,"Channel webhook is unavailable");
      const query=z.record(z.string(),z.string()).parse(request.query);
      try {return reply.type("text/plain").send(messagingChannelAdapter(kind).verifyChallenge!(query,profile.webhookVerifyToken));}
      catch {throw new PlatformError("CHANNEL_WEBHOOK_DENIED",403,"Channel verification failed");}
    });
    webhooks.post("/api/channel-webhooks/:kind/:target",async(request,reply)=>{
      const {kind,target}=z.object({kind:z.enum(["facebook","instagram","whatsapp","telegram"]),target:z.string().min(1).max(64)}).parse(request.params);
      const adapter=messagingChannelAdapter(kind as MessagingChannelKind),raw=request.body;
      if(!Buffer.isBuffer(raw))throw new PlatformError("CHANNEL_WEBHOOK_INVALID",400,"Invalid webhook content");
      const telegram=kind==="telegram"?await options.channels.telegramWebhookSecret(z.uuid().parse(target)):null;
      const profile=kind!=="telegram"?options.profiles.find(profile=>profile.kind===kind&&profile.mode===target):null;
      if(!telegram&&!profile)throw new PlatformError("CHANNEL_WEBHOOK_UNAVAILABLE",404,"Channel webhook is unavailable");
      const headers=Object.fromEntries(Object.entries(request.headers).filter((entry):entry is [string,string]=>typeof entry[1]==="string"));
      try {adapter.verifyWebhook({rawBody:raw,headers,secrets:telegram?{webhookSecret:telegram.secret}:{appSecret:profile!.appSecret}});}
      catch {throw new PlatformError("CHANNEL_WEBHOOK_DENIED",403,"Channel verification failed");}
      let payload:unknown;try{payload=JSON.parse(raw.toString("utf8"));}catch{throw new PlatformError("CHANNEL_WEBHOOK_INVALID",400,"Invalid webhook content");}
      try {
        const events=adapter.normalize(payload,telegram?{assetId:telegram.assetId}:undefined);
        const comments=adapter.normalizeComments?.(payload) ?? [];
        if(events.length)await options.delivery.persist(kind,events,profile?.mode,profile?metaSetupProfileDigest(profile):undefined);
        if(comments.length) {
          if(!options.comments)throw new PlatformError("CHANNEL_COMMENTS_UNAVAILABLE",503,"Comment ingestion is unavailable");
          if(kind!=="facebook"&&kind!=="instagram")throw new PlatformError("CHANNEL_WEBHOOK_INVALID",400,"Invalid comment provider");
          await options.comments.ingest(kind,comments,profile?.mode,profile?metaSetupProfileDigest(profile):undefined);
          request.log.info({event:"agents.channel.comment.ingest",provider:kind,outcome:"accepted",admitted_events:comments.length},"Channel comments ingested");
        }
        return reply.code(200).send({received:true});
      } catch(error) {
        if(error instanceof ChannelAdapterError)throw new PlatformError("CHANNEL_WEBHOOK_INVALID",400,"Unsupported webhook content");
        throw error;
      }
    });
  });
}
