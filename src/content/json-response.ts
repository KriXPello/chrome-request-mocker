import { isValidHttpText } from "../config/http";
import { resolveCapturedValues } from "../config/templates";
import { conditionsMatch, queryMatches } from "./matching";
import type { PathParams, PreparedJsonRule, JsonRuleMatch } from "./matching";
import type { Delay, MockResponse } from "../types";

export interface PreparedJsonResponse extends Omit<PreparedJsonRule, "response" | "delay"> {
  response: MockResponse;
  delay: number;
  configuredDelay: Delay;
}

export function prepareJsonResponse(match: JsonRuleMatch): PreparedJsonResponse | null {
  const rule = resolveCapturedValues(match.rule, match.rule.valueTemplates, match.values);
  const response = routedResponse(rule, match.requestUrl, match.params);
  if (!response) return null;

  if (!Object.values(response.headers).every(isValidHttpText)) {
    console.warn(`[Chrome Request Mocker] Skipping ${rule.configId}/${rule.id}: invalid resolved HTTP header value.`);
    return null;
  }

  const configuredDelay = response.delay ?? rule.delay;
  const delay = typeof configuredDelay === "object"
    ? configuredDelay.min + Math.random() * (configuredDelay.max - configuredDelay.min)
    : configuredDelay;
  return { ...rule, response, delay, configuredDelay };
}

function routedResponse(rule: PreparedJsonRule, requestUrl: string, params: PathParams): MockResponse | null {
  if (!rule.routes) return rule.response ?? null;
  for (const route of rule.routes) {
    if (queryMatches(route.query, requestUrl) && conditionsMatch(route.params, (name) => {
      if (Object.hasOwn(params, name)) return [params[name]];
      return [];
    })) {
      return rule.responses.find((response) => response.id === route.responseId) || null;
    }
  }
  return null;
}
