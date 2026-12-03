import { z } from "../config/schema";
import { configFilenameSchema, folderRevisionSchema, scriptFileFields, scriptRefSchema } from "../config/file-schema";
import { scriptValuesSchema } from "../config/script-schema";

const fileLastModifiedSchema = z.number().int();
const readConfigSchema = z.union([
  z.strictObject({
    filename: configFilenameSchema, fileLastModified: fileLastModifiedSchema,
    source: z.string(), error: z.null()
  }),
  z.strictObject({
    filename: configFilenameSchema, fileLastModified: fileLastModifiedSchema.nullable(), source: z.null(),
    error: z.strictObject({ stage: z.literal("read"), message: z.string() })
  })
]);
export type ReadConfigFile = z.output<typeof readConfigSchema>;

export const configCommandSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("CONFIG_FOLDER_CHANGED") }),
  z.strictObject({ type: z.literal("SYNC_CONFIG_FILES"), folderRevision: folderRevisionSchema, folderName: z.string(), files: z.array(readConfigSchema) }),
  z.strictObject({ type: z.literal("SET_SCRIPT_ENABLED"), ...scriptFileFields, enabled: z.boolean() }),
  scriptRefSchema.extend({ type: z.literal("SAVE_SCRIPT_INPUTS"), values: scriptValuesSchema }),
  z.strictObject({ type: z.literal("SET_ALL_CONFIGS_ENABLED"), folderRevision: folderRevisionSchema, enabled: z.boolean() })
]);
export type ConfigCommand = z.output<typeof configCommandSchema>;

const syncMetaSchema = z.strictObject({
  key: z.literal("sync"),
  lastSyncAt: z.number(),
  folderName: z.string(),
  configCount: z.number(),
  ruleCount: z.number(),
  errorCount: z.number()
});

export type SyncMeta = z.output<typeof syncMetaSchema>;

const replySchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), meta: syncMetaSchema.optional() }),
  z.strictObject({ ok: z.literal(false), error: z.string() })
]);
export type ConfigCommandReply = z.output<typeof replySchema>;

export async function sendConfigCommand(command: ConfigCommand) {
  const result: unknown = await chrome.runtime.sendMessage(command);
  const reply = replySchema.safeParse(result);
  if (!reply.success) throw new Error("Invalid reply from the config manager.");
  if (!reply.data.ok) throw new Error(reply.data.error);
  return reply.data;
}
