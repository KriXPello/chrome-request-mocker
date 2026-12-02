import { readRuntimeRequest, runtimeFailure, type RuntimeReply, type RuntimeRequest } from "./protocol";
import { createVmRegistry } from "./vm-registry";

const registry = createVmRegistry();

globalThis.addEventListener("message", (event: MessageEvent<unknown>) => {
  respond(event.data).catch(stopWorker);
});
globalThis.addEventListener("messageerror", () => {
  stopWorker(new Error("Could not deserialize the QuickJS Worker request."));
});

async function respond(message: unknown) {
  const request = readRuntimeRequest(message);
  if (request === null) return;

  const reply = "ok" in request ? request : await handleRequest(request);
  globalThis.postMessage(reply);
}

async function handleRequest(request: RuntimeRequest): Promise<RuntimeReply> {
  const { requestId } = request;
  try {
    await registry.ready;

    switch (request.type) {
      case "status":
        return { requestId, ok: true, result: { configIds: registry.configIds() } };
      case "create":
        await registry.create(request.configId);
        break;
      case "dispose":
        await registry.dispose(request.configId);
        break;
    }
    return { requestId, ok: true, result: null };
  } catch (error) {
    return runtimeFailure(requestId, error);
  }
}

function stopWorker(error: unknown) {
  registry.disposeAll();
  globalThis.reportError(error);
  globalThis.close();
}
