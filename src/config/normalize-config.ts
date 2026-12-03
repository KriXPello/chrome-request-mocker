import { configSchema } from "./config-schema";
import { getPatternParams } from "./url-pattern";
import { validateTemplate } from "./templates";
import { parseSchema } from "./schema";
import type { Conditions, Config, JsonValue, TemplateNamespace } from "../types";

export function normalizeConfig(value: unknown, filename: string): Config {
  const config = parseSchema(configSchema, value, filename);
  const ids = new Set<string>();
  config.rules.forEach((rule, index) => {
    const prefix = `${filename}: rules[${index}]`;
    if (ids.has(rule.id)) fail(prefix, `id "${rule.id}" is duplicated`);
    ids.add(rule.id);
    const captures = getPatternParams(rule.pattern, config.inputs, `${prefix}.pattern`);
    const namespace: TemplateNamespace = {
      ...config.inputs,
      ...Object.fromEntries(captures.map((id) => [id, true]))
    };
    for (const [parameter, id] of Object.entries(rule.queryMap ?? {})) {
      if (Object.hasOwn(namespace, id)) fail(`${prefix}.queryMap.${parameter}`, `variable "${id}" conflicts with another variable`);
      Object.defineProperty(namespace, id, { value: true, enumerable: true });
    }
    validateConditionTemplates(rule.query, namespace, `${prefix}.query`);
    const responseIds = new Set<string>();
    rule.responses?.forEach((response, responseIndex) => {
      const location = `${prefix}.responses[${responseIndex}].id`;
      if (responseIds.has(response.id)) fail(location, `id "${response.id}" is duplicated`);
      responseIds.add(response.id);
    });
    const responses = rule.responses ?? [rule.response];
    responses.forEach((response, responseIndex) => {
      const location = rule.responses ? `${prefix}.responses[${responseIndex}]` : `${prefix}.response`;
      validateBodyTemplates(response.body, namespace, `${location}.body`);
      for (const [header, text] of Object.entries(response.headers)) {
        validateTemplate(text, namespace, `${location}.headers.${header}`);
      }
    });
    rule.routes?.forEach((route, routeIndex, routes) => {
      const location = `${prefix}.routes[${routeIndex}]`;
      if (!responseIds.has(route.responseId)) fail(`${location}.responseId`, "must reference a response");
      for (const alternative of route.params ?? []) for (const name of Object.keys(alternative)) {
        if (!captures.includes(name)) fail(`${location}.params`, `key "${name}" must name a pattern capture`);
      }
      if (!route.query && !route.params && routeIndex !== routes.length - 1) {
        fail(location, "a fallback without query or params must be last");
      }
      validateConditionTemplates(route.query, namespace, `${location}.query`);
      validateConditionTemplates(route.params, namespace, `${location}.params`);
    });
  });
  return { ...config, id: filename };
}

function validateBodyTemplates(value: JsonValue, inputs: TemplateNamespace, location: string): void {
  if (typeof value === "string") { validateTemplate(value, inputs, location); return; }
  if (Array.isArray(value)) { value.forEach((item, index) => validateBodyTemplates(item, inputs, `${location}[${index}]`)); return; }
  if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) validateBodyTemplates(item, inputs, `${location}.${key}`);
}

function validateConditionTemplates(conditions: Conditions | undefined, inputs: TemplateNamespace, location: string): void {
  for (const [index, alternative] of (conditions ?? []).entries()) for (const [name, patterns] of Object.entries(alternative)) {
    patterns.forEach((pattern, patternIndex) => validateTemplate(pattern, inputs, `${location}[${index}].${name}[${patternIndex}]`));
  }
}

function fail(location: string, message: string): never {
  throw new Error(`${location}: ${message}`);
}
