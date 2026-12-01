import type { BackgroundMessage } from "../types";

export async function notifyRuntimeConfig() {
  try {
    await chrome.runtime.sendMessage({ type: "RUNTIME_CONFIG_UPDATED" } satisfies BackgroundMessage);
  } catch (error) {
    console.warn("Runtime config notification failed after saving.", error);
  }
}

export async function notifySiteAccess() {
  const result: unknown = await chrome.runtime.sendMessage({ type: "SITE_ACCESS_UPDATED" } satisfies BackgroundMessage);
  if (result && typeof result === "object") {
    if ("ok" in result && result.ok) return;
    if ("error" in result && result.error) throw new Error(String(result.error));
  }
  throw new Error("Could not update site access.");
}
