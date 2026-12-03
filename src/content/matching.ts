import { resolveCapturedValues } from "../config/templates";
import type { CaptureValues } from "../config/templates";
import type { Conditions, RuntimeJsonRule, RuntimeRule } from "../types";

export type PreparedRule = RuntimeRule & { matcher: RegExp };
export type PreparedJsonRule = RuntimeJsonRule & { matcher: RegExp };
export type PathParams = Record<string, string>;

export interface MatchRequest {
  method: string;
  url: string;
  matchingUrl: string;
}

export interface JsonRuleMatch {
  rule: PreparedJsonRule;
  params: PathParams;
  values: CaptureValues;
  requestUrl: string;
}

export function prepareRule(rule: RuntimeRule): PreparedRule {
  return {
    ...rule,
    matcher: rule.matcherSource ? new RegExp(rule.matcherSource) : globToRegExp(rule.pattern)
  };
}

export function urlForMatching(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    parsed.hash = "";
    return parsed.href;
  } catch {
    return url;
  }
}

export function matchPath(rule: PreparedRule, request: MatchRequest): PathParams | null {
  if (rule.methods && !rule.methods.includes(request.method.toUpperCase())) return null;
  const match = rule.matcher.exec(request.matchingUrl);
  if (!match) return null;

  const params: PathParams = Object.create(null);
  for (const [index, name] of (rule.patternParams || []).entries()) {
    const value = match[index + 1];
    try {
      params[name] = decodeURIComponent(value);
    } catch {
      params[name] = value;
    }
  }

  return params;
}

export function matchJsonConditions(rule: PreparedJsonRule, requestUrl: string, params: PathParams): JsonRuleMatch | null {
  const values: CaptureValues = { ...params };
  if (rule.queryMap) {
    const query = new URL(requestUrl).searchParams;
    for (const [parameter, name] of Object.entries(rule.queryMap)) {
      const captured = query.getAll(parameter);
      Object.defineProperty(values, name, {
        value: captured.length > 1 ? captured : (captured[0] ?? ""),
        enumerable: true
      });
    }
  }

  const queryTemplates = rule.valueTemplates?.filter((template) => template.path[0] === "query");
  const { query } = resolveCapturedValues({ query: rule.query }, queryTemplates, values);
  if (!queryMatches(query, requestUrl)) return null;

  return { rule, params, values, requestUrl };
}

export function queryMatches(query: Conditions | undefined, requestUrl: string): boolean {
  if (!query) return true;
  let parsed;
  try { parsed = new URL(requestUrl); } catch { return false; }
  return conditionsMatch(query, (name) => parsed.searchParams.getAll(name));
}

export function conditionsMatch(
  conditions: Conditions | undefined,
  valuesForName: (name: string) => string[]
): boolean {
  if (!conditions) return true;
  return conditions.some((alternative) => Object.entries(alternative).every(([name, patterns]) => {
    const values = valuesForName(name);
    return values.length > 0 && values.some((value) => patterns.some((pattern) => queryGlobMatches(pattern, value)));
  }));
}

function globToRegExp(glob: string): RegExp {
  let source = "^";
  const special = new Set(["\\", "^", "$", ".", "+", "(", ")", "[", "]", "{", "}", "|"]);

  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*") {
      if (glob[index + 1] === "*") {
        source += "[\\s\\S]*";
        index += 1;
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else if (special.has(char)) {
      source += `\\${char}`;
    } else {
      source += char;
    }
  }

  source += "$";
  return new RegExp(source);
}

function queryGlobMatches(pattern: string, value: string): boolean {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "\\") {
      source += escapeRegExp(pattern[index + 1]);
      index += 1;
    } else if (char === "*") {
      source += "[\\s\\S]*";
    } else if (char === "?") {
      source += "[\\s\\S]?";
    } else if (char === "+") {
      source += "[\\s\\S]+";
    } else {
      source += escapeRegExp(char);
    }
  }
  return new RegExp(`${source}$`, "u").test(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}
