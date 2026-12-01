import { matchRule, prepareRule, urlForMatching } from "./matching";
import { prepareJsonResponse } from "./json-response";
import type { MatchRequest, PreparedRule } from "./matching";
import type { PreparedJsonResponse } from "./json-response";
import type {
  BridgeMessage,
  JsonValue,
  MockResponse,
  RuntimeConfig
} from "../types";

interface PreparedConfig extends Omit<RuntimeConfig, "rules"> {
  rules: PreparedRule[];
}

type ResponseConfig = Pick<MockResponse, "body" | "headers" | "status" | "statusText">;
type RequestOutcome = "request" | "response" | "abort" | "timeout";
type CompletionOutcome = Exclude<RequestOutcome, "request">;

interface MockRequest {
  id: number;
  transport: "fetch" | "XHR";
  method: string;
  url: string;
  rule: PreparedJsonResponse;
}

interface RequestLogDetails {
  requestId: number;
  event: RequestOutcome;
  transport: MockRequest["transport"];
  request: { method: string; url: string; query: Record<string, string | string[]> };
  configId: string | null;
  ruleId: string | null;
  responseId: string | null;
  delay: { resolved: number; min: number; max: number };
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
  matchingUrl: string;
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
}

(() => {
  const INSTALL_FLAG = "__LOCAL_MOCK_EXTENSION_INSTALLED__";
  const SOURCE = "__LOCAL_MOCK_EXTENSION_V1__";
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
  // The Promise executor assigns this synchronously before messages or timers can settle config.
  let resolveConfig!: (config: PreparedConfig | null) => void;

  const configReady = new Promise<PreparedConfig | null>((resolve) => {
    resolveConfig = resolve;
  });

  const configTimeout = setTimeout(() => {
    settleConfig(null, "Timed out while loading Chrome Request Mocker config; requests will pass through.");
  }, CONFIG_TIMEOUT_MS);

  window.addEventListener("message", onBridgeMessage);

  function onBridgeMessage(event: MessageEvent<BridgeMessage | null | undefined>) {
    if (event.source !== window) {
      return;
    }

    const message = event.data;
    if (!message || message.source !== SOURCE) {
      return;
    }
    if (message.type === "BRIDGE_READY") {
      announceReady();
      return;
    }
    if (message.type === "GET_INTERCEPTION_STATUS") {
      window.postMessage({
        source: SOURCE,
        type: "INTERCEPTION_STATUS",
        requestId: message.requestId,
        installed: interceptorInstalled
      } satisfies BridgeMessage, "*");
      return;
    }
    if (message.type !== "CONFIG") return;

    const payload = message.payload;
    const revision = Number.isInteger(message.revision) ? message.revision : latestBridgeRevision + 1;
    if (revision <= latestBridgeRevision) {
      return;
    }
    latestBridgeRevision = revision;
    if (payload?.ok) {
      if (configLoaded) {
        applyConfig(payload.config ?? null, null, false);
      } else {
        settleConfig(payload.config ?? null, null, true);
      }
      window.postMessage({ source: SOURCE, type: "CONFIG_APPLIED", revision } satisfies BridgeMessage, "*");
    } else {
      if (!configLoaded) {
        settleConfig(null, payload?.error || "Could not load Chrome Request Mocker config.");
      } else {
        console.warn(`[Chrome Request Mocker] ${payload?.error || "Could not update runtime config."}`);
      }
    }
  }

  function announceReady() {
    window.postMessage({ source: SOURCE, type: "INTERCEPTOR_READY" } satisfies BridgeMessage, "*");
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
    if (!config || !Array.isArray(config.rules)) {
      return { rules: [], logging };
    }

    const rules: PreparedRule[] = [];
    for (const rule of config.rules) {
      try {
        rules.push(prepareRule(rule));
      } catch (error) {
        console.warn(`[Chrome Request Mocker] Invalid pattern ${JSON.stringify(rule.pattern)}:`, error);
      }
    }

    return { rules, logging };
  }

  function absoluteUrl(input: RequestInfo | URL) {
    try {
      if (input instanceof Request) {
        return input.url;
      }
      return new URL(String(input), window.location.href).href;
    } catch {
      return String(input);
    }
  }

  function findMockResponse(config: PreparedConfig | null, request: MatchRequest): PreparedJsonResponse | null {
    for (const rule of config?.rules ?? []) {
      try {
        const match = matchRule(rule, request);
        if (!match) continue;
        const response = prepareJsonResponse(match);
        if (response) return response;
      } catch (error) {
        console.warn(`[Chrome Request Mocker] Skipping ${rule.configId}/${rule.id}:`, error);
      }
    }
    return null;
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

  function abortError() {
    return new DOMException("The operation was aborted.", "AbortError");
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

  function beginMockRequest(transport: MockRequest["transport"], method: string, url: string, rule: PreparedJsonResponse) {
    const request = { id: ++nextRequestId, transport, method, url, rule };
    logMockRequest(request, "request");
    return request;
  }

  function logMockRequest(request: MockRequest, outcome: RequestOutcome) {
    // A request can only be mocked after a prepared config supplied its matching rule.
    const logging = preparedConfig!.logging;
    if (logging.mode === "off") return;
    const { id, transport, method, url, rule } = request;
    let path = url;
    let parsedUrl;
    try {
      parsedUrl = new URL(url);
      path = parsedUrl.pathname;
    } catch {
      // Keep the original URL if it cannot be parsed.
    }
    const response = rule.response;
    const responseName = response.name ?? response.id;
    let eventName;
    let result = "";
    switch (outcome) {
      case "request":
        eventName = "Request";
        break;
      case "response":
        eventName = "Response";
        result = ` → [${response.status}]`;
        if (responseName) result += `: ${JSON.stringify(responseName)}`;
        break;
      case "abort":
        eventName = "Abort";
        break;
      case "timeout":
        eventName = "Timeout";
        break;
    }
    const delayMs = Math.round(rule.delay);
    const summary = `[Mock #${id}] ${eventName} ${transport} ${method} ${path}${result} · delay ${delayMs} ms`;
    let loggedResponse: ResponseConfig | undefined;
    if (logging.includeResponse && outcome === "request") {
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
    const { configuredDelay } = rule;
    const min = typeof configuredDelay === "object" ? configuredDelay.min : configuredDelay;
    const max = typeof configuredDelay === "object" ? configuredDelay.max : configuredDelay;
    const details: RequestLogDetails = {
      requestId: id,
      event: outcome,
      transport,
      request: { method, url, query },
      configId: rule.configId ?? null,
      ruleId: rule.ruleId ?? rule.id ?? null,
      responseId: response.id ?? null,
      delay: { resolved: delayMs, min, max }
    };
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
      const rule = findMockResponse(config, { method, url, matchingUrl: urlForMatching(url) });

      if (!rule) {
        // Use the wrapper's call tuple without dropping extra arguments or filling in omitted ones.
        return nativeFetch.apply(this, arguments as IArguments & Parameters<typeof nativeFetch>);
      }

      const request = beginMockRequest("fetch", method, url, rule);
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      try {
        await sleep(rule.delay, signal);
      } catch (error) {
        // sleep rejects with a DOMException on abort; only its name is inspected here.
        if ((error as { name?: unknown }).name === "AbortError") logMockRequest(request, "abort");
        throw error;
      }

      const responseConfig = responseForRule(rule);
      const body = method === "HEAD" || [204, 205, 304].includes(responseConfig.status)
        ? undefined
        : JSON.stringify(responseConfig.body);
      const response = new Response(body, {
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

      logMockRequest(request, "response");
      return response;
    };
  }

  function effectiveFetchMethod(input: RequestInfo | URL, init?: RequestInit) {
    if (init && init.method !== undefined) {
      return String(init.method).toUpperCase();
    }

    if (input instanceof Request) {
      return input.method.toUpperCase();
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
      clearMockProperties(this, mockOwnProperties);

      const result = nativeOpen.call(this, method, url, async, user, password);
      const requestUrl = absoluteUrl(url);
      metadata.set(this, {
        url: requestUrl,
        matchingUrl: urlForMatching(requestUrl),
        method: String(method || "GET").toUpperCase(),
        async: async !== false,
        aborted: false,
        delegated: false,
        mocked: false,
        timer: null,
        timeoutTimer: null,
        state: null,
        request: null,
        outcome: null
      });

      return result;
    };

    NativeXHR.prototype.send = function localMockSend(
      this: XMLHttpRequest,
      body: Parameters<XMLHttpRequest["send"]>[0] = null
    ) {
      const xhr = this;
      const meta = metadata.get(xhr);

      if (!meta) {
        return nativeSend.call(xhr, body);
      }

      if (!meta.async) {
        if (!configLoaded) {
          throw new DOMException(
            "Chrome Request Mocker cannot wait for its config during a synchronous XMLHttpRequest.",
            "NotSupportedError"
          );
        }

        const rule = findMockResponse(preparedConfig, meta);
        if (!rule) {
          meta.delegated = true;
          return nativeSend.call(xhr, body);
        }

        meta.mocked = true;
        meta.request = beginMockRequest("XHR", meta.method, meta.url, rule);
        const end = performance.now() + rule.delay;
        while (performance.now() < end) {
          // Synchronous XHR blocks the main thread too; preserve that behavior for configured delay.
        }
        completeMockXhr(xhr, meta, rule);
        return undefined;
      }

      const decide = configLoaded ? Promise.resolve(preparedConfig) : configReady;

      decide.then((config) => {
        if (meta.aborted) {
          return;
        }

        const rule = findMockResponse(config, meta);
        if (!rule) {
          meta.delegated = true;
          nativeSend.call(xhr, body);
          return;
        }

        beginMockXhr(xhr, meta, rule);
      });

      return undefined;
    };

    NativeXHR.prototype.abort = function localMockAbort(this: XMLHttpRequest) {
      const meta = metadata.get(this);

      if (!meta || meta.delegated) {
        return nativeAbort.call(this);
      }

      meta.aborted = true;
      // Browsers accept null timer IDs as 0 even though the DOM types omit null.
      (clearTimeout as (id: number | null) => void)(meta.timer);
      (clearTimeout as (id: number | null) => void)(meta.timeoutTimer);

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
        completeMockXhr(xhr, meta, rule);
      }, rule.delay);
    }

    function completeMockXhr(xhr: XMLHttpRequest, meta: XhrMetadata, rule: PreparedJsonResponse) {
      if (!meta.state) {
        meta.state = makeMockState(xhr, meta.url, responseForRule(rule), meta.method);
        installMockProperties(xhr, meta.state);
        xhr.dispatchEvent(new Event("loadstart"));
      }

      meta.state.status = meta.state.responseConfig.status;
      meta.state.statusText = meta.state.responseConfig.statusText;

      meta.state.readyState = 2;
      xhr.dispatchEvent(new Event("readystatechange"));

      meta.state.readyState = 3;
      xhr.dispatchEvent(new Event("readystatechange"));

      meta.state.readyState = 4;
      logMockXhr(meta, "response");
      xhr.dispatchEvent(new Event("readystatechange"));

      const byteLength = new TextEncoder().encode(meta.state.text).byteLength;
      xhr.dispatchEvent(
        new ProgressEvent("progress", {
          lengthComputable: true,
          loaded: byteLength,
          total: byteLength
        })
      );
      xhr.dispatchEvent(new Event("load"));
      xhr.dispatchEvent(new Event("loadend"));
    }

    function logMockXhr(meta: XhrMetadata, outcome: CompletionOutcome) {
      if (meta.outcome) return;
      meta.outcome = outcome;
      // Mock outcome handlers run after beginMockRequest has set the request.
      logMockRequest(meta.request!, outcome);
    }

    function makeMockState(
      xhr: XMLHttpRequest,
      url: string,
      responseConfig: ResponseConfig,
      method: string
    ): XhrMockState {
      const bodyless = method === "HEAD" || [204, 205, 304].includes(responseConfig.status);
      const text = bodyless ? "" : JSON.stringify(responseConfig.body);
      const responseType = xhr.responseType || "";
      let response: XhrMockState["response"];

      if (responseType === "json") {
        response = bodyless ? null : responseConfig.body;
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
