import { isValidInputValue } from "../config/inputs";
import { isScriptFilename } from "../config/file-schema";
import { scriptValueSchema, type ScriptValues } from "../config/script-schema";
import type { ScriptRef } from "../offscreen-runtime/protocol";
import {
  getDirectorySelection, getFilesAndSyncMeta, replaceFilesAfterSync, setJsonConfigsEnabled, updateScriptFile
} from "../storage/db";
import type { ConfigCommand, ConfigCommandReply } from "../sync/config-messages";
import { importJson } from "../sync/import-json";
import type { AcceptedScript, FileImportAttempt, FileImportError, FileImportResult, InputValues, StoredFile, SyncMeta } from "../types";
import { activateScripts, disposeScript, prepareScript, pruneScripts } from "./offscreen-runtime";

type Snapshot = Awaited<ReturnType<typeof getFilesAndSyncMeta>>;
type SyncImport = FileImportResult & { ref?: ScriptRef };

export async function manageConfigs(command: ConfigCommand): Promise<ConfigCommandReply> {
  if (command.type === "CONFIG_FOLDER_CHANGED") {
    await pruneObsoleteScripts();
    return { ok: true };
  }
  const snapshot = await getFilesAndSyncMeta();
  const { folderRevision } = command;
  assertFolder(snapshot.folderRevision, folderRevision);
  switch (command.type) {
    case "SYNC_CONFIG_FILES":
      return { ok: true, meta: await syncFiles(snapshot, command) };
    case "SET_SCRIPT_ENABLED":
      await setScriptEnabled(snapshot, findScriptFile(snapshot, command.filename), command.enabled);
      break;
    case "SAVE_SCRIPT_INPUTS":
      await saveScriptInputs(snapshot, findScriptFile(snapshot, command.filename), command.version, command.values);
      break;
    case "SET_ALL_CONFIGS_ENABLED": {
      await setJsonConfigsEnabled(folderRevision, command.enabled);
      const failures: string[] = [];
      for (const file of snapshot.files) {
        if (!isScriptFilename(file.filename) || file.enabled === command.enabled ||
          (file.latest.source === null && !file.accepted)) continue;
        try {
          await setScriptEnabled(snapshot, file, command.enabled);
        } catch (error) {
          failures.push(`${file.filename}: ${messageOf(error)}`);
        }
      }
      if (failures.length) return { ok: false, error: failures.join("\n") };
      break;
    }
  }
  return { ok: true };
}

async function syncFiles(snapshot: Snapshot, command: Extract<ConfigCommand, { type: "SYNC_CONFIG_FILES" }>) {
  const { folderRevision, folderName } = command;
  const previous = new Map(snapshot.files.map((file) => [file.filename, file]));
  const lastSyncAt = Date.now();
  const candidates: ScriptRef[] = [];
  const imports: FileImportResult[] = [];
  let meta: SyncMeta;
  try {
    for (const { filename, ...read } of command.files) {
      const attempt = { ...read, attemptedAt: lastSyncAt };
      const result: SyncImport = isScriptFilename(filename)
        ? await importScript(snapshot, filename, attempt, previous.get(filename))
        : importJson(filename, attempt);
      if (result.ref) candidates.push(result.ref);
      imports.push(result);
    }
    meta = await replaceFilesAfterSync(imports, folderRevision, { lastSyncAt, folderName });
    await activateForFolder(folderRevision, candidates);
  } catch (error) {
    await discard(candidates);
    throw error;
  }
  await pruneObsoleteScripts();
  return meta;
}

async function importScript(
  snapshot: Snapshot, filename: string, attempt: FileImportAttempt, previous: StoredFile | undefined
): Promise<SyncImport> {
  const { source } = attempt;
  if (source === null) return { filename, attempt, accepted: null };
  if (previous?.enabled) {
    try {
      const { ref, accepted, inputValues } = await prepare(
        snapshot.folderRevision, filename, source, snapshot.inputsByFile.get(filename)
      );
      return { filename, attempt, ref, accepted, inputValues };
    } catch (error) {
      return { filename, attempt: failedAttempt(attempt, error), accepted: null };
    }
  }

  // Validating exports would execute the module. For disabled scripts only record the source.
  if (previous?.accepted?.source === source) return { filename, attempt, accepted: null };
  const previousError = previous?.latest.source === source ? previous.latest.error : null;
  return {
    filename,
    attempt: previousError ? { ...attempt, error: previousError } : { ...attempt, validation: "pending" },
    accepted: null
  };
}

async function setScriptEnabled(snapshot: Snapshot, file: StoredFile, enabled: boolean) {
  if (file.enabled === enabled) return;
  const { folderRevision } = snapshot;
  const previous = getAcceptedScript(file);
  const version = previous?.config.version;
  const { filename } = file;
  if (!enabled) {
    await updateScriptFile(filename, folderRevision, version, { enabled: false });
    if (version) await disposeScript({ folderRevision, filename, version });
    return;
  }

  const saved = snapshot.inputsByFile.get(filename);
  const latestSource = file.latest.source;
  if (latestSource !== null && (!file.latest.error || !previous || latestSource === previous.source)) {
    let candidate;
    try {
      candidate = await prepare(folderRevision, filename, latestSource, saved);
    } catch (error) {
      await updateScriptFile(filename, folderRevision, version, { latest: failedAttempt(file.latest, error) });
      if (!previous || previous.source === latestSource) throw error;
    }
    if (candidate) {
      await commitCandidate(candidate, version, { latest: validatedAttempt(file.latest, null), enabled: true });
      return;
    }
  }
  if (!previous) throw new Error("No readable script source is available.");
  const candidate = await prepare(folderRevision, filename, previous.source, saved);
  await commitCandidate(candidate, version, { enabled: true });
}

async function saveScriptInputs(snapshot: Snapshot, file: StoredFile, version: string, values: ScriptValues) {
  const previous = getAcceptedScript(file);
  if (previous?.config.version !== version) {
    throw new Error("The script changed while its inputs were being edited. Reopen Inputs and try again.");
  }
  for (const [id, value] of Object.entries(values)) {
    const descriptor = Object.hasOwn(previous.config.inputs, id) ? previous.config.inputs[id] : undefined;
    if (!descriptor || !isValidInputValue(descriptor.type, value)) throw new Error(`Invalid value for input "${id}".`);
  }
  const current = snapshot.inputsByFile.get(file.filename) ?? {};
  if (Object.keys(values).length === Object.keys(current).length &&
    Object.entries(values).every(([id, value]) => Object.hasOwn(current, id) && current[id] === value)) return;
  if (!file.enabled) {
    await updateScriptFile(file.filename, snapshot.folderRevision, version, { inputValues: values });
    return;
  }
  const candidate = await prepare(snapshot.folderRevision, file.filename, previous.source, values);
  await commitCandidate(candidate, version);
}

export async function restoreScriptsOnStartup() {
  const snapshot = await getFilesAndSyncMeta();
  for (const file of snapshot.files) {
    const previous = getAcceptedScript(file);
    if (!file.enabled || !previous) continue;
    const { folderRevision, inputsByFile } = snapshot;
    try {
      const candidate = await prepare(folderRevision, file.filename, previous.source, inputsByFile.get(file.filename));
      await commitCandidate(candidate, previous.config.version);
    } catch (error) {
      await updateScriptFile(file.filename, folderRevision, previous.config.version, {
        enabled: false, launchError: messageOf(error)
      });
    }
  }
}

async function prepare(folderRevision: number, filename: string, source: string, saved: InputValues = {}) {
  const ref: ScriptRef = { folderRevision, filename, version: crypto.randomUUID() };
  try {
    const values = Object.fromEntries(Object.entries(saved).flatMap(([id, value]) => {
      const parsed = scriptValueSchema.safeParse(value);
      return parsed.success ? [[id, parsed.data] as const] : [];
    }));
    const { values: inputValues, ...script } = await prepareScript(ref, source, values);
    const accepted: AcceptedScript = { kind: "script", source, config: { ...script, version: ref.version } };
    return { ref, accepted, inputValues };
  } catch (error) {
    await discard([ref]);
    throw error;
  }
}

async function commitCandidate(
  candidate: Awaited<ReturnType<typeof prepare>>,
  version: string | undefined,
  update: { latest?: FileImportAttempt; enabled?: boolean } = {}
) {
  const { ref, accepted, inputValues } = candidate;
  try {
    await updateScriptFile(ref.filename, ref.folderRevision, version, { ...update, launchError: null, accepted, inputValues });
    await activateForFolder(ref.folderRevision, [ref]);
  } catch (error) {
    await discard([ref]);
    throw error;
  }
}

async function activateForFolder(folderRevision: number, refs: ScriptRef[]) {
  if (!refs.length) return;
  assertFolder((await getDirectorySelection()).revision, folderRevision);
  await activateScripts(refs);
  assertFolder((await getDirectorySelection()).revision, folderRevision);
}

async function discard(refs: ScriptRef[]) {
  await Promise.allSettled(refs.map(disposeScript));
}

async function pruneObsoleteScripts() {
  const { folderRevision, files } = await getFilesAndSyncMeta();
  const enabledScripts = files.filter((file) => file.enabled && isScriptFilename(file.filename));
  try {
    await pruneScripts(folderRevision, enabledScripts.map((file) => file.filename));
  } catch (error) {
    // Worker loss must not make a committed JSON sync look like a failed import.
    console.warn("Could not release obsolete script scenarios.", error);
  }
}

function findScriptFile(snapshot: Snapshot, filename: string) {
  const file = snapshot.files.find((file) => file.filename === filename);
  if (!file || !isScriptFilename(file.filename)) throw new Error("The script is no longer available.");
  return file;
}

function getAcceptedScript(file: StoredFile) {
  return file.accepted?.kind === "script" ? file.accepted : undefined;
}

function failedAttempt(attempt: FileImportAttempt, error: unknown): FileImportAttempt {
  const stage = error instanceof Error && error.name === "ScriptInitError" ? "init" : "load";
  return validatedAttempt(attempt, { stage, message: messageOf(error) });
}

function validatedAttempt(attempt: FileImportAttempt, error: FileImportError | null): FileImportAttempt {
  const { validation: _pending, ...previous } = attempt;
  return { ...previous, error };
}

function assertFolder(actual: number, expected: number) {
  if (actual !== expected) throw new Error("The selected folder changed. Try again with the current folder.");
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
