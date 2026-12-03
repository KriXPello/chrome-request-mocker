import { readRuntimeRequest, runtimeFailure, type RuntimeReply, type RuntimeRequest } from "./protocol";
import { createScriptRegistry } from "./script-registry";
import { createVmRegistry } from "./vm-registry";

const vms = createVmRegistry();
const scripts = createScriptRegistry(vms);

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
    await vms.ready;

    switch (request.type) {
      case "status":
        return { requestId, ok: true, result: { type: "status", active: scripts.activeRefs() } };
      case "prepare": {
        const script = await scripts.prepare(request.ref, request.source, request.values);
        return { requestId, ok: true, result: { type: "prepared", script } };
      }
      case "activate":
        await scripts.activate(request.refs);
        break;
      case "dispose":
        await scripts.dispose(request.ref);
        break;
      case "prune":
        await scripts.prune(request.folderRevision, request.filenames);
        break;
      case "invoke":
        return { requestId, ok: true, result: { type: "response", ...await scripts.invoke(request) } };
      case "cancel":
        scripts.cancel(request.ref, request.callId);
        break;
    }
    return { requestId, ok: true, result: null };
  } catch (error) {
    return runtimeFailure(requestId, error);
  }
}

function stopWorker(error: unknown) {
  scripts.disposeAll();
  globalThis.reportError(error);
  globalThis.close();
}
