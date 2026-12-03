import { queryValues } from "../config/script-http";
import { clientReplySchema, newCallId, SCRIPT_PORT, type ClientRequest } from "../offscreen-runtime/client-protocol";
import { BRIDGE_SOURCE, type BridgeMessage } from "./bridge-messages";
import { findMock, prepareRules } from "./match-mock";

type ScriptMessage = Extract<BridgeMessage, { type: "SCRIPT_REQUEST" | "SCRIPT_CANCEL" }>;

export function createScriptBridge() {
  let port: chrome.runtime.Port | undefined;
  type Snapshot = { revision: number; rules: ReturnType<typeof prepareRules> };
  let published: Snapshot | undefined;
  let applied: Snapshot | undefined;
  const calls = new Map<string, string>(); // page call ID -> private port call ID
  const pages = new Map<string, string>();

  function useSnapshot(revision: number, rules: ReturnType<typeof prepareRules>) {
    published = { revision, rules };
    if (!rules.length) applied = undefined;
  }

  function markApplied(revision: number) {
    if (published?.revision === revision) applied = published;
  }

  function handle(message: ScriptMessage) {
    const { callId } = message;
    if (message.type === "SCRIPT_CANCEL") {
      const privateId = calls.get(callId);
      if (!privateId) return;
      calls.delete(callId);
      pages.delete(privateId);
      try {
        port?.postMessage({ type: "cancel", callId: privateId } satisfies ClientRequest);
      } catch {
        close();
      }
      return;
    }
    if (calls.has(callId)) return;
    const request = message.request;
    // The page supplies only HTTP data. Select the address ourselves from the last
    // published trusted snapshot, including JSON/routes precedence.
    const snapshot = published?.revision === message.revision ? published
      : applied?.revision === message.revision ? applied : undefined;
    const match = findMock(snapshot?.rules, request.method, request.url);
    if (match?.kind !== "script") {
      fail(callId, "The published script HTTP rule no longer matches.");
      return;
    }
    const { ref, ruleId, handlerId } = match.rule;
    const privateId = newCallId();
    calls.set(callId, privateId);
    pages.set(privateId, callId);
    try {
      getPort().postMessage({
        type: "invoke", callId: privateId, ref, ruleId, handlerId,
        args: { request, params: match.params, query: queryValues(request.url) }
      } satisfies ClientRequest);
    } catch {
      close();
    }
  }

  function getPort() {
    if (port) return port;
    const connection = chrome.runtime.connect({ name: SCRIPT_PORT });
    port = connection;
    connection.onMessage.addListener((message: unknown) => {
      if (port !== connection) return;
      const reply = clientReplySchema.safeParse(message);
      if (!reply.success) {
        close();
        return;
      }
      const { callId: privateId, outcome } = reply.data;
      const callId = pages.get(privateId);
      if (!callId) return; // The page may already have cancelled.
      pages.delete(privateId);
      calls.delete(callId);
      window.postMessage({ source: BRIDGE_SOURCE, type: "SCRIPT_RESPONSE", callId, outcome } satisfies BridgeMessage, "*");
    });
    connection.onDisconnect.addListener(() => {
      // Read lastError to suppress Chrome's diagnostic; the page's logging mode controls the error log.
      void chrome.runtime.lastError;
      if (port === connection) close();
    });
    return connection;
  }

  function close() {
    const connection = port;
    port = undefined;
    connection?.disconnect();
    for (const id of calls.keys()) fail(id, "The script HTTP runtime disconnected.");
    calls.clear();
    pages.clear();
  }

  function fail(callId: string, error: string) {
    window.postMessage({
      source: BRIDGE_SOURCE, type: "SCRIPT_RESPONSE", callId, outcome: { ok: false, error }
    } satisfies BridgeMessage, "*");
  }

  return { useSnapshot, markApplied, handle, close };
}
