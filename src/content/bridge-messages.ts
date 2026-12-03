import { z } from "../config/schema";
import { runtimeConfigSchema } from "../config/runtime-schema";
import { scriptOutcomeSchema, scriptRequestSchema } from "../config/script-http";
import { callIdSchema } from "../offscreen-runtime/client-protocol";

export const BRIDGE_SOURCE = "__LOCAL_MOCK_EXTENSION_V1__";

const revisionSchema = z.int().nonnegative();

const requestIdSchema = z.string().min(1);

const configPayloadSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    config: runtimeConfigSchema
  }),
  z.object({
    ok: z.literal(false),
    error: z.string()
  })
]);

const envelopeSchema = z.object({
  source: z.literal(BRIDGE_SOURCE)
});

const bridgeMessageSchema = z.discriminatedUnion("type", [
  envelopeSchema.extend({
    type: z.literal(["BRIDGE_READY", "INTERCEPTOR_READY"])
  }),
  envelopeSchema.extend({
    type: z.literal("CONFIG"),
    revision: revisionSchema,
    payload: configPayloadSchema
  }),
  envelopeSchema.extend({
    type: z.literal("CONFIG_APPLIED"),
    revision: revisionSchema
  }),
  envelopeSchema.extend({
    type: z.literal("GET_INTERCEPTION_STATUS"),
    requestId: requestIdSchema
  }),
  envelopeSchema.extend({
    type: z.literal("INTERCEPTION_STATUS"),
    requestId: requestIdSchema,
    installed: z.boolean()
  }),
  envelopeSchema.extend({
    type: z.literal("SCRIPT_REQUEST"),
    callId: callIdSchema,
    revision: revisionSchema,
    request: scriptRequestSchema
  }),
  envelopeSchema.extend({
    type: z.literal("SCRIPT_CANCEL"),
    callId: callIdSchema
  }),
  envelopeSchema.extend({
    type: z.literal("SCRIPT_RESPONSE"),
    callId: callIdSchema,
    outcome: scriptOutcomeSchema
  })
]);

export type BridgeMessage = z.output<typeof bridgeMessageSchema>;

export function parseBridgeMessage(value: unknown): BridgeMessage | null {
  try {
    const result = bridgeMessageSchema.safeParse(value);
    return result.success ? result.data : null;
  } catch {
    // Excessive nesting must reject the message rather than escape from the message handler.
    return null;
  }
}
