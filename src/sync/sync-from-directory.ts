import { normalizeConfig } from "../config/normalize-config";
import { resolveInputDefault } from "../config/inputs";
import { getDirectorySelection, replaceFilesAfterSync } from "../storage/db";
import type { FileImportError, FileImportResult, InputValues } from "../types";

export async function syncConfigsFromDirectory(directoryHandle: FileSystemDirectoryHandle) {
  const permission = await directoryHandle.queryPermission({ mode: "read" });
  if (permission !== "granted") {
    const requested = await directoryHandle.requestPermission({ mode: "read" });
    if (requested !== "granted") throw new Error("Folder access was not granted.");
  }

  const { handle, revision } = await getDirectorySelection();
  if (!handle || !await handle.isSameEntry(directoryHandle)) {
    throw new Error("The selected folder changed. Sync the current folder instead.");
  }

  const entries: FileSystemFileHandle[] = [];
  for await (const entry of directoryHandle.values()) {
    if (entry.kind === "file" && entry.name.toLowerCase().endsWith(".json")) entries.push(entry);
  }
  // Finish enumerating before reading files. A failed directory traversal must not remove unseen files.
  const files: ReadFile[] = [];
  for (const entry of entries) files.push(await readFile(entry));
  const importedAt = Date.now();

  return replaceFilesAfterSync(files.map((file) => importFile(file, importedAt)), revision, {
    lastSyncAt: importedAt,
    folderName: directoryHandle.name
  });
}

type ReadFile = { filename: string } & (
  { source: string; fileLastModified: number; error: null } |
  { source: null; fileLastModified: number | null; error: FileImportError }
);

async function readFile(entry: FileSystemFileHandle): Promise<ReadFile> {
  const filename = entry.name;
  let fileLastModified: number | null = null;
  try {
    const file = await entry.getFile();
    fileLastModified = file.lastModified;
    return { filename, fileLastModified, source: await file.text(), error: null };
  } catch (error) {
    return { filename, fileLastModified, source: null, error: importError("read", error) };
  }
}

function importFile(file: ReadFile, importedAt: number): FileImportResult {
  const { filename, fileLastModified, source, error } = file;
  const attempt = { attemptedAt: importedAt, fileLastModified, source, error };
  if (source === null) return { filename, attempt, accepted: null };

  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    return { filename, attempt: { ...attempt, error: importError("parse", error) }, accepted: null };
  }

  try {
    const config = normalizeConfig(value, filename);
    const defaultInputs: InputValues = Object.create(null);
    for (const [id, descriptor] of Object.entries(config.inputs ?? {})) {
      try {
        const value = resolveInputDefault(descriptor, importedAt);
        if (value !== undefined) defaultInputs[id] = value;
      } catch (error) {
        throw new Error(`Input "${id}": ${messageOf(error)}`);
      }
    }
    return {
      filename,
      attempt,
      accepted: {
        source,
        config: {
          ...config, formatVersion: 3, sourceFile: filename, fileLastModified: file.fileLastModified, importedAt
        }
      },
      defaultInputs
    };
  } catch (error) {
    return { filename, attempt: { ...attempt, error: importError("validate", error) }, accepted: null };
  }
}

function importError(stage: FileImportError["stage"], error: unknown): FileImportError {
  return { stage, message: messageOf(error) };
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
