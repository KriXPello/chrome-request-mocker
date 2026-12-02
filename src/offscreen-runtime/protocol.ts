import { z } from "../config/schema";

export const OFFSCREEN_DOCUMENT_PATH = "offscreen-runtime/index.html";

const RUNTIME_TARGET = "quickjs-runtime";
const configIdSchema = z.string().min(1);
const addressSchema = z.object({
  target: z.literal(RUNTIME_TARGET),
  requestId: z.string().min(1)
});
const statusCommandSchema = z.strictObject({ type: z.literal("status") });
const vmCommandSchema = z.strictObject({
  type: z.literal(["create", "dispose"]),
  configId: configIdSchema
});
const requestSchema = z.discriminatedUnion("type", [
  statusCommandSchema.extend(addressSchema.shape),
  vmCommandSchema.extend(addressSchema.shape)
]);

const replyAddress = { requestId: addressSchema.shape.requestId };
const statusSchema = z.strictObject({ configIds: z.array(configIdSchema) });
const failureSchema = z.strictObject({
  ...replyAddress,
  ok: z.literal(false),
  error: z.strictObject({ name: z.string(), message: z.string() })
});
export const runtimeReplySchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ...replyAddress,
    ok: z.literal(true),
    result: z.union([statusSchema, z.null()])
  }),
  failureSchema
]);

type RuntimeCommand = z.output<typeof statusCommandSchema> | z.output<typeof vmCommandSchema>;
type RuntimeFailure = z.output<typeof failureSchema>;
export type RuntimeRequest = z.output<typeof requestSchema>;
export type RuntimeReply = z.output<typeof runtimeReplySchema>;
export type RuntimeStatus = z.output<typeof statusSchema>;

export function createRuntimeRequest(command: RuntimeCommand): RuntimeRequest {
  return requestSchema.parse({
    target: RUNTIME_TARGET,
    requestId: crypto.randomUUID(),
    ...command
  });
}

export function readRuntimeRequest(message: unknown): RuntimeRequest | RuntimeFailure | null {
  const address = addressSchema.safeParse(message);
  if (!address.success) return null;

  const request = requestSchema.safeParse(message);
  return request.success
    ? request.data
    : runtimeFailure(address.data.requestId, new TypeError("Invalid QuickJS runtime request."));
}

export function isReplyTo(reply: RuntimeReply, request: RuntimeRequest): boolean {
  return reply.requestId === request.requestId
    && (!reply.ok || (reply.result !== null) === (request.type === "status"));
}

export function runtimeFailure(requestId: string, error: unknown): RuntimeFailure {
  return {
    requestId,
    ok: false,
    error: error instanceof Error || error instanceof DOMException
      ? { name: error.name, message: error.message }
      : { name: "Error", message: String(error) }
  };
}
