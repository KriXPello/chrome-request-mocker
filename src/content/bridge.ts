import { BRIDGE_SOURCE, parseBridgeMessage, type BridgeMessage } from "./bridge-messages";
import { createScriptBridge } from "./script-bridge";
import { prepareRules } from "./match-mock";
import { runtimeConfigSchema } from "../config/runtime-schema";
import { newCallId } from "../offscreen-runtime/client-protocol";
import type { BackgroundMessage, ConfigPayload, RuntimeUpdateMessage } from "../types";

type InterceptionStatusRequest = { type: "GET_INTERCEPTION_STATUS" };
type SendStatusResponse = (response: { installed: boolean }) => void;

(() => {
  const CONFIG_ACK_TIMEOUT_MS = 5000;
  let generation = 0;
  let interceptorReady = false;
  let pendingConfig: { payload: ConfigPayload; revision: number } | null = null;
  let pendingAck: { revision: number; timer: number } | null = null;
  const scripts = createScriptBridge();

  window.addEventListener("message", onInterceptorMessage);
  window.addEventListener("pagehide", scripts.close);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) requestConfig();
  });

  chrome.runtime.onMessage.addListener((
    message: RuntimeUpdateMessage | InterceptionStatusRequest | null | undefined,
    sender,
    sendResponse: SendStatusResponse
  ) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if (message?.type === "GET_INTERCEPTION_STATUS") {
      queryInterceptor(sendResponse);
      return true;
    }
    if (message?.type !== "RUNTIME_CONFIG_UPDATE") {
      return undefined;
    }
    requestConfig();
    return undefined;
  });

  window.postMessage(
    { source: BRIDGE_SOURCE, type: "BRIDGE_READY" } satisfies BridgeMessage,
    "*"
  );
  requestConfig();

  function onInterceptorMessage(event: MessageEvent<unknown>) {
    if (event.source !== window) return;
    const message = parseBridgeMessage(event.data);
    if (!message) return;

    if (message.type === "INTERCEPTOR_READY") {
      interceptorReady = true;
      publishPendingConfig();
    } else if (message.type === "CONFIG_APPLIED" && pendingAck && message.revision === pendingAck.revision) {
      clearTimeout(pendingAck.timer);
      pendingAck = null;
      scripts.markApplied(message.revision);
    } else if (message.type === "SCRIPT_REQUEST" || message.type === "SCRIPT_CANCEL") {
      scripts.handle(message);
    }
  }

  function queryInterceptor(sendResponse: SendStatusResponse) {
    const requestId = newCallId();
    const timeout = setTimeout(() => finish(false), 500);
    window.addEventListener("message", onStatus);
    window.postMessage(
      { source: BRIDGE_SOURCE, type: "GET_INTERCEPTION_STATUS", requestId } satisfies BridgeMessage,
      "*"
    );

    function onStatus(event: MessageEvent<unknown>) {
      if (event.source !== window) return;
      const message = parseBridgeMessage(event.data);
      if (
        message?.type !== "INTERCEPTION_STATUS"
        || message.requestId !== requestId
      ) return;
      finish(message.installed);
    }

    function finish(installed: boolean) {
      clearTimeout(timeout);
      window.removeEventListener("message", onStatus);
      sendResponse({ installed });
    }
  }

  async function requestConfig() {
    const revision = ++generation;
    pendingConfig = null;
    let payload: ConfigPayload | null | undefined;
    try {
      payload = await chrome.runtime.sendMessage<BackgroundMessage, ConfigPayload | null | undefined>(
        { type: "GET_RUNTIME_CONFIG" }
      );
      if (!payload?.ok) throw new Error(payload?.error || "Could not load runtime config.");
      payload = { ok: true, config: runtimeConfigSchema.parse(payload.config) };
    } catch (error) {
      console.warn("[Chrome Request Mocker] Runtime config unavailable; mocks disabled.", error);
      payload = { ok: true, config: { rules: [], logging: { mode: "off", includeResponse: false } } };
    }
    if (generation !== revision) return;
    pendingConfig = { payload, revision };
    publishPendingConfig();
  }

  function publishPendingConfig() {
    if (!interceptorReady || !pendingConfig) return;

    const { payload, revision } = pendingConfig;
    pendingConfig = null;
    scripts.useSnapshot(revision, prepareRules(payload.ok ? payload.config.rules : []));
    if (pendingAck) clearTimeout(pendingAck.timer);
    pendingAck = {
      revision,
      timer: setTimeout(() => {
        pendingAck = null;
        console.warn(
          `[Chrome Request Mocker] Runtime config revision ${revision} was not confirmed; its application state is unknown.`
        );
      }, CONFIG_ACK_TIMEOUT_MS)
    };

    window.postMessage(
      {
        source: BRIDGE_SOURCE,
        type: "CONFIG",
        revision,
        payload
      } satisfies BridgeMessage,
      "*"
    );
  }
})();
