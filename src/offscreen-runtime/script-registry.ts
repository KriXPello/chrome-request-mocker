import { prepareScenario, type ScriptScenario } from "./script-scenario";
import type { RuntimeRequest, ScriptRef } from "./protocol";
import type { ScriptValues } from "../config/script-schema";
import type { createVmRegistry } from "./vm-registry";

export function createScriptRegistry(vms: ReturnType<typeof createVmRegistry>) {
  const scenarios = new Map<string, { ref: ScriptRef; scenario: ScriptScenario }>();
  const active = new Map<string, ScriptRef>();
  const keyFor = (ref: Omit<ScriptRef, "version">) => `${ref.folderRevision}:${ref.filename}`;

  function find(ref: ScriptRef) {
    const entry = scenarios.get(ref.version);
    return entry && keyFor(entry.ref) === keyFor(ref) ? entry : undefined;
  }

  async function prepare(ref: ScriptRef, source: string, values: ScriptValues) {
    if (scenarios.has(ref.version)) throw new Error("The script scenario already exists.");
    const vm = await vms.create(ref.version);
    try {
      const scenario = await prepareScenario(vm, ref.filename, source, values);
      scenarios.set(ref.version, { ref, scenario });
      return scenario.prepared;
    } catch (error) {
      await vms.dispose(ref.version);
      throw error;
    }
  }

  async function activate(refs: ScriptRef[]) {
    if (!refs.every(find)) throw new Error("The prepared script is unavailable.");
    const replaced: ScriptRef[] = [];
    for (const ref of refs) {
      const key = keyFor(ref);
      const previous = active.get(key);
      active.set(key, ref);
      if (previous && previous.version !== ref.version) replaced.push(previous);
    }
    await Promise.all(replaced.map(dispose));
  }

  async function dispose(ref: ScriptRef) {
    const entry = find(ref);
    if (!entry) return;
    const key = keyFor(ref);
    if (active.get(key)?.version === ref.version) active.delete(key);
    scenarios.delete(ref.version);
    entry.scenario.dispose();
    await vms.dispose(ref.version);
  }

  async function prune(folderRevision: number, filenames: string[]) {
    const retained = new Set(filenames);
    const obsolete = [...scenarios.values()].filter(({ ref }) =>
      ref.folderRevision !== folderRevision || !retained.has(ref.filename));
    await Promise.all(obsolete.map(({ ref }) => dispose(ref)));
  }

  function getActive(ref: ScriptRef) {
    if (active.get(keyFor(ref))?.version !== ref.version) return undefined;
    return scenarios.get(ref.version)?.scenario;
  }

  function invoke({ ref, ruleId, handlerId, args, requestId }: Extract<RuntimeRequest, { type: "invoke" }>) {
    const scenario = getActive(ref);
    const rule = scenario?.prepared.rules.find(({ id }) => id === ruleId);
    const allowed = rule && ("variants" in rule
      ? rule.variants.some((variant) => variant.handlerId === handlerId)
      : rule.handlerId === handlerId);
    const handler = allowed ? scenario?.handlers[handlerId] : undefined;
    if (!scenario || !handler) throw new Error("The script HTTP handler is no longer available.");
    return scenario.http.invoke(requestId, handler, args);
  }

  function cancel(ref: ScriptRef, callId: string) {
    getActive(ref)?.http.cancel(callId, new Error("The script HTTP call was cancelled."));
  }

  function disposeAll() {
    for (const { scenario } of scenarios.values()) scenario.dispose();
    scenarios.clear();
    active.clear();
    vms.disposeAll();
  }

  return { prepare, activate, dispose, prune, getActive, invoke, cancel, disposeAll, activeRefs: () => [...active.values()] };
}
