import { isConfigFilename } from "../config/file-schema";
import { getDirectorySelection } from "../storage/db";
import { sendConfigCommand, type ReadConfigFile } from "./config-messages";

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
    if (entry.kind === "file" && isConfigFilename(entry.name)) entries.push(entry);
  }
  // Finish enumerating before reading files. A failed directory traversal must not remove unseen files.
  const files: ReadConfigFile[] = [];
  for (const entry of entries) files.push(await readFile(entry));
  const { meta } = await sendConfigCommand({
    type: "SYNC_CONFIG_FILES", files, folderRevision: revision, folderName: directoryHandle.name
  });
  if (!meta) throw new Error("The config manager did not return sync metadata.");
  return meta;
}

async function readFile(entry: FileSystemFileHandle): Promise<ReadConfigFile> {
  const filename = entry.name;
  let fileLastModified: number | null = null;
  try {
    const file = await entry.getFile();
    fileLastModified = file.lastModified;
    return { filename, fileLastModified, source: await file.text(), error: null };
  } catch (error) {
    return { filename, fileLastModified, source: null, error: {
      stage: "read", message: error instanceof Error ? error.message : String(error)
    } };
  }
}
