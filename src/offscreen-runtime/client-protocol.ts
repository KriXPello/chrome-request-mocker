import { scriptRefSchema } from "../config/file-schema";
import { handlerIdSchema } from "../config/script-schema";
import { scriptArgumentsSchema, scriptOutcomeSchema } from "../config/script-http";
import { z } from "../config/schema";

export const SCRIPT_PORT = "quickjs-http";
export const callIdSchema = z.uuid();

export function newCallId() {
  // The interceptor also runs on HTTP pages where randomUUID is not exposed.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const invocationFields = {
  ref: scriptRefSchema,
  ruleId: z.string(),
  handlerId: handlerIdSchema,
  args: scriptArgumentsSchema
};

export const clientRequestSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("invoke"), callId: callIdSchema, ...invocationFields }),
  z.strictObject({ type: z.literal("cancel"), callId: callIdSchema })
]);
export type ClientRequest = z.output<typeof clientRequestSchema>;

export const clientReplySchema = z.strictObject({
  callId: callIdSchema,
  outcome: scriptOutcomeSchema
});
export type ClientReply = z.output<typeof clientReplySchema>;

export const authorizeScriptClientSchema = z.strictObject({
  type: z.literal("AUTHORIZE_SCRIPT_CLIENT"),
  tabId: z.int().nonnegative(),
  frameId: z.int().nonnegative(),
  documentId: z.string().min(1),
  origin: z.string().min(1)
});
