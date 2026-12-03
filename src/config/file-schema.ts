import { z } from "./schema";

const filenameSchema = z.string().min(1).regex(/^[^/]+$/);
export const folderRevisionSchema = z.number().int().nonnegative();

export function isConfigFilename(filename: string) {
  return /\.(json|js)$/i.test(filename);
}

export function isScriptFilename(filename: string) {
  return filename.toLowerCase().endsWith(".js");
}

export const configFilenameSchema = filenameSchema.refine(isConfigFilename);
export const scriptFilenameSchema = filenameSchema.refine(isScriptFilename);
export const scriptFileFields = { folderRevision: folderRevisionSchema, filename: scriptFilenameSchema };
export const scriptRefSchema = z.strictObject({ ...scriptFileFields, version: z.uuid() });
export type ScriptRef = z.output<typeof scriptRefSchema>;
