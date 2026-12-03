import { scriptRequestSchema, type ScriptOutcome, type ScriptRequest } from "../config/script-http";
import { BRIDGE_SOURCE, type BridgeMessage } from "./bridge-messages";
import { newCallId } from "../offscreen-runtime/client-protocol";

const FETCH_NORMALIZED_METHODS = new Set(["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"]);
const FORBIDDEN_REQUEST_HEADERS = new Set([
  "accept-charset", "accept-encoding", "access-control-request-headers", "access-control-request-method",
  "connection", "content-length", "cookie", "cookie2", "date", "dnt", "expect", "host", "keep-alive",
  "origin", "referer", "set-cookie", "te", "trailer", "transfer-encoding", "upgrade", "user-agent", "via"
]);
const METHOD_OVERRIDE_HEADERS = new Set(["x-http-method", "x-http-method-override", "x-method-override"]);
const FORBIDDEN_METHODS = new Set(["CONNECT", "TRACE", "TRACK"]);
const typedArrayName = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag
)?.get;
const blobType = Object.getOwnPropertyDescriptor(Blob.prototype, "type")?.get;

export function normalizeMethod(method: string) {
  const upper = method.toUpperCase();
  return FETCH_NORMALIZED_METHODS.has(upper) ? upper : method;
}

export function abortError() {
  return new DOMException("The operation was aborted.", "AbortError");
}

export function isExposedRequestHeader(header: string, value: string) {
  const name = header.toLowerCase();
  if (FORBIDDEN_REQUEST_HEADERS.has(name) || name.startsWith("proxy-") || name.startsWith("sec-")) return false;
  return !METHOD_OVERRIDE_HEADERS.has(name) ||
    !value.split(",").some((method) => FORBIDDEN_METHODS.has(method.trim().toUpperCase()));
}

export function createScriptRequests() {
  const pending = new Map<string, (outcome: ScriptOutcome) => void>();

  function invoke(revision: number, request: ScriptRequest, signal?: AbortSignal | null) {
    if (signal?.aborted) return Promise.reject(signal.reason ?? abortError());
    const data = scriptRequestSchema.parse(request);
    const callId = newCallId();
    return new Promise<Extract<ScriptOutcome, { ok: true }>["response"]>((resolve, reject) => {
      const cleanup = () => {
        pending.delete(callId);
        signal?.removeEventListener("abort", abort);
      };
      const abort = () => {
        cleanup();
        window.postMessage({ source: BRIDGE_SOURCE, type: "SCRIPT_CANCEL", callId } satisfies BridgeMessage, "*");
        reject(signal?.reason ?? abortError());
      };
      pending.set(callId, (outcome) => {
        cleanup();
        if (outcome.ok) resolve(outcome.response);
        else reject(new TypeError(outcome.error));
      });
      signal?.addEventListener("abort", abort, { once: true });
      try {
        window.postMessage({ source: BRIDGE_SOURCE, type: "SCRIPT_REQUEST", callId, revision, request: data } satisfies BridgeMessage, "*");
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  return {
    invoke,
    receive: (callId: string, outcome: ScriptOutcome) => pending.get(callId)?.(outcome)
  };
}

export async function readFetchRequest(input: RequestInfo | URL, init: RequestInit | undefined, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const source = input instanceof Request ? input : undefined;
  const explicitBody = init?.body;
  if (explicitBody != null) {
    const body = prepareBody(explicitBody);
    const request = new Request(input, init);
    return requestData(request, await readExplicitBody(body, signal));
  }
  if (!source?.body) return requestData(new Request(input, init), null);

  // A Request no longer exposes its original BodyInit. Only read text identified
  // by the source's media type; never stringify a stream, blob or FormData.
  const mediaType = source?.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (!mediaType || (!mediaType.startsWith("text/") && mediaType !== "application/json" && !mediaType.endsWith("+json")
    && mediaType !== "application/x-www-form-urlencoded")) {
    throw new TypeError("Script HTTP mocks can only read recognized text bodies from an existing Request.");
  }
  const request = new Request(source.clone(), init);
  return requestData(request, request.body === null ? null : await readText(request.body, signal));
}

async function readText(stream: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const reader = stream.getReader();
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let text = "";
    for (;;) {
      const chunk = await reader.read();
      signal?.throwIfAborted();
      if (chunk.done) return text + decoder.decode();
      text += decoder.decode(chunk.value, { stream: true });
    }
  } catch (error) {
    abort();
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
    reader.releaseLock();
  }
}

function requestData(request: Request, body: ScriptRequest["body"]): ScriptRequest {
  return {
    method: request.method, url: request.url, headers: Object.fromEntries(request.headers), body
  };
}

export async function readXhrRequest(
  method: string, url: string, headers: Headers, body: unknown, signal: AbortSignal
): Promise<ScriptRequest> {
  const sentBody = prepareBody(method === "GET" || method === "HEAD" ? null : body);
  const requestHeaders = Object.fromEntries(headers);
  if (sentBody.kind === "blob" && sentBody.contentType && !headers.has("content-type")) {
    requestHeaders["content-type"] = sentBody.contentType;
  }
  return { method, url, headers: requestHeaders, body: await readExplicitBody(sentBody, signal) };
}

type ExplicitBody =
  | { kind: "text"; value: string | null }
  | { kind: "bytes"; value: Uint8Array }
  | { kind: "blob"; value: Blob; contentType: string };

function prepareBody(body: unknown): ExplicitBody {
  if (body === null || body === undefined) return { kind: "text", value: null };
  if (typeof body === "string") return { kind: "text", value: body };
  if (isUint8Array(body)) return { kind: "bytes", value: body };
  if (isBlob(body)) return { kind: "blob", value: body, contentType: body.type };
  throw new TypeError("Script HTTP mocks support only string, Uint8Array and Blob request bodies.");
}

function isUint8Array(value: unknown): value is Uint8Array {
  // Native brand checks also recognize bodies supplied by another frame's realm.
  return ArrayBuffer.isView(value) && typedArrayName?.call(value) === "Uint8Array";
}

function isBlob(value: unknown): value is Blob {
  if (!value || typeof value !== "object") return false;
  try {
    return typeof blobType?.call(value) === "string";
  } catch {
    return false;
  }
}

async function readExplicitBody(body: ExplicitBody, signal?: AbortSignal): Promise<ScriptRequest["body"]> {
  signal?.throwIfAborted();
  if (body.kind === "text") return body.value;
  if (body.kind === "bytes") return { bytes: Array.from(Uint8Array.prototype.values.call(body.value)) };
  const buffer = await readBlob(body.value, signal);
  signal?.throwIfAborted();
  return { bytes: Array.from(new Uint8Array(buffer)) };
}

function readBlob(blob: Blob, signal?: AbortSignal) {
  const reading = blob.arrayBuffer();
  if (!signal) return reading;

  // Blob reads cannot be stopped, but an aborted request must stop waiting for one.
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", abort);
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    reading.then((buffer) => {
      cleanup();
      resolve(buffer);
    }, (error) => {
      cleanup();
      reject(error);
    });
    if (signal.aborted) abort();
  });
}
