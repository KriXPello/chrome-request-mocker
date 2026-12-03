import { getDirectoryHandle, saveDirectoryHandle, getSyncMeta, getLoggingSettings, setLoggingSettings } from "../../storage/db";
import { syncConfigsFromDirectory } from "../../sync/sync-from-directory";
import { sendConfigCommand } from "../../sync/config-messages";
import type { LoggingSettings, SyncMeta } from "../../types";
import { notifyRuntimeConfig } from "../runtime-config";
import { syncMessage } from "../sync-status";
import { initializeSiteAccess } from "./site-access";

const folderLabel = document.querySelector("#folder")!;
const lastSyncLabel = document.querySelector("#last-sync")!;
const countsLabel = document.querySelector("#counts")!;
const statusLabel = document.querySelector("#status")!;
const chooseButton = document.querySelector<HTMLButtonElement>("#choose")!;
const syncButton = document.querySelector<HTMLButtonElement>("#sync")!;
const loggingSelect = document.querySelector<HTMLSelectElement>("#logging-mode")!;
const loggingResponseCheckbox = document.querySelector<HTMLInputElement>("#logging-response")!;
let directoryHandle: FileSystemDirectoryHandle | null = null;
let syncInProgress = false;
let loggingSettings: LoggingSettings | undefined;
let loggingSaveInProgress = false;

chooseButton.addEventListener("click", chooseFolder);
syncButton.addEventListener("click", syncFromFolder);
loggingSelect.addEventListener("change", changeLoggingSettings);
loggingResponseCheckbox.addEventListener("change", changeLoggingSettings);
initializeSiteAccess(setStatus);
setButtonState();
await initialize();

async function initialize() {
  try {
    [directoryHandle, loggingSettings] = await Promise.all([getDirectoryHandle(), getLoggingSettings()]);
    loggingSelect.value = loggingSettings.mode;
    loggingResponseCheckbox.checked = loggingSettings.includeResponse;
    renderFolder();
    const meta = await getSyncMeta();
    renderMeta(meta);
    if (meta?.errorCount) setStatus(syncMessage(meta.errorCount), "warning");
    else if (directoryHandle && meta) setStatus("Folder access is required only to sync configs.", "");
  } catch (error) {
    setStatus(messageOf(error), "error");
  } finally {
    setButtonState();
  }
}

async function chooseFolder() {
  if (syncInProgress) {
    return;
  }

  syncInProgress = true;
  setButtonState();
  try {
    const handle = await window.showDirectoryPicker({
      id: "local-mock-configs",
      mode: "read"
    });
    const changed = await saveDirectoryHandle(handle);
    directoryHandle = handle;
    renderFolder();
    if (changed) {
      renderMeta(null);
      // The old set is gone even if the first sync of the new folder fails.
      void sendConfigCommand({ type: "CONFIG_FOLDER_CHANGED" }).catch((error) => {
        console.warn("Could not release scripts from the previous folder.", error);
      });
    }
    await performSync(handle);
  } catch (error) {
    if (!(error && typeof error === "object" && "name" in error && error.name === "AbortError")) {
      setStatus(messageOf(error), "error");
    }
  } finally {
    syncInProgress = false;
    setButtonState();
  }
}

async function changeLoggingSettings() {
  if (loggingSaveInProgress || loggingSettings === undefined) return;
  const settings: LoggingSettings = {
    mode: loggingSelect.value as LoggingSettings["mode"],
    includeResponse: loggingResponseCheckbox.checked
  };
  loggingSaveInProgress = true;
  setButtonState();
  try {
    await setLoggingSettings(settings);
    loggingSettings = settings;
    await notifyRuntimeConfig();
    setStatus("Request logging updated.", "ok");
  } catch (error) {
    loggingSelect.value = loggingSettings.mode;
    loggingResponseCheckbox.checked = loggingSettings.includeResponse;
    setStatus(messageOf(error), "error");
  } finally {
    loggingSaveInProgress = false;
    setButtonState();
  }
}

async function syncFromFolder() {
  if (syncInProgress) {
    return;
  }
  if (!directoryHandle) {
    setStatus("Choose a config folder first.", "error");
    return;
  }

  syncInProgress = true;
  setButtonState();
  try {
    await performSync(directoryHandle);
  } finally {
    syncInProgress = false;
    setButtonState();
  }
}

async function performSync(handle: FileSystemDirectoryHandle) {
  try {
    const meta = await syncConfigsFromDirectory(handle);
    renderMeta(meta);
    setStatus(syncMessage(meta.errorCount), meta.errorCount ? "warning" : "ok");
  } catch (error) {
    setStatus(`Sync failed.\n${messageOf(error)}`, "error");
  }
}

function renderMeta(meta: SyncMeta | null) {
  lastSyncLabel.textContent = meta?.lastSyncAt
    ? new Date(meta.lastSyncAt).toLocaleString()
    : "Never";
  if (meta === null && directoryHandle) {
    countsLabel.textContent = "Sync required. Select Sync from folder to import configs.";
  } else {
    const errors = meta?.errorCount ? ` / ${meta.errorCount} ${meta.errorCount === 1 ? "file" : "files"} with errors` : "";
    countsLabel.textContent = `${meta?.configCount ?? 0} configs / ${meta?.ruleCount ?? 0} rules${errors}`;
  }
}

function renderFolder() {
  folderLabel.textContent = directoryHandle?.name || "No folder selected";
}

function setButtonState() {
  chooseButton.disabled = syncInProgress;
  syncButton.disabled = syncInProgress || !directoryHandle;
  loggingSelect.disabled = loggingSaveInProgress || loggingSettings === undefined;
  loggingResponseCheckbox.disabled = loggingSelect.disabled || loggingSettings?.mode === "off";
}

function setStatus(text: string, kind: "" | "ok" | "warning" | "error") {
  statusLabel.textContent = text;
  statusLabel.className = kind || "";
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
