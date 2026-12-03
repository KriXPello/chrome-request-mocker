import { JSException, type JSValueHandle, type QuickJS } from "quickjs-wasi";
import { isValidHttpText } from "../config/http";
import { httpTokenSchema } from "../config/rule-schema";
import { scriptResponseSchema, type ScriptArguments, type ScriptResponse } from "../config/script-http";
import { assertObject, createGuestValue, guestError, ownValue, readJson } from "./guest-values";

export function createScriptHttp(vm: QuickJS) {
  const pending = new Map<string, {
    resolve: (response: ScriptResponse) => void;
    reject: (error: unknown) => void;
  }>();
  // Catch guest throws before QuickJS's JSException wrapper can inspect an arbitrary thrown object.
  const callHandler = vm.evalCode("(fn, args) => { try { return [true, fn(args)]; } catch (error) { return [false, error]; } }");
  const bindListeners = vm.evalCode("(done, failed, id) => [value => done(id, value), error => failed(id, error)]");

  function finish(id: string, value: JSValueHandle, succeeded: boolean) {
    const waiter = pending.get(id);
    if (!waiter) return;
    pending.delete(id);
    try {
      if (!succeeded) throw new Error(guestError(value, "The script HTTP handler threw."));
      waiter.resolve(readResponse(value));
    } catch (error) {
      if (error instanceof JSException) error.dispose();
      waiter.reject(error);
    }
  }

  // Two callbacks per VM, not per call. A cancelled call drops its host waiter immediately;
  // a guest promise that later settles finds no waiter and never touches an old handle.
  const fulfilled = vm.newEphemeralFunction((id, value) => {
    finish(id.toString(), value, true);
    return vm.undefined;
  });
  const rejected = vm.newEphemeralFunction((id, value) => {
    finish(id.toString(), value, false);
    return vm.undefined;
  });

  function invoke(id: string, handler: JSValueHandle, args: ScriptArguments) {
    return new Promise<ScriptResponse>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        const { request: { body, ...request }, params, query } = args;
        using input = createGuestValue(vm, { request, params, query });
        using guestRequest = input.getProp("request");
        using guestBody = body !== null && typeof body === "object"
          ? vm.newUint8Array(Uint8Array.from(body.bytes))
          : vm.hostToHandle(body);
        guestRequest.defineProp("body", guestBody, { writable: true, enumerable: true, configurable: true });
        using call = vm.callFunction(callHandler, vm.undefined, handler, input);
        using succeeded = call.getProp("0");
        using value = call.getProp("1");
        if (succeeded.toBoolean() && value.isPromise) {
          using guestId = vm.newString(id);
          using listeners = vm.callFunction(bindListeners, vm.undefined, fulfilled, rejected, guestId);
          using onFulfilled = listeners.getProp("0");
          using onRejected = listeners.getProp("1");
          // Raw subscription observes only genuine promises and avoids guest then/species getters.
          vm.promiseThenRaw(value, onFulfilled, onRejected).dispose();
        } else {
          finish(id, value, succeeded.toBoolean());
        }
        // Every host entry that executes a handler may enqueue jobs for *other* pending calls.
        vm.executePendingJobs();
      } catch (error) {
        if (error instanceof JSException) error.dispose();
        cancel(id, error);
      }
    });
  }

  function cancel(id: string, error: unknown) {
    const waiter = pending.get(id);
    pending.delete(id);
    waiter?.reject(error);
  }

  function dispose() {
    for (const id of pending.keys()) cancel(id, new Error("The script scenario was stopped or replaced."));
    fulfilled.dispose();
    rejected.dispose();
    bindListeners.dispose();
    callHandler.dispose();
  }

  return { invoke, cancel, dispose };
}

function readResponse(value: JSValueHandle): ScriptResponse {
  assertObject(value, "HTTP result");
  for (const name of value.getOwnPropertyNames()) {
    if (!Object.hasOwn(scriptResponseSchema.shape, name)) throw new Error(`Unknown HTTP result field "${name}".`);
  }
  using status = ownValue(value, "status", "HTTP result");
  using headers = ownValue(value, "headers", "HTTP result");
  using body = ownValue(value, "body", "HTTP result");
  if (status && !status.isUndefined && !status.isNumber) throw new Error("HTTP status must be a number.");

  const responseHeaders = new Headers();
  if (headers && !headers.isUndefined) {
    assertObject(headers, "HTTP headers");
    for (const name of headers.keys()) {
      using header = ownValue(headers, name, "HTTP headers");
      if (!header?.isString || !httpTokenSchema.safeParse(name).success || !isValidHttpText(header.toString())) {
        throw new Error(`Invalid HTTP header "${name}".`);
      }
      responseHeaders.append(name, header.toString());
    }
  }

  const text = encodeBody(body, responseHeaders);
  return scriptResponseSchema.parse({
    status: status && !status.isUndefined ? status.toNumber() : 200,
    headers: Object.fromEntries(responseHeaders),
    body: text
  });
}

function encodeBody(body: JSValueHandle | undefined, headers: Headers): string | null {
  if (!body || body.isUndefined) return null;
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  if (body.isString) return body.toString();
  const mediaType = headers.get("content-type")!.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json" && !mediaType.endsWith("+json")) {
    throw new Error("A non-JSON Content-Type requires a string body.");
  }
  return JSON.stringify(readJson(body, "HTTP body"));
}
