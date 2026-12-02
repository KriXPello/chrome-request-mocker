import { loadRuntimeConfig } from "./runtime-config";
import { syncSiteScripts } from "./site-access";
import { hasSiteAccess } from "../site-access";
import type { BackgroundMessage, ConfigPayload, RuntimeUpdateMessage, UpdateResult } from "../types";

export { createScriptVm, disposeScriptVm, prepareScriptRuntime } from "./offscreen-runtime";

let runtimeRevision = 0;
let updateQueue: Promise<UpdateResult | void> = Promise.resolve();

refreshActionBadge().catch((error) => {
  console.warn("Could not update the Chrome Request Mocker badge.", error);
});

chrome.permissions.onAdded.addListener(updateSiteAccess);
chrome.permissions.onRemoved.addListener(updateSiteAccess);
updateSiteAccess();

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (response: ConfigPayload | UpdateResult) => void) => {
  const type = (message as Partial<BackgroundMessage> | null | undefined)?.type;
  let result: Promise<ConfigPayload | UpdateResult>;
  if (type === "GET_RUNTIME_CONFIG") {
    result = getRuntimeConfig(sender);
  } else if (type === "RUNTIME_CONFIG_UPDATED") {
    result = queueUpdate(broadcastRuntimeConfig);
  } else if (type === "SITE_ACCESS_UPDATED") {
    result = queueUpdate(synchronizeSiteAccess);
  } else {
    return undefined;
  }
  result.then(sendResponse, (error: Error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

function queueUpdate(update: () => Promise<UpdateResult>): Promise<UpdateResult> {
  const queued = updateQueue.then(update, update);
  updateQueue = queued;
  return queued;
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
