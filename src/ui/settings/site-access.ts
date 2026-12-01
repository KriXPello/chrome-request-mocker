import { getGrantedSites, sitePermissionPattern } from "../../site-access";
import { notifySiteAccess } from "../runtime-config";

export function initializeSiteAccess(onStatus: (text: string, kind: "" | "ok" | "error") => void) {
  const form = document.querySelector<HTMLFormElement>("#site-access-form")!;
  const input = document.querySelector<HTMLInputElement>("#site-access-input")!;
  const addButton = document.querySelector<HTMLButtonElement>("#site-access-add")!;
  const list = document.querySelector("#site-access-list")!;
  const empty = document.querySelector<HTMLElement>("#site-access-empty")!;
  let saveInProgress = false;

  form.addEventListener("submit", addSite);
  chrome.permissions.onAdded.addListener(refreshSites);
  chrome.permissions.onRemoved.addListener(refreshSites);
  refreshSites();

  function refreshSites() {
    renderSites().catch(showError);
  }

  async function renderSites() {
    const sites = await getGrantedSites();
    const rows = [];
    for (const site of sites) {
      const row = document.createElement("li");
      const label = document.createElement("code");
      label.textContent = site;
      const removeButton = document.createElement("button");
      removeButton.type = "button";
      removeButton.textContent = "Remove";
      removeButton.setAttribute("aria-label", `Remove access to ${site}`);
      removeButton.disabled = saveInProgress;
      removeButton.addEventListener("click", () => removeSite(site));
      row.append(label, removeButton);
      rows.push(row);
    }
    list.replaceChildren(...rows);
    empty.hidden = sites.length > 0;
  }

  function setSaveInProgress(value: boolean) {
    saveInProgress = value;
    input.disabled = value;
    addButton.disabled = value;
    for (const button of list.querySelectorAll("button")) button.disabled = value;
  }

  async function applySiteAccess() {
    await notifySiteAccess();
    await renderSites();
  }

  function showError(error: unknown) {
    onStatus(error instanceof Error ? error.message : String(error), "error");
  }

  async function addSite(event: SubmitEvent) {
    event.preventDefault();
    if (saveInProgress) return;
    try {
      const site = sitePermissionPattern(input.value.trim());
      setSaveInProgress(true);
      // Keep the permission request in the submit gesture; do not await anything before it.
      const granted = await chrome.permissions.request({ origins: [site] });
      if (!granted) {
        onStatus("Site access was not granted.", "");
        return;
      }
      await applySiteAccess();
      input.value = "";
      onStatus("Site access granted. Reload the site to enable interception.", "ok");
    } catch (error) {
      showError(error);
    } finally {
      setSaveInProgress(false);
    }
  }

  async function removeSite(site: string) {
    if (saveInProgress) return;
    setSaveInProgress(true);
    try {
      await chrome.permissions.remove({ origins: [site] });
      await applySiteAccess();
      onStatus("Site access removed. Reload open pages to remove the injected scripts completely.", "ok");
    } catch (error) {
      showError(error);
    } finally {
      setSaveInProgress(false);
    }
  }
}
