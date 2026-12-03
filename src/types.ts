import type { PreparedScript } from "./config/script-schema";
export type { SyncMeta } from "./sync/config-messages";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type DatetimeFormat = "iso" | "timestamp-ms" | "timestamp-s";
export type RelativeDatetimeValue = { offsetSeconds: number; value: string };
export type InputValue = string | number | boolean | RelativeDatetimeValue;
export type InputValues = Partial<Record<string, InputValue>>;
export type ReadyInputValues = Record<string, InputValue>;
export type InputType = "string" | "number" | "boolean" | "datetime" | "relative-datetime";
export interface InputDescriptor {
  name: string;
  description?: string;
  type: InputType;
  masked: boolean;
  format?: DatetimeFormat;
  default?: string | number | boolean;
}
export type InputDescriptors = Record<string, InputDescriptor>;
export type TemplateNamespace = Record<string, unknown>;
export type TemplatePart = { literal: string } | { id: string };
export type Delay = number | { min: number; max: number };
export type Conditions = Record<string, string[]>[];
export type NonEmptyArray<T> = [T, ...T[]];
export interface MockResponse {
  id?: string;
  name?: string;
  body: JsonValue;
  headers: Record<string, string>;
  status: number;
  statusText: string;
  delay?: Delay;
}
export interface ResponseVariant extends MockResponse { id: string }
export interface Route { query?: Conditions; params?: Conditions; responseId: string }
interface RuleBase {
  id: string;
  name?: string;
  pattern: string;
  methods?: string[];
  delay: Delay;
  queryMap?: Record<string, string>;
}
export type Rule = RuleBase & (
  | { response: MockResponse; responses?: never; query?: Conditions; routes?: never }
  | { responses: NonEmptyArray<ResponseVariant>; response?: never; query?: Conditions; routes?: never }
  | { responses: NonEmptyArray<ResponseVariant>; response?: never; query?: never; routes: NonEmptyArray<Route> }
);
export interface Config {
  id: string;
  name?: string;
  inputs?: InputDescriptors;
  rules: Rule[];
}
export interface ImportedConfig extends Config {
  formatVersion: number;
  sourceFile: string;
  fileLastModified: number;
  importedAt: number;
}
export type StoredRule = Rule & { enabled: boolean; selectedResponseId?: string | null };
export interface StoredConfig extends ImportedConfig {
  enabled: boolean;
  displayOrder: number;
  rules: StoredRule[];
}
export interface FileImportError {
  stage: "read" | "parse" | "validate" | "load" | "init";
  message: string;
}
export interface FileImportAttempt {
  attemptedAt: number;
  fileLastModified: number | null;
  source: string | null;
  error: FileImportError | null;
  validation?: "pending";
}
interface AcceptedJsonConfig {
  kind?: "json"; // Records originally written by DB v4 do not have a discriminator.
  source: string;
  config: ImportedConfig;
}
export type ImportedScript = Omit<PreparedScript, "values"> & { version: string };
export interface AcceptedScript {
  kind: "script";
  source: string;
  config: ImportedScript;
}
export type AcceptedConfig = AcceptedJsonConfig | AcceptedScript;
export type FileImportResult = {
  filename: string;
  attempt: FileImportAttempt;
} & ({ accepted: AcceptedConfig; inputValues: InputValues } | { accepted: null });

export interface RuleSettings {
  enabled: boolean;
  selectedResponseId?: string;
  selectedVariantId?: string;
}
export interface StoredFile {
  filename: string;
  latest: FileImportAttempt;
  accepted: AcceptedConfig | null;
  enabled: boolean;
  displayOrder: number;
  ruleSettings: Map<string, RuleSettings>;
  scriptLaunchError?: string;
}
export interface LoggingSettings {
  mode: "off" | "short" | "detailed";
  includeResponse: boolean;
}
export interface ValueTemplate {
  path: (string | number)[];
  parts: TemplatePart[];
  query: boolean;
  header: boolean;
  exactTyped: boolean;
}
export type ResolvedRule = Rule & {
  matcherSource: string;
  patternParams: string[];
  valueTemplates?: ValueTemplate[];
}
export type RuntimeRule = ResolvedRule & {
  responseFormatVersion: number;
  configId: string;
  ruleId: string;
}
export interface RuntimeConfig { rules: RuntimeRule[]; logging: LoggingSettings }
export type RuntimeConfigResult = {
  ok: true;
  config: RuntimeConfig;
  activeConfigCount: number;
  activeRuleCount: number;
  lastSyncAt: number | null;
} | { ok: false; code: string; error: string };
export type ConfigPayload = { ok: true; config: RuntimeConfig } | { ok: false; error: string };
export interface UpdateResult { ok: boolean; error?: string }
export interface RuntimeUpdateMessage { type: "RUNTIME_CONFIG_UPDATE"; revision: number }
export type BackgroundMessage = { type: "GET_RUNTIME_CONFIG" | "RUNTIME_CONFIG_UPDATED" | "SITE_ACCESS_UPDATED" };
export type BridgeMessage =
  | { source: string; type: "BRIDGE_READY" | "INTERCEPTOR_READY" }
  | { source: string; type: "CONFIG"; payload: ConfigPayload; revision: number }
  | { source: string; type: "CONFIG_APPLIED"; revision: number }
  | { source: string; type: "GET_INTERCEPTION_STATUS"; requestId: string }
  | { source: string; type: "INTERCEPTION_STATUS"; requestId: string; installed: boolean };
