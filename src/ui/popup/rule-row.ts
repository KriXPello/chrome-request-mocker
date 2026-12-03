import type { ResponseVariant, StoredRule } from "../../types";
import type { StoredScriptRule } from "../../config/script-schema";
import { createMethodIndicator } from "../controls/method-indicator";
import { createQueryDetails } from "../controls/rule-details";
import { createOpenIcon } from "./open-icon";

interface RuleRowOptions {
  syncInProgress: boolean;
  formatVersion: number;
  onToggle: (input: HTMLInputElement) => void;
  onSelectResponse: (select: HTMLSelectElement) => void;
  onViewResponse: (responseId?: string) => void;
}

export function createRuleRow(
  rule: StoredRule,
  { syncInProgress, formatVersion, onToggle, onSelectResponse, onViewResponse }: RuleRowOptions
) {
  const { row, actions } = createRuleLayout(rule, syncInProgress, onToggle);
  if (formatVersion === 3 && Array.isArray(rule.responses) && !rule.routes) {
    const selectedId = rule.selectedResponseId || rule.responses[0].id;
    actions.append(createVariantSelect(rule.responses, selectedId, `Response for ${rule.name || rule.id}`, syncInProgress, onSelectResponse));
  }
  const viewButton = document.createElement("button");
  viewButton.type = "button";
  viewButton.className = "rule-view-button";
  viewButton.title = "View response";
  viewButton.setAttribute("aria-label", `View response for ${rule.name || rule.id}`);
  viewButton.append(createOpenIcon());
  viewButton.addEventListener("click", () => onViewResponse());
  actions.append(viewButton);
  if (rule.query) {
    row.append(createQueryDetails(rule.query));
  }
  if (formatVersion === 3 && Array.isArray(rule.responses) && rule.routes) {
    row.append(createRoutedResponseList(rule.routes.length, rule.responses, onViewResponse));
  }
  return row;
}

export function createScriptRuleRow(
  rule: StoredScriptRule,
  syncInProgress: boolean,
  onToggle: RuleRowOptions["onToggle"],
  onSelectVariant: RuleRowOptions["onSelectResponse"]
) {
  const { row, actions } = createRuleLayout(rule, syncInProgress, onToggle);
  if ("variants" in rule) {
    const selected = rule.selectedVariantId ?? rule.variants[0].id;
    actions.append(createVariantSelect(rule.variants, selected, `Handler for ${rule.name || rule.id}`, syncInProgress, onSelectVariant));
  }
  return row;
}

function createRuleLayout(rule: Pick<StoredRule, "id" | "name" | "pattern" | "methods" | "enabled">,
  syncInProgress: boolean, onToggle: RuleRowOptions["onToggle"]) {
  const row = document.createElement("div");
  row.className = "rule";
  row.append(createMethodIndicator(rule.methods));
  const main = document.createElement("label");
  main.className = "rule-main";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = rule.enabled;
  input.disabled = syncInProgress;
  input.addEventListener("change", () => onToggle(input));
  const text = document.createElement("span");
  text.className = "rule-name";
  text.textContent = rule.name || rule.id;
  const pattern = document.createElement("small");
  pattern.className = "rule-pattern";
  pattern.textContent = rule.pattern;
  main.append(input, text);
  row.append(main);
  const actions = document.createElement("span");
  actions.className = "rule-actions";
  row.append(actions, pattern);
  return { row, actions };
}

function createVariantSelect(
  variants: { id: string; name?: string }[], selectedId: string, label: string,
  disabled: boolean, onSelect: RuleRowOptions["onSelectResponse"]
) {
  const select = document.createElement("select");
  select.className = "response-select";
  select.disabled = disabled;
  select.setAttribute("aria-label", label);
  for (const variant of variants) {
    const option = document.createElement("option");
    option.value = variant.id;
    option.textContent = variant.name || variant.id;
    select.append(option);
  }
  select.value = selectedId;
  select.addEventListener("change", () => onSelect(select));
  return select;
}

function createRoutedResponseList(routeCount: number, responses: ResponseVariant[], onViewResponse: (responseId: string) => void) {
  const details = document.createElement("details");
  details.className = "rule-details routed-response-details";
  const summary = document.createElement("summary");
  summary.textContent = `Automatic · ${routeCount} routes`;
  details.append(summary);
  const list = document.createElement("ul");
  list.className = "routed-response-list";
  for (const response of responses) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "route-response-button routed-response-button";
    const name = response.name || response.id;
    button.title = `View response: ${name}`;
    button.setAttribute("aria-label", `View response: ${name}`);
    const label = document.createElement("span");
    label.className = "routed-response-label";
    label.textContent = name;
    const indicator = document.createElement("span");
    indicator.className = "routed-response-icon";
    indicator.setAttribute("aria-hidden", "true");
    indicator.textContent = "↗";
    button.append(label, indicator);
    button.addEventListener("click", () => onViewResponse(response.id));
    item.append(button);
    list.append(item);
  }
  details.append(list);
  return details;
}
