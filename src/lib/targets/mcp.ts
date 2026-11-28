import type { Diagnostic, JsonSchema, TargetResult } from '../types';
import { computeStatus, deepClone, isPlainObject, joinPath } from './utils';

export function transpileMcp(
  rawSchema: JsonSchema,
  toolName: string,
  toolDescription: string
): TargetResult {
  const schema = deepClone(rawSchema);
  const issues: Diagnostic[] = [];

  // Ensure root type: "object"
  if (schema.type !== 'object') {
    if (schema.type === undefined) {
      schema.type = 'object';
      issues.push({
        severity: 'error',
        path: '$',
        code: 'MCP_ROOT_MISSING_TYPE',
        message: 'MCP tools/list inputSchema must declare root type: "object".',
        fixApplied: 'Set root type: "object".',
      });
    } else {
      issues.push({
        severity: 'error',
        path: '$',
        code: 'MCP_ROOT_NOT_OBJECT',
        message: `MCP tools/list requires root inputSchema.type to be "object" (got "${String(schema.type)}").`,
      });
    }
  }

  // Zero-arg & missing properties trap (OpenAI / Copilot / Promptfoo MCP bridges fail without explicit properties: {})
  if (!isPlainObject(schema.properties)) {
    schema.properties = {};
    issues.push({
      severity: 'error',
      path: '$',
      code: 'MCP_MISSING_PROPERTIES',
      message:
        'Root object is missing explicit "properties: {}". OpenAI, Copilot, and Promptfoo MCP bridges reject zero-arg tools without an explicit properties map.',
      fixApplied: 'Added explicit properties: {}.',
    });
  }

  if (schema.additionalProperties !== false) {
    schema.additionalProperties = false;
    issues.push({
      severity: 'warn',
      path: '$',
      code: 'MCP_ADDITIONAL_PROPERTIES',
      message: 'Root MCP inputSchema should set additionalProperties: false for cross-client strict tool bridges.',
      fixApplied: 'Set root additionalProperties: false.',
    });
  }

  const visit = (node: JsonSchema, path: string): JsonSchema => {
    const cur = node;

    // Convert type: ["string", "null"] arrays to anyOf so Gemini & Azure Foundry MCP clients don't fail
    if (Array.isArray(cur.type)) {
      const types = cur.type.filter((t): t is string => typeof t === 'string');
      if (types.length > 1) {
        const rest: JsonSchema = { ...cur };
        delete rest.type;
        const description = typeof rest.description === 'string' ? rest.description : undefined;
        const defVal = 'default' in rest ? rest.default : undefined;
        delete rest.description;
        delete rest.default;

        const nonNull = types.filter((t) => t !== 'null');
        const hasNull = types.includes('null');
        const branches: JsonSchema[] = nonNull.map((t) => ({ type: t, ...rest }));
        if (hasNull) branches.push({ type: 'null' });

        const out: JsonSchema = { anyOf: branches };
        if (description) out.description = description;
        if (defVal !== undefined) out.default = defVal;

        issues.push({
          severity: 'error',
          path,
          code: 'MCP_TYPE_ARRAY_TO_ANYOF',
          message: `Type array ${JSON.stringify(types)} breaks Gemini and Azure Foundry MCP clients.`,
          fixApplied: 'Converted type array to anyOf union.',
        });
        return out;
      } else if (types.length === 1) {
        cur.type = types[0];
      }
    }

    // Nested object checks
    if (cur.type === 'object' && path !== '$') {
      if (!isPlainObject(cur.properties) && !isPlainObject(cur.additionalProperties)) {
        cur.properties = {};
        issues.push({
          severity: 'warn',
          path,
          code: 'MCP_NESTED_MISSING_PROPERTIES',
          message: 'Nested object is missing explicit "properties: {}".',
          fixApplied: 'Added properties: {}.',
        });
      }
      if (cur.additionalProperties === undefined) {
        cur.additionalProperties = false;
        issues.push({
          severity: 'warn',
          path,
          code: 'MCP_NESTED_ADDITIONAL_PROPERTIES',
          message: 'Nested object missing additionalProperties: false for strict MCP bridges.',
          fixApplied: 'Set additionalProperties: false.',
        });
      }
    }

    if (isPlainObject(cur.properties)) {
      const props = cur.properties as Record<string, unknown>;
      for (const [k, v] of Object.entries(props)) {
        if (isPlainObject(v)) {
          props[k] = visit(v, joinPath(path, k));
        }
      }
    }

    if (isPlainObject(cur.items)) {
      cur.items = visit(cur.items, joinPath(path, 'items'));
    }

    for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
      if (Array.isArray(cur[key])) {
        cur[key] = (cur[key] as unknown[]).map((b, idx) =>
          isPlainObject(b) ? visit(b, joinPath(path, `${key}[${idx}]`)) : b
        );
      }
    }

    for (const dk of ['$defs', 'definitions'] as const) {
      if (isPlainObject(cur[dk])) {
        const defsObj = cur[dk] as Record<string, unknown>;
        for (const [k, v] of Object.entries(defsObj)) {
          if (isPlainObject(v)) {
            defsObj[k] = visit(v, `${path}.${dk}.${k}`);
          }
        }
      }
    }

    return cur;
  };

  const transpiled = visit(schema, '$');

  const outputJson: JsonSchema = {
    name: toolName || 'mcp_tool',
    description: toolDescription || 'MCP tool description',
    inputSchema: transpiled,
  };

  return {
    target: 'mcp',
    label: 'MCP Safe',
    shortLabel: 'MCP',
    status: computeStatus(issues),
    issues,
    outputJson,
  };
}
