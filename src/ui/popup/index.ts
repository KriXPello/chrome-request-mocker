import { getDirectoryHandle, getFilesAndSyncMeta, getAcceptedConfig, saveConfigInputs, resetConfigTime, setConfigDisplayOrder, setConfigEnabled, setRuleEnabled, setRuleResponseId, toggleAllConfigs } from "../../storage/db";
import { inputsReady } from "../../config/inputs";
import { resolveRuntimeRule } from "../../config/runtime-rule";
import { syncConfigsFromDirectory } from "../../sync/sync-from-directory";
import type { StoredConfig, StoredFile, StoredRule } from "../../types";
import { notifyRuntimeConfig } from "../runtime-config";
import { syncMessage } from "../sync-status";
import { readInputDraft, cleanupInputDrafts, clearInputDraft } from "./input-drafts";
import { collectInputValues, type InputControls } from "./input-editor";
import { createConfigCard, createInvalidFileCard, COLLAPSED_CONFIG_PREFIX } from "./config-card";
import { formatDate } from "./format-date";
import { initializeSiteAccess } from "./site-access";

const mainElement = document.querySelector("main")!;
const configsElement = document.querySelector("#configs")!;
const lastSyncElement = document.querySelector("#last-sync")!;
const statusElement = document.querySelector("#status")!;
const syncButton = document.querySelector<HTMLButtonElement>("#sync")!;
const reorderButton = document.querySelector<HTMLButtonElement>("#reorder")!;
const toggleAllButton = document.querySelector<HTMLButtonElement>("#toggle-all")!;
const collapseAllButton = document.querySelector<HTMLButtonElement>("#collapse-all")!;
const syncStatusElement = document.querySelector<HTMLElement>("#sync-status")!;
const SCROLL_POSITION_KEY = "popup-scroll-top";
let directoryHandle: FileSystemDirectoryHandle | null = null;
let syncInProgress = false;
let editingConfigId: string | null = null;
let inputSaveInProgress = false;
let configOrderUpdateInProgress = false;
let configToggleInProgress = false;
let displayedConfigIds: string[] = [];
let displayedFolderRevision = 0;
let reorderMode = false;
let renderVersion = 0;
document.querySelector("#settings")!.addEventListener("click", () => chrome.runtime.openOptionsPage());
syncButton.addEventListener("click", syncFromFolder);
reorderButton.addEventListener("click", toggleReorderMode);
toggleAllButton.addEventListener("click", toggleConfigs);
collapseAllButton.addEventListener("click", toggleCollapsedConfigs);
initializeSiteAccess();
await initialize();

async function initialize() {
  try {
    directoryHandle = await getDirectoryHandle();
    syncButton.hidden = !directoryHandle;
    await render();
    mainElement.scrollTop = Number(localStorage.getItem(SCROLL_POSITION_KEY));
    mainElement.addEventListener("scrollend", saveScrollPosition);
    window.addEventListener("pagehide", saveScrollPosition);
  } catch (error) {
    statusElement.textContent = error instanceof Error ? error.message : String(error);
  }
}

function saveScrollPosition() {
  localStorage.setItem(SCROLL_POSITION_KEY, String(mainElement.scrollTop));
}

async function render() {
  const version = ++renderVersion;
  try {
    const { files, meta, folderRevision, inputsByFile } = await getFilesAndSyncMeta();
    if (version !== renderVersion) return;
    if (displayedFolderRevision !== folderRevision) editingConfigId = null;
    displayedFolderRevision = folderRevision;
    let lastSync = "Never";
    if (meta?.lastSyncAt) {
      lastSync = formatDate(meta.lastSyncAt);
    }
    lastSyncElement.textContent = `Last sync: ${lastSync}`;
    displayedConfigIds = files.map((file) => file.filename);
    const storageKeyForFile = (filename: string) => `${folderRevision}:${filename}`;
    const acceptedStorageKeys = new Set(files.flatMap((file) =>
      file.accepted ? [storageKeyForFile(file.filename)] : []));
    cleanupCollapsedConfigs(acceptedStorageKeys);
    cleanupInputDrafts(acceptedStorageKeys);
    reorderButton.dataset.unavailable = String(files.length < 2 && !reorderMode);
    if (reorderMode) {
      configsElement.replaceChildren(...files.map((file, index) =>
        renderConfigOrderRow(file, index, files.length)));
    } else {
      configsElement.replaceChildren(...files.map((file) => {
        const config = getAcceptedConfig(file);
        const fileDetailsUrl = getFileDetailsUrl(file.filename, folderRevision);
        if (!config) return createInvalidFileCard(file.filename, fileDetailsUrl, showError);
        const storageKey = storageKeyForFile(file.filename);
        const values = inputsByFile.get(file.filename) ?? {};
        return createConfigCard(config, values, readInputDraft(storageKey, config, values), {
          storageKey,
          fileDetailsUrl,
          importError: file.latest.error,
          syncInProgress,
          editingConfigId,
          onCollapseChange: setInteractionState,
          onToggle: (checkbox) => updateConfig(config, checkbox, folderRevision),
          onEditInputs: () => {
            if (editingConfigId !== null) return;
            editingConfigId = config.id;
            render();
          },
          onCancelInputs: () => {
            clearInputDraft(storageKey);
            editingConfigId = null;
            render();
          },
          onSaveInputs: (controls, inputsMissing) => commitInputDraft(config, storageKey, controls, inputsMissing, folderRevision),
          onResetTime: () => resetTime(config, folderRevision),
          onToggleRule: (rule, checkbox) => updateRule(config, rule, checkbox, folderRevision),
          onSelectResponse: (rule, select) => updateResponse(config, rule, select, folderRevision),
          onViewResponse: (rule, responseId) => openResponseViewer(config, rule, responseId),
          onError: showError
        });
      }));
    }
    setInteractionState();
    if (!syncInProgress && meta?.errorCount && syncStatusElement.hidden) {
      setSyncStatus(syncMessage(meta.errorCount), "warning");
    }
    const configCount = meta?.configCount ?? 0;
    const ruleCount = meta?.ruleCount ?? 0;
    statusElement.textContent = `${configCount} config${configCount === 1 ? "" : "s"} / ${ruleCount} rule${ruleCount === 1 ? "" : "s"}`;
    if (!files.length) {
      statusElement.textContent = !directoryHandle
        ? "No configs yet. Open Settings to choose a folder."
        : meta ? "No JSON files found in the selected folder." : "Sync required. Click Sync to import configs.";
    }
  } catch (error) {
    statusElement.textContent = error instanceof Error ? error.message : String(error);
  }
}

async function syncFromFolder() {
  if (syncInProgress || !directoryHandle) return;
  syncInProgress = true;
  syncButton.textContent = "Syncing…";
  syncButton.disabled = true;
  setInteractionState();
  setSyncStatus("Syncing configs…", "progress");
  try {
    const meta = await syncConfigsFromDirectory(directoryHandle);
    await notifyRuntimeConfig();
    await render();
    setSyncStatus(syncMessage(meta.errorCount), meta.errorCount ? "warning" : "success");
  } catch (error) {
    setSyncStatus(`Sync failed.\n${error instanceof Error ? error.message : String(error)}`, "error");
  } finally {
    syncInProgress = false;
    syncButton.textContent = "Sync";
    syncButton.disabled = false;
    setInteractionState();
  }
}

function setInteractionState() {
  syncButton.disabled = syncInProgress || inputSaveInProgress || configToggleInProgress || configOrderUpdateInProgress || editingConfigId !== null;
  reorderButton.disabled = syncInProgress || inputSaveInProgress || configToggleInProgress || configOrderUpdateInProgress
    || editingConfigId !== null || reorderButton.dataset.unavailable === "true";
  if (reorderMode) {
    toggleAllButton.disabled = true;
    collapseAllButton.disabled = true;
  } else {
    const configs = [...configsElement.querySelectorAll<HTMLDetailsElement>("details.config")];
    const readyConfigs = configs.filter((element) => element.dataset.inputsMissing === "false");
    const anyEnabled = readyConfigs.some((element) => element.querySelector<HTMLInputElement>(".config-toggle")!.checked);
    toggleAllButton.textContent = anyEnabled ? "Disable all" : "Enable all";
    toggleAllButton.disabled = syncInProgress || inputSaveInProgress || configToggleInProgress
      || configOrderUpdateInProgress || editingConfigId !== null || readyConfigs.length === 0;
    collapseAllButton.textContent = configs.some((element) => element.open) ? "Collapse all" : "Expand all";
    collapseAllButton.disabled = syncInProgress || inputSaveInProgress || configToggleInProgress
      || configOrderUpdateInProgress || editingConfigId !== null || configs.length === 0;
  }
  configsElement.querySelectorAll<HTMLElement>(".config").forEach((configElement) => {
    const inputsMissing = configElement.dataset.inputsMissing === "true";
    const editor = configElement.querySelector(".input-editor");
    configElement.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select").forEach((control) => {
      control.disabled = syncInProgress || inputSaveInProgress || configToggleInProgress || configOrderUpdateInProgress
        || (inputsMissing && control.classList.contains("config-toggle"))
        || (editingConfigId !== null && !editor?.contains(control));
    });
    configElement.querySelectorAll("button").forEach((button) => {
      if (button.matches(".rule-view-button, .route-response-button, .open-file-button")) return;
      button.disabled = syncInProgress || inputSaveInProgress || configToggleInProgress || configOrderUpdateInProgress
        || button.dataset.unavailable === "true"
        || (editingConfigId !== null && !editor);
    });
  });
}

function getFileDetailsUrl(filename: string, folderRevision: number) {
  const selection = new URLSearchParams({ filename, folder: String(folderRevision) });
  return `${chrome.runtime.getURL("ui/file/index.html")}#${selection}`;
}

async function openResponseViewer(config: StoredConfig, rule: StoredRule, responseId = rule.selectedResponseId) {
  const selection = new URLSearchParams({ config: config.id, rule: rule.id });
  if (responseId) selection.set("response", responseId);
  try {
    await chrome.tabs.create({ url: `${chrome.runtime.getURL("ui/viewer/index.html")}#${selection}` });
  } catch (error) {
    showError(error);
  }
}

function renderConfigOrderRow(file: StoredFile, index: number, fileCount: number) {
  const row = document.createElement("div");
  row.className = "config config-order-row";
  const title = document.createElement("span");
  title.className = "config-order-title";
  title.textContent = file.filename;
  const actions = document.createElement("span");
  actions.className = "config-header-actions";
  actions.append(makeOrderAction("↑", `Move ${file.filename} up`, index === 0,
    () => moveConfig(file.filename, -1)));
  actions.append(makeOrderAction("↓", `Move ${file.filename} down`, index === fileCount - 1,
    () => moveConfig(file.filename, 1)));
  row.append(title);
  if (file.latest.error) {
    const warning = document.createElement("span");
    warning.className = "import-warning";
    warning.textContent = "Import error";
    row.append(warning);
  }
  row.append(actions);
  return row;
}

function toggleReorderMode() {
  if (syncInProgress || inputSaveInProgress || configToggleInProgress
    || configOrderUpdateInProgress || editingConfigId !== null) return;
  reorderMode = !reorderMode;
  reorderButton.textContent = reorderMode ? "Done" : "Reorder";
  reorderButton.setAttribute("aria-pressed", String(reorderMode));
  render();
}

function toggleCollapsedConfigs() {
  if (collapseAllButton.disabled) return;
  const configs = [...configsElement.querySelectorAll<HTMLDetailsElement>("details.config")];
  const expand = !configs.some((element) => element.open);
  for (const element of configs) {
    const key = `${COLLAPSED_CONFIG_PREFIX}${element.dataset.storageKey}`;
    element.open = expand;
    if (expand) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, "true");
    }
  }
  setInteractionState();
}

async function toggleConfigs() {
  if (toggleAllButton.disabled) return;
  configToggleInProgress = true;
  setInteractionState();
  try {
    await toggleAllConfigs(displayedFolderRevision);
    await notifyRuntimeConfig();
    await render();
  } catch (error) {
    showError(error);
  } finally {
    configToggleInProgress = false;
    setInteractionState();
  }
}

function makeOrderAction(text: string, label: string, unavailable: boolean, action: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "config-order-button";
  button.textContent = text;
  button.title = label;
  button.setAttribute("aria-label", label);
  button.dataset.unavailable = String(unavailable);
  button.disabled = unavailable;
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    action();
  });
  return button;
}

async function moveConfig(configId: string, offset: number) {
  if (!reorderMode || syncInProgress || inputSaveInProgress || configToggleInProgress
    || configOrderUpdateInProgress || editingConfigId !== null) return;
  const currentIndex = displayedConfigIds.indexOf(configId);
  const targetIndex = currentIndex + offset;
  if (currentIndex < 0 || targetIndex < 0 || targetIndex >= displayedConfigIds.length) return;

  const nextOrder = [...displayedConfigIds];
  [nextOrder[currentIndex], nextOrder[targetIndex]] = [nextOrder[targetIndex], nextOrder[currentIndex]];
  configOrderUpdateInProgress = true;
  setInteractionState();
  try {
    await setConfigDisplayOrder(nextOrder, displayedFolderRevision);
    await notifyRuntimeConfig();
    await render();
  } catch (error) {
    showError(error);
  } finally {
    configOrderUpdateInProgress = false;
    setInteractionState();
  }
}

function cleanupCollapsedConfigs(storageKeys: ReadonlySet<string>) {
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index);
    if (key && (key.startsWith("collapsed-config:") ||
      (key.startsWith(COLLAPSED_CONFIG_PREFIX) && !storageKeys.has(key.slice(COLLAPSED_CONFIG_PREFIX.length))))) {
      localStorage.removeItem(key);
    }
  }
}

async function resetTime(config: StoredConfig, folderRevision: number) {
  if (syncInProgress || inputSaveInProgress || configToggleInProgress || configOrderUpdateInProgress || editingConfigId !== null) return;
  inputSaveInProgress = true;
  setInteractionState();
  try {
    await resetConfigTime(config.id, config.importedAt, folderRevision);
    await notifyRuntimeConfig();
    await render();
  } catch (error) {
    showError(error);
  } finally {
    inputSaveInProgress = false;
    setInteractionState();
  }
}

async function commitInputDraft(
  config: StoredConfig, storageKey: string, controls: InputControls, wasIncomplete: boolean, folderRevision: number
) {
  if (inputSaveInProgress) return;
  inputSaveInProgress = true;
  setInteractionState();
  try {
    const inputs = config.inputs!;
    const values = collectInputValues(inputs, controls);
    if (inputsReady(inputs, values)) {
      for (const rule of config.rules) resolveRuntimeRule(rule, inputs, values);
    }
    await saveConfigInputs(config.id, config.importedAt, inputs, values, wasIncomplete, folderRevision);
    clearInputDraft(storageKey);
    await notifyRuntimeConfig();
    editingConfigId = null;
    await render();
  } catch (error) {
    showError(error);
  } finally {
    inputSaveInProgress = false;
    setInteractionState();
  }
}

async function updateResponse(config: StoredConfig, rule: StoredRule, select: HTMLSelectElement, folderRevision: number) {
  if (syncInProgress) return;
  const previous = rule.selectedResponseId || rule.responses![0].id;
  const selectedResponseId = select.value;
  select.disabled = true;
  try {
    await setRuleResponseId(config.id, rule.id, selectedResponseId, folderRevision);
    rule.selectedResponseId = selectedResponseId;
    await notifyRuntimeConfig();
  } catch (error) {
    select.value = previous;
    showError(error);
  } finally {
    select.disabled = syncInProgress;
  }
}

async function updateConfig(config: StoredConfig, checkbox: HTMLInputElement, folderRevision: number) {
  if (syncInProgress || configToggleInProgress) return;
  const previous = !checkbox.checked;
  configToggleInProgress = true;
  setInteractionState();
  try {
    await setConfigEnabled(config.id, checkbox.checked, folderRevision);
    await notifyRuntimeConfig();
  } catch (error) {
    checkbox.checked = previous;
    showError(error);
  } finally {
    configToggleInProgress = false;
    setInteractionState();
  }
}

async function updateRule(config: StoredConfig, rule: StoredRule, checkbox: HTMLInputElement, folderRevision: number) {
  if (syncInProgress) return;
  const previous = !checkbox.checked;
  checkbox.disabled = true;
  try {
    await setRuleEnabled(config.id, rule.id, checkbox.checked, folderRevision);
    await notifyRuntimeConfig();
  } catch (error) {
    checkbox.checked = previous;
    showError(error);
  } finally {
    checkbox.disabled = syncInProgress;
  }
}

function showError(error: unknown) {
  statusElement.textContent = `Could not save setting: ${error instanceof Error ? error.message : String(error)}`;
}

function setSyncStatus(message: string, kind: "progress" | "success" | "warning" | "error") {
  syncStatusElement.textContent = message;
  syncStatusElement.className = `sync-status ${kind}`;
  syncStatusElement.hidden = false;
}
