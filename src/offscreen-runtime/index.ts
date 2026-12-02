import {
  isReplyTo,
  readRuntimeRequest,
  runtimeFailure,
  runtimeReplySchema,
  type RuntimeReply,
  type RuntimeRequest
} from "./protocol";

const pending = new Map<string, {
  request: RuntimeRequest;
  resolve: (reply: RuntimeReply) => void;
}>();
let worker: Worker | undefined;
let channelError: unknown = new Error("QuickJS Worker is unavailable.");

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (reply: RuntimeReply) => void) => {
  if (!isTrustedSender(sender)) return;

  const request = readRuntimeRequest(message);
  if (request === null) return;
  if ("ok" in request) {
    sendResponse(request);
    return;
  }

  sendToWorker(request).then(sendResponse);
  return true;
});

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
  if (!reply.success || !waiter || !isReplyTo(reply.data, waiter.request)) {
    closeChannel(new Error("Invalid reply from the QuickJS Worker."));
    return;
  }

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
