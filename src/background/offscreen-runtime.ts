import {
  OFFSCREEN_DOCUMENT_PATH,
  createRuntimeRequest,
  isReplyTo,
  runtimeReplySchema,
  type RuntimeRequest,
  type RuntimeStatus
} from "../offscreen-runtime/protocol";

let preparing: Promise<RuntimeStatus> | undefined;

export function prepareScriptRuntime(): Promise<RuntimeStatus> {
  preparing ??= prepareOffscreenWorker().finally(() => {
    preparing = undefined;
  });
  return preparing;
}

export async function createScriptVm(configId: string): Promise<void> {
  const request = createRuntimeRequest({ type: "create", configId });
  await prepareScriptRuntime();
  await sendRuntimeRequest(request);
}

export async function disposeScriptVm(configId: string): Promise<void> {
  await sendRuntimeRequest(createRuntimeRequest({ type: "dispose", configId }));
}

async function prepareOffscreenWorker(): Promise<RuntimeStatus> {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)]
  });

  if (contexts.length === 0) {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: ["WORKERS"],
      justification: "Host an isolated QuickJS worker for script configurations."
    });
  }

  const status = await sendRuntimeRequest(createRuntimeRequest({ type: "status" }));
  if (status === null) {
    throw new Error("QuickJS Worker did not return a status.");
  }
  return status;
}

async function sendRuntimeRequest(request: RuntimeRequest): Promise<RuntimeStatus | null> {
  const message: unknown = await chrome.runtime.sendMessage(request);
  const reply = runtimeReplySchema.safeParse(message);
  if (!reply.success || !isReplyTo(reply.data, request)) {
    throw new Error("Invalid reply from the QuickJS runtime.");
  }
  if (!reply.data.ok) {
    const error = new Error(reply.data.error.message);
    error.name = reply.data.error.name;
    throw error;
  }
  return reply.data.result;
}
