import type { JSValueHandle, QuickJS } from "quickjs-wasi";
import type { JsonValue } from "../types";

type GuestReader<T> = (value: JSValueHandle, path: string) => T;

export function ownValue(value: JSValueHandle, key: string, path: string) {
  if (value.isProxy) throw new Error(`${path} must not be a Proxy.`);
  const property = value.getOwnPropertyDescriptor(key);
  if (property && !property.value) {
    property.get?.dispose();
    property.set?.dispose();
    throw new Error(`${path}.${key} must be a data property.`);
  }
  return property?.value;
}

export function assertObject(value: JSValueHandle, path: string) {
  if (value.isProxy || value.className !== "Object") throw new Error(`${path} must be an object.`);
}

export function readArray<T>(value: JSValueHandle, path: string, read: GuestReader<T>): T[] {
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

export function readJson(value: JSValueHandle, path: string, ancestors = new Set<number>()): JsonValue {
  if (value.isNull) return null;
  if (value.isBool) return value.toBoolean();
  if (value.isString) return value.toString();
  if (value.isNumber) {
    const number = value.toNumber();
    if (Number.isFinite(number)) return number;
  }
  if (value.isProxy || (!value.isArray && value.className !== "Object")) {
    throw new Error(`${path} must be a JSON value.`);
  }
  const id = value.identity;
  if (ancestors.has(id)) throw new Error(`${path} contains a cycle.`);
  ancestors.add(id);
  try {
    if (value.isArray) return readArray(value, path, (entry, field) => readJson(entry, field, ancestors));
    const object: Record<string, JsonValue> = Object.create(null);
    for (const key of value.keys()) {
      using property = ownValue(value, key, path);
      if (property) object[key] = readJson(property, `${path}.${key}`, ancestors);
    }
    return object;
  } finally {
    ancestors.delete(id);
  }
}

export function createGuestValue(vm: QuickJS, value: JsonValue): JSValueHandle {
  if (value === null || typeof value !== "object") return vm.hostToHandle(value);
  const result = Array.isArray(value) ? vm.newArray() : vm.newObject();
  try {
    for (const [key, entry] of Object.entries(value)) {
      using property = createGuestValue(vm, entry);
      result.defineProp(key, property, { writable: true, enumerable: true, configurable: true });
    }
    return result;
  } catch (error) {
    result.dispose();
    throw error;
  }
}

export function guestError(value: JSValueHandle, fallback: string) {
  if (value.isString) return value.toString();
  if (value.isError && !value.isProxy) {
    const descriptor = value.getOwnPropertyDescriptor("message");
    using message = descriptor?.value;
    descriptor?.get?.dispose();
    descriptor?.set?.dispose();
    if (message?.isString) return message.toString();
  }
  return fallback;
}
