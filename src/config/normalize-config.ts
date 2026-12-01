import { normalizeInputs } from "./inputs";
import { getPatternParams } from "./url-pattern";
import { validateTemplate, VARIABLE_NAME_PATTERN } from "./templates";
import { isRecord } from "./validation";
import type { Conditions, Config, Delay, JsonValue, MockResponse, ResponseVariant, Route, Rule, TemplateNamespace } from "../types";

function normalizeQueryMap(value: unknown, namespace: TemplateNamespace, prefix: string): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    throw new Error(`${prefix}: queryMap must be an object`);
  }
  const result: Record<string, string> = Object.create(null);
  const names = new Set();
  for (const [parameter, id] of Object.entries(value)) {
    if (!parameter.trim()) throw new Error(`${prefix}: queryMap parameter names must be non-empty`);
    if (typeof id !== "string" || !VARIABLE_NAME_PATTERN.test(id)) {
      throw new Error(`${prefix}: invalid queryMap variable name for "${parameter}"`);
    }
    if (Object.hasOwn(namespace, id) || names.has(id)) {
      throw new Error(`${prefix}: queryMap variable "${id}" conflicts with another variable`);
    }
    names.add(id);
    result[parameter] = id;
  }
  return result;
}

export function normalizeConfig(value: unknown, filename: string): Config {
  if (!isRecord(value)) fail(filename, "top level must be an object");
  if (typeof value.id !== "string" || !value.id.trim()) fail(filename, "id must be a non-empty string");
  if ("name" in value && typeof value.name !== "string") fail(filename, "name must be a string");
  if (!Array.isArray(value.rules)) fail(filename, '"rules" must be an array');
  const inputs = normalizeInputs(value.inputs, filename);
  const ids = new Set();
  const rules: Rule[] = value.rules.map((rule: unknown, index: number): Rule => {
    const prefix = `${filename}: rules[${index}]`;
    if (!isRecord(rule)) fail(prefix, "must be an object");
    if (typeof rule.id !== "string" || !rule.id.trim()) fail(prefix, "id must be a non-empty string");
    if (ids.has(rule.id)) fail(prefix, `id "${rule.id}" is duplicated`);
    ids.add(rule.id);
    if ("name" in rule && typeof rule.name !== "string") fail(prefix, "name must be a string");
    if (typeof rule.pattern !== "string" || !rule.pattern) fail(prefix, "pattern must be a non-empty string");
    const captures = getPatternParams(rule.pattern, inputs, `${prefix}.pattern`);
    const templateInputs: TemplateNamespace = { ...(inputs || {}), ...Object.fromEntries(captures.map((id) => [id, true])) };
    const queryMap = normalizeQueryMap(rule.queryMap, templateInputs, prefix);
    for (const id of Object.values(queryMap || {})) {
      Object.defineProperty(templateInputs, id, { value: true, enumerable: true });
    }
    if (("response" in rule) === ("responses" in rule)) fail(prefix, "exactly one of response or responses is required");
    let response: MockResponse | ResponseVariant[];
    if ("responses" in rule) {
      if (!Array.isArray(rule.responses) || rule.responses.length === 0) fail(prefix, "responses must be a non-empty array");
      const responseIds = new Set();
      response = rule.responses.map((item: unknown, responseIndex: number) => {
        const responsePrefix = `${prefix}: responses[${responseIndex}]`;
        if (!isPlainObject(item)) fail(responsePrefix, "must be an object");
        if (typeof item.id !== "string" || !item.id.trim()) fail(responsePrefix, "id must be a non-empty string");
        if (responseIds.has(item.id)) fail(responsePrefix, `id "${item.id}" is duplicated`);
        responseIds.add(item.id);
        if (!("body" in item)) fail(responsePrefix, "body is required");
        return normalizeResponse(item, responsePrefix, true, item.id);
      });
    } else {
      if (!isPlainObject(rule.response)) fail(prefix, "response must be an object");
      if (!("body" in rule.response)) fail(prefix, "response.body is required");
      response = normalizeResponse(rule.response, prefix);
    }
    const query = normalizeConditions(rule.query, prefix);
    validateQueryTemplates(query, templateInputs, `${prefix}.query`);
    const routes = normalizeRoutes(rule.routes, response, query, prefix, captures);
    routes?.forEach((route, index) => {
      validateQueryTemplates(route.query, templateInputs, `${prefix}.routes[${index}].query`);
      validateQueryTemplates(route.params, templateInputs, `${prefix}.routes[${index}].params`);
    });
    for (const [responseIndex, item] of (Array.isArray(response) ? response : [response]).entries()) {
      validateBodyTemplates(item.body, templateInputs, `${prefix}.response${Array.isArray(response) ? `s[${responseIndex}]` : ""}.body`);
      for (const [header, text] of Object.entries(item.headers)) validateTemplate(text, templateInputs, `${prefix}.headers.${header}`);
    }
    let delay: Delay = 0;
    if ("delay" in rule) delay = normalizeDelay(rule.delay, `${prefix}.delay`);
    let methods: string[] | undefined;
    if ("methods" in rule) {
      if (!Array.isArray(rule.methods) || rule.methods.length === 0) fail(prefix, "methods must be a non-empty array");
      methods = [];
      for (const method of rule.methods) {
        if (typeof method !== "string" || !method || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(method)) fail(prefix, "methods must contain valid HTTP method tokens");
        const normalized = method.toUpperCase();
        if (!methods.includes(normalized)) methods.push(normalized);
      }
    }
    return { id: rule.id, ...(typeof rule.name === "string" ? { name: rule.name } : {}), pattern: rule.pattern,
      ...(methods ? { methods } : {}), delay, ...(query ? { query } : {}), ...(queryMap ? { queryMap } : {}),
      ...(routes ? { routes } : {}), ...(Array.isArray(response) ? { responses: response } : { response }) };
  });
  return { id: value.id, ...(typeof value.name === "string" ? { name: value.name } : {}), ...(inputs ? { inputs } : {}), rules };
}

function validateBodyTemplates(value: JsonValue, inputs: TemplateNamespace, location: string): void {
  if (typeof value === "string") { validateTemplate(value, inputs, location); return; }
  if (Array.isArray(value)) { value.forEach((item, index) => validateBodyTemplates(item, inputs, `${location}[${index}]`)); return; }
  if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) validateBodyTemplates(item, inputs, `${location}.${key}`);
}

function validateQueryTemplates(query: Conditions | null | undefined, inputs: TemplateNamespace, location: string): void {
  for (const [index, alternative] of (query || []).entries()) for (const [name, patterns] of Object.entries(alternative)) {
    patterns.forEach((pattern, patternIndex) => validateTemplate(pattern, inputs, `${location}[${index}].${name}[${patternIndex}]`));
  }
}

function fail(filename: string, message: string): never { throw new Error(`${filename}: ${message}`); }

function normalizeDelay(value: unknown, prefix: string): Delay {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) fail(prefix, "must be a finite number >= 0");
    return value;
  }
  if (!isPlainObject(value)) fail(prefix, "must be a number or an object with min and max");
  const { min, max } = value;
  if (typeof min !== "number" || !Number.isFinite(min) || min < 0) fail(prefix, "min must be a finite number >= 0");
  if (typeof max !== "number" || !Number.isFinite(max) || max < 0) fail(prefix, "max must be a finite number >= 0");
  if (min > max) fail(prefix, "min must be <= max");
  return { min, max };
}

function normalizeResponse(value: Record<string, unknown>, prefix: string, allowName: true, responseId: string): ResponseVariant;
function normalizeResponse(value: Record<string, unknown>, prefix: string): MockResponse;
function normalizeResponse(value: Record<string, unknown>, prefix: string, allowName = false, responseId: string | null = null): MockResponse {
  let delay: Delay | undefined;
  if ("delay" in value) delay = normalizeDelay(value.delay, `${prefix}.response.delay`);
  const status = "status" in value ? value.status : 200;
  if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 599) fail(prefix, "response.status must be an integer from 200 through 599");
  const statusText = "statusText" in value ? value.statusText : "";
  if (typeof statusText !== "string" || !isValidHttpText(statusText)) fail(prefix, "response.statusText must be a valid HTTP status text");
  if ("headers" in value && !isPlainObject(value.headers)) fail(prefix, "response.headers must be an object");
  const headers: Record<string, string> = Object.create(null);
  headers["Content-Type"] = "application/json";
  for (const [name, headerValue] of Object.entries(value.headers || {})) {
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) fail(prefix, `invalid response header name "${name}"`);
    if (typeof headerValue !== "string" || !isValidHttpText(headerValue)) fail(prefix, `invalid response header value for "${name}"`);
    const previous = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase());
    if (previous) delete headers[previous];
    headers[name] = headerValue;
  }
  if ([204, 205, 304].includes(status) && value.body !== null) fail(prefix, `response.body must be null for status ${status}`);
  if (allowName && "name" in value && (typeof value.name !== "string" || !value.name.trim())) {
    fail(prefix, "name must be a non-empty string");
  }
  return { ...(responseId ? { id: responseId } : {}), body: value.body as JsonValue, headers, status, statusText,
    ...(delay !== undefined ? { delay } : {}),
    ...(allowName && typeof value.name === "string" ? { name: value.name } : {}) };
}

function normalizeConditions(value: unknown, prefix: string, field = "query"): Conditions | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length === 0) fail(prefix, `${field} must be a non-empty array`);
  return value.map((alternative: unknown, index: number) => {
    const queryPrefix = `${prefix}: ${field}[${index}]`;
    if (!isPlainObject(alternative) || Object.keys(alternative).length === 0) fail(queryPrefix, "must be a non-empty object");
    const result: Record<string, string[]> = {};
    for (const [name, configured] of Object.entries(alternative)) {
      if (!name.trim()) fail(queryPrefix, "parameter names must be non-empty strings");
      const values: unknown[] = Array.isArray(configured) ? configured : [configured];
      if (values.length === 0 || !values.every((item): item is string => typeof item === "string")) fail(queryPrefix, `${field} parameter "${name}" must be a string or non-empty string array`);
      for (const item of values) validateGlob(item, queryPrefix);
      Object.defineProperty(result, name, {
        value: values,
        enumerable: true,
        configurable: true,
        writable: true
      });
    }
    return result;
  });
}

function validateGlob(value: string, prefix: string): void {
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === "\\") {
      const next = value[index + 1];
      if (!next || !"*?+\\".includes(next)) fail(prefix, "query wildcard contains an invalid escape");
      index += 1;
    }
  }
}

function normalizeRoutes(value: unknown, responses: MockResponse | ResponseVariant[], query: Conditions | null, prefix: string, captures: string[]): Route[] | null {
  if (value === undefined) return null;
  if (!Array.isArray(value)) fail(prefix, "routes must be a non-empty array");
  if (!Array.isArray(responses)) fail(prefix, "routes requires responses");
  if (query) fail(prefix, "query and routes cannot be used together");
  if (value.length === 0) fail(prefix, "routes must be a non-empty array");
  const ids = new Set(responses.map((item) => item.id));
  let fallback = false;
  return value.map((route: unknown, index: number) => {
    const routePrefix = `${prefix}: routes[${index}]`;
    if (!isPlainObject(route) || typeof route.responseId !== "string" || !ids.has(route.responseId)) fail(routePrefix, "responseId must reference a response");
    const routeQuery = normalizeConditions(route.query, routePrefix);
    const routeParams = normalizeConditions(route.params, routePrefix, "params");
    for (const alternative of routeParams || []) for (const name of Object.keys(alternative)) {
      if (!captures.includes(name)) fail(routePrefix, `params key "${name}" must name a pattern capture`);
    }
    if (!routeQuery && !routeParams) {
      if (fallback || index !== value.length - 1) fail(routePrefix, "only one fallback without query or params is allowed and it must be last");
      fallback = true;
    }
    return { ...(routeQuery ? { query: routeQuery } : {}), ...(routeParams ? { params: routeParams } : {}), responseId: route.responseId };
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isValidHttpText(value: string): boolean {
  return [...value].every((char) => {
    const code = char.charCodeAt(0);
    return code === 9 || (code >= 32 && code <= 126) || (code >= 128 && code <= 255);
  });
}
