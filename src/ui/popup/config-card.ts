import { inputReadiness } from "../../config/inputs";
import { isValidRelativeDatetimeInput } from "../../config/datetime";
import type { FileImportError, InputValues, StoredConfig, StoredRule } from "../../types";
import { createInputEditor, collectRawInputValues, type InputControls } from "./input-editor";
import { storeInputDraft, type RawInputValues } from "./input-drafts";
import { createOpenIcon } from "./open-icon";
import { createRuleRow } from "./rule-row";

export const COLLAPSED_CONFIG_PREFIX = "collapsed-file:";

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
  onResetTime: () => void;
  onToggleRule: (rule: StoredRule, checkbox: HTMLInputElement) => void;
  onSelectResponse: (rule: StoredRule, select: HTMLSelectElement) => void;
  onViewResponse: (rule: StoredRule, responseId?: string) => void;
  onError: (error: unknown) => void;
}

export function createConfigCard(
  config: StoredConfig,
  values: InputValues = {},
  draftValues: RawInputValues | null = null,
  options: ConfigCardOptions
) {
  const { storageKey, fileDetailsUrl, importError, syncInProgress, editingConfigId, onCollapseChange, onToggle,
    onEditInputs, onCancelInputs, onSaveInputs, onResetTime, onToggleRule, onSelectResponse, onViewResponse, onError } = options;
  const readiness = inputReadiness(config.inputs, values);
  const inputsMissing = readiness.missing > 0;
  const wrapper = document.createElement("details");
  wrapper.className = "config";
  wrapper.dataset.storageKey = storageKey;
  wrapper.dataset.inputsMissing = String(inputsMissing);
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
  checkbox.checked = config.enabled && !inputsMissing;
  checkbox.disabled = syncInProgress || inputsMissing;
  if (inputsMissing) {
    checkbox.title = "Fill in all inputs before enabling this config.";
  }
  checkbox.addEventListener("click", (event) => event.stopPropagation());
  checkbox.addEventListener("change", () => onToggle(checkbox));
  summary.append(checkbox, createConfigTitle(config.name || config.sourceFile));
  const actions = document.createElement("span");
  actions.className = "config-header-actions";
  let editorControls: InputControls;
  if (editingConfigId === config.id) {
    const draftIndicator = document.createElement("span");
    draftIndicator.className = "input-draft-indicator";
    draftIndicator.textContent = "Unsaved";
    draftIndicator.hidden = draftValues === null;
    actions.append(draftIndicator);
    actions.append(makeEditorAction("Save", () => onSaveInputs(editorControls, inputsMissing), syncInProgress));
    actions.append(makeEditorAction("Cancel", onCancelInputs, syncInProgress));
  } else if (config.inputs && Object.keys(config.inputs).length) {
    const editButton = document.createElement("button");
    editButton.type = "button";
    if (draftValues) {
      editButton.className = "inputs-button unsaved";
      editButton.textContent = "Inputs · Unsaved";
    } else {
      editButton.className = `inputs-button ${readiness.missing ? "missing" : ""}`;
      editButton.textContent = readiness.missing ? `Inputs · ${readiness.missing} missing` : `Inputs ${readiness.ready}/${readiness.total}`;
    }
    editButton.disabled = syncInProgress || editingConfigId !== null;
    editButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onEditInputs();
    });
    const hasRelativeTime = Object.entries(config.inputs).some(([id, descriptor]) =>
      descriptor.type === "relative-datetime" && isValidRelativeDatetimeInput(values[id]));
    if (hasRelativeTime) {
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
  actions.append(createOpenFileButton(config.sourceFile, fileDetailsUrl, onError));
  summary.append(actions);
  if (importError) summary.append(createImportWarning("Update failed. The previous version is used when enabled."));
  wrapper.append(summary);
  if (editingConfigId === config.id) {
    const inputs = config.inputs!;
    const draftIndicator = summary.querySelector<HTMLElement>(".input-draft-indicator")!;
    const editor = createInputEditor(inputs, values, draftValues, (controls) => {
      try {
        const hasDraft = storeInputDraft(storageKey, inputs, values, collectRawInputValues(inputs, controls));
        draftIndicator.hidden = !hasDraft;
        draftIndicator.textContent = "Unsaved";
        draftIndicator.classList.remove("error");
      } catch (error) {
        draftIndicator.hidden = false;
        draftIndicator.textContent = "Draft not saved";
        draftIndicator.classList.add("error");
        onError(error);
      }
    }, onError);
    editorControls = editor.controls;
    wrapper.append(editor.element);
    return wrapper;
  }
  const rules = document.createElement("div");
  rules.className = "rules";
  for (const rule of config.rules) {
    rules.append(createRuleRow(rule, {
      syncInProgress,
      formatVersion: config.formatVersion,
      onToggle: (checkbox) => onToggleRule(rule, checkbox),
      onSelectResponse: (select) => onSelectResponse(rule, select),
      onViewResponse: (responseId) => onViewResponse(rule, responseId)
    }));
  }
  wrapper.append(rules);
  return wrapper;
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
