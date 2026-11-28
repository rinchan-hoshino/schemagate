export type JsonSchema = Record<string, unknown>;

export type InputFormat = 'json' | 'zod' | 'pydantic';
export type FormatPreference = 'auto' | InputFormat;

export type TargetId = 'openai' | 'anthropic' | 'gemini' | 'mcp';
export type TargetStatus = 'ready' | 'auto-fixed' | 'blocked';

export type GeminiMode = 'responseSchema' | 'responseJsonSchema';
export type OpenAIWrapperMode = 'wrapped' | 'bare';

export interface Diagnostic {
  severity: 'error' | 'warn';
  path: string;
  code: string;
  message: string;
  fixApplied?: string;
}

export interface TargetResult {
  target: TargetId;
  label: string;
  shortLabel: string;
  status: TargetStatus;
  issues: Diagnostic[];
  outputJson: JsonSchema;
}

export interface ParsedInput {
  format: InputFormat;
  detectedWrapper?: 'raw' | 'openai' | 'anthropic' | 'mcp';
  name: string;
  description: string;
  schema: JsonSchema;
}

export type ParseResult =
  | { ok: true; data: ParsedInput }
  | { ok: false; error: string; format: InputFormat };

export interface AuditOptions {
  toolName?: string;
  toolDescription?: string;
  openaiMode?: OpenAIWrapperMode;
  geminiMode?: GeminiMode;
}

export interface Preset {
  id: string;
  label: string;
  shortLabel: string;
  format: InputFormat;
  summary: string;
  recommendedTarget: TargetId;
  code: string;
}
