import { isValidInputValue } from "../config/inputs";
import { isValidRelativeDatetimeInput, relativeDatetimeValue } from "../config/datetime";
import type {
  AcceptedConfig, AcceptedScript, FileImportAttempt, FileImportResult, InputDescriptors, InputValue, InputValues, LoggingSettings,
  Rule, RuleSettings, StoredConfig, StoredFile, SyncMeta
} from "../types";
import type { ScriptValues } from "../config/script-schema";

const DB_NAME = "local-mock";
const DB_VERSION = 4;
const DIRECTORY_KEY = "config-directory";
const FOLDER_REVISION_KEY = "folder-revision";
const LOGGING_MODES: LoggingSettings["mode"][] = ["off", "short", "detailed"];

interface InputRow {
  configId: string;
  inputId: string;
  value: InputValue;
}

interface FolderRevision {
  key: typeof FOLDER_REVISION_KEY;
  value: number;
}

interface SavedLoggingSettings {
  mode?: unknown;
  includeResponse?: unknown;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      const tx = request.transaction!;
      if (!db.objectStoreNames.contains("handles")) db.createObjectStore("handles");
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
      if (!db.objectStoreNames.contains("inputs")) db.createObjectStore("inputs", { keyPath: ["configId", "inputId"] });
      db.createObjectStore("files", { keyPath: "filename" });
      // The legacy keys came from JSON content and the old records lack source text.
      if (db.objectStoreNames.contains("configs")) db.deleteObjectStore("configs");
      tx.objectStore("inputs").clear();
      tx.objectStore("meta").delete("sync");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transaction(
  db: IDBDatabase,
  stores: string[],
  action: (tx: IDBTransaction, abort: (error: Error) => void) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, "readwrite");
    let abortReason: Error | undefined;
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(abortReason ?? tx.error ?? new Error("IndexedDB transaction aborted"));
    try {
      action(tx, (error) => {
        abortReason = error;
        tx.abort();
      });
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

function readRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withDb<T>(action: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openDb();
  try {
    return await action(db);
  } finally {
    db.close();
  }
}

function folderRevisionRequest(tx: IDBTransaction) {
  return tx.objectStore("meta").get(FOLDER_REVISION_KEY) as IDBRequest<FolderRevision | undefined>;
}

export function getDirectorySelection() {
  return withDb(async (db) => {
    const tx = db.transaction(["handles", "meta"]);
    const [handle, revision] = await Promise.all([
      readRequest(tx.objectStore("handles").get(DIRECTORY_KEY) as IDBRequest<FileSystemDirectoryHandle | undefined>),
      readRequest(folderRevisionRequest(tx))
    ]);
    return { handle: handle ?? null, revision: revision?.value ?? 0 };
  });
}

export async function getDirectoryHandle() {
  return (await getDirectorySelection()).handle;
}

export async function saveDirectoryHandle(handle: FileSystemDirectoryHandle) {
  const previous = await getDirectorySelection();
  // Compare actual entries, not names. File System API promises must run outside the write transaction.
  const sameFolder = previous.handle !== null && await previous.handle.isSameEntry(handle);
  await writeDirectorySelection(handle, !sameFolder, previous.revision);
  return !sameFolder;
}

export function clearDirectoryHandle() {
  return writeDirectorySelection(null, true);
}

function writeDirectorySelection(handle: FileSystemDirectoryHandle | null, reset: boolean, expectedRevision?: number) {
  return withDb((db) => transaction(db, ["handles", "files", "inputs", "meta"], (tx, abort) => {
    const request = folderRevisionRequest(tx);
    request.onsuccess = () => {
      const revision = request.result?.value ?? 0;
      if (expectedRevision !== undefined && expectedRevision !== revision) {
        abort(new Error("The selected folder changed. Choose the folder again."));
        return;
      }
      const handles = tx.objectStore("handles");
      if (handle) handles.put(handle, DIRECTORY_KEY);
      else handles.delete(DIRECTORY_KEY);
      if (reset) {
        tx.objectStore("files").clear();
        tx.objectStore("inputs").clear();
        const meta = tx.objectStore("meta");
        meta.delete("sync");
        meta.put({ key: FOLDER_REVISION_KEY, value: revision + 1 } satisfies FolderRevision);
      }
    };
  }));
}

export function getLoggingSettings(): Promise<LoggingSettings> {
  return withDb(async (db) => {
    const saved = await readRequest(
      db.transaction("meta").objectStore("meta").get("logging") as IDBRequest<SavedLoggingSettings | undefined>
    );
    if (saved?.mode === "detailed-response") return { mode: "detailed", includeResponse: true };
    const mode = LOGGING_MODES.find((mode) => mode === saved?.mode) ?? "short";
    return { mode, includeResponse: saved?.includeResponse === true };
  });
}

export function setLoggingSettings({ mode, includeResponse }: LoggingSettings) {
  if (!LOGGING_MODES.includes(mode)) throw new Error("Invalid request logging mode.");
  if (typeof includeResponse !== "boolean") throw new Error("Invalid response logging setting.");
  return withDb((db) => transaction(db, ["meta"], (tx) => {
    tx.objectStore("meta").put({ key: "logging", mode, includeResponse });
  }));
}

export function getFile(filename: string, folderRevision: number): Promise<StoredFile | null> {
  return withDb(async (db) => {
    const tx = db.transaction(["files", "meta"]);
    const [file, revision] = await Promise.all([
      readRequest(tx.objectStore("files").get(filename) as IDBRequest<StoredFile | undefined>),
      readRequest(folderRevisionRequest(tx))
    ]);
    return (revision?.value ?? 0) === folderRevision ? file ?? null : null;
  });
}

export function getFilesAndSyncMeta() {
  return withDb(async (db) => {
    const tx = db.transaction(["files", "meta", "inputs"]);
    const [files, meta, revision, inputRows] = await Promise.all([
      readRequest(tx.objectStore("files").getAll() as IDBRequest<StoredFile[]>),
      readRequest(syncMetaRequest(tx)),
      readRequest(folderRevisionRequest(tx)),
      readRequest(tx.objectStore("inputs").getAll() as IDBRequest<InputRow[]>)
    ]);
    files.sort(compareFileOrder);
    return { files, meta: meta ?? null, folderRevision: revision?.value ?? 0, inputsByFile: groupInputValues(inputRows) };
  });
}

export function getSyncMeta() {
  return withDb(async (db) => (await readRequest(syncMetaRequest(db.transaction("meta")))) ?? null);
}

function syncMetaRequest(tx: IDBTransaction) {
  return tx.objectStore("meta").get("sync") as IDBRequest<SyncMeta | undefined>;
}

function writeCurrentFiles(
  folderRevision: number,
  stores: string[],
  action: (tx: IDBTransaction, abort: (error: Error) => void) => void
) {
  return withDb((db) => transaction(db, ["files", "meta", ...stores], (tx, abort) => {
    const revision = folderRevisionRequest(tx);
    revision.onsuccess = () => {
      if ((revision.result?.value ?? 0) !== folderRevision) {
        abort(new Error("The selected folder changed. Try again with the current folder."));
        return;
      }
      action(tx, abort);
    };
  }));
}

export async function getConfigsAndSyncMeta() {
  const { files, meta, inputsByFile } = await getFilesAndSyncMeta();
  return { configs: files.map(getAcceptedConfig).filter((config) => config !== null), meta, inputsByFile };
}

export function getAcceptedConfig(file: StoredFile): StoredConfig | null {
  const config = getAcceptedJson(file);
  if (!config) return null;
  return {
    ...config,
    enabled: file.enabled,
    displayOrder: file.displayOrder,
    rules: config.rules.map((rule) => {
      const settings = file.ruleSettings.get(rule.id);
      const enabled = settings?.enabled ?? true;
      if (rule.responses && !rule.routes) {
        return { ...rule, enabled, selectedResponseId: settings?.selectedResponseId ?? rule.responses[0].id };
      }
      return { ...rule, enabled };
    })
  };
}

function getAcceptedJson(file: StoredFile | undefined) {
  const accepted = file?.accepted;
  return accepted?.kind === "script" ? undefined : accepted?.config;
}

function groupInputValues(rows: InputRow[]) {
  const grouped = new Map<string, InputValues>();
  for (const { configId, inputId, value } of rows) {
    let values = grouped.get(configId);
    if (!values) {
      values = Object.create(null) as InputValues;
      grouped.set(configId, values);
    }
    values[inputId] = value;
  }
  return grouped;
}

function inputRange(configId: string) {
  return IDBKeyRange.bound([configId, ""], [configId, "\uffff"]);
}

function sameInputTypes(current: InputDescriptors, expected: InputDescriptors) {
  const expectedEntries = Object.entries(expected);
  if (Object.keys(current).length !== expectedEntries.length) return false;
  return expectedEntries.every(([id, descriptor]) =>
    Object.hasOwn(current, id) && current[id]?.type === descriptor.type);
}

function hasAllInputValues(descriptors: InputDescriptors, values: InputValues) {
  return Object.entries(descriptors).every(([id, descriptor]) =>
    Object.hasOwn(values, id) && isValidInputValue(descriptor.type, values[id]));
}

export function saveConfigInputs(
  configId: string, importedAt: number, descriptors: InputDescriptors, values: InputValues,
  wasIncomplete: boolean, folderRevision: number
) {
  return writeCurrentFiles(folderRevision, ["inputs"], (tx, abort) => {
    const files = tx.objectStore("files");
    const request = files.get(configId) as IDBRequest<StoredFile | undefined>;
    request.onsuccess = () => {
      const file = request.result;
      const config = getAcceptedJson(file);
      const currentDescriptors = config?.inputs ?? {};
      if (!file || config?.importedAt !== importedAt || !sameInputTypes(currentDescriptors, descriptors)) {
        abort(new Error("The config changed while its inputs were being edited. Reopen Inputs and try again."));
        return;
      }
      for (const [inputId, value] of Object.entries(values)) {
        const descriptor = currentDescriptors[inputId];
        if (!descriptor || !isValidInputValue(descriptor.type, value)) {
          abort(new Error(`Invalid value for input "${inputId}".`));
          return;
        }
      }
      replaceInputValues(tx.objectStore("inputs"), configId, values);
      if (wasIncomplete || !hasAllInputValues(currentDescriptors, values)) {
        file.enabled = false;
        files.put(file);
      }
    };
  });
}

export function resetConfigTime(configId: string, importedAt: number, folderRevision: number) {
  return writeCurrentFiles(folderRevision, ["inputs"], (tx, abort) => {
    const request = tx.objectStore("files").get(configId) as IDBRequest<StoredFile | undefined>;
    const inputs = tx.objectStore("inputs");
    const rows = inputs.getAll(inputRange(configId)) as IDBRequest<InputRow[]>;
    // The inputs request follows the file request in the same transaction.
    rows.onsuccess = () => {
      const config = getAcceptedJson(request.result);
      if (!config || config.importedAt !== importedAt) {
        abort(new Error("The config changed or was removed. Reopen it and try resetting its time again."));
        return;
      }
      const now = Date.now();
      for (const row of rows.result) {
        const descriptor = config.inputs?.[row.inputId];
        const value = row.value;
        if (descriptor?.type !== "relative-datetime" || !isValidRelativeDatetimeInput(value)) continue;
        try {
          const resolved = relativeDatetimeValue(value.offsetSeconds, now);
          inputs.put({ ...row, value: { ...value, value: resolved } } satisfies InputRow);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          abort(new Error(`Input "${row.inputId}": ${message}`));
          return;
        }
      }
    };
  });
}

function updateFile(filename: string, folderRevision: number, update: (file: StoredFile, accepted: AcceptedConfig) => boolean) {
  return writeCurrentFiles(folderRevision, [], (tx) => {
    const store = tx.objectStore("files");
    const request = store.get(filename) as IDBRequest<StoredFile | undefined>;
    request.onsuccess = () => {
      const file = request.result;
      if (file?.accepted && update(file, file.accepted)) store.put(file);
    };
  });
}

export function setConfigEnabled(filename: string, enabled: boolean, folderRevision: number) {
  return updateFile(filename, folderRevision, (file, accepted) => {
    if (accepted.kind === "script") return false;
    file.enabled = enabled;
    return true;
  });
}

export function setJsonConfigsEnabled(folderRevision: number, enable: boolean) {
  return writeCurrentFiles(folderRevision, ["inputs"], (tx) => {
    const files = tx.objectStore("files");
    const fileRequest = files.getAll() as IDBRequest<StoredFile[]>;
    const inputs = tx.objectStore("inputs").getAll() as IDBRequest<InputRow[]>;
    inputs.onsuccess = () => {
      const valuesByFile = groupInputValues(inputs.result);
      for (const file of fileRequest.result) {
        const config = getAcceptedJson(file);
        if (!config) continue;
        const enabled = enable && hasAllInputValues(config.inputs ?? {}, valuesByFile.get(file.filename) ?? {});
        if (file.enabled === enabled) continue;
        file.enabled = enabled;
        files.put(file);
      }
    };
  });
}

export function setConfigDisplayOrder(filenames: string[], folderRevision: number) {
  return writeCurrentFiles(folderRevision, [], (tx, abort) => {
    const store = tx.objectStore("files");
    const request = store.getAll() as IDBRequest<StoredFile[]>;
    request.onsuccess = () => {
      const files = request.result;
      const positions = new Map(filenames.map((filename, index) => [filename, index]));
      if (files.length !== filenames.length || positions.size !== filenames.length ||
        !files.every((file) => positions.has(file.filename))) {
        abort(new Error("The config list changed while it was being reordered. Try again."));
        return;
      }
      for (const file of files) {
        file.displayOrder = positions.get(file.filename)!; // Every filename was checked above.
        store.put(file);
      }
    };
  });
}

export function setRuleEnabled(filename: string, ruleId: string, enabled: boolean, folderRevision: number) {
  return updateFile(filename, folderRevision, (file, accepted) => {
    if (!accepted.config.rules.some((rule) => rule.id === ruleId)) return false;
    file.ruleSettings.set(ruleId, { ...file.ruleSettings.get(ruleId), enabled });
    return true;
  });
}

export function setRuleResponseId(filename: string, ruleId: string, selectedResponseId: string, folderRevision: number) {
  return updateFile(filename, folderRevision, (file, accepted) => {
    if (accepted.kind === "script") return false;
    const rule = accepted.config.rules.find((rule) => rule.id === ruleId);
    if (!rule?.responses || rule.routes || !rule.responses.some((response) => response.id === selectedResponseId)) return false;
    const enabled = file.ruleSettings.get(ruleId)?.enabled ?? true;
    file.ruleSettings.set(ruleId, { enabled, selectedResponseId });
    return true;
  });
}

export function setScriptVariantId(filename: string, ruleId: string, variantId: string, folderRevision: number) {
  return updateFile(filename, folderRevision, (file, accepted) => {
    if (accepted.kind !== "script") return false;
    const rule = accepted.config.rules.find((rule) => rule.id === ruleId);
    if (!rule || !("variants" in rule) || !rule.variants.some((variant) => variant.id === variantId)) return false;
    file.ruleSettings.set(ruleId, { enabled: true, ...file.ruleSettings.get(ruleId), selectedVariantId: variantId });
    return true;
  });
}

type ScriptFileUpdate = {
  enabled?: boolean;
  latest?: FileImportAttempt;
  launchError?: string | null;
} & (
  | { accepted?: never; inputValues?: ScriptValues }
  | { accepted: AcceptedScript; inputValues: ScriptValues }
);

export function updateScriptFile(filename: string, folderRevision: number, expectedVersion: string | undefined, update: ScriptFileUpdate) {
  return writeCurrentFiles(folderRevision, ["inputs"], (tx, abort) => {
    const files = tx.objectStore("files");
    const request = files.get(filename) as IDBRequest<StoredFile | undefined>;
    request.onsuccess = () => {
      const file = request.result;
      if (!file || (file.accepted && file.accepted.kind !== "script") || file.accepted?.config.version !== expectedVersion) {
        abort(new Error("The script changed or was removed. Try again with the current config."));
        return;
      }
      if (update.enabled !== undefined) file.enabled = update.enabled;
      if (update.latest) file.latest = update.latest;
      if (update.launchError === null) delete file.scriptLaunchError;
      else if (update.launchError !== undefined) file.scriptLaunchError = update.launchError;
      if (update.accepted) file.accepted = update.accepted;
      if (update.inputValues) replaceInputValues(tx.objectStore("inputs"), filename, update.inputValues);
      files.put(file);
      const meta = syncMetaRequest(tx);
      const all = files.getAll() as IDBRequest<StoredFile[]>;
      all.onsuccess = () => {
        if (meta.result) {
          const counts = { configCount: 0, ruleCount: 0, errorCount: 0 };
          for (const file of all.result) countFile(counts, file);
          tx.objectStore("meta").put({ ...meta.result, ...counts });
        }
      };
    };
  });
}

export async function replaceFilesAfterSync(
  imports: FileImportResult[], folderRevision: number, timing: Pick<SyncMeta, "lastSyncAt" | "folderName">
) {
  const meta: SyncMeta = { key: "sync", ...timing, configCount: 0, ruleCount: 0, errorCount: 0 };
  // Protect the new folder even if another extension page selects it mid-sync.
  await writeCurrentFiles(folderRevision, ["inputs"], (tx) => {
    const files = tx.objectStore("files");
    const inputs = tx.objectStore("inputs");
    const oldFiles = files.getAll() as IDBRequest<StoredFile[]>;
    const storedInputs = inputs.getAll() as IDBRequest<InputRow[]>;
    storedInputs.onsuccess = () => {
      const old = new Map(oldFiles.result.map((file) => [file.filename, file]));
      const storedValues = groupInputValues(storedInputs.result);
      const ordered = [...imports].sort((left, right) => {
        const leftOrder = old.get(left.filename)?.displayOrder ?? Infinity;
        const rightOrder = old.get(right.filename)?.displayOrder ?? Infinity;
        return leftOrder === rightOrder ? left.filename.localeCompare(right.filename) : leftOrder - rightOrder;
      });
      for (const [displayOrder, item] of ordered.entries()) {
        const { filename, attempt, accepted } = item;
        const previous = old.get(filename);
        old.delete(filename);
        const file: StoredFile = {
          filename, latest: attempt, displayOrder,
          accepted: previous?.accepted ?? null,
          enabled: previous?.enabled ?? false,
          scriptLaunchError: previous?.scriptLaunchError,
          ruleSettings: previous?.ruleSettings ?? new Map()
        };
        if (accepted) {
          file.accepted = accepted;
          if (accepted.kind === "script") {
            // The worker has already reconciled the inputs and checked the replacement.
            delete file.scriptLaunchError;
            replaceInputValues(inputs, filename, item.inputValues);
          } else {
            const oldDescriptors = getAcceptedJson(previous)?.inputs ?? {};
            const values = storedValues.get(filename) ?? {};
            const descriptors = accepted.config.inputs ?? {};
            const nextValues = reconcileInputValues(descriptors, oldDescriptors, values, item.inputValues);
            replaceInputValues(inputs, filename, nextValues);
            file.enabled = file.enabled && hasAllInputValues(oldDescriptors, values) && hasAllInputValues(descriptors, nextValues);
            discardUnavailableResponseSelections(file.ruleSettings, accepted.config.rules);
          }
        }
        countFile(meta, file);
        files.put(file);
      }
      for (const filename of old.keys()) {
        files.delete(filename);
        inputs.delete(inputRange(filename));
      }
      tx.objectStore("meta").put(meta);
    };
  });
  return meta;
}

function countFile(meta: Pick<SyncMeta, "configCount" | "ruleCount" | "errorCount">, file: StoredFile) {
  if (file.latest.error) meta.errorCount++;
  if (file.accepted) {
    meta.configCount++;
    if (file.accepted.kind !== "script" || file.enabled) meta.ruleCount += file.accepted.config.rules.length;
  }
}

function compareFileOrder(left: StoredFile, right: StoredFile) {
  return left.displayOrder - right.displayOrder || left.filename.localeCompare(right.filename);
}

function reconcileInputValues(
  descriptors: InputDescriptors, previous: InputDescriptors, values: InputValues, defaults: InputValues
) {
  const next: InputValues = Object.create(null);
  for (const [id, descriptor] of Object.entries(descriptors)) {
    const value = values[id];
    if (previous[id]?.type === descriptor.type && isValidInputValue(descriptor.type, value)) {
      next[id] = value;
    } else if (Object.hasOwn(defaults, id)) {
      next[id] = defaults[id];
    }
  }
  return next;
}

function replaceInputValues(store: IDBObjectStore, configId: string, values: InputValues) {
  store.delete(inputRange(configId));
  for (const [inputId, value] of Object.entries(values)) {
    if (value !== undefined) store.put({ configId, inputId, value } satisfies InputRow);
  }
}

function discardUnavailableResponseSelections(settings: Map<string, RuleSettings>, rules: Rule[]) {
  // Absent rules keep their settings. For a present rule only a still-available manual variant is retained.
  for (const rule of rules) {
    const saved = settings.get(rule.id);
    if (saved?.selectedResponseId !== undefined && (rule.routes ||
      !rule.responses?.some((response) => response.id === saved.selectedResponseId))) {
      delete saved.selectedResponseId;
    }
  }
}
