import { z } from "../config/schema";
import { folderRevisionSchema, scriptFilenameSchema, scriptRefSchema } from "../config/file-schema";
import { preparedScriptSchema, scriptValuesSchema } from "../config/script-schema";

export const OFFSCREEN_DOCUMENT_PATH = "offscreen-runtime/index.html";

const RUNTIME_TARGET = "quickjs-runtime";
export type ScriptRef = z.output<typeof scriptRefSchema>;
const addressSchema = z.object({
  target: z.literal(RUNTIME_TARGET),
  requestId: z.string().min(1)
});
const requestSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...addressSchema.shape, type: z.literal("status") }),
  z.strictObject({ ...addressSchema.shape, type: z.literal("prepare"), ref: scriptRefSchema, source: z.string(), values: scriptValuesSchema }),
  z.strictObject({ ...addressSchema.shape, type: z.literal("activate"), refs: z.array(scriptRefSchema) }),
  z.strictObject({ ...addressSchema.shape, type: z.literal("dispose"), ref: scriptRefSchema }),
  z.strictObject({ ...addressSchema.shape, type: z.literal("prune"), folderRevision: folderRevisionSchema, filenames: z.array(scriptFilenameSchema) })
]);

const replyAddress = { requestId: addressSchema.shape.requestId };
const statusSchema = z.strictObject({ type: z.literal("status"), active: z.array(scriptRefSchema) });
const preparedSchema = z.strictObject({ type: z.literal("prepared"), script: preparedScriptSchema });
const failureSchema = z.strictObject({
  ...replyAddress,
  ok: z.literal(false),
  error: z.strictObject({ name: z.string(), message: z.string() })
});
export const runtimeReplySchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ...replyAddress,
    ok: z.literal(true),
    result: z.union([statusSchema, preparedSchema, z.null()])
  }),
  failureSchema
]);

type RuntimeFailure = z.output<typeof failureSchema>;
export type RuntimeRequest = z.output<typeof requestSchema>;
type CommandOf<T> = T extends RuntimeRequest ? Omit<T, "target" | "requestId"> : never;
type RuntimeCommand = CommandOf<RuntimeRequest>;
export type RuntimeReply = z.output<typeof runtimeReplySchema>;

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
  if (reply.requestId !== request.requestId) return false;
  if (!reply.ok) return true;
  if (request.type === "status") return reply.result?.type === "status";
  if (request.type === "prepare") return reply.result?.type === "prepared";
  return reply.result === null;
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
