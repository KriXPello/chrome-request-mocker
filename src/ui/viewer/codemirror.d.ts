interface CodeMirrorOptions {
  mode: string;
  readOnly: boolean;
  lineNumbers: boolean;
  foldGutter: boolean;
  gutters: string[];
  viewportMargin: number;
}

export interface CodeMirrorEditor {
  operation<T>(callback: () => T): T;
  lineCount(): number;
  foldCode(position: { line: number; ch: number }, options: null, action: "fold" | "unfold"): void;
  getValue(): string;
  setValue(value: string): void;
  clearHistory(): void;
  scrollTo(x: number, y: number): void;
  refresh(): void;
}

declare global {
  interface Window {
    CodeMirror(element: HTMLElement, options: CodeMirrorOptions): CodeMirrorEditor;
  }
}
