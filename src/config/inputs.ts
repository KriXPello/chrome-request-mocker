import { isValidDatetimeInput, isValidRelativeDatetimeInput, relativeDatetimeValue } from "./datetime";
import type { InputDescriptors, InputType, InputValue, InputValues, ReadyInputValues } from "../types";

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
