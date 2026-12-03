import { loadRuntimeConfig } from "./runtime-config";
import { syncSiteScripts } from "./site-access";
import { hasOriginAccess, hasSiteAccess } from "../site-access";
import type { ConfigPayload, RuntimeUpdateMessage, UpdateResult } from "../types";
import { configCommandSchema, type ConfigCommandReply } from "../sync/config-messages";
import { manageConfigs, restoreScriptsOnStartup } from "./script-configs";
import { refreshScriptAccess } from "./offscreen-runtime";
import { OFFSCREEN_DOCUMENT_PATH } from "../offscreen-runtime/protocol";
import { authorizeScriptClientSchema } from "../offscreen-runtime/client-protocol";

let runtimeRevision = 0;
let updateQueue: Promise<unknown> = Promise.resolve();
type BackgroundReply = ConfigPayload | UpdateResult | ConfigCommandReply;

refreshActionBadge().catch((error) => {
  console.warn("Could not update the Chrome Request Mocker badge.", error);
});

chrome.permissions.onAdded.addListener(updateSiteAccess);
chrome.permissions.onRemoved.addListener(() => {
  recheckScriptAccess();
  updateSiteAccess();
});
updateSiteAccess();
chrome.runtime.onStartup.addListener(restoreEnabledScripts);
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install" || reason === "update") restoreEnabledScripts();
});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (response: BackgroundReply) => void) => {
  const type = message && typeof message === "object" && "type" in message ? message.type : undefined;
  let result: Promise<BackgroundReply>;
  if (type === "GET_RUNTIME_CONFIG") {
    result = getRuntimeConfig(sender);
  } else if (type === "AUTHORIZE_SCRIPT_CLIENT") {
    if (sender.tab || !isExtensionPage(sender, OFFSCREEN_DOCUMENT_PATH)) return;
    const client = authorizeScriptClientSchema.safeParse(message);
    if (!client.success) return;
    result = hasOriginAccess(client.data.origin).then((ok) => ({ ok }));
  } else {
    if (!isExtensionPage(sender, "ui/popup/index.html") && !isExtensionPage(sender, "ui/settings/index.html")) return;
    if (type === "RUNTIME_CONFIG_UPDATED" || type === "SITE_ACCESS_UPDATED") {
      result = queueUpdate(type === "RUNTIME_CONFIG_UPDATED" ? broadcastRuntimeConfig : synchronizeSiteAccess);
    } else {
      const command = configCommandSchema.safeParse(message);
      if (!command.success) return;
      result = queueUpdate(async () => {
        try {
          return await manageConfigs(command.data);
        } finally {
          await broadcastRuntimeConfig();
        }
      });
    }
  }
  result.then(sendResponse, (error: Error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

function isExtensionPage(sender: chrome.runtime.MessageSender, path: string) {
  const origin = chrome.runtime.getURL("").slice(0, -1);
  return sender.id === chrome.runtime.id && (sender.origin === undefined || sender.origin === origin)
    && sender.url === chrome.runtime.getURL(path);
}

function queueUpdate<T>(update: () => Promise<T>): Promise<T> {
  const queued = updateQueue.then(update, update);
  updateQueue = queued;
  return queued;
}

function restoreEnabledScripts() {
  queueUpdate(async () => {
    try {
      await restoreScriptsOnStartup();
    } finally {
      await broadcastRuntimeConfig();
    }
  }).catch((error) => {
    console.warn("Could not start enabled script configs.", error);
  });
}

function recheckScriptAccess() {
  refreshScriptAccess().catch((error) => {
    console.warn("Could not update script HTTP site access.", error);
  });
}

function updateSiteAccess() {
  queueUpdate(synchronizeSiteAccess).catch((error) => {
    console.warn("Could not update site access.", error);
  });
}

async function synchronizeSiteAccess(): Promise<UpdateResult> {
  try {
    await syncSiteScripts();
  } finally {
    await broadcastRuntimeConfig();
  }
  return { ok: true };
}

async function getRuntimeConfig(sender: chrome.runtime.MessageSender): Promise<ConfigPayload> {
  const denied: ConfigPayload = { ok: true, config: { rules: [], logging: { mode: "off", includeResponse: false } } };
  if (!await hasSiteAccess(sender)) return denied;
  const payload = await loadRuntimeConfig();
  // Access can be revoked while the saved configuration is being loaded.
  if (!await hasSiteAccess(sender)) return denied;
  return payload;
}

function broadcastRuntimeConfig(): Promise<UpdateResult> {
  runtimeRevision += 1;
  return refreshActionBadge().then(async () => {
    // Each frame requests its own snapshot so unauthorized frames never receive config data.
    const message: RuntimeUpdateMessage = { type: "RUNTIME_CONFIG_UPDATE", revision: runtimeRevision };
    let tabs: chrome.tabs.Tab[];
    try {
      tabs = await chrome.tabs.query({});
    } catch (error) {
      console.warn("Could not enumerate tabs for runtime config update.", error);
      return { ok: false };
    }
    const tabIds = tabs.map((tab) => tab.id).filter((id): id is number => id !== undefined);
    await Promise.allSettled(tabIds.map((id) => sendRuntimeUpdate(id, message)));
    return { ok: true };
  });
}

async function refreshActionBadge() {
  const payload = await loadRuntimeConfig();
  const count = payload.ok ? payload.activeConfigCount : 0;
  let text = "";
  if (count > 999) {
    text = "999+";
  } else if (count > 0) {
    text = String(count);
  }
  let title = "Chrome Request Mocker — no active configs";
  if (count === 1) {
    title = "Chrome Request Mocker — 1 active config";
  } else if (count > 1) {
    title = `Chrome Request Mocker — ${count} active configs`;
  }
  try {
    await Promise.all([
      chrome.action.setBadgeText({ text }),
      chrome.action.setBadgeBackgroundColor({ color: "#4f6f8f" }),
      chrome.action.setBadgeTextColor({ color: "#ffffff" }),
      chrome.action.setTitle({ title })
    ]);
  } catch (error) {
    console.warn("Could not update the Chrome Request Mocker badge.", error);
  }
  return payload;
}

async function sendRuntimeUpdate(tabId: number, message: RuntimeUpdateMessage) {
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // A tab can disappear or reject extension messaging while the update is sent.
  }
}
