import { normalizeConfig } from "../config/normalize-config";
import { resolveInputDefault } from "../config/inputs";
import type { FileImportAttempt, FileImportResult, InputValues } from "../types";

export function importJson(filename: string, attempt: FileImportAttempt): FileImportResult {
  const { source, attemptedAt: importedAt, fileLastModified } = attempt;
  if (source === null || fileLastModified === null) return { filename, attempt, accepted: null };

  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    return { filename, attempt: { ...attempt, error: { stage: "parse", message: messageOf(error) } }, accepted: null };
  }

  try {
    const config = normalizeConfig(value, filename);
    const inputValues: InputValues = Object.create(null);
    for (const [id, descriptor] of Object.entries(config.inputs ?? {})) {
      try {
        const value = resolveInputDefault(descriptor, importedAt);
        if (value !== undefined) inputValues[id] = value;
      } catch (error) {
        throw new Error(`Input "${id}": ${messageOf(error)}`);
      }
    }
    return {
      filename,
      attempt,
      accepted: { source, config: { ...config, formatVersion: 3, sourceFile: filename, fileLastModified, importedAt } },
      inputValues
    };
  } catch (error) {
    return { filename, attempt: { ...attempt, error: { stage: "validate", message: messageOf(error) } }, accepted: null };
  }
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
