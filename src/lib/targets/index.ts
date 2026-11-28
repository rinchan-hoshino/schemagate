import type { AuditOptions, ParsedInput, TargetId, TargetResult } from '../types';
import { transpileOpenAI } from './openai';
import { transpileAnthropic } from './anthropic';
import { transpileGemini } from './gemini';
import { transpileMcp } from './mcp';

export function auditAllTargets(
  parsed: ParsedInput,
  options: AuditOptions = {}
): Record<TargetId, TargetResult> {
  const toolName = options.toolName?.trim() || parsed.name || 'tool_schema';
  const toolDescription =
    options.toolDescription !== undefined ? options.toolDescription : parsed.description;
  const openaiMode = options.openaiMode ?? 'wrapped';
  const geminiMode = options.geminiMode ?? 'responseSchema';

  return {
    openai: transpileOpenAI(parsed.schema, toolName, toolDescription, openaiMode),
    anthropic: transpileAnthropic(parsed.schema, toolName, toolDescription),
    gemini: transpileGemini(parsed.schema, geminiMode),
    mcp: transpileMcp(parsed.schema, toolName, toolDescription),
  };
}

const STATUS_LABELS: Record<TargetResult['status'], string> = {
  ready: 'Ready',
  'auto-fixed': 'Auto-fixed',
  blocked: 'Blocked',
};

export function generateMarkdownAudit(
  parsed: ParsedInput,
  results: Record<TargetId, TargetResult>,
  shareUrl: string
): string {
  const order: TargetId[] = ['openai', 'anthropic', 'gemini', 'mcp'];
  const rows = order.map((id) => {
    const r = results[id];
    const fixes = r.issues.filter((i) => i.fixApplied).length;
    const blockers = r.issues.filter((i) => i.severity === 'error' && !i.fixApplied).length;
    const summary =
      r.issues.length === 0
        ? 'No changes required'
        : r.issues
            .slice(0, 2)
            .map((i) => i.code)
            .join(', ') + (r.issues.length > 2 ? ` (+${r.issues.length - 2} more)` : '');
    return `| ${r.label} | ${STATUS_LABELS[r.status]} | ${fixes} | ${blockers} | ${summary} |`;
  });

  return [
    `### SchemaGate Audit: \`${parsed.name}\``,
    '',
    '| Provider | Status | Auto-fixes | Blockers | Key Rules |',
    '| :--- | :--- | :---: | :---: | :--- |',
    ...rows,
    '',
    `*Validated with [SchemaGate](${shareUrl})*`,
  ].join('\n');
}

export { transpileOpenAI, transpileAnthropic, transpileGemini, transpileMcp };
