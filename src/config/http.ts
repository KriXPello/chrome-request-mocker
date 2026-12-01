export function isValidHttpText(value: string): boolean {
  return !/[^\t\x20-\x7e\x80-\xff]/.test(value);
}
