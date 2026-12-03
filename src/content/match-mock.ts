import type { RuntimeScriptRule } from "../config/runtime-schema";
import type { RuntimeRule } from "../types";
import { prepareJsonResponse, type PreparedJsonResponse } from "./json-response";
import { matchJsonConditions, matchPath, prepareRule, urlForMatching, type PathParams } from "./matching";

export type MockMatch = PreparedJsonResponse | { kind: "script"; rule: RuntimeScriptRule; params: PathParams };

export function prepareRules(rules: RuntimeRule[]) {
  return rules.flatMap((rule) => {
    try {
      return [prepareRule(rule)];
    } catch (error) {
      console.warn(`[Chrome Request Mocker] Invalid pattern ${JSON.stringify(rule.pattern)}:`, error);
      return [];
    }
  });
}

export function findMock(rules: ReturnType<typeof prepareRules> | undefined, method: string, url: string): MockMatch | null {
  const request = { method, url, matchingUrl: urlForMatching(url) };
  for (const rule of rules ?? []) {
    try {
      const params = matchPath(rule, request);
      if (!params) continue;
      if (rule.kind === "script") return { kind: rule.kind, rule, params };
      const match = matchJsonConditions(rule, url, params);
      const response = match && prepareJsonResponse(match);
      if (response) return response;
    } catch (error) {
      console.warn(`[Chrome Request Mocker] Skipping ${rule.configId}/${rule.id}:`, error);
    }
  }
  return null;
}
