import {
  createRuntimeRequest,
  isReplyTo,
  readRuntimeRequest,
  runtimeFailure,
  runtimeReplySchema,
  type RuntimeReply,
  type RuntimeRequest
} from "./protocol";
import {
  clientRequestSchema, SCRIPT_PORT, type ClientReply
} from "./client-protocol";

type InvokeRequest = Extract<RuntimeRequest, { type: "invoke" }>;
type ClientCall = { request?: InvokeRequest };
const pending = new Map<string, {
  request: RuntimeRequest;
  resolve: (reply: RuntimeReply) => void;
}>();
let worker: Worker | undefined;
let channelError: unknown = new Error("QuickJS Worker is unavailable.");
const refreshClients = new Set<() => void>();

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (reply: RuntimeReply) => void) => {
  if (!isTrustedSender(sender)) return;

  const request = readRuntimeRequest(message);
  if (request === null) return;
  if ("ok" in request) {
    sendResponse(request);
    return;
  }
  if (request.type === "invoke" || request.type === "cancel") return;
  if (request.type === "refreshClients") {
    for (const refresh of refreshClients) refresh();
    sendResponse({ requestId: request.requestId, ok: true, result: null });
    return;
  }

  sendToWorker(request).then(sendResponse);
  return true;
});

chrome.runtime.onConnect.addListener(connectScriptClient);

globalThis.addEventListener("pagehide", () => {
  closeChannel(new Error("QuickJS offscreen document closed."));
});

try {
  worker = new Worker(chrome.runtime.getURL("offscreen-runtime/worker.js"), { type: "module" });
  worker.addEventListener("message", receiveWorkerReply);
  worker.addEventListener("error", (event) => {
    closeChannel(new Error(event.message || "QuickJS Worker failed to start or stopped."));
  });
  worker.addEventListener("messageerror", () => {
    closeChannel(new Error("Could not deserialize the QuickJS Worker reply."));
  });
} catch (error) {
  closeChannel(error);
}

function isTrustedSender(sender: chrome.runtime.MessageSender): boolean {
  const extensionUrl = chrome.runtime.getURL("");
  return sender.id === chrome.runtime.id
    && sender.tab === undefined
    && sender.url?.startsWith(extensionUrl) === true
    && (sender.origin === undefined || sender.origin === extensionUrl.slice(0, -1));
}

function connectScriptClient(port: chrome.runtime.Port) {
  if (port.name !== SCRIPT_PORT) return;
  const { sender } = port;
  const tabId = sender?.tab?.id;
  const frameId = sender?.frameId;
  const documentId = sender?.documentId;
  const origin = sender?.origin ?? sender?.url;
  if (sender?.id !== chrome.runtime.id || tabId === undefined || frameId === undefined || !documentId || !origin) {
    port.disconnect();
    return;
  }
  const calls = new Map<string, ClientCall>();
  let closed = false;
  let access = checkAccess();
  refreshClients.add(refresh);
  port.onDisconnect.addListener(close);
  port.onMessage.addListener((message: unknown) => {
    const parsed = clientRequestSchema.safeParse(message);
    if (!parsed.success || closed) return;
    const { data } = parsed;
    if (data.type === "cancel") {
      cancel(data.callId);
      return;
    }
    const { type, callId, ...invocation } = data;
    if (calls.has(callId)) return;
    const call: ClientCall = {};
    calls.set(callId, call);
    void invoke();

    async function invoke() {
      try {
        if (!await hasCurrentAccess() || calls.get(callId) !== call) return;
        const request = createRuntimeRequest({ type, ...invocation });
        if (request.type !== "invoke") return;
        call.request = request;
        const reply = await sendToWorker(request);
        if (calls.get(callId) !== call || !await hasCurrentAccess() || calls.get(callId) !== call) return;
        if (reply.ok && reply.result?.type === "response") {
          const { type: _response, ...response } = reply.result;
          send({ callId, outcome: { ok: true, response } });
        } else {
          send({ callId, outcome: { ok: false, error: reply.ok ? "Missing HTTP response." : reply.error.message } });
        }
      } catch (error) {
        if (calls.get(callId) === call) {
          send({ callId, outcome: { ok: false, error: error instanceof Error ? error.message : String(error) } });
        }
      } finally {
        if (calls.get(callId) === call) calls.delete(callId);
      }
    }
  });

  function refresh() {
    access = checkAccess();
  }

  async function checkAccess() {
    try {
      const result: unknown = await chrome.runtime.sendMessage({
        type: "AUTHORIZE_SCRIPT_CLIENT", tabId, frameId, documentId, origin
      });
      if (result && typeof result === "object" && "ok" in result && result.ok === true) return true;
    } catch {
      // Fail closed if the service worker cannot confirm permission.
    }
    close();
    port.disconnect();
    return false;
  }

  async function hasCurrentAccess() {
    let current: Promise<boolean>;
    do {
      current = access;
      if (!await current || closed) return false;
    } while (current !== access);
    return true;
  }

  function send(reply: ClientReply) {
    try {
      port.postMessage(reply);
    } catch {
      close();
    }
  }

  function close() {
    closed = true;
    refreshClients.delete(refresh);
    for (const callId of calls.keys()) cancel(callId);
  }

  function cancel(callId: string) {
    const call = calls.get(callId);
    calls.delete(callId);
    if (!call?.request) return;
    const { requestId, ref } = call.request;
    const waiter = pending.get(requestId);
    if (!waiter) return;
    pending.delete(requestId);
    waiter.resolve(runtimeFailure(requestId, new Error("The HTTP client stopped waiting.")));
    try {
      worker?.postMessage(createRuntimeRequest({ type: "cancel", ref, callId: requestId }));
    } catch (error) {
      closeChannel(error);
    }
  }
}

function sendToWorker(request: RuntimeRequest): Promise<RuntimeReply> {
  if (!worker) {
    return Promise.resolve(runtimeFailure(request.requestId, channelError));
  }
  if (pending.has(request.requestId)) {
    return Promise.resolve(runtimeFailure(request.requestId, new Error("Duplicate QuickJS runtime request ID.")));
  }

  const connection = worker;
  return new Promise((resolve) => {
    pending.set(request.requestId, { request, resolve });
    try {
      connection.postMessage(request);
    } catch (error) {
      closeChannel(error);
    }
  });
}

function receiveWorkerReply(event: MessageEvent<unknown>) {
  const reply = runtimeReplySchema.safeParse(event.data);
  const waiter = reply.success ? pending.get(reply.data.requestId) : undefined;
  if (!reply.success || (waiter && !isReplyTo(reply.data, waiter.request))) {
    closeChannel(new Error("Invalid reply from the QuickJS Worker."));
    return;
  }
  if (!waiter) return; // A cancelled call may already have posted its final reply.

  pending.delete(reply.data.requestId);
  waiter.resolve(reply.data);
}

function closeChannel(error: unknown) {
  channelError = error;
  for (const [requestId, { resolve }] of pending) {
    resolve(runtimeFailure(requestId, error));
  }
  pending.clear();
  worker?.terminate();
  worker = undefined;
}
