import { loadRuntimeConfig } from "./runtime-config";
import { syncSiteScripts } from "./site-access";
import { hasSiteAccess } from "../site-access";
import type { BackgroundMessage, ConfigPayload, RuntimeUpdateMessage, UpdateResult } from "../types";
import { configCommandSchema, type ConfigCommandReply } from "../sync/config-messages";
import { manageConfigs, restoreScriptsOnStartup } from "./script-configs";

let runtimeRevision = 0;
let updateQueue: Promise<unknown> = Promise.resolve();
type BackgroundReply = ConfigPayload | UpdateResult | ConfigCommandReply;

refreshActionBadge().catch((error) => {
  console.warn("Could not update the Chrome Request Mocker badge.", error);
});

chrome.permissions.onAdded.addListener(updateSiteAccess);
chrome.permissions.onRemoved.addListener(updateSiteAccess);
updateSiteAccess();
chrome.runtime.onStartup.addListener(restoreEnabledScripts);
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install" || reason === "update") restoreEnabledScripts();
});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (response: BackgroundReply) => void) => {
  const type = (message as Partial<BackgroundMessage> | null | undefined)?.type;
  let result: Promise<BackgroundReply>;
  if (type === "GET_RUNTIME_CONFIG") {
    result = getRuntimeConfig(sender);
  } else if (type === "RUNTIME_CONFIG_UPDATED") {
    result = queueUpdate(broadcastRuntimeConfig);
  } else if (type === "SITE_ACCESS_UPDATED") {
    result = queueUpdate(synchronizeSiteAccess);
  } else {
    if (!isConfigManager(sender)) return;
    const command = configCommandSchema.safeParse(message);
    if (!command.success) return;
    const data = command.data;
    result = queueUpdate(async () => {
      try {
        return await manageConfigs(data);
      } finally {
        if (data.type === "SYNC_CONFIG_FILES" || data.type === "CONFIG_FOLDER_CHANGED" ||
          data.type === "SET_ALL_CONFIGS_ENABLED") await broadcastRuntimeConfig();
      }
    });
  }
  result.then(sendResponse, (error: Error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

function isConfigManager(sender: chrome.runtime.MessageSender) {
  const origin = chrome.runtime.getURL("").slice(0, -1);
  return sender.id === chrome.runtime.id && (sender.origin === undefined || sender.origin === origin) &&
    (sender.url === `${origin}/ui/popup/index.html` || sender.url === `${origin}/ui/settings/index.html`);
}

function queueUpdate<T>(update: () => Promise<T>): Promise<T> {
  const queued = updateQueue.then(update, update);
  updateQueue = queued;
  return queued;
}

function restoreEnabledScripts() {
  queueUpdate(restoreScriptsOnStartup).catch((error) => {
    console.warn("Could not start enabled script configs.", error);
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
