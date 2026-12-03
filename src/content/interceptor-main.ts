import { BRIDGE_SOURCE, parseBridgeMessage, type BridgeMessage } from "./bridge-messages";
import { findMock, prepareRules, type MockMatch } from "./match-mock";
import { abortError, createScriptRequests, isExposedRequestHeader, normalizeMethod, readFetchRequest, readXhrRequest } from "./script-request";
import type { ScriptResponse } from "../config/script-http";
import type { PreparedJsonResponse } from "./json-response";
import type {
  JsonValue,
  RuntimeConfig
} from "../types";

interface PreparedConfig extends Omit<RuntimeConfig, "rules"> {
  revision: number;
  rules: ReturnType<typeof prepareRules>;
}

type ResponseConfig = Omit<ScriptResponse, "body"> & { statusText: string; body: JsonValue };
type RequestOutcome = "request" | "response" | "abort" | "timeout" | "error";
type CompletionOutcome = Exclude<RequestOutcome, "request">;

interface MockRequest {
  id: number;
  transport: "fetch" | "XHR";
  method: string;
  url: string;
  match: MockMatch;
}

interface RequestLogDetails {
  requestId: number;
  event: RequestOutcome;
  transport: MockRequest["transport"];
  request: { method: string; url: string; query: Record<string, string | string[]> };
  configId: string | null;
  ruleId: string | null;
  responseId: string | null;
  delay?: { resolved: number; min: number; max: number };
  error?: string;
  response?: ResponseConfig;
}

interface XhrMockState {
  readyState: number;
  status: number;
  statusText: string;
  responseURL: string;
  text: string;
  response: JsonValue | ArrayBuffer | Blob;
  responseConfig: ResponseConfig;
}

interface XhrMetadata {
  url: string;
  method: string;
  async: boolean;
  aborted: boolean;
  delegated: boolean;
  mocked: boolean;
  timer: number | null;
  timeoutTimer: number | null;
  state: XhrMockState | null;
  request: MockRequest | null;
  outcome: CompletionOutcome | null;
  headers: Headers;
  sent: boolean;
  script: AbortController | null;
}

(() => {
  const INSTALL_FLAG = "__LOCAL_MOCK_EXTENSION_INSTALLED__";
  const CONFIG_TIMEOUT_MS = 5000;

  const pageWindow: Window & { [INSTALL_FLAG]?: true } = window;
  if (pageWindow[INSTALL_FLAG]) {
    return;
  }

  Object.defineProperty(window, INSTALL_FLAG, {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false
  });

  let configLoaded = false;
  let interceptorInstalled = false;
  let preparedConfig: PreparedConfig | null = null;
  let latestBridgeRevision = -1;
  let nextRequestId = 0;
  const scriptRequests = createScriptRequests();
  // The Promise executor assigns this synchronously before messages or timers can settle config.
  let resolveConfig!: (config: PreparedConfig | null) => void;

  const configReady = new Promise<PreparedConfig | null>((resolve) => {
    resolveConfig = resolve;
  });

  const configTimeout = setTimeout(() => {
    settleConfig(null, "Timed out while loading Chrome Request Mocker config; requests will pass through.");
  }, CONFIG_TIMEOUT_MS);

  window.addEventListener("message", onBridgeMessage);

  function onBridgeMessage(event: MessageEvent<unknown>) {
    if (event.source !== window) {
      return;
    }

    const message = parseBridgeMessage(event.data);
    if (!message) {
      return;
    }
    if (message.type === "BRIDGE_READY") {
      announceReady();
      return;
    }
    if (message.type === "GET_INTERCEPTION_STATUS") {
      window.postMessage({
        source: BRIDGE_SOURCE,
        type: "INTERCEPTION_STATUS",
        requestId: message.requestId,
        installed: interceptorInstalled
      } satisfies BridgeMessage, "*");
      return;
    }
    if (message.type === "SCRIPT_RESPONSE") {
      scriptRequests.receive(message.callId, message.outcome);
      return;
    }
    if (message.type !== "CONFIG") return;

    const payload = message.payload;
    const revision = message.revision;
    if (revision <= latestBridgeRevision) {
      return;
    }
    latestBridgeRevision = revision;
    if (payload.ok) {
      if (configLoaded) {
        applyConfig(payload.config, null, false);
      } else {
        settleConfig(payload.config, null, true);
      }
      window.postMessage(
        { source: BRIDGE_SOURCE, type: "CONFIG_APPLIED", revision } satisfies BridgeMessage,
        "*"
      );
    } else {
      if (!configLoaded) {
        settleConfig(null, payload.error || "Could not load Chrome Request Mocker config.");
      } else {
        console.warn(
          `[Chrome Request Mocker] ${payload.error || "Could not update runtime config."}`
        );
      }
    }
  }

  function announceReady() {
    window.postMessage(
      { source: BRIDGE_SOURCE, type: "INTERCEPTOR_READY" } satisfies BridgeMessage,
      "*"
    );
  }

  function settleConfig(config: RuntimeConfig | null, error: string | null, runtimeLoaded = false) {
    configLoaded = true;
    clearTimeout(configTimeout);
    applyConfig(config, error, runtimeLoaded);
    resolveConfig(preparedConfig);
  }

  function applyConfig(config: RuntimeConfig | null, error: string | null, runtimeLoaded = false) {

    if (error) {
      console.warn(`[Chrome Request Mocker] ${error}`);
    }

    preparedConfig = prepareConfig(config);
    if (runtimeLoaded) {
      console.info(`[Chrome Request Mocker] Loaded runtime config (${preparedConfig.rules.length} rules).`);
    }

  }

  function prepareConfig(config: RuntimeConfig | null): PreparedConfig {
    const logging = config?.logging ?? { mode: "short", includeResponse: false };
    return { revision: latestBridgeRevision, rules: prepareRules(config?.rules ?? []), logging };
  }

  function absoluteUrl(input: RequestInfo | URL) {
    try {
      if (input instanceof Request) {
        return input.url;
      }
      return new URL(String(input), document.baseURI).href;
    } catch {
      return String(input);
    }
  }

  function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(abortError());
    }

    return new Promise((resolve, reject) => {
      let timer: number | null = null;

      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
        }
        signal?.removeEventListener("abort", onAbort);
      };

      const onAbort = () => {
        cleanup();
        reject(abortError());
      };

      timer = setTimeout(() => {
        cleanup();
        resolve();
      }, ms);

      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  function responseForRule(rule: PreparedJsonResponse): ResponseConfig {
    const response = rule.response;
    return {
      body: response.body,
      headers: response.headers,
      status: response.status,
      statusText: response.statusText
    };
  }

  function beginMockRequest(transport: MockRequest["transport"], method: string, url: string, match: MockMatch) {
    const request = { id: ++nextRequestId, transport, method, url, match };
    logMockRequest(request, "request");
    return request;
  }

  function logMockRequest(request: MockRequest, outcome: RequestOutcome, scriptResponse?: ResponseConfig, error?: unknown) {
    // A request can only be mocked after a prepared config supplied its matching rule.
    const logging = preparedConfig!.logging;
    if (logging.mode === "off") return;
    const { id, transport, method, url, match } = request;
    let path = url;
    let parsedUrl;
    try {
      parsedUrl = new URL(url);
      path = parsedUrl.pathname;
    } catch {
      // Keep the original URL if it cannot be parsed.
    }
    const rule = match.kind === "json" ? match : match.rule;
    const variant = match.kind === "json" ? match.response : match.rule.variant;
    const response = match.kind === "json" ? match.response : scriptResponse;
    const responseName = variant?.name ?? variant?.id;
    let eventName;
    let result = "";
    switch (outcome) {
      case "request":
        eventName = "Request";
        break;
      case "response":
        eventName = "Response";
        result = ` → [${response?.status}]`;
        if (responseName) result += `: ${JSON.stringify(responseName)}`;
        break;
      case "abort":
        eventName = "Abort";
        break;
      case "timeout":
        eventName = "Timeout";
        break;
      case "error":
        eventName = "Error";
        result = ` → ${error instanceof Error ? error.message : String(error)}`;
        break;
    }
    const delayMs = match.kind === "json" ? Math.round(match.delay) : undefined;
    const summary = `[Mock #${id}] ${eventName} ${transport} ${method} ${path}${result}` +
      (delayMs === undefined ? "" : ` · delay ${delayMs} ms`);
    let loggedResponse: ResponseConfig | undefined;
    if (logging.includeResponse && response && outcome === (match.kind === "json" ? "request" : "response")) {
      let body = null;
      if (method !== "HEAD" && ![204, 205, 304].includes(response.status)) {
        body = structuredClone(response.body);
      }
      loggedResponse = {
        status: response.status,
        statusText: response.statusText,
        headers: { ...response.headers },
        body
      };
    }
    if (logging.mode === "short") {
      if (loggedResponse) {
        console.debug(summary, loggedResponse);
      } else {
        console.debug(summary);
      }
      return;
    }
    let query: Record<string, string | string[]> = {};
    if (parsedUrl) {
      query = Object.fromEntries([...new Set(parsedUrl.searchParams.keys())].map((key) => {
        const values = parsedUrl.searchParams.getAll(key);
        if (values.length === 1) return [key, values[0]];
        return [key, values];
      }));
    }
    const details: RequestLogDetails = {
      requestId: id,
      event: outcome,
      transport,
      request: { method, url, query },
      configId: rule.configId ?? null,
      ruleId: rule.ruleId ?? rule.id ?? null,
      responseId: variant?.id ?? null
    };
    if (match.kind === "json" && delayMs !== undefined) {
      const { configuredDelay } = match;
      const min = typeof configuredDelay === "object" ? configuredDelay.min : configuredDelay;
      const max = typeof configuredDelay === "object" ? configuredDelay.max : configuredDelay;
      details.delay = { resolved: delayMs, min, max };
    }
    if (outcome === "error") details.error = error instanceof Error ? error.message : String(error);
    if (loggedResponse) details.response = loggedResponse;
    console.debug(summary, details);
  }

  patchFetch();
  patchXmlHttpRequest();
  interceptorInstalled = true;
  announceReady();

  function patchFetch() {
    const nativeFetch = window.fetch;

    window.fetch = async function localMockFetch(this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      const config = configLoaded ? preparedConfig : await configReady;
      const url = absoluteUrl(input);
      const method = effectiveFetchMethod(input, init);
      const match = findMock(config?.rules, method, url);

      if (!match) {
        // Use the wrapper's call tuple without dropping extra arguments or filling in omitted ones.
        return nativeFetch.apply(this, arguments as IArguments & Parameters<typeof nativeFetch>);
      }

      const request = beginMockRequest("fetch", method, url, match);
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      if (match.kind === "script") {
        const scriptSignal = init?.signal === null ? undefined : signal;
        try {
          const data = await readFetchRequest(input, init, scriptSignal);
          const reply = await scriptRequests.invoke(config!.revision, data, scriptSignal);
          const responseConfig = { ...reply, statusText: "" };
          const response = makeFetchResponse(responseConfig, reply.body, data.method, url);
          logMockRequest(request, "response", responseConfig);
          return response;
        } catch (error) {
          logMockRequest(request, scriptSignal?.aborted ? "abort" : "error", undefined, error);
          throw error;
        }
      }

      try {
        await sleep(match.delay, signal);
      } catch (error) {
        // sleep rejects with a DOMException on abort; only its name is inspected here.
        if ((error as { name?: unknown }).name === "AbortError") logMockRequest(request, "abort");
        throw error;
      }

      const responseConfig = responseForRule(match);
      const response = makeFetchResponse(responseConfig, JSON.stringify(responseConfig.body), method, url);
      logMockRequest(request, "response");
      return response;
    };
  }

  function bodyless(method: string, status: number) {
    return method === "HEAD" || status === 204 || status === 205 || status === 304;
  }

  function makeFetchResponse(responseConfig: ResponseConfig, text: string | null, method: string, url: string) {
    const response = new Response(bodyless(method, responseConfig.status) ? null : text, {
      status: responseConfig.status,
      statusText: responseConfig.statusText,
      headers: responseConfig.headers
    });

    try {
      Object.defineProperty(response, "url", {
        value: url,
        configurable: true
      });
    } catch {
      // Non-essential; a constructed Response normally has an empty URL.
    }

    return response;
  }

  function effectiveFetchMethod(input: RequestInfo | URL, init?: RequestInit) {
    if (init && init.method !== undefined) {
      return normalizeMethod(String(init.method));
    }

    if (input instanceof Request) {
      return input.method;
    }

    return "GET";
  }

  function patchXmlHttpRequest() {
    const NativeXHR = window.XMLHttpRequest;
    if (!NativeXHR?.prototype) {
      return;
    }

    const nativeOpen = NativeXHR.prototype.open;
    const nativeSend = NativeXHR.prototype.send;
    const nativeAbort = NativeXHR.prototype.abort;
    const nativeSetRequestHeader = NativeXHR.prototype.setRequestHeader;
    const metadata = new WeakMap<XMLHttpRequest, XhrMetadata>();

    const mockOwnProperties = [
      "readyState",
      "status",
      "statusText",
      "responseURL",
      "responseText",
      "response",
      "responseXML",
      "getResponseHeader",
      "getAllResponseHeaders"
    ] as const satisfies readonly (keyof XMLHttpRequest)[];

    type MockOwnProperty = (typeof mockOwnProperties)[number];
    type MockGetterProperty = Exclude<MockOwnProperty, "getResponseHeader" | "getAllResponseHeaders">;
    type MockGetterValues = Pick<XMLHttpRequest, Exclude<MockGetterProperty, "response">>
      & { response: XhrMockState["response"] };

    NativeXHR.prototype.open = function localMockOpen(
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      async: boolean = true,
      user?: string | null,
      password?: string | null
    ) {
      const previous = metadata.get(this);
      const requestUrl = absoluteUrl(url);
      const meta: XhrMetadata = {
        url: requestUrl,
        method: normalizeMethod(String(method)),
        async: async !== false,
        aborted: false,
        delegated: false,
        mocked: false,
        timer: null,
        timeoutTimer: null,
        state: null,
        request: null,
        outcome: null,
        headers: new Headers(),
        sent: false,
        script: null
      };
      // Native open dispatches readystatechange synchronously. A site may set
      // request headers in that event, and those belong to the new request.
      clearMockProperties(this, mockOwnProperties);
      metadata.set(this, meta);
      try {
        nativeOpen.call(this, method, url, async, user, password);
      } catch (error) {
        if (metadata.get(this) === meta) {
          if (previous) {
            metadata.set(this, previous);
            if (previous.state) installMockProperties(this, previous.state);
          } else {
            metadata.delete(this);
          }
        }
        throw error;
      }

      if (previous) {
        previous.aborted = true;
        clearXhrTimers(previous);
        previous.script?.abort();
      }
    };

    NativeXHR.prototype.setRequestHeader = function localMockSetRequestHeader(this: XMLHttpRequest, name: string, value: string) {
      const meta = metadata.get(this);
      if (meta?.sent && !meta.delegated) throw new DOMException("The request has already been sent.", "InvalidStateError");
      const headerName = String(name);
      const headerValue = String(value);
      nativeSetRequestHeader.call(this, headerName, headerValue);
      if (meta && isExposedRequestHeader(headerName, headerValue)) {
        meta.headers.append(headerName, headerValue);
      }
    };

    NativeXHR.prototype.send = function localMockSend(
      this: XMLHttpRequest,
      body: Parameters<XMLHttpRequest["send"]>[0] = null
    ) {
      const xhr = this;
      const meta = metadata.get(xhr);

      if (!meta || meta.delegated) {
        return nativeSend.call(xhr, body);
      }
      if (meta.sent) throw new DOMException("The request has already been sent.", "InvalidStateError");

      if (!meta.async) {
        if (!configLoaded) {
          throw new DOMException(
            "Chrome Request Mocker cannot wait for its config during a synchronous XMLHttpRequest.",
            "NotSupportedError"
          );
        }

        const match = findMock(preparedConfig?.rules, meta.method, meta.url);
        if (!match) {
          meta.delegated = true;
          return nativeSend.call(xhr, body);
        }
        if (match.kind === "script") {
          throw new DOMException("Script mocks are not supported for synchronous XMLHttpRequest.", "NotSupportedError");
        }

        meta.sent = true;
        meta.mocked = true;
        meta.request = beginMockRequest("XHR", meta.method, meta.url, match);
        const end = performance.now() + match.delay;
        while (performance.now() < end) {
          // Synchronous XHR blocks the main thread too; preserve that behavior for configured delay.
        }
        completeMockXhr(xhr, meta, responseForRule(match));
        return undefined;
      }

      const decide = configLoaded ? Promise.resolve(preparedConfig) : configReady;
      meta.sent = true;

      decide.then((config) => {
        if (!isCurrent(xhr, meta)) {
          return;
        }

        const match = findMock(config?.rules, meta.method, meta.url);
        if (!match) {
          meta.delegated = true;
          nativeSend.call(xhr, body);
          return;
        }

        if (match.kind === "script") {
          void beginScriptXhr(xhr, meta, config!.revision, match, body);
        } else {
          beginMockXhr(xhr, meta, match);
        }
      });

      return undefined;
    };

    NativeXHR.prototype.abort = function localMockAbort(this: XMLHttpRequest) {
      const meta = metadata.get(this);

      if (!meta || meta.delegated) {
        return nativeAbort.call(this);
      }

      if (meta.script) {
        finishScriptXhr(this, meta, "abort");
        return undefined;
      }
      meta.aborted = true;
      clearXhrTimers(meta);

      if (meta.mocked) {
        logMockXhr(meta, "abort");
        if (meta.state) {
          meta.state.readyState = 0;
          meta.state.status = 0;
          meta.state.statusText = "";
        }
        this.dispatchEvent(new Event("abort"));
        this.dispatchEvent(new Event("loadend"));
      }

      return undefined;
    };

    function isCurrent(xhr: XMLHttpRequest, meta: XhrMetadata) {
      return metadata.get(xhr) === meta && !meta.aborted;
    }

    function clearXhrTimers(meta: XhrMetadata) {
      if (meta.timer !== null) clearTimeout(meta.timer);
      if (meta.timeoutTimer !== null) clearTimeout(meta.timeoutTimer);
      meta.timer = meta.timeoutTimer = null;
    }

    async function beginScriptXhr(
      xhr: XMLHttpRequest, meta: XhrMetadata, revision: number, match: Extract<MockMatch, { kind: "script" }>, body: unknown
    ) {
      const controller = new AbortController();
      meta.script = controller;
      meta.mocked = true;
      meta.request = beginMockRequest("XHR", meta.method, meta.url, match);
      xhr.dispatchEvent(new ProgressEvent("loadstart"));
      if (!isCurrent(xhr, meta) || meta.outcome) return;

      const timeout = Number(xhr.timeout) || 0;
      if (timeout > 0) {
        meta.timeoutTimer = setTimeout(() => finishScriptXhr(xhr, meta, "timeout"), timeout);
      }
      try {
        const data = await readXhrRequest(meta.method, meta.url, meta.headers, body, controller.signal);
        if (!isCurrent(xhr, meta) || meta.outcome) return;
        const response = await scriptRequests.invoke(revision, data, controller.signal);
        if (!isCurrent(xhr, meta) || meta.outcome) return;
        clearXhrTimers(meta);
        const config = { ...response, statusText: "" };
        completeMockXhr(xhr, meta, config, response.body);
      } catch (error) {
        finishScriptXhr(xhr, meta, "error", error);
      }
    }

    function finishScriptXhr(xhr: XMLHttpRequest, meta: XhrMetadata, outcome: "abort" | "error" | "timeout", error?: unknown) {
      if (!isCurrent(xhr, meta) || meta.outcome) return;
      clearXhrTimers(meta);
      meta.script?.abort();
      const state: XhrMockState = {
        readyState: 4, status: 0, statusText: "", responseURL: "", text: "",
        response: null, responseConfig: { body: null, headers: {}, status: 0, statusText: "" }
      };
      meta.state = state;
      installMockProperties(xhr, state);
      logMockXhr(meta, outcome, undefined, error);
      xhr.dispatchEvent(new Event("readystatechange"));
      if (!isCurrent(xhr, meta)) return;
      xhr.dispatchEvent(new ProgressEvent(outcome));
      if (!isCurrent(xhr, meta)) return;
      xhr.dispatchEvent(new ProgressEvent("loadend"));
      if (outcome === "abort") {
        meta.aborted = true;
        state.readyState = 0;
      }
    }

    function beginMockXhr(xhr: XMLHttpRequest, meta: XhrMetadata, rule: PreparedJsonResponse) {
      meta.mocked = true;
      meta.request = beginMockRequest("XHR", meta.method, meta.url, rule);
      meta.state = makeMockState(xhr, meta.url, responseForRule(rule), meta.method);
      installMockProperties(xhr, meta.state);

      xhr.dispatchEvent(new Event("loadstart"));

      const timeout = Number(xhr.timeout) || 0;
      if (timeout > 0 && timeout < rule.delay) {
        meta.timeoutTimer = setTimeout(() => {
          if (meta.aborted) {
            return;
          }

          // This timer is only registered after state is initialized, and state is never cleared.
          meta.state!.readyState = 4;
          meta.state!.status = 0;
          meta.state!.statusText = "";
          logMockXhr(meta, "timeout");
          xhr.dispatchEvent(new Event("readystatechange"));
          xhr.dispatchEvent(new Event("timeout"));
          xhr.dispatchEvent(new Event("loadend"));
        }, timeout);
        return;
      }

      meta.timer = setTimeout(() => {
        if (meta.aborted) {
          return;
        }
        completeMockXhr(xhr, meta, responseForRule(rule));
      }, rule.delay);
    }

    function completeMockXhr(xhr: XMLHttpRequest, meta: XhrMetadata, config: ResponseConfig, scriptText?: string | null) {
      if (scriptText !== undefined || !meta.state) {
        meta.state = makeMockState(xhr, meta.url, config, meta.method, scriptText);
        installMockProperties(xhr, meta.state);
        if (scriptText === undefined) xhr.dispatchEvent(new Event("loadstart"));
      }
      if (!isCurrent(xhr, meta)) return;

      meta.state.status = meta.state.responseConfig.status;
      meta.state.statusText = meta.state.responseConfig.statusText;

      meta.state.readyState = 2;
      xhr.dispatchEvent(new Event("readystatechange"));
      if (!isCurrent(xhr, meta) || meta.outcome) return;

      meta.state.readyState = 3;
      xhr.dispatchEvent(new Event("readystatechange"));
      if (!isCurrent(xhr, meta) || meta.outcome) return;

      meta.state.readyState = 4;
      logMockXhr(meta, "response", config);
      xhr.dispatchEvent(new Event("readystatechange"));
      if (!isCurrent(xhr, meta)) return;

      const byteLength = new TextEncoder().encode(meta.state.text).byteLength;
      xhr.dispatchEvent(
        new ProgressEvent("progress", {
          lengthComputable: true,
          loaded: byteLength,
          total: byteLength
        })
      );
      if (!isCurrent(xhr, meta)) return;
      xhr.dispatchEvent(new Event("load"));
      if (isCurrent(xhr, meta)) xhr.dispatchEvent(new Event("loadend"));
    }

    function logMockXhr(meta: XhrMetadata, outcome: CompletionOutcome, response?: ResponseConfig, error?: unknown) {
      if (meta.outcome) return;
      meta.outcome = outcome;
      // Mock outcome handlers run after beginMockRequest has set the request.
      logMockRequest(meta.request!, outcome, response, error);
    }

    function makeMockState(
      xhr: XMLHttpRequest,
      url: string,
      responseConfig: ResponseConfig,
      method: string,
      scriptText?: string | null
    ): XhrMockState {
      const noBody = bodyless(method, responseConfig.status) || scriptText === null;
      const text = noBody ? "" : (scriptText ?? JSON.stringify(responseConfig.body));
      const responseType = xhr.responseType || "";
      let response: XhrMockState["response"];

      if (responseType === "json") {
        response = noBody ? null : scriptText === undefined ? responseConfig.body : parseXhrJson(text);
      } else if (responseType === "arraybuffer") {
        response = new TextEncoder().encode(text).buffer;
      } else if (responseType === "blob") {
        const contentType = Object.entries(responseConfig.headers)
          .find(([name]) => name.toLowerCase() === "content-type")?.[1] || "application/json";
        response = new Blob([text], { type: contentType });
      } else if (responseType === "document") {
        response = null;
      } else {
        response = text;
      }

      return {
        readyState: 1,
        status: 0,
        statusText: "",
        responseURL: url,
        text,
        response,
        responseConfig
      };
    }

    function parseXhrJson(text: string): JsonValue {
      try {
        return JSON.parse(text) as JsonValue;
      } catch {
        return null;
      }
    }

    function installMockProperties(xhr: XMLHttpRequest, state: XhrMockState) {
      defineGetter(xhr, "readyState", () => state.readyState);
      defineGetter(xhr, "status", () => state.status);
      defineGetter(xhr, "statusText", () => state.statusText);
      defineGetter(xhr, "responseURL", () => state.responseURL);
      defineGetter(xhr, "responseText", () => {
        if (xhr.responseType !== "" && xhr.responseType !== "text") {
          throw new DOMException(
            "The value is only accessible if the object's responseType is '' or 'text'.",
            "InvalidStateError"
          );
        }
        return state.text;
      });
      defineGetter(xhr, "response", () => state.response);
      defineGetter(xhr, "responseXML", () => null);

      Object.defineProperty(xhr, "getResponseHeader", {
        configurable: true,
        value(name: string): string | null {
          if (state.readyState < 2) {
            return null;
          }
          const requested = String(name).toLowerCase();
          const header = Object.entries(state.responseConfig.headers)
            .find(([headerName]) => headerName.toLowerCase() === requested);
          return header ? header[1] : null;
        }
      });

      Object.defineProperty(xhr, "getAllResponseHeaders", {
        configurable: true,
        value(): string {
          if (state.readyState < 2) {
            return "";
          }
          return Object.entries(state.responseConfig.headers)
            .map(([name, value]) => `${name}: ${value}\r\n`).join("");
        }
      });
    }

    function defineGetter<Key extends keyof MockGetterValues>(
      target: XMLHttpRequest,
      name: Key,
      getter: () => MockGetterValues[Key]
    ) {
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: true,
        get: getter
      });
    }

    function clearMockProperties(xhr: XMLHttpRequest, properties: readonly MockOwnProperty[]) {
      for (const property of properties) {
        try {
          // Only these optional own mock descriptors are removed, not the readonly native properties.
          delete (xhr as Partial<Record<MockOwnProperty, unknown>>)[property];
        } catch {
          // Ignore non-configurable properties from unusual XHR implementations.
        }
      }
    }
  }
})();
