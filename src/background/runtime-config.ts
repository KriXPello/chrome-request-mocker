import { getAcceptedConfig, getFilesAndSyncMeta, getLoggingSettings } from "../storage/db";
import { inputsReady } from "../config/inputs";
import { resolveRuntimeRule } from "../config/runtime-rule";
import type { RuntimeConfigResult, RuntimeRule } from "../types";

export async function loadRuntimeConfig(): Promise<RuntimeConfigResult> {
  try {
    const [{ files, folderRevision, meta, inputsByFile }, logging] = await Promise.all([getFilesAndSyncMeta(), getLoggingSettings()]);
    let activeConfigCount = 0;
    const rules: RuntimeRule[] = [];
    for (const file of files) {
      if (!file.enabled) continue;
      if (file.accepted?.kind === "script") {
        const script = file.accepted.config;
        if (script.state !== "ready") continue;
        activeConfigCount++;
        const ref = { folderRevision, filename: file.filename, version: script.version };
        for (const rule of script.rules) {
          const settings = file.ruleSettings.get(rule.id);
          if (settings?.enabled === false) continue;
          const address = { kind: "script" as const, ref, configId: file.filename, ruleId: rule.id };
          if ("variants" in rule) {
            const { variants, ...matcher } = rule;
            const { handlerId, ...variant } = variants.find(({ id }) => id === settings?.selectedVariantId) ?? variants[0];
            rules.push({ ...matcher, ...address, handlerId, variant });
          } else {
            rules.push({ ...rule, ...address });
          }
        }
        continue;
      }

      const config = getAcceptedConfig(file);
      if (!config || config.formatVersion !== 3) continue;
      const values = inputsByFile.get(config.id) ?? {};
      if (!inputsReady(config.inputs, values)) continue;
      activeConfigCount++;
      for (const rule of config.rules) {
        if (rule.enabled) {
          try {
            let runtimeSource = rule;
            if (Array.isArray(rule.responses) && !rule.routes) {
              const selected = rule.responses.find((response) => response.id === rule.selectedResponseId)
                || rule.responses[0];
              const { responses, selectedResponseId, ...source } = rule;
              runtimeSource = { ...source, response: selected };
            }
            const runtimeRule = resolveRuntimeRule(runtimeSource, config.inputs || {}, values);
            rules.push({ ...runtimeRule, kind: "json", responseFormatVersion: 3, configId: config.id, ruleId: rule.id });
          } catch (error) {
            console.warn(`[Chrome Request Mocker] Skipping ${config.id}/${rule.id}:`, error);
          }
        }
      }
    }
    return { ok: true, config: { rules, logging }, activeConfigCount,
      activeRuleCount: rules.length, lastSyncAt: meta?.lastSyncAt ?? null };
  } catch (error) {
    return { ok: false, code: "database-error", error: error instanceof Error ? error.message : String(error) };
  }
}
