export function syncMessage(errorCount: number) {
  if (errorCount === 0) return "Synced successfully.";
  return `Synced with errors in ${errorCount} ${errorCount === 1 ? "file" : "files"}.`;
}
