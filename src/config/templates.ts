import type { JsonValue, TemplateNamespace, TemplatePart, ValueTemplate } from "../types";

export type CaptureValues = Record<string, string | string[] | undefined>;

export const VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.]*$/;

export function parseTemplate(text: string, inputs: TemplateNamespace | undefined, location: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let literal = "";
  let index = 0;
  while (index < text.length) {
    if (text.startsWith("$$[[", index)) {
      literal += "$[[";
      index += 4;
      continue;
    }
    if (text.startsWith("$[[", index)) {
      const end = text.indexOf("]]", index + 3);
      if (end < 0) {
        throw new Error(`${location}: malformed template reference`);
      }
      const id = text.slice(index + 3, end);
      if (!VARIABLE_NAME_PATTERN.test(id) || !Object.hasOwn(inputs || {}, id)) {
        throw new Error(`${location}: unknown or invalid template reference "${id}"`);
      }
      if (literal) {
        parts.push({ literal });
      }
      literal = "";
      parts.push({ id });
      index = end + 2;
      continue;
    }
    literal += text[index];
    index += 1;
  }
  if (literal) {
    parts.push({ literal });
  }
  return parts;
}

export function validateTemplate(text: string, inputs: TemplateNamespace | undefined, location: string): void {
  parseTemplate(text, inputs, location);
}

export function resolveQuery(text: string, inputs: TemplateNamespace | undefined, values: Record<string, JsonValue>, location: string): string {
  let result = "";
  for (const part of parseTemplate(text, inputs, location)) {
    if ("id" in part) {
      result += String(values[part.id]).replace(/[\\*?+]/g, "\\$&");
    } else {
      result += part.literal;
    }
  }
  return result;
}
export function resolveValue(value: JsonValue, inputs: TemplateNamespace | undefined, values: Record<string, JsonValue>, location: string): JsonValue {
  if (typeof value === "string") {
    return resolveString(value, inputs, values, location, true);
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => resolveValue(item, inputs, values, `${location}[${index}]`));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, resolveValue(item, inputs, values, `${location}.${key}`)]));
  }
  return value;
}

export function resolveString(text: string, inputs: TemplateNamespace | undefined, values: Record<string, JsonValue>, location: string, exactTyped = false): JsonValue {
  const parts = parseTemplate(text, inputs, location);
  if (exactTyped && parts.length === 1 && "id" in parts[0]) {
    return values[parts[0].id];
  }

  let result = "";
  for (const part of parts) {
    if ("id" in part) {
      result += String(values[part.id]);
    } else {
      result += part.literal;
    }
  }
  return result;
}

export function resolveCapturedValues<T extends object>(value: T, templates: ValueTemplate[] | undefined, values: CaptureValues): T {
  if (!templates?.length) return value;
  const resolved = structuredClone(value);
  for (const template of templates) {
    let replacement: CaptureValues[string] = "";
    for (const part of template.parts) {
      if ("id" in part) {
        let captured = String(values[part.id]);
        if (template.query) captured = captured.replace(/[\\*?+]/g, "\\$&");
        replacement += captured;
      } else {
        replacement += part.literal;
      }
    }
    if (template.exactTyped && template.parts.length === 1 && "id" in template.parts[0]) {
      replacement = values[template.parts[0].id];
    }
    let target: object = resolved;
    // Runtime templates record paths through objects and arrays to the templated value.
    for (const key of template.path.slice(0, -1)) target = (target as Record<string | number, object>)[key];
    Object.defineProperty(target, template.path[template.path.length - 1], {
      value: replacement,
      enumerable: true,
      configurable: true,
      writable: true
    });
  }
  return resolved;
}
