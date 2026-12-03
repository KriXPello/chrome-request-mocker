import CodeMirror from "codemirror";
import "codemirror/mode/javascript/javascript";
import { getFile } from "../../storage/db";
import { isScriptFilename } from "../../config/file-schema";
import type { FileImportError } from "../../types";

const errorTitles: Record<FileImportError["stage"], string> = {
  read: "Could not read the file",
  parse: "Invalid JSON",
  validate: "Invalid config",
  load: "Could not load the script",
  init: "Could not initialize the script"
};

const status = document.querySelector<HTMLElement>("#status")!;
const selection = new URLSearchParams(location.hash.slice(1));
const filename = selection.get("filename");
const folder = selection.get("folder");

if (filename) document.querySelector("#filename")!.textContent = filename;
await renderFile();

async function renderFile() {
  try {
    const file = filename && folder ? await getFile(filename, Number(folder)) : null;
    if (!file) {
      status.textContent = "This file is no longer available. Open its details from the popup.";
      return;
    }
    const { attemptedAt, source, error } = file.latest;
    const attempt = document.querySelector<HTMLElement>("#attempt")!;
    attempt.textContent = `Last import attempt: ${new Date(attemptedAt).toLocaleString()}`;
    attempt.hidden = false;
    status.textContent = error ? `${errorTitles[error.stage]}: ${error.message}`
      : file.latest.validation === "pending" ? "Script not validated. Enable it from the popup to load the module."
      : "No import errors.";
    status.classList.toggle("error", error !== null);
    document.querySelector<HTMLElement>("#source")!.hidden = false;
    if (source === null) {
      document.querySelector<HTMLElement>("#unavailable")!.hidden = false;
    } else {
      const host = document.querySelector<HTMLElement>("#editor")!;
      host.hidden = false;
      const editor = CodeMirror(host, {
        mode: { name: "javascript", json: !isScriptFilename(file.filename) },
        lineNumbers: true,
        readOnly: true,
        screenReaderLabel: "Config file source"
      });
      editor.setValue(source);
    }
  } catch (error) {
    status.textContent = `Could not load file details: ${error instanceof Error ? error.message : String(error)}`;
    status.classList.add("error");
  }
}
