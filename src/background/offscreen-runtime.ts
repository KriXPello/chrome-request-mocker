import {
  OFFSCREEN_DOCUMENT_PATH,
  createRuntimeRequest,
  isReplyTo,
  runtimeReplySchema,
  type ScriptRef,
  type RuntimeRequest
} from "../offscreen-runtime/protocol";
import type { ScriptValues } from "../config/script-schema";

let openingDocument: Promise<void> | undefined;

function ensureOffscreenDocument() {
  return openingDocument ??= openOffscreenDocument().finally(() => {
    openingDocument = undefined;
  });
}

export async function prepareScript(ref: ScriptRef, source: string, values: ScriptValues) {
  const request = createRuntimeRequest({ type: "prepare", ref, source, values });
  await ensureOffscreenDocument();
  const result = await sendRuntimeRequest(request);
  if (result?.type !== "prepared") throw new Error("QuickJS Worker did not return a prepared script.");
  return result.script;
}

export async function activateScripts(refs: ScriptRef[]) {
  await sendRuntimeRequest(createRuntimeRequest({ type: "activate", refs }));
}

export async function disposeScript(ref: ScriptRef) {
  await sendRuntimeRequest(createRuntimeRequest({ type: "dispose", ref }));
}

export async function pruneScripts(folderRevision: number, filenames: string[]) {
  if ((await getOffscreenContexts()).length) {
    await sendRuntimeRequest(createRuntimeRequest({ type: "prune", folderRevision, filenames }));
  }
}

export async function refreshScriptAccess() {
  if ((await getOffscreenContexts()).length) {
    await sendRuntimeRequest(createRuntimeRequest({ type: "refreshClients" }));
  }
}

async function openOffscreenDocument() {
  const contexts = await getOffscreenContexts();
  if (contexts.length === 0) {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: ["WORKERS"],
      justification: "Host an isolated QuickJS worker for script configurations."
    });
  }
}

function getOffscreenContexts() {
  return chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)]
  });
}

async function sendRuntimeRequest(request: RuntimeRequest) {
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
