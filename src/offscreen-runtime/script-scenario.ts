import { EvalFlags, type JSValueHandle, type QuickJS } from "quickjs-wasi";
import { isValidInputValue } from "../config/inputs";
import { parseSchema } from "../config/schema";
import {
  scriptInputSchema, scriptModuleSchema, scriptRuleFieldsSchema, scriptVariantSchema,
  type PreparedScript, type ScriptRule, type ScriptValues
} from "../config/script-schema";
import { compilePattern } from "../config/url-pattern";

export async function prepareScenario(vm: QuickJS, filename: string, source: string, saved: ScriptValues) {
  using module = vm.evalCode(source, filename, EvalFlags.TYPE_MODULE);
  if (module.promiseState === 0) throw new Error("The script module must finish loading synchronously.");
  const loaded = await vm.resolvePromise(module);
  if ("error" in loaded) {
    using error = loaded.error;
    throw new Error(moduleError(error));
  }
  using namespace = loaded.value;
  using exported = namespace.getProp("default");
  const metadata = parseSchema(scriptModuleSchema, readFields(exported, "default export", scriptModuleSchema.shape, {
    init: null,
    inputs: (value, path) => readObject(value, path, () => readInputDescriptor)
  }), filename);
  using init = ownValue(exported, "init", "default export");
  if (!init?.isFunction) throw new Error("The default export must have an init function.");
  const inputs: PreparedScript["inputs"] = Object.create(null);
  const values: ScriptValues = Object.create(null);
  for (const [id, { name, masked, ...descriptor }] of Object.entries(metadata.inputs ?? {})) {
    inputs[id] = { ...descriptor, name: name ?? id, masked: masked ?? false };
    const value = saved[id];
    if (Object.hasOwn(saved, id) && isValidInputValue(descriptor.type, value)) values[id] = value;
  }
  const waiting = Object.entries(inputs).some(([id, input]) => input.required && !Object.hasOwn(values, id));
  const handlers: JSValueHandle[] = [];
  const prepared: PreparedScript = {
    apiVersion: metadata.apiVersion, name: metadata.name, inputs, values,
    state: waiting ? "waiting" : "ready",
    rules: waiting ? [] : initialize(vm, init, exported, Object.keys(inputs), values, handlers)
  };
  return { prepared, vm, handlers, dispose: () => handlers.forEach((handle) => handle.dispose()) };
}

export type ScriptScenario = Awaited<ReturnType<typeof prepareScenario>>;

function initialize(
  vm: QuickJS, init: JSValueHandle, exported: JSValueHandle, inputIds: string[],
  values: ScriptValues, handlers: JSValueHandle[]
) {
  try {
    using guestInputs = vm.newObject();
    const attributes = { writable: true, enumerable: true, configurable: true };
    for (const id of inputIds) {
      // Missing values never cross Chrome's JSON transport; restore own undefined properties here.
      using value = vm.hostToHandle(values[id]);
      guestInputs.defineProp(id, value, attributes);
    }
    using args = vm.newObject();
    args.defineProp("inputs", guestInputs, attributes);
    using result = vm.callFunction(init, exported, args);
    return readInitResult(result, handlers);
  } catch (error) {
    for (const handle of handlers) handle.dispose();
    const failure = new Error(error instanceof Error ? error.message : String(error), { cause: error });
    failure.name = "ScriptInitError";
    throw failure;
  }
}

function readInitResult(result: JSValueHandle, handlers: JSValueHandle[]): ScriptRule[] {
  if (result.isPromise) throw new Error("init must return { rules } synchronously.");
  assertObject(result, "init result");
  if (hasThen(result)) throw new Error("init must not return a thenable.");
  checkFields(result, "init result", ["rules"]);
  using rules = ownValue(result, "rules", "init result");
  if (rules === undefined) throw new Error("init result.rules is required.");
  const ids = new Set<string>();
  return readArray(rules, "rules", (rule, path) => {
    const fields = parseSchema(scriptRuleFieldsSchema, readFields(rule, path, scriptRuleFieldsSchema.shape, {
      methods: (items, key) => readArray(items, key, readPrimitive),
      handle: null,
      variants: null
    }), path);
    addUniqueId(ids, fields.id, path);
    const match = { ...fields, ...compilePattern(fields.pattern, undefined, {}, `${path}.pattern`) };
    using handle = ownValue(rule, "handle", path);
    using variants = ownValue(rule, "variants", path);
    if (handle && !variants) return { ...match, handlerId: retainHandler(handle, handlers, `${path}.handle`) };
    if (variants && !handle) {
      const variantIds = new Set<string>();
      const prepared = readArray(variants, `${path}.variants`, (variant, variantPath) => {
        const fields = parseSchema(scriptVariantSchema, readFields(variant, variantPath, scriptVariantSchema.shape, {
          handle: null
        }), variantPath);
        addUniqueId(variantIds, fields.id, variantPath);
        using fn = ownValue(variant, "handle", variantPath);
        return { ...fields, handlerId: retainHandler(fn, handlers, `${variantPath}.handle`) };
      });
      const [first, ...rest] = prepared;
      if (!first) throw new Error(`${path}.variants must be a non-empty array.`);
      return { ...match, variants: [first, ...rest] };
    }
    throw new Error(`${path} must declare either handle or variants.`);
  });
}

function hasThen(result: JSValueHandle) {
  let object = result.dup();
  try {
    while (!object.isNull) {
      using then = ownValue(object, "then", "init result");
      if (then) return then.isFunction;
      const prototype = object.getPrototypeOf();
      object.dispose();
      object = prototype;
    }
    return false;
  } finally {
    object.dispose();
  }
}

function retainHandler(handle: JSValueHandle | undefined, handlers: JSValueHandle[], path: string) {
  if (!handle?.isFunction) throw new Error(`${path} must be a function.`);
  return handlers.push(handle.dup()) - 1;
}

function addUniqueId(ids: Set<string>, id: string, path: string) {
  if (ids.has(id)) throw new Error(`${path}: id "${id}" is duplicated.`);
  ids.add(id);
}

function moduleError(error: JSValueHandle) {
  if (error.isString) return error.toString();
  if (error.isError && !error.isProxy) {
    using message = ownValue(error, "message", "module error");
    if (message?.isString) return message.toString();
  }
  return "The script threw while loading.";
}

type ReadValue<T> = (value: JSValueHandle, path: string) => T;

function readInputDescriptor(value: JSValueHandle, path: string) {
  return readFields(value, path, scriptInputSchema.shape);
}

function readFields(value: JSValueHandle, path: string, shape: object, readers: Record<string, ReadValue<unknown> | null> = {}) {
  return readObject(value, path, (field) => {
    if (Object.hasOwn(readers, field)) return readers[field]; // null: read this handle separately.
    if (Object.hasOwn(shape, field)) return readPrimitive;
    return undefined;
  });
}

function readObject(value: JSValueHandle, path: string, readerFor: (field: string) => ReadValue<unknown> | null | undefined) {
  assertObject(value, path);
  const fields: Record<string, unknown> = Object.create(null);
  for (const field of value.getOwnPropertyNames()) {
    const reader = readerFor(field);
    if (reader === undefined) throw new Error(`${path}: unexpected field "${field}".`);
    if (reader === null) continue;
    using property = ownValue(value, field, path);
    if (property) {
      const data = reader(property, `${path}.${field}`);
      if (data !== undefined) fields[field] = data;
    }
  }
  return fields;
}

function readArray<T>(value: JSValueHandle, path: string, read: ReadValue<T>): T[] {
  if (value.isProxy || !value.isArray) throw new Error(`${path} must be an array.`);
  const items: T[] = [];
  const length = value.length;
  for (let i = 0; i < length; i++) {
    using item = ownValue(value, String(i), path);
    if (!item) throw new Error(`${path}[${i}] is missing.`);
    items.push(read(item, `${path}[${i}]`));
  }
  return items;
}

function readPrimitive(value: JSValueHandle, path: string) {
  if (value.isUndefined) return undefined;
  if (value.isString) return value.toString();
  if (value.isNumber) return value.toNumber();
  if (value.isBool) return value.toBoolean();
  throw new Error(`${path} must be a string, number or boolean.`);
}

function assertObject(value: JSValueHandle, path: string) {
  if (value.isProxy || value.className !== "Object") throw new Error(`${path} must be an object.`);
}

function checkFields(value: JSValueHandle, path: string, fields: string[]) {
  for (const field of value.getOwnPropertyNames()) {
    if (!fields.includes(field)) throw new Error(`${path}: unexpected field "${field}".`);
  }
}

function ownValue(value: JSValueHandle, key: string, path: string) {
  if (value.isProxy) throw new Error(`${path} must not be a Proxy.`);
  const property = value.getOwnPropertyDescriptor(key);
  if (property && !property.value) {
    property.get?.dispose();
    property.set?.dispose();
    throw new Error(`${path}.${key} must be a data property.`);
  }
  return property?.value;
}
