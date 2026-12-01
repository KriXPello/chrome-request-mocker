import { DATETIME_FORMATS, isValidDatetimeInput, isValidRelativeDatetimeInput, relativeDatetimeValue } from "./datetime";
import { VARIABLE_NAME_PATTERN } from "./templates";
import type { DatetimeFormat, InputDescriptors, InputType, InputValue, InputValues, ReadyInputValues } from "../types";
import { isRecord } from "./validation";

const INPUT_TYPES = new Set(["string", "number", "boolean", "datetime", "relative-datetime"]);

export function normalizeInputs(value: unknown, prefix: string): InputDescriptors | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error(`${prefix}: inputs must be an object`);
  }

  const result: InputDescriptors = Object.create(null);
  for (const [id, descriptor] of Object.entries(value)) {
    if (!VARIABLE_NAME_PATTERN.test(id)) {
      throw new Error(`${prefix}: invalid input id "${id}"`);
    }
    if (!isRecord(descriptor)) {
      throw new Error(`${prefix}: inputs.${id} must be an object`);
    }
    for (const key of Object.keys(descriptor)) {
      if (!["name", "description", "type", "masked", "format", "default"].includes(key)) {
        throw new Error(`${prefix}: unknown field inputs.${id}.${key}`);
      }
    }
    if ("name" in descriptor && (typeof descriptor.name !== "string" || !descriptor.name.trim())) {
      throw new Error(`${prefix}: inputs.${id}.name must be non-empty`);
    }
    if ("description" in descriptor && typeof descriptor.description !== "string") {
      throw new Error(`${prefix}: inputs.${id}.description must be a string`);
    }
    const type = descriptor.type ?? "string";
    if (typeof type !== "string" || !INPUT_TYPES.has(type)) {
      throw new Error(`${prefix}: invalid type for inputs.${id}`);
    }
    const masked = descriptor.masked ?? false;
    if (typeof masked !== "boolean" || ("masked" in descriptor && type !== "string")) {
      throw new Error(`${prefix}: masked is only valid for string inputs`);
    }
    result[id] = { name: typeof descriptor.name === "string" ? descriptor.name : id, type: type as InputType, masked };
    if (type === "datetime" || type === "relative-datetime") {
      let format: unknown = "iso";
      if ("format" in descriptor) format = descriptor.format;
      if (typeof format !== "string" || !DATETIME_FORMATS.has(format)) {
        throw new Error(`${prefix}: invalid format for inputs.${id}`);
      }
      result[id].format = format as DatetimeFormat;
    } else if ("format" in descriptor) {
      throw new Error(`${prefix}: format is only valid for datetime and relative-datetime inputs`);
    }
    if (typeof descriptor.description === "string") result[id].description = descriptor.description;
    if ("default" in descriptor) {
      try {
        resolveInputDefault({ ...result[id], default: descriptor.default }, Date.now());
      } catch (error) {
        throw new Error(`${prefix}: inputs.${id}.default: ${error instanceof Error ? error.message : String(error)}`);
      }
      // Validation above establishes the primitive default for this input type.
      result[id].default = descriptor.default as string | number | boolean;
    }
  }
  return result;
}

export function resolveInputDefault(descriptor: { type: InputType; default?: unknown }, now: number): InputValue | undefined {
  if (!Object.hasOwn(descriptor, "default")) return undefined;
  let value = descriptor.default;
  if (descriptor.type === "relative-datetime") {
    // Keep the original arithmetic and validation order for malformed defaults.
    const offset = descriptor.default as number;
    value = { offsetSeconds: offset, value: relativeDatetimeValue(offset, now) };
  }
  if (!isValidInputValue(descriptor.type, value)) {
    throw new Error(`must be a valid ${descriptor.type} value`);
  }
  return value;
}

export function inputsReady(inputs: InputDescriptors | undefined, values: InputValues): values is ReadyInputValues {
  const readiness = inputReadiness(inputs, values);
  return readiness.ready === readiness.total;
}

export function inputReadiness(inputs: InputDescriptors | undefined, values: InputValues): { ready: number; total: number; missing: number } {
  const entries = Object.entries(inputs || {});
  let ready = 0;
  for (const [id, descriptor] of entries) {
    const value = values?.[id];
    if (isValidInputValue(descriptor.type, value)) ready += 1;
  }
  return { ready, total: entries.length, missing: entries.length - ready };
}

export function isValidInputValue(type: InputType, value: unknown): value is InputValue {
  switch (type) {
    case "boolean": return typeof value === "boolean";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "string": return typeof value === "string" && value.length > 0;
    case "datetime": return isValidDatetimeInput(value);
    case "relative-datetime": return isValidRelativeDatetimeInput(value);
    default: return false;
  }
}
