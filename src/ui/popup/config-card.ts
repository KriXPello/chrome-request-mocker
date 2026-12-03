import { inputReadiness } from "../../config/inputs";
import { isValidRelativeDatetimeInput } from "../../config/datetime";
import { isScriptFilename } from "../../config/file-schema";
import type { StoredScriptRule } from "../../config/script-schema";
import type { FileImportError, ImportedScript, InputValues, StoredConfig, StoredFile } from "../../types";
import { getAcceptedConfig } from "../../storage/db";
import { createInputEditor, collectRawInputValues, type InputControls } from "./input-editor";
import { storeInputDraft, type RawInputValues } from "./input-drafts";
import { createOpenIcon } from "./open-icon";

export const COLLAPSED_CONFIG_PREFIX = "collapsed-file:";

interface ScriptCardConfig extends Pick<Partial<ImportedScript>, "name" | "version" | "inputs" | "state"> {
  kind: "script";
  id: string;
  rules: StoredScriptRule[];
  enabled: boolean;
  pending: boolean;
  launchError?: string;
}

export type CardConfig = (StoredConfig & { kind: "json" }) | ScriptCardConfig;

export function getCardConfig(file: StoredFile): CardConfig | null {
  const json = getAcceptedConfig(file);
  if (json) return { ...json, kind: "json" };
  if (!isScriptFilename(file.filename) || (!file.accepted && file.latest.source === null)) return null;
  const config = file.accepted?.kind === "script" ? file.accepted.config : undefined;
  return {
    ...config,
    kind: "script", id: file.filename,
    enabled: file.enabled, pending: file.latest.validation === "pending",
    launchError: file.scriptLaunchError,
    rules: file.enabled ? (config?.rules ?? []).map((rule) => {
      const settings = file.ruleSettings.get(rule.id);
      const selected = settings?.selectedVariantId;
      const selectedVariantId = "variants" in rule && rule.variants.some((variant) => variant.id === selected)
        ? selected : undefined;
      return { ...rule, enabled: settings?.enabled ?? true, selectedVariantId };
    }) : []
  };
}

interface ConfigCardOptions {
  storageKey: string;
  fileDetailsUrl: string;
  importError: FileImportError | null;
  syncInProgress: boolean;
  editingConfigId: string | null;
  onCollapseChange: () => void;
  onToggle: (checkbox: HTMLInputElement) => void;
  onEditInputs: () => void;
  onCancelInputs: () => void;
  onSaveInputs: (controls: InputControls, inputsMissing: boolean) => void;
  onResetTime?: () => void;
  renderRules: () => HTMLElement[];
  onError: (error: unknown) => void;
}

export function createConfigCard(
  config: CardConfig,
  values: InputValues = {},
  draftValues: RawInputValues | null = null,
  options: ConfigCardOptions
) {
  const { storageKey, fileDetailsUrl, importError, syncInProgress, editingConfigId, onCollapseChange, onToggle,
    onEditInputs, onCancelInputs, onSaveInputs, onResetTime, renderRules, onError } = options;
  const script = config.kind === "script" ? config : null;
  const { inputs } = config;
  const readiness = inputReadiness(inputs, values);
  const hasInputs = readiness.total > 0;
  const missing = script
    ? inputReadiness(Object.fromEntries(Object.entries(script.inputs ?? {}).filter(([, input]) => input.required)), values).missing
    : readiness.missing;
  const toggleBlocked = !script && missing > 0;
  const wrapper = document.createElement("details");
  wrapper.className = "config";
  wrapper.dataset.storageKey = storageKey;
  wrapper.dataset.toggleBlocked = String(toggleBlocked);
  const collapsedKey = `${COLLAPSED_CONFIG_PREFIX}${storageKey}`;
  wrapper.open = localStorage.getItem(collapsedKey) !== "true";
  const summary = document.createElement("summary");
  summary.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("button, input, select")) return;
    event.preventDefault();
    wrapper.open = !wrapper.open;
    if (wrapper.open) {
      localStorage.removeItem(collapsedKey);
    } else {
      localStorage.setItem(collapsedKey, "true");
    }
    onCollapseChange();
  });
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.className = "config-toggle";
  checkbox.checked = config.enabled && !toggleBlocked;
  checkbox.disabled = syncInProgress || toggleBlocked;
  if (toggleBlocked) {
    checkbox.title = "Fill in all inputs before enabling this config.";
  }
  checkbox.addEventListener("click", (event) => event.stopPropagation());
  checkbox.addEventListener("change", () => onToggle(checkbox));
  summary.append(checkbox, createConfigTitle(config.name || config.id));
  const actions = document.createElement("span");
  actions.className = "config-header-actions";
  let editorElement: HTMLElement | undefined;
  if (inputs && hasInputs && editingConfigId === config.id) {
    const indicator = document.createElement("span");
    indicator.className = "input-draft-indicator";
    indicator.textContent = "Unsaved";
    indicator.hidden = draftValues === null;
    const editor = createInputEditor(inputs, values, draftValues, (controls) => {
      try {
        indicator.hidden = !storeInputDraft(storageKey, inputs, values, collectRawInputValues(inputs, controls));
        indicator.textContent = "Unsaved";
        indicator.classList.remove("error");
      } catch (error) {
        indicator.hidden = false;
        indicator.textContent = "Draft not saved";
        indicator.classList.add("error");
        onError(error);
      }
    }, onError);
    editorElement = editor.element;
    actions.append(
      indicator,
      makeEditorAction("Save", () => onSaveInputs(editor.controls, toggleBlocked), syncInProgress),
      makeEditorAction("Cancel", onCancelInputs, syncInProgress)
    );
  } else if (inputs && hasInputs) {
    const editButton = document.createElement("button");
    editButton.type = "button";
    if (draftValues) {
      editButton.className = "inputs-button unsaved";
      editButton.textContent = "Inputs · Unsaved";
    } else {
      editButton.className = `inputs-button ${missing ? "missing" : ""}`;
      editButton.textContent = missing ? `Inputs · ${missing} missing` : `Inputs ${readiness.ready}/${readiness.total}`;
    }
    editButton.disabled = syncInProgress || editingConfigId !== null;
    editButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onEditInputs();
    });
    if (onResetTime && Object.entries(inputs).some(([id, descriptor]) =>
      descriptor.type === "relative-datetime" && isValidRelativeDatetimeInput(values[id]))) {
      const resetButton = document.createElement("button");
      resetButton.type = "button";
      resetButton.className = "reset-time-button";
      resetButton.title = "Refresh relative time";
      resetButton.setAttribute("aria-label", "Refresh relative time");
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("fill", "none");
      icon.setAttribute("stroke", "currentColor");
      icon.setAttribute("stroke-width", "1.7");
      icon.setAttribute("stroke-linecap", "round");
      icon.setAttribute("stroke-linejoin", "round");
      icon.setAttribute("aria-hidden", "true");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "M3 10a9 9 0 1 1 1.4 7M3 5v5h5M12 7v5l3 2");
      icon.append(path);
      resetButton.append(icon);
      resetButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        onResetTime();
      });
      actions.append(resetButton);
    }
    actions.append(editButton);
  }
  actions.append(createOpenFileButton(config.id, fileDetailsUrl, onError));
  summary.append(actions);
  if (importError) {
    summary.append(createImportWarning(script && !script.version
      ? "Script could not be loaded. Open the file for details."
      : "Update failed. The previous version is kept."));
  }
  if (script?.launchError) summary.append(createImportWarning(`Could not start script: ${script.launchError}`));
  wrapper.append(summary);
  if (script) {
    const status = document.createElement("p");
    status.className = "script-status";
    status.textContent = getScriptStatus(script);
    wrapper.append(status);
  }
  if (editorElement) {
    wrapper.append(editorElement);
    return wrapper;
  }
  const rules = document.createElement("div");
  rules.className = "rules";
  rules.append(...renderRules());
  wrapper.append(rules);
  return wrapper;
}

function getScriptStatus(script: ScriptCardConfig) {
  if (!script.enabled) return script.pending ? "Enable to validate this script and load its inputs." : "Script disabled.";
  return script.state === "waiting" ? "Waiting for required inputs." : "Script prepared. HTTP mocking is not connected yet.";
}

export function createInvalidFileCard(filename: string, fileDetailsUrl: string, onError: (error: unknown) => void) {
  const card = document.createElement("article");
  card.className = "config config-invalid-file";
  card.append(
    createConfigTitle(filename),
    createOpenFileButton(filename, fileDetailsUrl, onError),
    createImportWarning("Import failed. No previous version is available.")
  );
  return card;
}

function createConfigTitle(text: string) {
  const title = document.createElement("span");
  title.className = "config-title";
  title.textContent = text;
  title.title = text;
  return title;
}

function createOpenFileButton(filename: string, fileDetailsUrl: string, onError: (error: unknown) => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "open-file-button";
  button.title = `Open file: ${filename}`;
  button.setAttribute("aria-label", button.title);
  button.append(createOpenIcon());
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    chrome.tabs.create({ url: fileDetailsUrl }).catch(onError);
  });
  return button;
}

function createImportWarning(text: string) {
  const warning = document.createElement("span");
  warning.className = "import-warning";
  warning.textContent = text;
  return warning;
}

function makeEditorAction(text: string, action: () => void, syncInProgress: boolean) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.disabled = syncInProgress;
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    action();
  });
  return button;
}
