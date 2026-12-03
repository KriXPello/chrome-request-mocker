import { datetimeInputAsRaw, isValidRelativeDatetimeInput } from "../../config/datetime";
import type { Config, InputDescriptor, InputDescriptors, InputValue, InputValues } from "../../types";

const INPUT_DRAFT_PREFIX = "file-input-draft:";
export type RawInputValues = Record<string, string>;

export function readInputDraft(storageKey: string, config: Config, savedValues: InputValues): RawInputValues | null {
  const key = inputDraftKey(storageKey);
  let record: unknown;
  try {
    const json = localStorage.getItem(key);
    record = json === null ? null : JSON.parse(json);
  } catch {
    localStorage.removeItem(key);
    return null;
  }
  if (!record || typeof record !== "object" || !("fields" in record) || !Array.isArray(record.fields)) {
    localStorage.removeItem(key);
    return null;
  }

  const rows = new Map<string, { type: string; raw: string }>();
  const fields: unknown[] = record.fields;
  for (const row of fields) {
    if (row && typeof row === "object" && "id" in row && "type" in row && "raw" in row
      && typeof row.id === "string" && typeof row.type === "string" && typeof row.raw === "string") {
      rows.set(row.id, { type: row.type, raw: row.raw });
    }
  }

  const values: RawInputValues = Object.create(null);
  const inputs = config.inputs || {};
  let hasCompatibleField = false;
  for (const [id, descriptor] of Object.entries(inputs)) {
    const row = rows.get(id);
    if (row?.type === descriptor.type) {
      values[id] = row.raw;
      hasCompatibleField = true;
    } else {
      values[id] = storedInputAsRaw(descriptor, savedValues[id]);
    }
  }
  if (!hasCompatibleField || !inputDraftDiffers(inputs, savedValues, values)) {
    localStorage.removeItem(key);
    return null;
  }
  return values;
}

export function storeInputDraft(
  storageKey: string,
  inputs: InputDescriptors,
  savedValues: InputValues,
  rawValues: RawInputValues
) {
  if (!inputDraftDiffers(inputs, savedValues, rawValues)) {
    clearInputDraft(storageKey);
    return false;
  }
  const fields = Object.entries(inputs).map(([id, descriptor]) => ({
    id,
    type: descriptor.type,
    raw: rawValues[id]
  }));
  localStorage.setItem(inputDraftKey(storageKey), JSON.stringify({ fields }));
  return true;
}

function inputDraftDiffers(inputs: InputDescriptors, savedValues: InputValues, rawValues: RawInputValues) {
  return Object.entries(inputs).some(([id, descriptor]) =>
    rawValues[id] !== storedInputAsRaw(descriptor, savedValues[id]));
}

export function storedInputAsRaw(descriptor: InputDescriptor, value: InputValue | undefined) {
  if (descriptor.type === "datetime") return datetimeInputAsRaw(value);
  if (descriptor.type === "relative-datetime") {
    if (isValidRelativeDatetimeInput(value)) return String(value.offsetSeconds);
    return "0";
  }
  if (descriptor.type === "boolean") {
    return typeof value === "boolean" ? String(value) : "";
  }
  if (descriptor.type === "number") {
    return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
  }
  return typeof value === "string" ? value : "";
}

export function clearInputDraft(storageKey: string) {
  localStorage.removeItem(inputDraftKey(storageKey));
}

export function cleanupInputDrafts(storageKeys: ReadonlySet<string>) {
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index);
    if (key && (key.startsWith("config-input-draft:") ||
      (key.startsWith(INPUT_DRAFT_PREFIX) && !storageKeys.has(key.slice(INPUT_DRAFT_PREFIX.length))))) {
      localStorage.removeItem(key);
    }
  }
}

function inputDraftKey(storageKey: string) {
  return `${INPUT_DRAFT_PREFIX}${storageKey}`;
}
